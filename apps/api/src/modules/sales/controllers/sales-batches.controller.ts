import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Post } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Decimal } from '@tugeel/shared/money';
import { type AuthContext, CurrentUser, Idempotent, RequirePermission } from '../../identity';
import {
  SalesBatchCreateRequestDto,
  SalesBatchDto,
  SalesBatchMoveResultDto,
  SalesBatchPickInfoDto,
  SalesBatchPickRequestDto,
  SalesBatchRemoveRequestDto,
  SalesBatchWorkDto,
} from '../dto/sales-batches.dto';
import { SalesOrderMoveRequestDto } from '../dto/sales-orders.dto';
import { type BatchDetail, SalesBatchesService } from '../services/sales-batches.service';

const READ = 'sales.orders.read';
const PICK = 'sales.orders.pick';

const qty = (value: Decimal | null): string | null => (value ? value.toString() : null);

function toBatch(batch: BatchDetail): SalesBatchDto {
  return {
    id: batch.id,
    pipelineId: batch.pipelineId,
    pipelineName: batch.pipelineName,
    stageId: batch.stageId,
    stageName: batch.stageName,
    createdByName: batch.createdByName,
    createdAt: batch.createdAt.toISOString(),
    dissolvedAt: batch.dissolvedAt?.toISOString() ?? null,
    orders: batch.orders.map((order) => ({
      ...order,
      total: order.total?.toFixed(0) ?? null,
    })),
    warehouses: batch.warehouses.map((warehouse) => ({
      ...warehouse,
      products: warehouse.products.map((product) => ({
        ...product,
        qtyBase: product.qtyBase.toString(),
        qtyApproved: product.qtyApproved.toString(),
        qtyPicked: qty(product.qtyPicked),
        shares: product.shares.map((share) => ({
          ...share,
          qtyBase: share.qtyBase.toString(),
          qtyApproved: share.qtyApproved.toString(),
          qtyPicked: qty(share.qtyPicked),
          qtyDelivered: qty(share.qtyDelivered),
          qtyPickedBefore: qty(share.qtyPickedBefore),
          qty: share.qty.toString(),
          freeQtyBase: qty(share.freeQtyBase),
        })),
      })),
    })),
  };
}

/**
 * «Ачилтаар бэлдэх» (ADR-0280): orders of one stage gathered into a batch, picked per warehouse on
 * one sheet and moved over the stages as one card; each stage's action runs per order.
 */
@ApiTags('sales')
@Controller('sales-batches')
export class SalesBatchesController {
  constructor(private readonly batches: SalesBatchesService) {}

  /** The keeper's batches in their warehouses (the staff app's «Бэлтгэл»). */
  @Get('work')
  @RequirePermission(PICK)
  @ApiOkResponse({ type: [SalesBatchWorkDto] })
  work(@CurrentUser() ctx: AuthContext): Promise<SalesBatchWorkDto[]> {
    return this.batches.work(ctx);
  }

  @Post()
  @RequirePermission(READ)
  @Idempotent()
  @ApiCreatedResponse({ type: SalesBatchDto })
  async create(
    @CurrentUser() ctx: AuthContext,
    @Body() body: SalesBatchCreateRequestDto,
  ): Promise<SalesBatchDto> {
    return toBatch(await this.batches.create(ctx, body.orderIds));
  }

  @Get(':id')
  @RequirePermission(READ)
  @ApiOkResponse({ type: SalesBatchDto })
  async get(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<SalesBatchDto> {
    return toBatch(await this.batches.detail(ctx, id));
  }

  /** More orders of the batch's stage into it. */
  @Post(':id/add')
  @HttpCode(200)
  @RequirePermission(READ)
  @ApiOkResponse({ type: SalesBatchDto })
  async add(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: SalesBatchCreateRequestDto,
  ): Promise<SalesBatchDto> {
    return toBatch(await this.batches.add(ctx, id, body.orderIds));
  }

  /** An order out of the batch (one order left dissolves it). */
  @Post(':id/remove')
  @HttpCode(200)
  @RequirePermission(READ)
  @ApiOkResponse({ type: SalesBatchDto })
  async remove(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: SalesBatchRemoveRequestDto,
  ): Promise<SalesBatchDto> {
    return toBatch(await this.batches.remove(ctx, id, body.orderId));
  }

  /** Every order out: each a card of its own again. */
  @Post(':id/dissolve')
  @HttpCode(204)
  @RequirePermission(READ)
  async dissolve(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<void> {
    await this.batches.dissolve(ctx, id);
  }

  /** The batch to a stage: every order moved, the stage's action run per order, all or none. */
  @Post(':id/move')
  @HttpCode(200)
  @RequirePermission(READ)
  @Idempotent()
  @ApiOkResponse({ type: SalesBatchMoveResultDto })
  async move(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: SalesOrderMoveRequestDto,
  ): Promise<SalesBatchMoveResultDto> {
    const result = await this.batches.move(ctx, id, {
      stageId: body.stageId,
      fromStageId: body.fromStageId ?? null,
      reason: body.reason ?? null,
    });
    return { batch: toBatch(result.batch), print: result.print, orderIds: result.orderIds };
  }

  /** The shelves of a warehouse's products in the batch. */
  @Get(':id/picks/:warehouseId/info')
  @RequirePermission(READ)
  @ApiOkResponse({ type: [SalesBatchPickInfoDto] })
  async pickInfo(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Param('warehouseId', ParseIntPipe) warehouseId: number,
  ): Promise<SalesBatchPickInfoDto[]> {
    return (await this.batches.pickInfo(ctx, id, warehouseId)).map((info) => ({
      ...info,
      bins: info.bins.map((bin) => ({ ...bin, onHand: bin.onHand.toString() })),
    }));
  }

  /** A keeper takes the batch's part in their warehouse. */
  @Post(':id/picks/:warehouseId/take')
  @HttpCode(200)
  @RequirePermission(PICK)
  @ApiOkResponse({ type: SalesBatchDto })
  async take(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Param('warehouseId', ParseIntPipe) warehouseId: number,
  ): Promise<SalesBatchDto> {
    return toBatch(await this.batches.take(ctx, id, warehouseId));
  }

  /** The warehouse's picked counts, each orderer's share once; every order's part picked. */
  @Post(':id/picks/:warehouseId/pick')
  @HttpCode(200)
  @RequirePermission(PICK)
  @Idempotent()
  @ApiOkResponse({ type: SalesBatchDto })
  async pick(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Param('warehouseId', ParseIntPipe) warehouseId: number,
    @Body() body: SalesBatchPickRequestDto,
  ): Promise<SalesBatchDto> {
    return toBatch(
      await this.batches.pick(
        ctx,
        id,
        warehouseId,
        body.lines.map((line) => ({
          lineId: line.lineId,
          qty: new Decimal(line.qty),
          binId: line.binId,
        })),
      ),
    );
  }
}
