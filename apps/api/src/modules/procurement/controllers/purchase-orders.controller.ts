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
  StreamableFile,
} from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiProduces, ApiTags } from '@nestjs/swagger';
import { pipeline } from 'node:stream/promises';
import { XLSX_CONTENT_TYPE } from '@tugeel/shared/files';
import mn from '@tugeel/shared/i18n/mn.json';
import { Decimal } from '@tugeel/shared/money';
import type { Response } from 'express';
import { type ExcelColumn, tableWorkbook } from '../../../common/excel/table-workbook';
import { xlsxFile } from '../../../common/excel/xlsx-file';
import {
  Authenticated,
  type AuthContext,
  CurrentUser,
  Idempotent,
  RequirePermission,
} from '../../identity';
import {
  AddLoadDto,
  AddSuppliersDto,
  ArrivalSaveResultDto,
  AssignLoadDto,
  CreateTruckDto,
  CreatePurchaseOrderDto,
  GridFacetsDto,
  GridFacetsQueryDto,
  GridPageDto,
  GridQueryDto,
  GridRowDto,
  GridSaveResultDto,
  HandoverDto,
  HandoverResultDto,
  HistoryPageDto,
  HistoryQueryDto,
  InvoiceCheckDto,
  LiveStockQueryDto,
  LiveStockRowDto,
  LoadLinesPageDto,
  LoadLinesQueryDto,
  MoveSupplierDto,
  OrdererCandidateDto,
  OrdererCandidatesQueryDto,
  PrintDto,
  PrintQueryDto,
  ProcurementBuyerDto,
  PurchaseOrderDetailDto,
  PurchaseOrderListQueryDto,
  PurchaseOrderPageDto,
  PurchaseOrderVersionDto,
  RunInvoiceCheckDto,
  SaveArrivalsDto,
  SaveGridDto,
  PlaceSupplierDto,
  SetDeliveryDto,
  SetLoadLinesDto,
  SetOrdererDto,
  StockUrgencyDto,
  SupplierCandidatePageDto,
  SupplierOrdererDto,
  SupplierTruckPlanDto,
  SupplierTruckPlanQueryDto,
  TruckDayPlanDto,
  TruckDto,
  UpdatePurchaseOrderDto,
  UpdateTruckDto,
} from '../dto/purchase-orders.dto';
import {
  InvoiceCheckFlowService,
  type InvoiceCheckView,
} from '../services/invoice-check-flow.service';
import { OrderHistoryService } from '../services/order-history.service';
import { OrderLoadsService, type Truck, type TruckDayPlan } from '../services/order-loads.service';
import { type GridRow, PurchaseOrderGridService } from '../services/purchase-order-grid.service';
import {
  type PurchaseOrderDetail,
  PurchaseOrdersService,
} from '../services/purchase-orders.service';
import { SupplierOrderersService } from '../services/supplier-orderers.service';
import type { StockUrgency } from '../services/reorder-control.service';
import { COSTS, EDIT, MANAGE, PRICES, READ } from '../services/support';

const decimal = (value: string | null) => (value === null ? null : new Decimal(value));
const fixed = (value: Decimal | null) => (value === null ? null : value.toFixed());
const money = (value: Decimal | null) => (value === null ? null : value.toFixed(2));

const X = mn.procurement.excel;

function toDetailDto(order: PurchaseOrderDetail): PurchaseOrderDetailDto {
  return {
    id: order.id,
    number: order.number,
    orderDate: order.orderDate,
    note: order.note,
    status: order.status,
    createdBy: order.createdBy,
    createdAt: order.createdAt.toISOString(),
    updatedAt: order.updatedAt.toISOString(),
    archivedAt: order.archivedAt?.toISOString() ?? null,
    archivedBy: order.archivedBy,
    canArchive: order.canArchive,
    suppliers: order.suppliers.map((supplier) => ({
      ...supplier,
      statusChangedAt: supplier.statusChangedAt.toISOString(),
      expectedDeliveryAt: supplier.expectedDeliveryAt?.toISOString() ?? null,
      boxes: supplier.boxes.toFixed(),
      qtyBase: supplier.qtyBase.toFixed(),
      weightKg: supplier.weightKg.toFixed(),
      shippedBase: supplier.shippedBase.toFixed(),
      arrivedBase: fixed(supplier.arrivedBase),
      estimatedCost: money(supplier.estimatedCost),
      finalAmount: money(supplier.finalAmount),
      noteTotalQty: fixed(supplier.noteTotalQty),
      noteTotalAmount: money(supplier.noteTotalAmount),
      loadedBoxes: supplier.loadedBoxes.toFixed(),
    })),
    loads: order.loads.map((load) => ({
      id: load.id,
      truckId: load.truckId,
      truckName: load.truckName,
      trip: load.trip,
      plate: load.plate,
      capacityKg: fixed(load.capacityKg),
      truckActive: load.truckActive,
      kg: load.kg.toFixed(),
      unweighted: load.unweighted,
      note: load.note,
      items: load.items.map((item) => ({ ...item, qty: item.qty.toFixed() })),
      days: load.days.map(dayPlanDto),
    })),
  };
}

const urgencyDto = (urgency: StockUrgency | null): StockUrgencyDto | null =>
  urgency === null
    ? null
    : {
        status: urgency.status,
        available: urgency.available.toFixed(),
        daily: urgency.daily.toFixed(),
        daysLeft: fixed(urgency.daysLeft),
      };

const dayPlanDto = (plan: TruckDayPlan): TruckDayPlanDto => ({
  date: plan.date,
  capacityKg: fixed(plan.capacityKg),
  plannedKg: plan.plannedKg.toFixed(),
  leftKg: fixed(plan.leftKg),
  over: plan.over,
  unweighted: plan.unweighted,
});

const toTruckDto = (truck: Truck): TruckDto => ({ ...truck, capacityKg: fixed(truck.capacityKg) });

const toInvoiceCheckDto = (check: InvoiceCheckView): InvoiceCheckDto => ({
  ...check,
  invoiceTotal: money(check.invoiceTotal),
  orderedTotal: money(check.orderedTotal),
  createdAt: check.createdAt.toISOString(),
  finishedAt: check.finishedAt?.toISOString() ?? null,
});

function toRowDto(row: GridRow, withPrices: boolean, withCosts: boolean): GridRowDto {
  return {
    productId: row.productId,
    sku: row.sku,
    name: row.name,
    weightKg: fixed(row.weightKg),
    units: row.units.map((unit) => ({ ...unit, factor: unit.factor.toFixed() })),
    homeWarehouseId: row.homeWarehouseId,
    homeWarehouseName: row.homeWarehouseName,
    onHand: row.onHand.toFixed(),
    minQty: fixed(row.minQty),
    lastMonthOut: row.lastMonthOut.toFixed(),
    sales: {
      avg12: row.sales.avg12.toFixed(),
      avg3: row.sales.avg3.toFixed(),
      lastMonth: row.sales.lastMonth.toFixed(),
      sameMonthLastYear: row.sales.sameMonthLastYear.toFixed(),
    },
    months: row.months.map((month) => ({ month: month.month, qty: month.qty.toFixed() })),
    stock: { available: row.stock.available.toFixed(), hall: row.stock.hall.toFixed() },
    suggestion: row.suggestion
      ? {
          qty: row.suggestion.qty.toFixed(),
          unitId: row.suggestion.unitId,
          unitName: row.suggestion.unitName,
          factor: fixed(row.suggestion.factor),
          base: row.suggestion.base.toFixed(),
          targetDays: row.suggestion.targetDays,
          available: row.suggestion.available.toFixed(),
          onTheWay: row.suggestion.onTheWay.toFixed(),
          daily: row.suggestion.daily.toFixed(),
          daysLeft: fixed(row.suggestion.daysLeft),
          status: row.suggestion.status,
        }
      : null,
    ...(withPrices
      ? {
          lastBasePrice: money(row.lastBasePrice),
          lastPriceDate: row.lastPriceDate,
          lastPriceSource: row.lastPriceSource,
        }
      : {}),
    line: row.line
      ? {
          productUnitId: row.line.productUnitId,
          qty: row.line.qty.toFixed(),
          qtyBase: row.line.qtyBase.toFixed(),
          shippedQty: fixed(row.line.shippedQty),
        }
      : null,
    editable: row.editable,
    skipReason: row.skipReason,
    canShip: row.canShip,
    receipt: row.receipt
      ? {
          lineId: row.receipt.lineId,
          warehouseId: row.receipt.warehouseId,
          unitName: row.receipt.unitName,
          factor: row.receipt.factor.toFixed(),
          expectedBase: fixed(row.receipt.expectedBase),
          arrivedBase: fixed(row.receipt.arrivedBase),
          checkedAt: row.receipt.checkedAt?.toISOString() ?? null,
          note: row.receipt.note,
          confirmed: row.receipt.confirmed,
          canCount: row.receipt.canCount,
          ...(withCosts
            ? {
                docUnitPrice: money(row.receipt.docUnitPrice),
                docAmount: money(row.receipt.docAmount),
                previousUnitPrice: money(row.receipt.previousUnitPrice),
                previousDate: row.receipt.previousDate,
                previousSource: row.receipt.previousSource,
              }
            : {}),
        }
      : null,
    extra: row.extra,
  };
}

/**
 * Purchase orders by supplier (ADR-0115, ADR-0118): readers see them; editors type quantities
 * where the supplier's status and their role allow (the service checks each cell); managers create
 * orders, add suppliers, move every supplier and archive finished orders; the last prices and
 * estimated costs are for price readers; the counts and prices on the order page go through
 * inventory's receipt services.
 */
@ApiTags('procurement')
@Controller('purchase-orders')
export class PurchaseOrdersController {
  constructor(
    private readonly orders: PurchaseOrdersService,
    private readonly grid: PurchaseOrderGridService,
    private readonly orderHistory: OrderHistoryService,
    private readonly loads: OrderLoadsService,
    private readonly invoiceChecks: InvoiceCheckFlowService,
  ) {}

  /** The AI's checks of a supplier's invoice photos (ADR-0122), newest first. */
  @Get(':id/suppliers/:supplierId/invoice-checks')
  @Authenticated()
  @ApiOkResponse({ type: [InvoiceCheckDto] })
  async invoiceChecksOf(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Param('supplierId', ParseIntPipe) supplierId: number,
  ): Promise<InvoiceCheckDto[]> {
    return (await this.invoiceChecks.list(ctx, id, supplierId)).map(toInvoiceCheckDto);
  }

  /**
   * Runs the AI check of an uploaded invoice photo against the supplier's ordered lines
   * (ADR-0122): managers, the supplier's orderer and cost holders; 503 while no model is set.
   */
  @Post(':id/suppliers/:supplierId/invoice-checks')
  @HttpCode(200)
  @Authenticated()
  @ApiOkResponse({ type: InvoiceCheckDto })
  async runInvoiceCheck(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Param('supplierId', ParseIntPipe) supplierId: number,
    @Body() body: RunInvoiceCheckDto,
  ): Promise<InvoiceCheckDto> {
    return toInvoiceCheckDto(await this.invoiceChecks.run(ctx, id, supplierId, body.fileId));
  }

  /** The photo of an invoice check, streamed to order readers. */
  @Get('invoice-checks/:checkId/image')
  @Authenticated()
  @ApiProduces('image/jpeg', 'image/png', 'image/webp')
  @ApiOkResponse({ description: 'The photo' })
  async invoiceCheckImage(
    @CurrentUser() ctx: AuthContext,
    @Param('checkId', ParseIntPipe) checkId: number,
    @Res() response: Response,
  ): Promise<void> {
    const { file, body } = await this.invoiceChecks.image(ctx, checkId);
    response.status(200);
    response.setHeader('Content-Type', file.contentType);
    response.setHeader('Content-Length', String(file.sizeBytes));
    response.setHeader('Cache-Control', 'private, no-store');
    await pipeline(body, response);
  }

  /** Names a truck on the order (ADR-0121): one load per truck per order. */
  @Post(':id/loads')
  @HttpCode(200)
  @RequirePermission(MANAGE)
  @Idempotent()
  @ApiOkResponse({ type: PurchaseOrderDetailDto })
  async addLoad(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: AddLoadDto,
  ): Promise<PurchaseOrderDetailDto> {
    await this.loads.addLoad(ctx, id, body.truckId, body.note ?? null);
    return toDetailDto(await this.orders.get(ctx, id));
  }

  @Delete(':id/loads/:loadId')
  @RequirePermission(MANAGE)
  @ApiOkResponse({ type: PurchaseOrderDetailDto })
  async removeLoad(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Param('loadId', ParseIntPipe) loadId: number,
  ): Promise<PurchaseOrderDetailDto> {
    await this.loads.removeLoad(ctx, id, loadId);
    return toDetailDto(await this.orders.get(ctx, id));
  }

  /** Sets what a load carries of the given lines (ADR-0122); a quantity of 0 takes a line off. */
  @Put(':id/loads/:loadId/lines')
  @RequirePermission(MANAGE)
  @ApiOkResponse({ type: PurchaseOrderDetailDto })
  async setLoadLines(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Param('loadId', ParseIntPipe) loadId: number,
    @Body() body: SetLoadLinesDto,
  ): Promise<PurchaseOrderDetailDto> {
    await this.loads.setLines(
      ctx,
      id,
      loadId,
      body.lines.map((line) => ({
        supplierId: line.supplierId,
        productId: line.productId,
        qty: new Decimal(line.qty),
      })),
    );
    return toDetailDto(await this.orders.get(ctx, id));
  }

  /** The order's lines with what rides on which truck (ADR-0122), for the loading screen. */
  @Get(':id/load-lines')
  @RequirePermission(READ)
  @ApiOkResponse({ type: LoadLinesPageDto })
  async loadLines(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Query() query: LoadLinesQueryDto,
  ): Promise<LoadLinesPageDto> {
    await this.orders.get(ctx, id);
    const page = await this.loads.lines(id, {
      q: query.q,
      supplierId: query.supplierId,
      unassigned: query.unassigned === 'true',
      sort: query.sort,
      cursor: query.cursor,
      limit: query.limit,
    });
    return {
      ...page,
      data: page.data.map((line) => ({
        ...line,
        qty: line.qty.toFixed(),
        factor: line.factor.toFixed(),
        unitWeightKg: fixed(line.unitWeightKg),
        loads: line.loads.map((load) => ({ loadId: load.loadId, qty: load.qty.toFixed() })),
        remaining: line.remaining.toFixed(),
        urgency: urgencyDto(line.urgency),
      })),
    };
  }

  /** Puts a whole supplier (everything still off a truck) on a load, or takes all of it off (null). */
  @Put(':id/suppliers/:supplierId/load')
  @RequirePermission(MANAGE)
  @ApiOkResponse({ type: PurchaseOrderDetailDto })
  async assignLoad(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Param('supplierId', ParseIntPipe) supplierId: number,
    @Body() body: AssignLoadDto,
  ): Promise<PurchaseOrderDetailDto> {
    await this.loads.assign(ctx, id, supplierId, body.loadId);
    return toDetailDto(await this.orders.get(ctx, id));
  }

  @Get()
  @RequirePermission(READ)
  @ApiOkResponse({ type: PurchaseOrderPageDto })
  async list(
    @CurrentUser() ctx: AuthContext,
    @Query() query: PurchaseOrderListQueryDto,
  ): Promise<PurchaseOrderPageDto> {
    const page = await this.orders.list(ctx, query);
    return {
      data: page.data.map((order) => ({
        ...order,
        boxes: order.boxes.toString(),
        weightKg: order.weightKg.toFixed(2),
        nextDeliveryAt: order.nextDeliveryAt?.toISOString() ?? null,
        archivedAt: order.archivedAt?.toISOString() ?? null,
        createdAt: order.createdAt.toISOString(),
      })),
      nextCursor: page.nextCursor,
    };
  }

  @Post()
  @RequirePermission(MANAGE)
  @Idempotent()
  @ApiCreatedResponse({ type: PurchaseOrderDetailDto })
  async create(
    @CurrentUser() ctx: AuthContext,
    @Body() body: CreatePurchaseOrderDto,
  ): Promise<PurchaseOrderDetailDto> {
    return toDetailDto(
      await this.orders.create(ctx, {
        supplierIds: body.supplierIds,
        ...(body.orderDate === undefined ? {} : { orderDate: body.orderDate }),
        ...(body.note === undefined ? {} : { note: body.note }),
      }),
    );
  }

  /** «Нөөц» read live for the rows a page shows (ADR-0308); declared before `:id`. */
  @Get('live-stock')
  @RequirePermission(READ)
  @ApiOkResponse({ type: [LiveStockRowDto] })
  async liveStock(@Query() query: LiveStockQueryDto): Promise<LiveStockRowDto[]> {
    const ids = [...new Set(query.productIds.split(',').map((id) => Number.parseInt(id, 10)))];
    const stock = await this.grid.liveStock(ids);
    return [...stock].map(([productId, row]) => ({
      productId,
      available: row.available.toFixed(),
      hall: row.hall.toFixed(),
    }));
  }

  @Get(':id')
  @RequirePermission(READ)
  @ApiOkResponse({ type: PurchaseOrderDetailDto })
  async get(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<PurchaseOrderDetailDto> {
    return toDetailDto(await this.orders.get(ctx, id));
  }

  /** The stamps the page polls to show «Өөр хэрэглэгч энэ захиалгыг шинэчиллээ» (ADR-0118 #3). */
  @Get(':id/version')
  @RequirePermission(READ)
  @ApiOkResponse({ type: PurchaseOrderVersionDto })
  async version(@Param('id', ParseIntPipe) id: number): Promise<PurchaseOrderVersionDto> {
    const version = await this.orders.version(id);
    return {
      updatedAt: version.updatedAt.toISOString(),
      receiptsUpdatedAt: version.receiptsUpdatedAt?.toISOString() ?? null,
    };
  }

  @Patch(':id')
  @RequirePermission(MANAGE)
  @ApiOkResponse({ type: PurchaseOrderDetailDto })
  async update(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: UpdatePurchaseOrderDto,
  ): Promise<PurchaseOrderDetailDto> {
    return toDetailDto(
      await this.orders.update(ctx, id, body.note === undefined ? {} : { note: body.note }),
    );
  }

  @Post(':id/suppliers')
  @HttpCode(200)
  @RequirePermission(MANAGE)
  @ApiOkResponse({ type: PurchaseOrderDetailDto })
  async addSuppliers(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: AddSuppliersDto,
  ): Promise<PurchaseOrderDetailDto> {
    return toDetailDto(await this.orders.addSuppliers(ctx, id, body.supplierIds));
  }

  @Delete(':id/suppliers/:supplierId')
  @RequirePermission(MANAGE)
  @ApiOkResponse({ type: PurchaseOrderDetailDto })
  async removeSupplier(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Param('supplierId', ParseIntPipe) supplierId: number,
  ): Promise<PurchaseOrderDetailDto> {
    return toDetailDto(await this.orders.removeSupplier(ctx, id, supplierId));
  }

  /** Takes an order out of the list, any status (ADR-0118 #7); a repeated click changes nothing. */
  @Post(':id/archive')
  @HttpCode(200)
  @RequirePermission(MANAGE)
  @Idempotent()
  @ApiOkResponse({ type: PurchaseOrderDetailDto })
  async archive(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<PurchaseOrderDetailDto> {
    return toDetailDto(await this.orders.archive(ctx, id));
  }

  @Post(':id/unarchive')
  @HttpCode(200)
  @RequirePermission(MANAGE)
  @Idempotent()
  @ApiOkResponse({ type: PurchaseOrderDetailDto })
  async unarchive(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<PurchaseOrderDetailDto> {
    return toDetailDto(await this.orders.unarchive(ctx, id));
  }

  /** One status forward or back; «Ирсэн» makes the draft receipt. Idempotent: never twice. */
  @Post(':id/suppliers/:supplierId/status')
  @HttpCode(200)
  @RequirePermission(READ)
  @Idempotent()
  @ApiOkResponse({ type: PurchaseOrderDetailDto })
  async move(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Param('supplierId', ParseIntPipe) supplierId: number,
    @Body() body: MoveSupplierDto,
  ): Promise<PurchaseOrderDetailDto> {
    return toDetailDto(await this.orders.move(ctx, id, supplierId, body.to));
  }

  /** «Хүргэх огноо, цаг» (ADR-0259): who types the quantities sets it, until «Ирсэн». */
  @Put(':id/suppliers/:supplierId/delivery')
  @RequirePermission(READ)
  @ApiOkResponse({ type: PurchaseOrderDetailDto })
  async setDelivery(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Param('supplierId', ParseIntPipe) supplierId: number,
    @Body() body: SetDeliveryDto,
  ): Promise<PurchaseOrderDetailDto> {
    return toDetailDto(
      await this.orders.setDelivery(
        ctx,
        id,
        supplierId,
        body.expectedAt === null ? null : new Date(body.expectedAt),
      ),
    );
  }

  /** The truck picker's figures beside the delivery time (ADR-0259): kg, no money. */
  @Get(':id/suppliers/:supplierId/truck-plan')
  @RequirePermission(READ)
  @ApiOkResponse({ type: SupplierTruckPlanDto })
  async truckPlan(
    @Param('id', ParseIntPipe) id: number,
    @Param('supplierId', ParseIntPipe) supplierId: number,
    @Query() query: SupplierTruckPlanQueryDto,
  ): Promise<SupplierTruckPlanDto> {
    const plan = await this.loads.truckPlan(
      id,
      supplierId,
      query.truckId,
      query.date ?? null,
      query.loadId ?? null,
    );
    return {
      ...dayPlanDto(plan),
      truckId: plan.truckId,
      truckName: plan.truckName,
      supplierKg: plan.supplierKg.toFixed(),
    };
  }

  /**
   * «Машин» chosen with the delivery (ADR-0259): the supplier onto that truck's load (made when
   * missing), moved from the one truck it rode on, its unassigned quantities with it.
   */
  @Put(':id/suppliers/:supplierId/truck')
  @RequirePermission(MANAGE)
  @ApiOkResponse({ type: PurchaseOrderDetailDto })
  async placeSupplier(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Param('supplierId', ParseIntPipe) supplierId: number,
    @Body() body: PlaceSupplierDto,
  ): Promise<PurchaseOrderDetailDto> {
    await this.loads.placeSupplier(ctx, id, supplierId, body.truckId, body.loadId ?? null);
    return toDetailDto(await this.orders.get(ctx, id));
  }

  @Get(':id/suppliers/:supplierId/rows')
  @RequirePermission(READ)
  @ApiOkResponse({ type: GridPageDto })
  async rows(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Param('supplierId', ParseIntPipe) supplierId: number,
    @Query() query: GridQueryDto,
  ): Promise<GridPageDto> {
    const page = await this.grid.rows(ctx, id, supplierId, query);
    const withPrices = ctx.permissions.has(PRICES);
    const withCosts = ctx.permissions.has(COSTS);
    return {
      ...page,
      data: page.data.map((row) => toRowDto(row, withPrices, withCosts)),
      extra: page.extra.map((row) => toRowDto(row, withPrices, withCosts)),
      receipt: page.receipt
        ? {
            ...page.receipt,
            noteTotalQty: fixed(page.receipt.noteTotalQty),
            noteTotalAmount: money(page.receipt.noteTotalAmount),
          }
        : null,
    };
  }

  /** How many rows the filters keep per supplier: the filter bar's counts and its supplier list. */
  @Get(':id/facets')
  @RequirePermission(READ)
  @ApiOkResponse({ type: GridFacetsDto })
  facets(
    @Param('id', ParseIntPipe) id: number,
    @Query() query: GridFacetsQueryDto,
  ): Promise<GridFacetsDto> {
    return this.grid.facets(id, query);
  }

  /**
   * Writes only the changed cells, each against the value the page opened with (ADR-0115): the
   * ordered quantities, and the shipped ones in «Ачигдаж байна» (ADR-0118 #1).
   */
  @Put(':id/suppliers/:supplierId/lines')
  @RequirePermission(EDIT)
  @ApiOkResponse({ type: GridSaveResultDto })
  async saveLines(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Param('supplierId', ParseIntPipe) supplierId: number,
    @Body() body: SaveGridDto,
  ): Promise<GridSaveResultDto> {
    const result = await this.grid.saveLines(
      ctx,
      id,
      supplierId,
      body.changes.map((change) => {
        const field = change.field ?? 'ORDERED';
        const previousQty = change.previousQty ?? null;
        return {
          productId: change.productId,
          field,
          productUnitId: change.productUnitId ?? null,
          qty: decimal(change.qty ?? null),
          previous:
            previousQty === null ||
            (field === 'ORDERED' &&
              (change.previousUnitId === null || change.previousUnitId === undefined))
              ? null
              : { productUnitId: change.previousUnitId ?? null, qty: new Decimal(previousQty) },
        };
      }),
    );
    return {
      applied: result.applied,
      conflicts: result.conflicts.map((conflict) => ({ ...conflict, qty: fixed(conflict.qty) })),
      refused: result.refused,
    };
  }

  /**
   * The keepers' counts typed on the order page in «Ирсэн» (ADR-0118 #5): boxes × pieces as a base
   * quantity and a note on a difference, each line against the count the page opened with. The
   * service checks the caller's warehouse per line (a manager counts every line).
   */
  @Put(':id/suppliers/:supplierId/arrivals')
  @RequirePermission(READ)
  @ApiOkResponse({ type: ArrivalSaveResultDto })
  async saveArrivals(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Param('supplierId', ParseIntPipe) supplierId: number,
    @Body() body: SaveArrivalsDto,
  ): Promise<ArrivalSaveResultDto> {
    const result = await this.grid.saveArrivals(
      ctx,
      id,
      supplierId,
      body.changes.map((change) => ({
        lineId: change.lineId,
        ...(change.arrivedQtyBase === undefined
          ? {}
          : { arrivedQtyBase: new Decimal(change.arrivedQtyBase) }),
        ...(change.note === undefined ? {} : { note: change.note }),
        previousArrivedQtyBase: decimal(change.previousArrivedQtyBase ?? null),
      })),
    );
    return {
      applied: result.applied,
      conflicts: result.conflicts.map((conflict) => ({
        ...conflict,
        arrivedQtyBase: fixed(conflict.arrivedQtyBase),
      })),
      refused: result.refused,
    };
  }

  /** The order's history (ADR-0118 #6): who changed what, newest first. */
  @Get(':id/history')
  @RequirePermission(READ)
  @ApiOkResponse({ type: HistoryPageDto })
  async history(
    @Param('id', ParseIntPipe) id: number,
    @Query() query: HistoryQueryDto,
  ): Promise<HistoryPageDto> {
    const page = await this.orderHistory.list(id, query);
    return {
      data: page.data.map((row) => ({ ...row, at: row.at.toISOString() })),
      nextCursor: page.nextCursor,
    };
  }

  @Get(':id/history.xlsx')
  @RequirePermission(READ)
  @ApiProduces(XLSX_CONTENT_TYPE)
  @ApiOkResponse({ schema: { type: 'string', format: 'binary' } })
  async historyExcel(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Query() query: HistoryQueryDto,
  ): Promise<StreamableFile> {
    const order = await this.orders.get(ctx, id);
    const buffer = await this.orderHistory.workbook(id, query);
    return xlsxFile(
      buffer,
      `${order.number}-history`,
      `${order.number} ${mn.procurement.history.title}`,
    );
  }

  /** The order as one sheet (ADR-0118 #7): every supplier's lines with what was ordered, shipped and arrived. */
  @Get(':id/export.xlsx')
  @RequirePermission(READ)
  @ApiProduces(XLSX_CONTENT_TYPE)
  @ApiOkResponse({ schema: { type: 'string', format: 'binary' } })
  async exportExcel(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<StreamableFile> {
    const order = await this.orders.get(ctx, id);
    const lines = await this.grid.exportLines(ctx, id);
    const withPrices = ctx.permissions.has(PRICES);
    const columns: ExcelColumn[] = [
      { name: X.supplier, kind: 'text' },
      { name: X.sku, kind: 'text' },
      { name: X.name, kind: 'text' },
      { name: X.warehouse, kind: 'text' },
      { name: X.ordered, kind: 'number' },
      { name: X.unit, kind: 'text' },
      { name: X.orderedBase, kind: 'number' },
      { name: X.shipped, kind: 'number' },
      { name: X.arrived, kind: 'number' },
      { name: X.difference, kind: 'number' },
      ...(withPrices
        ? [
            { name: X.unitPrice, kind: 'number' as const },
            { name: X.amount, kind: 'number' as const },
          ]
        : []),
    ];
    const buffer = await tableWorkbook(order.number, { yes: '', no: '' }, (sheet) => {
      sheet.addRows(
        columns,
        lines.map((line) => [
          line.supplierName,
          line.sku,
          line.name,
          line.warehouseName,
          fixed(line.orderedQty),
          line.unitName,
          fixed(line.orderedBase),
          fixed(line.shippedQty),
          fixed(line.arrivedBase),
          fixed(line.difference),
          ...(withPrices ? [money(line.unitPrice), money(line.amount)] : []),
        ]),
      );
      return Promise.resolve();
    });
    return xlsxFile(buffer, order.number, `${order.number} ${mn.procurement.orders.title}`);
  }

  /** The order sheets for the browser print (no PDF, ADR-0058). */
  @Get(':id/print')
  @RequirePermission(READ)
  @ApiOkResponse({ type: PrintDto })
  async print(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Query() query: PrintQueryDto,
  ): Promise<PrintDto> {
    const order = await this.orders.get(ctx, id);
    const sheets = await this.grid.sheets(id, query.supplierId);
    return {
      number: order.number,
      orderDate: order.orderDate,
      note: order.note,
      sheets: sheets.map((sheet) => {
        const supplier = order.suppliers.find((row) => row.supplierId === sheet.supplierId);
        return {
          supplierId: sheet.supplierId,
          supplierName: supplier?.supplierName ?? '',
          status: supplier?.status ?? 'PREPARING',
          ordererName: supplier?.ordererName ?? null,
          lines: sheet.lines.map((line) => ({
            ...line,
            qty: line.qty.toFixed(),
            qtyBase: line.qtyBase.toFixed(),
            weightKg: line.weightKg?.toFixed(3) ?? null,
          })),
        };
      }),
    };
  }
}

/** The company's trucks (ADR-0121): read by order readers, kept by managers. */
@ApiTags('procurement')
@Controller('procurement/trucks')
export class TrucksController {
  constructor(private readonly loads: OrderLoadsService) {}

  @Get()
  @RequirePermission(READ)
  @ApiOkResponse({ type: [TruckDto] })
  async list(@Query('all') all?: string): Promise<TruckDto[]> {
    return (await this.loads.trucks(all === 'true')).map(toTruckDto);
  }

  @Post()
  @RequirePermission(MANAGE)
  @ApiCreatedResponse({ type: TruckDto })
  async create(@CurrentUser() ctx: AuthContext, @Body() body: CreateTruckDto): Promise<TruckDto> {
    return toTruckDto(
      await this.loads.createTruck(ctx, {
        name: body.name,
        plate: body.plate ?? null,
        capacityKg: body.capacityKg ? new Decimal(body.capacityKg) : null,
      }),
    );
  }

  @Patch(':id')
  @RequirePermission(MANAGE)
  @ApiOkResponse({ type: TruckDto })
  async update(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: UpdateTruckDto,
  ): Promise<TruckDto> {
    return toTruckDto(
      await this.loads.updateTruck(ctx, id, {
        ...(body.name === undefined ? {} : { name: body.name }),
        ...(body.plate === undefined ? {} : { plate: body.plate }),
        ...(body.capacityKg === undefined
          ? {}
          : { capacityKg: body.capacityKg === null ? null : new Decimal(body.capacityKg) }),
        ...(body.isActive === undefined ? {} : { isActive: body.isActive }),
      }),
    );
  }
}

/** Each supplier's orderer (ADR-0115): read by order readers, set by managers. */
@ApiTags('procurement')
@Controller('procurement')
export class SupplierOrderersController {
  constructor(
    private readonly orderers: SupplierOrderersService,
    private readonly orders: PurchaseOrdersService,
  ) {}

  /** Every active supplier with its main-product count: the new-order dialog's list (one page). */
  @Get('supplier-candidates')
  @RequirePermission(READ)
  @ApiOkResponse({ type: SupplierCandidatePageDto })
  async supplierCandidates(): Promise<SupplierCandidatePageDto> {
    return { data: await this.orders.supplierCandidates(), nextCursor: null };
  }

  @Get('orderer-candidates')
  @RequirePermission(READ)
  @ApiOkResponse({ type: [OrdererCandidateDto] })
  candidates(@Query() query: OrdererCandidatesQueryDto): Promise<OrdererCandidateDto[]> {
    return this.orderers.candidates(query.all === 'true');
  }

  /** «Захиалагч ажилтан» (ADR-0308): the list a supplier's orderer is chosen from. */
  @Get('buyers')
  @RequirePermission(READ)
  @ApiOkResponse({ type: [ProcurementBuyerDto] })
  buyers(): Promise<ProcurementBuyerDto[]> {
    return this.orderers.buyers();
  }

  @Put('buyers/:userId')
  @RequirePermission(MANAGE)
  @ApiOkResponse({ type: [ProcurementBuyerDto] })
  addBuyer(
    @CurrentUser() ctx: AuthContext,
    @Param('userId', ParseIntPipe) userId: number,
  ): Promise<ProcurementBuyerDto[]> {
    return this.orderers.addBuyer(ctx, userId);
  }

  @Delete('buyers/:userId')
  @RequirePermission(MANAGE)
  @ApiOkResponse({ type: [ProcurementBuyerDto] })
  removeBuyer(
    @CurrentUser() ctx: AuthContext,
    @Param('userId', ParseIntPipe) userId: number,
  ): Promise<ProcurementBuyerDto[]> {
    return this.orderers.removeBuyer(ctx, userId);
  }

  /** Every supplier of a leaving orderer to another staff member at once (ADR-0308). */
  @Post('buyers/handover')
  @HttpCode(200)
  @RequirePermission(MANAGE)
  @Idempotent()
  @ApiOkResponse({ type: HandoverResultDto })
  handover(@CurrentUser() ctx: AuthContext, @Body() body: HandoverDto): Promise<HandoverResultDto> {
    return this.orderers.handover(ctx, body.fromUserId, body.toUserId);
  }

  @Get('supplier-orderers/:supplierId')
  @RequirePermission(READ)
  @ApiOkResponse({ type: SupplierOrdererDto })
  get(@Param('supplierId', ParseIntPipe) supplierId: number): Promise<SupplierOrdererDto> {
    return this.orderers.get(supplierId);
  }

  @Put('supplier-orderers/:supplierId')
  @RequirePermission(MANAGE)
  @ApiOkResponse({ type: SupplierOrdererDto })
  set(
    @CurrentUser() ctx: AuthContext,
    @Param('supplierId', ParseIntPipe) supplierId: number,
    @Body() body: SetOrdererDto,
  ): Promise<SupplierOrdererDto> {
    return this.orderers.set(ctx, supplierId, body.userId ?? null);
  }
}
