import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { Decimal } from '@tugeel/shared/money';
import { ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { AppError } from '../../../common/errors/app-error';
import {
  type AuthContext,
  Authenticated,
  CurrentUser,
  Idempotent,
  RequirePermission,
} from '../../identity';
import {
  CreateStoreReceivingBatchDto,
  MoveStoreReceivingLineDto,
  MoveStoreReceivingLinesDto,
  MoveStoreReceivingNotesDto,
  OpenBatchSupplierDto,
  PutStoreReceivingLineDto,
  StoreReceivingBatchDetailDto,
  StoreReceivingBatchListQueryDto,
  StoreReceivingBatchOpenedDto,
  StoreReceivingBatchPageDto,
  StoreReceivingBatchScanDto,
  type StoreReceivingBatchSummaryDto,
  StoreReceivingDayWorkDto,
  StoreReceivingHallRolesDto,
  StoreReceivingHallsDto,
  StoreReceivingLinesMovedDto,
  StoreReceivingNotesMovedDto,
  StoreReceivingStatsDto,
  StoreReceivingStatsQueryDto,
} from '../dto/store-receivings.dto';
import {
  type StoreReceivingBatchDetail,
  StoreReceivingBatchesService,
  type StoreReceivingBatchSummary,
} from '../services/store-receiving-batches.service';
import { StoreReceivingHallsService } from '../services/store-receiving-halls.service';

const MANAGE = 'inventory.store_receivings.manage';
const APPROVE = 'inventory.store_receivings.approve';
const PRICE_ALERTS = 'inventory.store_receivings.price_alerts';
const COSTS = 'inventory.costs.manage';
const READERS = [MANAGE, APPROVE, PRICE_ALERTS, COSTS] as const;

function assertAny(ctx: AuthContext, permissions: readonly string[]): void {
  if (permissions.some((permission) => ctx.permissions.has(permission as never))) return;
  throw new AppError('FORBIDDEN', `missing permission ${permissions[0] ?? ''}`, {
    reason: 'PERMISSION',
    permission: permissions[0] ?? '',
  });
}

/**
 * The day's store receivings (ADR-0307): the floor organizer opens one for a day and a supermarket
 * place, the sellers enter its suppliers' goods, the organizer matches each supplier and closes it;
 * the month's work per person.
 */
@ApiTags('inventory')
@Controller('store-receiving-batches')
export class StoreReceivingBatchesController {
  constructor(
    private readonly batches: StoreReceivingBatchesService,
    private readonly halls: StoreReceivingHallsService,
  ) {}

  @Get()
  @Authenticated()
  @ApiOkResponse({ type: StoreReceivingBatchPageDto })
  async list(
    @CurrentUser() ctx: AuthContext,
    @Query() query: StoreReceivingBatchListQueryDto,
  ): Promise<StoreReceivingBatchPageDto> {
    assertAny(ctx, READERS);
    const page = await this.batches.list(ctx, query);
    return { data: page.data.map(toSummaryDto), nextCursor: page.nextCursor };
  }

  /** The month's work per person, from the kept daily numbers. */
  @Get('stats')
  @Authenticated()
  @ApiOkResponse({ type: StoreReceivingStatsDto })
  async stats(
    @CurrentUser() ctx: AuthContext,
    @Query() query: StoreReceivingStatsQueryDto,
  ): Promise<StoreReceivingStatsDto> {
    const stats = await this.batches.stats(ctx, query.month);
    return {
      month: stats.month,
      staff: stats.staff.map((row) => ({
        ...row,
        qtyMatched: row.qtyMatched.toFixed(),
        amountMatched: row.amountMatched.toFixed(2),
      })),
      days: stats.days.map((row) => ({ ...row, amountMatched: row.amountMatched.toFixed(2) })),
    };
  }

  /** Which positions receive at each supermarket place (ADR-0403). */
  @Get('halls')
  @RequirePermission(APPROVE)
  @ApiOkResponse({ type: StoreReceivingHallsDto })
  listHalls(): Promise<StoreReceivingHallsDto> {
    return this.halls.list();
  }

  @Put('halls/:warehouseId')
  @RequirePermission(APPROVE)
  @ApiOkResponse({ type: StoreReceivingHallsDto })
  setHallRoles(
    @CurrentUser() ctx: AuthContext,
    @Param('warehouseId', ParseIntPipe) warehouseId: number,
    @Body() body: StoreReceivingHallRolesDto,
  ): Promise<StoreReceivingHallsDto> {
    return this.halls.setRoles(ctx, warehouseId, body.roleIds);
  }

  @Get(':id')
  @Authenticated()
  @ApiOkResponse({ type: StoreReceivingBatchDetailDto })
  async get(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<StoreReceivingBatchDetailDto> {
    assertAny(ctx, READERS);
    return toDetailDto(await this.batches.get(ctx, id));
  }

  /** Each person's work inside the day and the organizer's corrections of it. */
  @Get(':id/work')
  @Authenticated()
  @ApiOkResponse({ type: StoreReceivingDayWorkDto })
  async dayWork(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<StoreReceivingDayWorkDto> {
    assertAny(ctx, [APPROVE, PRICE_ALERTS, COSTS]);
    const work = await this.batches.dayWork(ctx, id);
    return {
      staff: work.staff.map((row) => ({
        ...row,
        qtyBase: row.qtyBase.toFixed(),
        amount: row.amount.toFixed(2),
        firstAt: row.firstAt?.toISOString() ?? null,
        lastAt: row.lastAt?.toISOString() ?? null,
      })),
      corrections: work.corrections.map((row) => ({
        ...row,
        beforeQty: row.beforeQty.toFixed(),
        afterQty: row.afterQty?.toFixed() ?? null,
        beforeUnitPrice: row.beforeUnitPrice.toFixed(2),
        afterUnitPrice: row.afterUnitPrice?.toFixed(2) ?? null,
        at: row.at.toISOString(),
      })),
    };
  }

  @Post()
  @RequirePermission(APPROVE)
  @Idempotent()
  @ApiCreatedResponse({ type: StoreReceivingBatchDetailDto })
  async create(
    @CurrentUser() ctx: AuthContext,
    @Body() body: CreateStoreReceivingBatchDto,
  ): Promise<StoreReceivingBatchDetailDto> {
    return toDetailDto(await this.batches.create(ctx, body));
  }

  /** Starts or joins a supplier inside the batch: its store receiving's id. */
  @Post(':id/suppliers')
  @HttpCode(200)
  @Authenticated()
  @ApiOkResponse({ type: StoreReceivingBatchOpenedDto })
  openSupplier(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: OpenBatchSupplierDto,
  ): Promise<StoreReceivingBatchOpenedDto> {
    assertAny(ctx, [MANAGE, APPROVE]);
    return this.batches.openSupplier(ctx, id, body.supplierId, {
      separate: body.separate,
      supplierDocNo: body.supplierDocNo,
    });
  }

  /**
   * A seller scans a product straight into the day: the line goes to the product's supplier (the
   * one it is already under in this day, else its main supplier, else «Нийлүүлэгч тодорхойгүй»).
   */
  @Post(':id/lines')
  @HttpCode(200)
  @Authenticated()
  @ApiOkResponse({ type: StoreReceivingBatchScanDto })
  scanLine(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: PutStoreReceivingLineDto,
  ): Promise<StoreReceivingBatchScanDto> {
    assertAny(ctx, [MANAGE, APPROVE]);
    return this.batches.scanLine(ctx, id, {
      productUnitId: body.productUnitId,
      qty: new Decimal(body.qty),
      unitPrice: new Decimal(body.unitPrice),
    });
  }

  /** Moves a line of the day to another supplier. */
  @Post(':id/lines/:lineId/move')
  @HttpCode(200)
  @Authenticated()
  @ApiOkResponse({ type: StoreReceivingBatchScanDto })
  moveLine(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Param('lineId', ParseIntPipe) lineId: number,
    @Body() body: MoveStoreReceivingLineDto,
  ): Promise<StoreReceivingBatchScanDto> {
    assertAny(ctx, [MANAGE, APPROVE]);
    return this.batches.moveLine(ctx, id, lineId, body.supplierId);
  }

  /** Moves checked lines of one note to another note, or to a new one (ADR-0403). */
  @Post(':id/move-lines')
  @HttpCode(200)
  @RequirePermission(APPROVE)
  @Idempotent()
  @ApiOkResponse({ type: StoreReceivingLinesMovedDto })
  moveLines(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: MoveStoreReceivingLinesDto,
  ): Promise<StoreReceivingLinesMovedDto> {
    return this.batches.moveLines(ctx, id, body);
  }

  /** Moves whole OPEN notes to another open day, or to one opened for them (ADR-0403). */
  @Post(':id/move-notes')
  @HttpCode(200)
  @RequirePermission(APPROVE)
  @Idempotent()
  @ApiOkResponse({ type: StoreReceivingNotesMovedDto })
  moveNotes(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: MoveStoreReceivingNotesDto,
  ): Promise<StoreReceivingNotesMovedDto> {
    return this.batches.moveNotes(ctx, id, body);
  }

  @Post(':id/archive')
  @HttpCode(200)
  @RequirePermission(APPROVE)
  @ApiOkResponse({ type: StoreReceivingBatchDetailDto })
  async archive(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<StoreReceivingBatchDetailDto> {
    return toDetailDto(await this.batches.setArchived(ctx, id, true));
  }

  @Post(':id/unarchive')
  @HttpCode(200)
  @RequirePermission(APPROVE)
  @ApiOkResponse({ type: StoreReceivingBatchDetailDto })
  async unarchive(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<StoreReceivingBatchDetailDto> {
    return toDetailDto(await this.batches.setArchived(ctx, id, false));
  }

  @Post(':id/close')
  @HttpCode(200)
  @RequirePermission(APPROVE)
  @ApiOkResponse({ type: StoreReceivingBatchDetailDto })
  async close(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<StoreReceivingBatchDetailDto> {
    return toDetailDto(await this.batches.close(ctx, id));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission(APPROVE)
  @ApiOkResponse({ type: StoreReceivingBatchDetailDto })
  async cancel(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<StoreReceivingBatchDetailDto> {
    return toDetailDto(await this.batches.cancel(ctx, id));
  }
}

function toSummaryDto(summary: StoreReceivingBatchSummary): StoreReceivingBatchSummaryDto {
  return {
    id: summary.id,
    warehouseId: summary.warehouseId,
    warehouseName: summary.warehouseName,
    businessDate: summary.businessDate,
    note: summary.note,
    status: summary.status,
    createdByName: summary.createdByName,
    createdAt: summary.createdAt.toISOString(),
    closedAt: summary.closedAt?.toISOString() ?? null,
    archivedAt: summary.archivedAt?.toISOString() ?? null,
    supplierCount: summary.supplierCount,
    matchedCount: summary.matchedCount,
    lineCount: summary.lineCount,
    totalAmount: summary.totalAmount.toFixed(2),
  };
}

function toDetailDto(detail: StoreReceivingBatchDetail): StoreReceivingBatchDetailDto {
  return {
    ...toSummaryDto(detail),
    suppliers: detail.suppliers.map((row) => ({
      receivingId: row.receivingId,
      supplierId: row.supplierId,
      supplierName: row.supplierName,
      status: row.status,
      supplierDocNo: row.supplierDocNo,
      noteNo: row.noteNo,
      lineCount: row.lineCount,
      totalQtyBase: row.totalQtyBase.toFixed(),
      totalAmount: row.totalAmount.toFixed(2),
      enteredByNames: row.enteredByNames,
      corrections: row.corrections,
      approvedAt: row.approvedAt?.toISOString() ?? null,
      approvedByName: row.approvedByName,
      receiptId: row.receiptId,
      receiptNumber: row.receiptNumber,
    })),
    lines: detail.lines.map((line) => ({
      receivingId: line.receivingId,
      lineId: line.lineId,
      productId: line.productId,
      productUnitId: line.productUnitId,
      unitName: line.unitName,
      enteredQty: line.enteredQty.toFixed(),
      unitPrice: line.unitPrice.toFixed(2),
    })),
  };
}
