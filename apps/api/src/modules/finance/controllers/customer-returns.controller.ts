import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Post, Query } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Decimal } from '@tugeel/shared/money';
import { AppError, invalid } from '../../../common/errors/app-error';
import {
  type AuthContext,
  Authenticated,
  CurrentUser,
  Idempotent,
  RequirePermission,
} from '../../identity';
import {
  CustomerReturnConfirmRequestDto,
  CustomerReturnDetailDto,
  CustomerReturnDto,
  CustomerReturnListQueryDto,
  CustomerReturnPageDto,
  CustomerReturnRequestDto,
  CustomerReturnSaleQueryDto,
  CustomerReturnSalesQueryDto,
  ReturnableSaleDto,
  ReturnableSaleListDto,
  ReturnableSaleSummaryDto,
} from '../dto/customer-returns.dto';
import {
  type CustomerReturnDetail,
  type CustomerReturnSummary,
  CustomerReturnsService,
  mayReadCustomerReturns,
  type ReturnableSale,
  type ReturnableSaleSummary,
} from '../services/customer-returns.service';

const ENTER = 'inventory.customer_returns.enter';
const CONFIRM = 'inventory.customer_returns.confirm';

/** Either right of the menu reads its documents (ADR-0351). */
function assertRead(ctx: AuthContext): void {
  if (!mayReadCustomerReturns(ctx)) {
    throw new AppError('FORBIDDEN', `missing permission ${ENTER}`, {
      reason: 'PERMISSION',
      permission: ENTER,
    });
  }
}

const saleSummaryDto = (sale: ReturnableSaleSummary): ReturnableSaleSummaryDto => ({
  invoiceId: sale.invoiceId,
  number: sale.number,
  orderNumber: sale.orderNumber,
  customerId: sale.customerId,
  customerCode: sale.customerCode,
  customerName: sale.customerName,
  saleDate: sale.saleDate,
  deadline: sale.deadline,
  total: sale.total.toFixed(2),
  block: sale.block,
});

const saleDto = (sale: ReturnableSale): ReturnableSaleDto => ({
  ...saleSummaryDto(sale),
  lines: sale.lines.map((line) => ({
    ...line,
    qty: line.qty.toFixed(),
    returned: line.returned.toFixed(),
    pending: line.pending.toFixed(),
    available: line.available.toFixed(),
    soldQty: line.soldQty.toFixed(),
    factor: line.factor.toFixed(),
    unitPrice: line.unitPrice.toFixed(2),
    total: line.total.toFixed(2),
  })),
});

const returnDto = (row: CustomerReturnSummary): CustomerReturnDto => ({
  id: row.id,
  status: row.status,
  invoiceId: row.invoiceId,
  invoiceNumber: row.invoiceNumber,
  orderNumber: row.orderNumber,
  saleDate: row.saleDate,
  customerId: row.customerId,
  customerCode: row.customerCode,
  customerName: row.customerName,
  reason: row.reason,
  amount: row.amount.toFixed(2),
  lineCount: row.lineCount,
  keeperErrorCount: row.keeperErrorCount,
  parts: row.parts.map((part) => ({
    ...part,
    closedAt: part.closedAt?.toISOString() ?? null,
    amount: part.amount.toFixed(2),
  })),
  createdAt: row.createdAt.toISOString(),
  createdByName: row.createdByName,
  closedAt: row.closedAt?.toISOString() ?? null,
  cancelledAt: row.cancelledAt?.toISOString() ?? null,
  cancelledByName: row.cancelledByName,
});

const returnDetailDto = (row: CustomerReturnDetail): CustomerReturnDetailDto => ({
  ...returnDto(row),
  lines: row.lines.map((line) => ({
    ...line,
    soldQty: line.soldQty.toFixed(),
    factor: line.factor.toFixed(),
    qty: line.qty.toFixed(),
    qtyReceived: line.qtyReceived?.toFixed() ?? null,
    unitPrice: line.unitPrice.toFixed(2),
    amount: line.amount.toFixed(2),
  })),
});

/**
 * «Агуулах → Агуулахын буцаалт» (ADR-0351): a wholesale customer's goods back against their sale.
 * The accountant records one return for the sale (`inventory.customer_returns.enter`); each
 * warehouse's keeper closes their own part (`inventory.customer_returns.confirm`): confirms what
 * arrived (stock in at once) or marks it not arrived. The receivable falls once, when the last
 * part is closed. A keeper reads only their own warehouses' parts. Nothing of a supplier return.
 */
@ApiTags('finance')
@Controller('customer-returns')
export class CustomerReturnsController {
  constructor(private readonly returns: CustomerReturnsService) {}

  @Get()
  @Authenticated()
  @ApiOkResponse({ type: CustomerReturnPageDto })
  async list(
    @CurrentUser() ctx: AuthContext,
    @Query() query: CustomerReturnListQueryDto,
  ): Promise<CustomerReturnPageDto> {
    assertRead(ctx);
    const page = await this.returns.list(ctx, {
      ...query,
      keeperError: query.keeperError === 'true',
    });
    return { data: page.data.map(returnDto), nextCursor: page.nextCursor };
  }

  @Get('sale')
  @RequirePermission(ENTER)
  @ApiOkResponse({ type: ReturnableSaleDto })
  async sale(@Query() query: CustomerReturnSaleQueryDto): Promise<ReturnableSaleDto> {
    if (query.invoiceId !== undefined) return saleDto(await this.returns.sale(query.invoiceId));
    if (query.number === undefined) throw invalid('number', 'required', 'a number or an id');
    return saleDto(await this.returns.saleByNumber(query.number));
  }

  @Get('sales')
  @RequirePermission(ENTER)
  @ApiOkResponse({ type: ReturnableSaleListDto })
  async sales(@Query() query: CustomerReturnSalesQueryDto): Promise<ReturnableSaleListDto> {
    return { data: (await this.returns.salesOfCustomer(query.customerId)).map(saleSummaryDto) };
  }

  @Get(':id')
  @Authenticated()
  @ApiOkResponse({ type: CustomerReturnDetailDto })
  async get(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<CustomerReturnDetailDto> {
    assertRead(ctx);
    return returnDetailDto(await this.returns.get(ctx, id));
  }

  @Post()
  @RequirePermission(ENTER)
  @Idempotent()
  @ApiCreatedResponse({ type: CustomerReturnDetailDto })
  async create(
    @CurrentUser() ctx: AuthContext,
    @Body() body: CustomerReturnRequestDto,
  ): Promise<CustomerReturnDetailDto> {
    return returnDetailDto(
      await this.returns.create(ctx, {
        invoiceId: body.invoiceId,
        reason: body.reason,
        lines: body.lines.map((line) => ({
          invoiceLineId: line.invoiceLineId,
          qty: new Decimal(line.qty),
          keeperError: line.keeperError === true,
        })),
      }),
    );
  }

  @Post(':id/warehouses/:warehouseId/confirm')
  @HttpCode(200)
  @RequirePermission(CONFIRM)
  @Idempotent()
  @ApiOkResponse({ type: CustomerReturnDetailDto })
  async confirm(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Param('warehouseId', ParseIntPipe) warehouseId: number,
    @Body() body: CustomerReturnConfirmRequestDto,
  ): Promise<CustomerReturnDetailDto> {
    return returnDetailDto(
      await this.returns.confirmPart(
        ctx,
        id,
        warehouseId,
        body.lines.map((line) => ({ lineId: line.lineId, qty: new Decimal(line.qty) })),
      ),
    );
  }

  @Post(':id/warehouses/:warehouseId/not-arrived')
  @HttpCode(200)
  @RequirePermission(CONFIRM)
  @Idempotent()
  @ApiOkResponse({ type: CustomerReturnDetailDto })
  async notArrived(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Param('warehouseId', ParseIntPipe) warehouseId: number,
  ): Promise<CustomerReturnDetailDto> {
    return returnDetailDto(await this.returns.markNotArrived(ctx, id, warehouseId));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission(ENTER)
  @ApiOkResponse({ type: CustomerReturnDetailDto })
  async cancel(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<CustomerReturnDetailDto> {
    return returnDetailDto(await this.returns.cancel(ctx, id));
  }
}
