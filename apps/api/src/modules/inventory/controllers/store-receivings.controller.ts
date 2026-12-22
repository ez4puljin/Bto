import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Put,
  Query,
  Res,
} from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiProduces, ApiTags } from '@nestjs/swagger';
import { Decimal } from '@tugeel/shared/money';
import type { Response } from 'express';
import { pipeline } from 'node:stream/promises';
import { AppError } from '../../../common/errors/app-error';
import {
  type AuthContext,
  Authenticated,
  CurrentUser,
  Idempotent,
  RequirePermission,
} from '../../identity';
import {
  CreateStoreReceivingDto,
  DeleteStoreReceivingLineQueryDto,
  PutStoreReceivingLineDto,
  ReturnStoreReceivingDto,
  StoreReceivingContextDto,
  StoreReceivingCountsDto,
  StoreReceivingDetailDto,
  StoreReceivingListQueryDto,
  StoreReceivingPageDto,
  type StoreReceivingSummaryDto,
  UpdateStoreReceivingDto,
} from '../dto/store-receivings.dto';
import {
  type StoreReceivingDetail,
  StoreReceivingsService,
  type StoreReceivingSummary,
} from '../services/store-receivings.service';

const MANAGE = 'inventory.store_receivings.manage';
const APPROVE = 'inventory.store_receivings.approve';
const PRICE_ALERTS = 'inventory.store_receivings.price_alerts';
const COSTS = 'inventory.costs.manage';
/** Who reads the receivings: the sellers, the organizers, the price-alert and cost holders. */
const READERS = [MANAGE, APPROVE, PRICE_ALERTS, COSTS] as const;
/** Who writes them: the sellers and the organizers (the service checks which status allows whom). */
const WRITERS = [MANAGE, APPROVE] as const;

/** 403 unless the caller holds one of the rights (the decorator asks for all of them). */
function assertAny(ctx: AuthContext, permissions: readonly string[]): void {
  if (permissions.some((permission) => ctx.permissions.has(permission as never))) return;
  throw new AppError('FORBIDDEN', `missing permission ${permissions[0] ?? ''}`, {
    reason: 'PERMISSION',
    permission: permissions[0] ?? '',
  });
}

/**
 * Store receivings (ADR-0272): the supermarket sellers' delivery notes from the staff app and the
 * floor organizer's review and approval into a goods receipt.
 */
@ApiTags('inventory')
@Controller('store-receivings')
export class StoreReceivingsController {
  constructor(private readonly receivings: StoreReceivingsService) {}

  @Get('context')
  @Authenticated()
  @ApiOkResponse({ type: StoreReceivingContextDto })
  context(@CurrentUser() ctx: AuthContext): Promise<StoreReceivingContextDto> {
    assertAny(ctx, READERS);
    return this.receivings.context(ctx);
  }

  @Get('counts')
  @Authenticated()
  @ApiOkResponse({ type: StoreReceivingCountsDto })
  counts(@CurrentUser() ctx: AuthContext): Promise<StoreReceivingCountsDto> {
    assertAny(ctx, WRITERS);
    return this.receivings.counts(ctx);
  }

  @Get()
  @Authenticated()
  @ApiOkResponse({ type: StoreReceivingPageDto })
  async list(
    @CurrentUser() ctx: AuthContext,
    @Query() query: StoreReceivingListQueryDto,
  ): Promise<StoreReceivingPageDto> {
    assertAny(ctx, READERS);
    const page = await this.receivings.list(ctx, query);
    return { data: page.data.map(toSummaryDto), nextCursor: page.nextCursor };
  }

  @Get(':id')
  @Authenticated()
  @ApiOkResponse({ type: StoreReceivingDetailDto })
  async get(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<StoreReceivingDetailDto> {
    assertAny(ctx, READERS);
    return toDetailDto(await this.receivings.get(ctx, id));
  }

  @Post()
  @Authenticated()
  @Idempotent()
  @ApiCreatedResponse({ type: StoreReceivingDetailDto })
  async create(
    @CurrentUser() ctx: AuthContext,
    @Body() body: CreateStoreReceivingDto,
  ): Promise<StoreReceivingDetailDto> {
    assertAny(ctx, WRITERS);
    return toDetailDto(await this.receivings.create(ctx, body));
  }

  @Patch(':id')
  @Authenticated()
  @ApiOkResponse({ type: StoreReceivingDetailDto })
  async update(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: UpdateStoreReceivingDto,
  ): Promise<StoreReceivingDetailDto> {
    assertAny(ctx, WRITERS);
    return toDetailDto(await this.receivings.update(ctx, id, body));
  }

  /** Adds a product or replaces its line. */
  @Put(':id/lines')
  @Authenticated()
  @ApiOkResponse({ type: StoreReceivingDetailDto })
  async putLine(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: PutStoreReceivingLineDto,
  ): Promise<StoreReceivingDetailDto> {
    assertAny(ctx, WRITERS);
    return toDetailDto(
      await this.receivings.putLine(ctx, id, {
        productUnitId: body.productUnitId,
        qty: new Decimal(body.qty),
        unitPrice: new Decimal(body.unitPrice),
      }),
    );
  }

  @Delete(':id/lines/:lineId')
  @Authenticated()
  @ApiOkResponse({ type: StoreReceivingDetailDto })
  async deleteLine(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Param('lineId', ParseIntPipe) lineId: number,
    @Query() query: DeleteStoreReceivingLineQueryDto,
  ): Promise<StoreReceivingDetailDto> {
    assertAny(ctx, WRITERS);
    return toDetailDto(await this.receivings.deleteLine(ctx, id, lineId, query.reason ?? null));
  }

  /** OPEN → SUBMITTED for the floor organizer's review. */
  @Post(':id/submit')
  @HttpCode(200)
  @Authenticated()
  @ApiOkResponse({ type: StoreReceivingDetailDto })
  async submit(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<StoreReceivingDetailDto> {
    assertAny(ctx, WRITERS);
    return toDetailDto(await this.receivings.submit(ctx, id));
  }

  /** SUBMITTED → OPEN with what to fix. */
  @Post(':id/return')
  @HttpCode(200)
  @RequirePermission(APPROVE)
  @ApiOkResponse({ type: StoreReceivingDetailDto })
  async returnToSeller(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: ReturnStoreReceivingDto,
  ): Promise<StoreReceivingDetailDto> {
    return toDetailDto(await this.receivings.returnToSeller(ctx, id, body.reason));
  }

  /** SUBMITTED → APPROVED: a goods receipt is made and posted into the store warehouse. */
  @Post(':id/approve')
  @HttpCode(200)
  @RequirePermission(APPROVE)
  @ApiOkResponse({ type: StoreReceivingDetailDto })
  async approve(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<StoreReceivingDetailDto> {
    return toDetailDto(await this.receivings.approve(ctx, id));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @Authenticated()
  @ApiOkResponse({ type: StoreReceivingDetailDto })
  async cancel(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<StoreReceivingDetailDto> {
    assertAny(ctx, WRITERS);
    return toDetailDto(await this.receivings.cancel(ctx, id));
  }

  /** The delivery note's photo. */
  @Get(':id/note-photo')
  @Authenticated()
  @ApiProduces('image/jpeg', 'image/png', 'image/webp')
  @ApiOkResponse({ description: 'The photo' })
  async notePhoto(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Res() response: Response,
  ): Promise<void> {
    assertAny(ctx, READERS);
    const { file, body } = await this.receivings.notePhoto(ctx, id);
    response.status(200);
    response.setHeader('Content-Type', file.contentType);
    response.setHeader('Content-Length', String(file.sizeBytes));
    response.setHeader('Cache-Control', 'private, no-store');
    await pipeline(body, response);
  }
}

function toSummaryDto(summary: StoreReceivingSummary): StoreReceivingSummaryDto {
  return {
    id: summary.id,
    warehouseId: summary.warehouseId,
    warehouseName: summary.warehouseName,
    supplierId: summary.supplierId,
    supplierName: summary.supplierName,
    status: summary.status,
    supplierDocNo: summary.supplierDocNo,
    note: summary.note,
    returnNote: summary.returnNote,
    hasPhoto: summary.hasPhoto,
    lineCount: summary.lineCount,
    totalAmount: summary.totalAmount.toFixed(2),
    createdByName: summary.createdByName,
    createdAt: summary.createdAt.toISOString(),
    submittedAt: summary.submittedAt?.toISOString() ?? null,
    approvedAt: summary.approvedAt?.toISOString() ?? null,
    approvedByName: summary.approvedByName,
    receiptId: summary.receiptId,
    receiptNumber: summary.receiptNumber,
    updatedAt: summary.updatedAt.toISOString(),
    batchId: summary.batchId,
  };
}

function toDetailDto(detail: StoreReceivingDetail): StoreReceivingDetailDto {
  return {
    ...toSummaryDto(detail),
    totalQtyBase: detail.totalQtyBase.toFixed(),
    priceChangedCount: detail.priceChangedCount,
    lines: detail.lines.map((line) => ({
      id: line.id,
      productId: line.productId,
      productSku: line.productSku,
      productName: line.productName,
      productUnitId: line.productUnitId,
      unitName: line.unitName,
      barcode: line.barcode,
      enteredQty: line.enteredQty.toFixed(),
      qtyBase: line.qtyBase.toFixed(),
      unitPrice: line.unitPrice.toFixed(2),
      amount: line.amount.toFixed(2),
      previous: line.previous
        ? {
            unitPrice: line.previous.unitPrice.toFixed(2),
            date: line.previous.date,
            receiptNumber: line.previous.receiptNumber,
            supplierName: line.previous.supplierName,
          }
        : null,
      priceChanged: line.priceChanged,
      enteredById: line.enteredById,
      enteredByName: line.enteredByName,
      correctionCount: line.correctionCount,
      enteredAt: line.enteredAt.toISOString(),
      qtyBefore: line.qtyBefore?.toFixed() ?? null,
      deletionAsksReason: line.deletionAsksReason,
    })),
  };
}
