import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Post, Query } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Decimal } from '@tugeel/shared/money';
import { type AuthContext, CurrentUser, Idempotent, RequirePermission } from '../../identity';
import { overdueDto } from '../overdue';
import {
  SalesRepContextDto,
  SalesRepCustomerDetailDto,
  SalesRepCustomerPageDto,
  SalesRepCustomerQueryDto,
  SalesRepKnownOrdersDto,
  SalesRepKnownOrdersRequestDto,
  SalesRepMapDto,
  SalesRepOfflineCustomerPageDto,
  SalesRepOfflineCustomerQueryDto,
  SalesRepOfflineProductPageDto,
  SalesRepOfflineProductQueryDto,
  SalesRepOrderDto,
  SalesRepOrderListQueryDto,
  SalesRepOrderPageDto,
  SalesRepOrderRequestDto,
  SalesRepProductBatchQueryDto,
  SalesRepProductDto,
  SalesRepProductPageDto,
  SalesRepProductQueryDto,
  SalesRepStoreOrderPageDto,
  SalesRepStoreOrderQueryDto,
  SalesRepSupplierDto,
  SalesRepThumbsDto,
} from '../dto/sales-rep.dto';
import { REP } from '../services/rep-access';
import { SalesRepOfflineService } from '../services/sales-rep-offline.service';
import { type RepOrderDetail, SalesRepOrdersService } from '../services/sales-rep-orders.service';
import { SalesRepShopService } from '../services/sales-rep-shop.service';
import { repMoney as money, toRepProductDto } from './rep-mappers';

function toRepOrder(order: RepOrderDetail): SalesRepOrderDto {
  return {
    id: order.id,
    number: order.number,
    status: order.status,
    customerId: order.customerId,
    customerCode: order.customerCode,
    customerName: order.customerName,
    fulfilment: order.fulfilment,
    deliveryDate: order.deliveryDate,
    addressText: order.addressText,
    contactName: order.contactName,
    contactPhone: order.contactPhone,
    paymentMethod: order.paymentMethod,
    note: order.note,
    subtotal: money(order.subtotal),
    discountTotal: money(order.discountTotal),
    total: money(order.total),
    estimatedTotal: money(order.estimatedTotal),
    boardName: order.boardName,
    pipelineName: order.pipelineName,
    stageName: order.stageName,
    cancelReason: order.cancelReason,
    createdAt: order.createdAt.toISOString(),
    lines: order.lines.map((line) => ({
      lineNo: line.lineNo,
      productId: line.productId,
      productSku: line.productSku,
      productName: line.productName,
      productUnitId: line.productUnitId,
      unitName: line.unitName,
      qty: line.qty.toString(),
      qtyBase: line.qtyBase.toString(),
      baseUnitName: line.baseUnitName,
      qtyApproved: line.qtyApproved.toString(),
      qtyBackordered: line.qtyBackordered.toString(),
      total: money(line.total),
      estimatedTotal: money(line.estimatedTotal),
      parts: line.parts.map((part) => ({
        uomName: part.uomName,
        basis: part.basis,
        qty: part.qty.toString(),
        unitPrice: part.unitPrice.toFixed(0),
        total: part.total.toFixed(0),
      })),
    })),
    events: order.events.map((event) => ({
      fromStatus: event.fromStatus,
      toStatus: event.toStatus,
      reason: event.reason,
      createdAt: event.createdAt.toISOString(),
    })),
  };
}

/**
 * The sales-rep app (ADR-0061 #5, ADR-0068): the stages a rep may place on, new orders on the
 * chosen stage, the rep's own orders by days, search and filters (a draft with its estimated
 * amount, ADR-0068 #20), the map of located stores with the
 * rep's last order for each, the shop's products with prices and stock (filtered and sorted), the
 * suppliers to filter by, and the customers an order needs. Every route
 * needs `sales.orders.rep` and answers for the caller's own data only, except a store's order
 * history: every order of the store, the others' as rows that never open.
 */
@ApiTags('sales-rep')
@Controller('sales-rep')
export class SalesRepController {
  constructor(
    private readonly orders: SalesRepOrdersService,
    private readonly shop: SalesRepShopService,
    private readonly offline: SalesRepOfflineService,
  ) {}

  @Get('context')
  @RequirePermission(REP)
  @ApiOkResponse({ type: SalesRepContextDto })
  async context(@CurrentUser() ctx: AuthContext): Promise<SalesRepContextDto> {
    return { ...(await this.orders.context(ctx)), ownStores: await this.shop.ownStores(ctx) };
  }

  @Post('orders')
  @RequirePermission(REP)
  @Idempotent()
  @ApiCreatedResponse({ type: SalesRepOrderDto })
  async create(
    @CurrentUser() ctx: AuthContext,
    @Body() body: SalesRepOrderRequestDto,
  ): Promise<SalesRepOrderDto> {
    const order = await this.orders.create(ctx, {
      stageId: body.stageId,
      customerId: body.customerId,
      fulfilment: body.fulfilment,
      deliveryDate: body.deliveryDate,
      addressId: body.addressId ?? null,
      contactName: body.contactName ?? null,
      contactPhone: body.contactPhone ?? null,
      paymentMethod: body.paymentMethod,
      note: body.note ?? null,
      ...(body.urgent === undefined ? {} : { urgent: body.urgent }),
      promisedAt: body.promisedAt ? new Date(body.promisedAt) : null,
      lines: body.lines.map((line) => ({
        productUnitId: line.productUnitId,
        qty: new Decimal(line.qty),
      })),
    });
    return toRepOrder(order);
  }

  /**
   * Which of the caller's Idempotency-Keys the server holds (ADR-0225 #5): a phone asks about the
   * orders it sent in the last three days and sends again the ones a restore from a backup lost.
   * Reads only; not @Idempotent.
   */
  @Post('orders/known')
  @RequirePermission(REP)
  @HttpCode(200)
  @ApiOkResponse({ type: SalesRepKnownOrdersDto })
  async knownOrders(
    @CurrentUser() ctx: AuthContext,
    @Body() body: SalesRepKnownOrdersRequestDto,
  ): Promise<SalesRepKnownOrdersDto> {
    const rows = await this.offline.knownOrders(ctx, body.keys);
    return {
      data: rows.map((row) => ({
        key: row.key,
        status: row.status,
        createdAt: row.createdAt.toISOString(),
        orderId: row.orderId,
      })),
    };
  }

  @Get('orders')
  @RequirePermission(REP)
  @ApiOkResponse({ type: SalesRepOrderPageDto })
  async list(
    @CurrentUser() ctx: AuthContext,
    @Query() query: SalesRepOrderListQueryDto,
  ): Promise<SalesRepOrderPageDto> {
    const page = await this.orders.list(ctx, {
      from: query.from,
      to: query.to,
      ...(query.q ? { q: query.q } : {}),
      ...(query.customerId === undefined ? {} : { customerId: query.customerId }),
      ...(query.productId === undefined ? {} : { productId: query.productId }),
      ...(query.paymentMethod === undefined ? {} : { paymentMethod: query.paymentMethod }),
      ...(query.fulfilment === undefined ? {} : { fulfilment: query.fulfilment }),
      ...(query.state === undefined ? {} : { state: query.state }),
      ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
      ...(query.limit === undefined ? {} : { limit: query.limit }),
    });
    return {
      data: page.data.map((row) => ({
        ...row,
        total: money(row.total),
        estimatedTotal: money(row.estimatedTotal),
        createdAt: row.createdAt.toISOString(),
      })),
      nextCursor: page.nextCursor,
      summary: page.summary,
    };
  }

  @Get('map')
  @RequirePermission(REP)
  @ApiOkResponse({ type: SalesRepMapDto })
  async map(@CurrentUser() ctx: AuthContext): Promise<SalesRepMapDto> {
    const map = await this.orders.map(ctx);
    return {
      today: map.today,
      freshDays: map.freshDays,
      data: map.stores.map((store) => ({
        customerId: store.customerId,
        code: store.code,
        name: store.name,
        phone: store.phone,
        creditHold: store.creditHold,
        creditHoldReason: store.creditHoldReason,
        overdue: overdueDto(store.overdue),
        addressId: store.addressId,
        address: store.address,
        lat: store.lat.toFixed(6),
        lng: store.lng.toFixed(6),
        lastOrderId: store.lastOrderId,
        lastOrderAt: store.lastOrderAt?.toISOString() ?? null,
        lastOrderDate: store.lastOrderDate,
        stale: store.stale,
      })),
    };
  }

  @Get('orders/:id')
  @RequirePermission(REP)
  @ApiOkResponse({ type: SalesRepOrderDto })
  async get(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<SalesRepOrderDto> {
    return toRepOrder(await this.orders.get(ctx, id));
  }

  @Get('products')
  @RequirePermission(REP)
  @ApiOkResponse({ type: SalesRepProductPageDto })
  async products(
    @CurrentUser() ctx: AuthContext,
    @Query() query: SalesRepProductQueryDto,
  ): Promise<SalesRepProductPageDto> {
    // One deal book for the badges and «Бонустай бараа» (ADR-0217), so both say the same.
    const book = await this.shop.dealBook();
    const page = await this.shop.productPage(await this.shop.staffScope(ctx), {
      ...(query.q ? { q: query.q } : {}),
      ...(query.categoryIds ? { categoryIds: query.categoryIds } : {}),
      ...(query.warehouseId === undefined ? {} : { warehouseId: query.warehouseId }),
      ...(query.supplierIds ? { supplierIds: query.supplierIds } : {}),
      ...(query.inStock === undefined ? {} : { inStock: query.inStock }),
      ...(query.ownOut ? { ownOut: true } : {}),
      ...(query.sort === undefined ? {} : { sort: query.sort }),
      ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
      ...(query.limit === undefined ? {} : { limit: query.limit }),
      ...(query.bonus ? { onlyIds: [...book.bonuses()] } : {}),
    });
    return {
      data: (await this.shop.withDeals(page.data, book)).map(toRepProductDto),
      nextCursor: page.nextCursor,
      total: page.total,
    };
  }

  @Get('products/batch')
  @RequirePermission(REP)
  @ApiOkResponse({ type: [SalesRepProductDto] })
  async productBatch(
    @CurrentUser() ctx: AuthContext,
    @Query() query: SalesRepProductBatchQueryDto,
  ): Promise<SalesRepProductDto[]> {
    const ids = query.productIds.split(',').map((id) => Number.parseInt(id, 10));
    const scope = await this.shop.staffScope(ctx);
    return (
      await this.shop.withDeals(await this.shop.productsOf(scope, ids, query.priceBefore))
    ).map(toRepProductDto);
  }

  /**
   * The shop for the phone's disk (ADR-0225 #2): every product `GET /products` shows the caller, by
   * id, `limit` at a time, with its main supplier. No search, no filter, no count.
   */
  @Get('offline/products')
  @RequirePermission(REP)
  @ApiOkResponse({ type: SalesRepOfflineProductPageDto })
  async offlineProducts(
    @CurrentUser() ctx: AuthContext,
    @Query() query: SalesRepOfflineProductQueryDto,
  ): Promise<SalesRepOfflineProductPageDto> {
    const page = await this.offline.products(ctx, query);
    return {
      data: page.data.map((product) => ({
        ...toRepProductDto(product),
        mainSupplierId: product.mainSupplierId,
      })),
      nextCursor: page.nextCursor,
    };
  }

  /**
   * The customers for the phone's disk (ADR-0225 #2): every ACTIVE customer the caller may see, by
   * id, with addresses, contacts, the overdue receivable and the credit hold.
   */
  @Get('offline/customers')
  @RequirePermission(REP)
  @ApiOkResponse({ type: SalesRepOfflineCustomerPageDto })
  offlineCustomers(
    @CurrentUser() ctx: AuthContext,
    @Query() query: SalesRepOfflineCustomerQueryDto,
  ): Promise<SalesRepOfflineCustomerPageDto> {
    return this.offline.customerPage(ctx, query);
  }

  @Get('suppliers')
  @RequirePermission(REP)
  @ApiOkResponse({ type: [SalesRepSupplierDto] })
  async suppliers(@CurrentUser() ctx: AuthContext): Promise<SalesRepSupplierDto[]> {
    return this.shop.suppliers(await this.shop.staffScope(ctx));
  }

  @Get('thumbs')
  @RequirePermission(REP)
  @ApiOkResponse({ type: SalesRepThumbsDto })
  async thumbs(@CurrentUser() ctx: AuthContext): Promise<SalesRepThumbsDto> {
    return { urls: await this.shop.thumbs(await this.shop.staffScope(ctx)) };
  }

  @Get('customers')
  @RequirePermission(REP)
  @ApiOkResponse({ type: SalesRepCustomerPageDto })
  customers(
    @CurrentUser() ctx: AuthContext,
    @Query() query: SalesRepCustomerQueryDto,
  ): Promise<SalesRepCustomerPageDto> {
    return this.shop.customerPage(ctx, query);
  }

  @Get('customers/:id/orders')
  @RequirePermission(REP)
  @ApiOkResponse({ type: SalesRepStoreOrderPageDto })
  async storeOrders(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Query() query: SalesRepStoreOrderQueryDto,
  ): Promise<SalesRepStoreOrderPageDto> {
    const page = await this.orders.storeOrders(ctx, id, {
      ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
      ...(query.limit === undefined ? {} : { limit: query.limit }),
    });
    return {
      data: page.data.map((row) => ({
        ...row,
        createdAt: row.createdAt.toISOString(),
        total: money(row.total),
        estimatedTotal: money(row.estimatedTotal),
      })),
      nextCursor: page.nextCursor,
    };
  }

  @Get('customers/:id')
  @RequirePermission(REP)
  @ApiOkResponse({ type: SalesRepCustomerDetailDto })
  customer(@Param('id', ParseIntPipe) id: number): Promise<SalesRepCustomerDetailDto> {
    return this.shop.customer(id);
  }
}
