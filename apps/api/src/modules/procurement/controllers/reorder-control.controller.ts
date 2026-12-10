import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiNoContentResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Decimal } from '@tugeel/shared/money';
import { type AuthContext, CurrentUser, RequirePermission } from '../../identity';
import {
  AlertsDto,
  AlertsQueryDto,
  AlertTotalDto,
  BulkPreviewDto,
  BulkQueryDto,
  BulkRequestDto,
  BulkResultDto,
  DecisionOptionsDto,
  DecisionOrderRequestDto,
  DecisionResultDto,
  DecisionSkipRequestDto,
  DecisionUnskipQueryDto,
  NeverPageDto,
  NeverQueryDto,
  NeverRequestDto,
  type ReorderFiguresDto,
  ReorderPageDto,
  ReorderQueryDto,
  type ReorderSuggestionDto,
} from '../dto/reorder-control.dto';
import {
  type DecisionResult,
  ReorderDecisionsService,
} from '../services/reorder-decisions.service';
import {
  type ReorderFigures,
  ReorderControlService,
  type ReorderSuggestion,
} from '../services/reorder-control.service';
import { type ReorderAlerts, ReorderAlertsService } from '../services/reorder-alerts.service';
import { ReorderBulkService } from '../services/reorder-bulk.service';
import { EDIT, READ } from '../services/support';

const figures = (row: ReorderFigures): ReorderFiguresDto => ({
  onHand: row.onHand.toFixed(),
  reserved: row.reserved.toFixed(),
  available: row.available.toFixed(),
  onTheWay: row.onTheWay.toFixed(),
  minQty: row.minQty === null ? null : row.minQty.toFixed(),
  monthlySales: row.monthlySales.toFixed(),
  daysLeft: row.daysLeft === null ? null : row.daysLeft.toFixed(1),
  daysWithIncoming: row.daysWithIncoming === null ? null : row.daysWithIncoming.toFixed(1),
  status: row.status,
});

const suggestion = (value: ReorderSuggestion): ReorderSuggestionDto => ({
  target: value.target.toDecimalPlaces(3).toFixed(),
  targetDays: value.targetDays,
  overMax: value.overMax,
  qty: value.qty.toFixed(),
  base: value.base.toFixed(),
  unit: value.unit
    ? { id: value.unit.id, name: value.unit.name, factor: value.unit.factor.toFixed() }
    : null,
});

const previousOf = (
  unitId: number | null | undefined,
  qty: string | null | undefined,
): { productUnitId: number; qty: Decimal } | null =>
  unitId === null || unitId === undefined || qty === null || qty === undefined
    ? null
    : { productUnitId: unitId, qty: new Decimal(qty) };

const alertsDto = (value: ReorderAlerts): AlertsDto => {
  const product = (row: ReorderAlerts['out'][number]) => ({
    productId: row.productId,
    sku: row.sku,
    name: row.name,
    baseUnitName: row.baseUnitName,
    mainSupplierName: row.mainSupplierName,
    available: row.available.toFixed(),
    monthlySales: row.monthlySales.toFixed(),
    daysLeft: row.daysLeft === null ? null : row.daysLeft.toFixed(1),
  });
  return {
    counts: value.counts,
    total: value.total,
    atMin: value.atMin.map(product),
    out: value.out.map(product),
    late: value.late.map((row) => ({ ...row, expectedAt: row.expectedAt.toISOString() })),
    surge: value.surge.map((row) => ({
      ...product(row),
      lastDays: row.lastDays.toFixed(),
      usualDays: row.usualDays.toFixed(),
    })),
    overstock: value.overstock.map(product),
    noSupplier: value.noSupplier.map(product),
    transfers: value.transfers.map((row) => ({
      ...row,
      storeAvailable: row.storeAvailable.toFixed(),
      sourceAvailable: row.sourceAvailable.toFixed(),
      qty: row.qty.toFixed(),
    })),
    plan:
      value.plan === null
        ? null
        : value.plan.map((row) => ({
            supplierId: row.supplierId,
            supplierName: row.supplierName,
            plan: row.plan.toFixed(2),
            total: row.total.toFixed(2),
            totalPct: row.totalPct === null ? null : row.totalPct.toFixed(1),
          })),
    computedAt: value.computedAt.toISOString(),
  };
};

const result = (value: DecisionResult): DecisionResultDto => ({
  applied: value.applied,
  conflict: value.conflict
    ? {
        productUnitId: value.conflict.productUnitId,
        qty: value.conflict.qty === null ? null : value.conflict.qty.toFixed(),
      }
    : null,
  refused: value.refused,
});

/**
 * «Захиалах барааны хяналт» (ADR-0257) and its decisions (ADR-0258): readers see the window, the
 * dialogs' options and the never-ordered list; editors of purchase orders decide — «Захиалах»,
 * «Энэ удаа захиалахгүй» and its undo, «Огт захиалахгүй» and «Сэргээх»; deactivating a product
 * also takes the catalog's right (checked by the service).
 */
@ApiTags('procurement')
@Controller('procurement/reorder')
export class ReorderControlController {
  constructor(
    private readonly reorder: ReorderControlService,
    private readonly decisions: ReorderDecisionsService,
    private readonly alerts: ReorderAlertsService,
    private readonly bulk: ReorderBulkService,
  ) {}

  @Get()
  @RequirePermission(READ)
  @ApiOkResponse({ type: ReorderPageDto })
  async list(@Query() query: ReorderQueryDto): Promise<ReorderPageDto> {
    const { alert, ...rest } = query;
    const page = await this.reorder.list(
      alert === undefined
        ? rest
        : {
            ...rest,
            productIds: await this.alerts.productIdsOf(
              alert,
              rest.categoryId === undefined ? {} : { categoryId: rest.categoryId },
            ),
          },
    );
    return {
      ...page,
      refreshedAt: page.refreshedAt.toISOString(),
      data: page.data.map((row) => ({
        productId: row.productId,
        sku: row.sku,
        name: row.name,
        baseUnitName: row.baseUnitName,
        homeWarehouseId: row.homeWarehouseId,
        mainSupplierId: row.mainSupplierId,
        mainSupplierName: row.mainSupplierName,
        ...figures(row),
        locations: row.locations.map((line) => ({
          warehouseId: line.warehouseId,
          ...figures(line),
        })),
        suggestion: suggestion(row.suggestion),
        skip: row.skip,
        lead: row.lead,
        rate: {
          days: row.rate.days.toFixed(),
          stockedDays: row.rate.stockedDays,
          trend: row.rate.trend.toFixed(),
          season: row.rate.season.toFixed(),
          factor: row.rate.factor.toFixed(),
        },
        arrival: row.arrival
          ? { expectedAt: row.arrival.expectedAt.toISOString(), late: row.arrival.late }
          : null,
      })),
    };
  }

  /** «Анхааруулга» (ADR-0260): every alert line with its count and items, computed afresh. */
  @Get('alerts')
  @RequirePermission(READ)
  @ApiOkResponse({ type: AlertsDto })
  async alertsOf(
    @CurrentUser() ctx: AuthContext,
    @Query() query: AlertsQueryDto,
  ): Promise<AlertsDto> {
    return alertsDto(
      await this.alerts.alerts(
        ctx,
        query.categoryId === undefined ? {} : { categoryId: query.categoryId },
      ),
    );
  }

  /**
   * The menu's badge (ADR-0260): the alerts' total, an answer up to 30 s old; «Шилжүүлэх боломжтой»
   * counted only for holders of inventory.transfers.manage.
   */
  @Get('alerts/count')
  @RequirePermission(READ)
  @ApiOkResponse({ type: AlertTotalDto })
  async alertCount(@CurrentUser() ctx: AuthContext): Promise<AlertTotalDto> {
    return { total: await this.alerts.count(ctx) };
  }

  /**
   * «Саналыг захиалгад нэмэх» (ADR-0260): the supplier's open orders and, for the chosen one, the
   * products that would be added with their suggestion and their line there now.
   */
  @Get('suppliers/:supplierId/bulk')
  @RequirePermission(READ)
  @ApiOkResponse({ type: BulkPreviewDto })
  async bulkPreview(
    @CurrentUser() ctx: AuthContext,
    @Param('supplierId', ParseIntPipe) supplierId: number,
    @Query() query: BulkQueryDto,
  ): Promise<BulkPreviewDto> {
    const preview = await this.bulk.preview(ctx, supplierId, query.orderId);
    const amount = (value: Decimal | null) => (value === null ? null : value.toFixed(2));
    return {
      ...preview,
      money: preview.money
        ? {
            plan: amount(preview.money.plan),
            planLeft: amount(preview.money.planLeft),
            minOrder: amount(preview.money.minOrder),
          }
        : null,
      items: preview.items.map((item) => ({
        ...item,
        daysLeft: item.daysLeft === null ? null : item.daysLeft.toFixed(1),
        suggestion: suggestion(item.suggestion),
        unitPrice: amount(item.unitPrice),
        line: item.line ? { ...item.line, qty: item.line.qty.toFixed() } : null,
      })),
    };
  }

  /** «Нэмэх»: the chosen lines in one request through the order grid's save. */
  @Put('suppliers/:supplierId/bulk')
  @RequirePermission(EDIT)
  @ApiOkResponse({ type: BulkResultDto })
  async bulkAdd(
    @CurrentUser() ctx: AuthContext,
    @Param('supplierId', ParseIntPipe) supplierId: number,
    @Body() body: BulkRequestDto,
  ): Promise<BulkResultDto> {
    const done = await this.bulk.add(ctx, supplierId, {
      orderId: body.orderId,
      replace: body.replace,
      lines: body.lines.map((line) => ({
        productId: line.productId,
        productUnitId: line.productUnitId,
        qty: new Decimal(line.qty),
        previous: previousOf(line.previousUnitId, line.previousQty),
      })),
    });
    return {
      ...done,
      refused: done.refused.map((row) => ({
        ...row,
        current: row.current
          ? {
              productUnitId: row.current.productUnitId,
              qty: row.current.qty === null ? null : row.current.qty.toFixed(),
            }
          : null,
      })),
    };
  }

  /** «Огт захиалахгүй бараа»: the products with their reason and every location's stock. */
  @Get('never')
  @RequirePermission(READ)
  @ApiOkResponse({ type: NeverPageDto })
  async never(@Query() query: NeverQueryDto): Promise<NeverPageDto> {
    const page = await this.decisions.neverList(query);
    return {
      ...page,
      data: page.data.map((row) => ({
        ...row,
        createdAt: row.createdAt.toISOString(),
        onHand: row.onHand.toFixed(),
        reserved: row.reserved.toFixed(),
        available: row.available.toFixed(),
        locations: row.locations.map((line) => ({
          ...line,
          onHand: line.onHand.toFixed(),
          reserved: line.reserved.toFixed(),
          available: line.available.toFixed(),
        })),
      })),
    };
  }

  /** «Огт захиалахгүй» with its reason (again: a new reason). */
  @Put('never/:productId')
  @RequirePermission(EDIT)
  @HttpCode(204)
  @ApiNoContentResponse()
  async neverOrder(
    @CurrentUser() ctx: AuthContext,
    @Param('productId', ParseIntPipe) productId: number,
    @Body() body: NeverRequestDto,
  ): Promise<void> {
    await this.decisions.neverOrder(ctx, productId, body.reason);
    this.alerts.forget();
  }

  /** «Сэргээх»: suggested again. */
  @Delete('never/:productId')
  @RequirePermission(EDIT)
  @HttpCode(204)
  @ApiNoContentResponse()
  async restore(
    @CurrentUser() ctx: AuthContext,
    @Param('productId', ParseIntPipe) productId: number,
  ): Promise<void> {
    await this.decisions.restore(ctx, productId);
    this.alerts.forget();
  }

  /** «Идэвхгүй болгох»: only with nothing on hand anywhere (409 PRODUCT_HAS_STOCK). */
  @Post('never/:productId/deactivate')
  @RequirePermission(EDIT)
  @HttpCode(204)
  @ApiNoContentResponse()
  async deactivate(
    @CurrentUser() ctx: AuthContext,
    @Param('productId', ParseIntPipe) productId: number,
  ): Promise<void> {
    await this.decisions.deactivate(ctx, productId);
  }

  /** The dialogs' data: units, the suggestion and the open orders of the main supplier. */
  @Get('products/:productId/orders')
  @RequirePermission(READ)
  @ApiOkResponse({ type: DecisionOptionsDto })
  async options(
    @CurrentUser() ctx: AuthContext,
    @Param('productId', ParseIntPipe) productId: number,
  ): Promise<DecisionOptionsDto> {
    const options = await this.decisions.options(ctx, productId);
    return {
      ...options,
      units: options.units.map((unit) => ({ ...unit, factor: unit.factor.toFixed() })),
      suggestion: suggestion(options.suggestion),
      orders: options.orders.map((order) => ({
        ...order,
        line: order.line
          ? { productUnitId: order.line.productUnitId, qty: order.line.qty.toFixed() }
          : null,
      })),
    };
  }

  /** «Захиалах»: the product's line in an open order, through the order grid's save. */
  @Put('products/:productId/line')
  @RequirePermission(EDIT)
  @ApiOkResponse({ type: DecisionResultDto })
  async order(
    @CurrentUser() ctx: AuthContext,
    @Param('productId', ParseIntPipe) productId: number,
    @Body() body: DecisionOrderRequestDto,
  ): Promise<DecisionResultDto> {
    const ordered = result(
      await this.decisions.order(ctx, productId, {
        orderId: body.orderId,
        productUnitId: body.productUnitId,
        qty: new Decimal(body.qty),
        previous: previousOf(body.previousUnitId, body.previousQty),
      }),
    );
    this.alerts.forget();
    return ordered;
  }

  /** «Энэ удаа захиалахгүй» in one open order, with its reason. */
  @Put('products/:productId/skip')
  @RequirePermission(EDIT)
  @ApiOkResponse({ type: DecisionResultDto })
  async skip(
    @CurrentUser() ctx: AuthContext,
    @Param('productId', ParseIntPipe) productId: number,
    @Body() body: DecisionSkipRequestDto,
  ): Promise<DecisionResultDto> {
    const skipped = result(
      await this.decisions.skip(ctx, productId, {
        orderId: body.orderId,
        reason: body.reason,
        previous: previousOf(body.previousUnitId, body.previousQty),
      }),
    );
    this.alerts.forget();
    return skipped;
  }

  /** «Буцаах»: the cell is open again. */
  @Delete('products/:productId/skip')
  @RequirePermission(EDIT)
  @HttpCode(204)
  @ApiNoContentResponse()
  async unskip(
    @CurrentUser() ctx: AuthContext,
    @Param('productId', ParseIntPipe) productId: number,
    @Query() query: DecisionUnskipQueryDto,
  ): Promise<void> {
    await this.decisions.unskip(ctx, productId, query.orderId);
    this.alerts.forget();
  }
}
