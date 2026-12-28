import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Put,
  Query,
  StreamableFile,
} from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiProduces, ApiTags } from '@nestjs/swagger';
import { XLSX_CONTENT_TYPE } from '@tugeel/shared/files';
import mn from '@tugeel/shared/i18n/mn.json';
import { Decimal } from '@tugeel/shared/money';
import { businessDate } from '@tugeel/shared/time';
import { PRINT_KINDS, type PrintKind } from '@tugeel/shared/sales';
import { ApiProperty, ApiSchema } from '@nestjs/swagger';
import { xlsxFile } from '../../../common/excel/xlsx-file';
import { type AuthContext, CurrentUser, Idempotent, RequirePermission } from '../../identity';
import {
  SalesEbarimtBuyerDto,
  SalesEbarimtBuyerQueryDto,
  SalesOrderBatchQueryDto,
  SalesPickListsPrintedDto,
  SalesPickListsPrintedRequestDto,
  SalesOrderCancelDto,
  SalesOrderDetailDto,
  SalesOrderLineEditRequestDto,
  SalesOrderRehomeRequestDto,
  SalesOrderPartyRequestDto,
  SalesOrderPriorityRequestDto,
  SalesOrderListQueryDto,
  SalesOrderMoveRequestDto,
  SalesOrderPageDto,
  SalesOrderPickLineInfoDto,
  SalesOrderPickRequestDto,
  SalesOrderPaperQueryDto,
  SalesOrderProductInfoDto,
  SalesOrderProductInfoQueryDto,
  SalesOrderRequestDto,
  SalesPickAssignRequestDto,
} from '../dto/sales-orders.dto';
import { overdueDto } from '../overdue';
import { loadingDto } from '../dto/sales-loading.dto';
import { SalesOrderExportService } from '../services/sales-order-export.service';
import { type OrderDetail, SalesOrderQueryService } from '../services/sales-order-query.service';
import { SalesCardAdvanceService } from '../services/sales-card-advance.service';
import { type OrderInput, SalesOrdersService } from '../services/sales-orders.service';
import { type PickPart, SalesPicksService } from '../services/sales-picks.service';
import { SalesEbarimtBuyerFlowService } from '../services/sales-ebarimt-buyer-flow.service';
import { SalesReprintService } from '../services/sales-reprint.service';

const READ = 'sales.orders.read';
const MANAGE = 'sales.orders.manage';
const PICK = 'sales.orders.pick';
const LEAD = 'sales.orders.pickLead';
const REPRINT = 'sales.orders.reprint';

const partDto = (part: PickPart) => ({
  ...part,
  startedAt: iso(part.startedAt),
  doneAt: iso(part.doneAt),
});

@ApiSchema({ name: 'SalesOrderMoveResult' })
class SalesOrderMoveResultDto {
  @ApiProperty({ type: SalesOrderDetailDto }) order: SalesOrderDetailDto;
  @ApiProperty({ enum: PRINT_KINDS, isArray: true, description: 'Documents the stage prints' })
  print: PrintKind[];
}

const iso = (value: Date | null): string | null => (value ? value.toISOString() : null);
const money = (value: Decimal | null): string | null => (value ? value.toFixed(0) : null);

const inputOf = (body: SalesOrderRequestDto): OrderInput => ({
  customerId: body.customerId,
  expectedUpdatedAt: body.expectedUpdatedAt ?? null,
  pipelineId: body.pipelineId ?? null,
  stageId: body.stageId ?? null,
  fulfilment: body.fulfilment,
  deliveryDate: body.deliveryDate,
  addressId: body.addressId ?? null,
  contactName: body.contactName ?? null,
  contactPhone: body.contactPhone ?? null,
  paymentMethod: body.paymentMethod,
  note: body.note ?? null,
  lines: body.lines.map((line) => ({
    expiryBarcode: line.expiryBarcode ?? null,
    productUnitId: line.productUnitId,
    qty: new Decimal(line.qty),
  })),
});

function toDetail(order: OrderDetail): SalesOrderDetailDto {
  return {
    id: order.id,
    number: order.number,
    channel: order.channel,
    status: order.status,
    customerId: order.customerId,
    customerCode: order.customerCode,
    customerName: order.customerName,
    customerOverdue: overdueDto(order.customerOverdue),
    fulfilment: order.fulfilment,
    deliveryDate: order.deliveryDate,
    urgent: order.urgent,
    promisedAt: iso(order.promisedAt),
    addressId: order.addressId,
    addressText: order.addressText,
    addressLat: order.addressLat?.toFixed(6) ?? null,
    addressLng: order.addressLng?.toFixed(6) ?? null,
    contactName: order.contactName,
    contactPhone: order.contactPhone,
    paymentMethod: order.paymentMethod,
    note: order.note,
    priceDate: order.priceDate,
    subtotal: money(order.subtotal),
    discountTotal: money(order.discountTotal),
    total: money(order.total),
    submittedAt: iso(order.submittedAt),
    confirmedAt: iso(order.confirmedAt),
    cancelledAt: iso(order.cancelledAt),
    cancelReason: order.cancelReason,
    boardId: order.boardId,
    boardName: order.boardName,
    pipelineId: order.pipelineId,
    pipelineName: order.pipelineName,
    stageId: order.stageId,
    stageName: order.stageName,
    stageEnteredAt: iso(order.stageEnteredAt),
    batchId: order.batchId,
    pickedAt: iso(order.pickedAt),
    deliveredAt: iso(order.deliveredAt),
    archivedAt: iso(order.archivedAt),
    createdByName: order.createdByName,
    canEdit: order.canEdit,
    createdAt: order.createdAt.toISOString(),
    updatedAt: order.updatedAt.toISOString(),
    picks: order.picks.map(partDto),
    loading: loadingDto(order.loading),
    excludedLines: order.excludedLines.map((line) => ({
      expiryBarcode: line.expiryBarcode,
      id: line.id,
      productId: line.productId,
      productSku: line.productSku,
      productName: line.productName,
      productUnitId: line.productUnitId,
      unitName: line.unitName,
      qty: line.qty.toString(),
      originalQty: line.originalQty?.toString() ?? null,
      qtyBase: line.qtyBase.toString(),
      baseUnitName: line.baseUnitName,
      warehouseId: line.warehouseId,
      total: money(line.total),
      excludedByName: line.excludedByName,
      excludedAt: line.excludedAt.toISOString(),
    })),
    lines: order.lines.map((line) => ({
      expiryBarcode: line.expiryBarcode,
      id: line.id,
      lineNo: line.lineNo,
      productId: line.productId,
      productSku: line.productSku,
      productName: line.productName,
      productUnitId: line.productUnitId,
      unitName: line.unitName,
      qty: line.qty.toString(),
      originalQty: line.originalQty?.toString() ?? null,
      factorSnapshot: line.factorSnapshot.toString(),
      qtyBase: line.qtyBase.toString(),
      baseUnitName: line.baseUnitName,
      warehouseId: line.warehouseId,
      qtyApproved: line.qtyApproved.toString(),
      qtyBackordered: line.qtyBackordered.toString(),
      qtyPicked: line.qtyPicked?.toString() ?? null,
      qtyPickedBefore: line.qtyPickedBefore?.toString() ?? null,
      pickBinId: line.pickBinId,
      pickBinCode: line.pickBinCode,
      qtyDelivered: line.qtyDelivered?.toString() ?? null,
      subtotal: money(line.subtotal),
      discountAmount: money(line.discountAmount),
      total: money(line.total),
      freeQtyBase: line.freeQtyBase?.toString() ?? null,
      parts: line.parts.map((part) => ({
        productUnitId: part.productUnitId,
        uomName: part.uomName,
        basis: part.basis,
        qty: part.qty.toString(),
        factorSnapshot: part.factorSnapshot.toString(),
        qtyBase: part.qtyBase.toString(),
        listPrice: part.listPrice.toFixed(line.expiryBarcode ? 2 : 0),
        unitPrice: part.unitPrice.toFixed(line.expiryBarcode ? 2 : 0),
        subtotal: part.subtotal.toFixed(0),
        discountAmount: part.discountAmount.toFixed(0),
        total: part.total.toFixed(0),
        applied: Array.isArray(part.applied)
          ? (part.applied as SalesOrderDetailDto['lines'][number]['parts'][number]['applied'])
          : [],
      })),
    })),
    moves: order.moves.map((move) => ({
      fromStageId: move.fromStageId,
      toStageId: move.toStageId,
      fromStageName: move.fromStageName,
      toStageName: move.toStageName,
      actorId: move.actorId,
      actorName: move.actorName,
      auto: move.auto,
      createdAt: move.createdAt.toISOString(),
    })),
    changes: order.changes.map((change) => ({
      version: change.version,
      status: change.status,
      fields: change.fields,
      lines: change.lines,
      totalBefore: change.totalBefore?.toFixed(2) ?? null,
      totalAfter: change.totalAfter?.toFixed(2) ?? null,
      actorName: change.actorName,
      createdAt: change.createdAt.toISOString(),
    })),
    events: order.events.map((event) => ({
      fromStatus: event.fromStatus,
      toStatus: event.toStatus,
      reason: event.reason,
      actorId: event.actorId,
      actorName: event.actorName,
      createdAt: event.createdAt.toISOString(),
    })),
  };
}

/**
 * Customer orders (ADR-0055, ADR-0057): `sales.orders.read` lists and opens those the caller sees;
 * `sales.orders.manage` enters drafts, submits (which confirms and reserves) and cancels.
 */
@ApiTags('sales')
@Controller('sales-orders')
export class SalesOrdersController {
  constructor(
    private readonly orders: SalesOrdersService,
    private readonly queries: SalesOrderQueryService,
    private readonly picks: SalesPicksService,
    private readonly advance: SalesCardAdvanceService,
    private readonly exports: SalesOrderExportService,
    private readonly ebarimtBuyers: SalesEbarimtBuyerFlowService,
    private readonly reprints: SalesReprintService,
  ) {}

  /**
   * ADR-0302: the organisation a register number names on the tax office's lookup, for the board's
   * stage that issues an organisation's VAT receipt (the move looks it up again).
   */
  @Get('ebarimt-buyer')
  @RequirePermission(READ)
  @ApiOkResponse({ type: SalesEbarimtBuyerDto })
  async ebarimtBuyer(@Query() query: SalesEbarimtBuyerQueryDto): Promise<SalesEbarimtBuyerDto> {
    return this.ebarimtBuyers.find(query.no);
  }

  @Get()
  @RequirePermission(READ)
  @ApiOkResponse({ type: SalesOrderPageDto })
  async list(
    @CurrentUser() ctx: AuthContext,
    @Query() query: SalesOrderListQueryDto,
  ): Promise<SalesOrderPageDto> {
    const page = await this.queries.list(ctx, {
      ...query,
      pipeline:
        query.pipeline === undefined
          ? undefined
          : query.pipeline === 'none'
            ? 'none'
            : Number.parseInt(query.pipeline, 10),
    });
    return {
      data: page.data.map((row) => ({
        ...row,
        total: money(row.total),
        customerOverdue: overdueDto(row.customerOverdue),
        archivedAt: iso(row.archivedAt),
        createdAt: row.createdAt.toISOString(),
      })),
      nextCursor: page.nextCursor,
      total: page.total,
    };
  }

  /**
   * The listed orders' lines as one Excel sheet (the list's filters; ordered, picked, deducted and
   * the amounts per line), at most 5,000 orders.
   */
  @Get('export.xlsx')
  @RequirePermission(READ)
  @ApiProduces(XLSX_CONTENT_TYPE)
  @ApiOkResponse({ schema: { type: 'string', format: 'binary' } })
  async exportExcel(
    @CurrentUser() ctx: AuthContext,
    @Query() query: SalesOrderListQueryDto,
  ): Promise<StreamableFile> {
    const buffer = await this.exports.workbook(ctx, {
      ...query,
      pipeline:
        query.pipeline === undefined
          ? undefined
          : query.pipeline === 'none'
            ? 'none'
            : Number.parseInt(query.pipeline, 10),
    });
    const day = businessDate();
    return xlsxFile(buffer, `sales-orders-${day}`, `${mn.sales.export.title} ${day}`);
  }

  /** Up to 100 orders the caller sees, whole, for one printed page (ADR-0057 #7). */
  @Get('batch')
  @RequirePermission(READ)
  @ApiOkResponse({ type: [SalesOrderDetailDto] })
  async batch(
    @CurrentUser() ctx: AuthContext,
    @Query() query: SalesOrderBatchQueryDto,
  ): Promise<SalesOrderDetailDto[]> {
    const ids = query.ids.split(',').map((id) => Number.parseInt(id, 10));
    const orders = await this.queries.batch(ctx, ids, { whole: query.kind === 'DELIVERY_NOTE' });
    return orders.map(toDetail);
  }

  /** What the order screen shows for products it adds: home warehouse, sellable, available. */
  @Get('product-info')
  @RequirePermission(READ)
  @ApiOkResponse({ type: [SalesOrderProductInfoDto] })
  async productInfo(
    @Query() query: SalesOrderProductInfoQueryDto,
  ): Promise<SalesOrderProductInfoDto[]> {
    const ids = query.productIds.split(',').map((id) => Number.parseInt(id, 10));
    return (await this.orders.productInfo(ids)).map((info) => ({
      ...info,
      available: info.available.toString(),
    }));
  }

  @Get(':id')
  @RequirePermission(READ)
  @ApiOkResponse({ type: SalesOrderDetailDto })
  async get(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Query() query: SalesOrderPaperQueryDto,
  ): Promise<SalesOrderDetailDto> {
    const whole = query.kind === 'DELIVERY_NOTE';
    return toDetail(await this.queries.get(ctx, id, { whole }));
  }

  @Post()
  @RequirePermission(MANAGE)
  @Idempotent()
  @ApiCreatedResponse({ type: SalesOrderDetailDto })
  async create(
    @CurrentUser() ctx: AuthContext,
    @Body() body: SalesOrderRequestDto,
  ): Promise<SalesOrderDetailDto> {
    return toDetail(await this.orders.create(ctx, inputOf(body)));
  }

  /**
   * Replaces the header and lines of a draft or a reserved order; the stage's EDIT right decides
   * on a board, `sales.orders.manage` off it.
   */
  @Put(':id')
  @RequirePermission(READ)
  @ApiOkResponse({ type: SalesOrderDetailDto })
  async update(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: SalesOrderRequestDto,
  ): Promise<SalesOrderDetailDto> {
    return toDetail(await this.orders.update(ctx, id, inputOf(body)));
  }

  /**
   * The accountant's «Мэдээлэл» (ADR-0180): the order's customer and payment method, in any stage
   * until the goods leave; a new customer passes the credit check.
   */
  @Patch(':id/party')
  @RequirePermission('sales.orders.party')
  @ApiOkResponse({ type: SalesOrderDetailDto })
  async changeParty(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: SalesOrderPartyRequestDto,
  ): Promise<SalesOrderDetailDto> {
    return toDetail(
      await this.orders.changeParty(ctx, id, {
        expectedUpdatedAt: body.expectedUpdatedAt,
        customerId: body.customerId,
        paymentMethod: body.paymentMethod,
        ...(body.fulfilment ? { fulfilment: body.fulfilment } : {}),
        ...(body.deliveryDate ? { deliveryDate: body.deliveryDate } : {}),
        addressId: body.addressId ?? null,
      }),
    );
  }

  /**
   * The order's place in the work (ADR-0409): urgent, and the promised time. For the lead, the
   * office and who may move any card, while the order is still prepared.
   */
  @Patch(':id/priority')
  @RequirePermission(READ)
  @ApiOkResponse({ type: SalesOrderDetailDto })
  async setPriority(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: SalesOrderPriorityRequestDto,
  ): Promise<SalesOrderDetailDto> {
    return toDetail(
      await this.orders.setPriority(ctx, id, {
        urgent: body.urgent,
        promisedAt: body.promisedAt === null ? null : new Date(body.promisedAt),
      }),
    );
  }

  /**
   * The board's «Засвар» (ADR-0175): quantities changed, lines taken off or put back, products
   * added, in place. A keeper changes the warehouses they write (`sales.orders.pick`), the office
   * every line; a confirmed part only a lead or the office.
   */
  @Patch(':id/lines')
  @RequirePermission(READ)
  @ApiOkResponse({ type: SalesOrderDetailDto })
  async editLines(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: SalesOrderLineEditRequestDto,
  ): Promise<SalesOrderDetailDto> {
    return toDetail(
      await this.orders.editLines(ctx, id, {
        expectedUpdatedAt: body.expectedUpdatedAt,
        lines: body.lines.map((line) => ({ lineId: line.lineId, qty: new Decimal(line.qty) })),
        exclude: body.exclude,
        restore: body.restore.map((entry) => ({
          excludedId: entry.excludedId,
          qty: entry.qty ? new Decimal(entry.qty) : null,
        })),
        add: body.add.map((line) => ({
          expiryBarcode: line.expiryBarcode ?? null,
          productUnitId: line.productUnitId,
          qty: new Decimal(line.qty),
        })),
      }),
    );
  }

  /**
   * «Шинэ байршлаас бэлдэх» (ADR-0357): the lines whose product's home warehouse changed after
   * the order was placed move there, quantities and prices as they stand; the office or a lead.
   */
  @Post(':id/rehome')
  @HttpCode(200)
  @RequirePermission(READ)
  @ApiOkResponse({ type: SalesOrderDetailDto })
  async rehome(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: SalesOrderRehomeRequestDto,
  ): Promise<SalesOrderDetailDto> {
    return toDetail(
      await this.orders.rehome(ctx, id, {
        expectedUpdatedAt: body.expectedUpdatedAt,
        lineIds: body.lineIds,
      }),
    );
  }

  /** The pick lists of these orders were printed: their cards move on by themselves (ADR-0399). */
  @Post('pick-lists-printed')
  @HttpCode(200)
  @RequirePermission(READ)
  @ApiOkResponse({ type: SalesPickListsPrintedDto })
  async pickListsPrinted(
    @CurrentUser() ctx: AuthContext,
    @Body() body: SalesPickListsPrintedRequestDto,
  ): Promise<SalesPickListsPrintedDto> {
    return { movedIds: await this.advance.printed(ctx, body.orderIds) };
  }

  /** Moves the card to a stage of its board and runs the stage's action (ADR-0056 #3). */
  @Post(':id/move')
  @HttpCode(200)
  @RequirePermission(READ)
  @Idempotent()
  @ApiOkResponse({ type: SalesOrderMoveResultDto })
  async move(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: SalesOrderMoveRequestDto,
  ): Promise<SalesOrderMoveResultDto> {
    const buyerNo = body.ebarimtBuyerNo?.trim();
    const ebarimtBuyer = buyerNo ? await this.ebarimtBuyers.find(buyerNo) : null;
    const result = await this.orders.move(ctx, id, {
      stageId: body.stageId,
      fromStageId: body.fromStageId ?? null,
      reason: body.reason ?? null,
      ebarimtBuyer,
    });
    return { order: toDetail(result.order), print: result.print };
  }

  /** What the pick form proposes per line (ADR-0056 #5). */
  @Get(':id/pick-info')
  @RequirePermission(PICK)
  @ApiOkResponse({ type: [SalesOrderPickLineInfoDto] })
  async pickInfo(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<SalesOrderPickLineInfoDto[]> {
    return (await this.orders.pickInfo(ctx, id)).map((line) => ({
      ...line,
      bins: line.bins.map((bin) => ({ ...bin, onHand: bin.onHand.toString() })),
    }));
  }

  /** The picked counts confirmed: stock to STAGING, reservations consumed, PACKED. */
  @Post(':id/pick')
  @HttpCode(200)
  @RequirePermission(PICK)
  @Idempotent()
  @ApiOkResponse({ type: SalesOrderDetailDto })
  async pick(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: SalesOrderPickRequestDto,
  ): Promise<SalesOrderDetailDto> {
    return toDetail(
      await this.orders.pick(
        ctx,
        id,
        body.lines.map((line) => ({
          lineId: line.lineId,
          qty: new Decimal(line.qty),
          binId: line.binId,
        })),
      ),
    );
  }

  /** A keeper takes their warehouse's part of the order (ADR-0126 #2). */
  @Post(':id/picks/:warehouseId/take')
  @HttpCode(200)
  @RequirePermission(PICK)
  @ApiOkResponse({ type: SalesOrderDetailDto })
  async takePart(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Param('warehouseId', ParseIntPipe) warehouseId: number,
  ): Promise<SalesOrderDetailDto> {
    await this.picks.claim(ctx, id, warehouseId);
    return toDetail(await this.queries.detail(ctx, id));
  }

  /** One warehouse's picked counts: its lines to STAGING; the last part packs the order. */
  @Post(':id/picks/:warehouseId/pick')
  @HttpCode(200)
  @RequirePermission(PICK)
  @Idempotent()
  @ApiOkResponse({ type: SalesOrderDetailDto })
  async pickPart(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Param('warehouseId', ParseIntPipe) warehouseId: number,
    @Body() body: SalesOrderPickRequestDto,
  ): Promise<SalesOrderDetailDto> {
    return toDetail(
      await this.orders.pickPart(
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

  /** A lead hands a part to another picker. */
  @Post(':id/picks/:warehouseId/assign')
  @HttpCode(200)
  @RequirePermission(LEAD)
  @ApiOkResponse({ type: SalesOrderDetailDto })
  async assignPart(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Param('warehouseId', ParseIntPipe) warehouseId: number,
    @Body() body: SalesPickAssignRequestDto,
  ): Promise<SalesOrderDetailDto> {
    await this.picks.assign(ctx, id, warehouseId, body.userId);
    return toDetail(await this.queries.detail(ctx, id));
  }

  /** A lead opens a picked part again: its goods back on their shelves, reserved again. */
  @Post(':id/picks/:warehouseId/reopen')
  @HttpCode(200)
  @RequirePermission(LEAD)
  @ApiOkResponse({ type: SalesOrderDetailDto })
  async reopenPart(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Param('warehouseId', ParseIntPipe) warehouseId: number,
  ): Promise<SalesOrderDetailDto> {
    await this.picks.reopen(ctx, id, warehouseId);
    return toDetail(await this.queries.detail(ctx, id));
  }

  /** DRAFT → CONFIRMED: prices frozen, stock reserved (the rest backordered). */
  @Post(':id/submit')
  @HttpCode(200)
  @RequirePermission(MANAGE)
  @Idempotent()
  @ApiOkResponse({ type: SalesOrderDetailDto })
  async submit(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<SalesOrderDetailDto> {
    return toDetail(await this.orders.submit(ctx, id));
  }

  /** Takes a finished order off the board; it stays in the list (ADR-0057 #5). */
  @Post(':id/archive')
  @HttpCode(200)
  @RequirePermission(READ)
  @ApiOkResponse({ type: SalesOrderDetailDto })
  async archive(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<SalesOrderDetailDto> {
    return toDetail(await this.orders.archive(ctx, id));
  }

  /**
   * ADR-0313: any order's sales document again, at the quantities prepared for it now and its
   * frozen prices; lines nothing was prepared for are left out. Reads only (and an audit row): no
   * sale, no stock, no VAT receipt. 409 `REPRINT_NOTHING_PREPARED` when nothing is prepared.
   */
  @Post(':id/reprint')
  @HttpCode(200)
  @RequirePermission(REPRINT)
  @ApiOkResponse({ type: SalesOrderDetailDto })
  async reprint(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<SalesOrderDetailDto> {
    return toDetail(await this.reprints.reprint(ctx, id));
  }

  @Post(':id/unarchive')
  @HttpCode(200)
  @RequirePermission(READ)
  @ApiOkResponse({ type: SalesOrderDetailDto })
  async unarchive(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<SalesOrderDetailDto> {
    return toDetail(await this.orders.unarchive(ctx, id));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission(MANAGE)
  @Idempotent()
  @ApiOkResponse({ type: SalesOrderDetailDto })
  async cancel(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: SalesOrderCancelDto,
  ): Promise<SalesOrderDetailDto> {
    return toDetail(await this.orders.cancel(ctx, id, body.reason));
  }
}
