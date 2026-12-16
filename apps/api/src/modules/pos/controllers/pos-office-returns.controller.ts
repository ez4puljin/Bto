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
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Decimal } from '@tugeel/shared/money';
import { type AuthContext, CurrentUser, Idempotent, RequirePermission } from '../../identity';
import {
  OfficeReturnDetailDto,
  type OfficeReturnDto,
  type OfficeReturnLineDto,
  OfficeReturnListQueryDto,
  OfficeReturnPageDto,
  OfficeReturnQuoteDto,
  OfficeReturnRequestDto,
  OfficeReturnSaleQueryDto,
  OfficeReturnSettingsDto,
  OfficeReturnSettingsRequestDto,
  OfficeReturnableSaleDto,
} from '../dto/office-returns.dto';
import {
  type OfficeReturnDetail,
  type OfficeReturnInput,
  type OfficeReturnRow,
  PosOfficeReturnsService,
  type PricedLine,
  type ReturnableSale,
} from '../services/pos-office-returns.service';

const WORK = 'pos.returns.manage';
const SETTINGS = 'pos.manage';
const MONEY = 2;

function lineDto(line: PricedLine): OfficeReturnLineDto {
  return {
    side: line.side,
    saleLineId: line.saleLineId,
    productId: line.productId,
    productUnitId: line.productUnitId,
    sku: line.sku,
    name: line.name,
    uomName: line.uomName,
    qty: line.qty.toFixed(),
    unitPrice: line.unitPrice.toFixed(MONEY),
    total: line.total.toFixed(MONEY),
    vatAmount: line.vatAmount.toFixed(MONEY),
    damaged: line.damaged,
  };
}

function rowDto(row: OfficeReturnRow): OfficeReturnDto {
  return {
    id: row.id,
    number: row.number,
    saleId: row.saleId,
    saleNumber: row.saleNumber,
    warehouseId: row.warehouseId,
    warehouseName: row.warehouseName,
    mode: row.mode,
    returnedDay: row.returnedDay,
    returnedTotal: row.returnedTotal.toFixed(MONEY),
    givenTotal: row.givenTotal.toFixed(MONEY),
    difference: row.difference.toFixed(MONEY),
    moneyAccountName: row.moneyAccountName,
    paymentId: row.paymentId,
    paymentNumber: row.paymentNumber,
    journalNumber: row.journalNumber,
    creditNoteId: row.creditNoteId,
    creditNoteNumber: row.creditNoteNumber,
    receiptState: row.receiptState,
    note: row.note,
    createdByName: row.createdByName,
    createdAt: row.createdAt.toISOString(),
  };
}

function detailDto(detail: OfficeReturnDetail): OfficeReturnDetailDto {
  return {
    ...rowDto(detail),
    returnedVat: detail.returnedVat.toFixed(MONEY),
    givenVat: detail.givenVat.toFixed(MONEY),
    lines: detail.lines.map(lineDto),
  };
}

function saleDto(sale: ReturnableSale & { others: string[] }): OfficeReturnableSaleDto {
  return {
    saleId: sale.saleId,
    number: sale.number,
    soldAt: sale.soldAt.toISOString(),
    soldDay: sale.soldDay,
    tillName: sale.tillName,
    warehouseId: sale.warehouseId,
    warehouseName: sale.warehouseName,
    total: sale.total.toFixed(MONEY),
    ebarimtStatus: sale.ebarimtStatus,
    windowDays: sale.windowDays,
    withinWindow: sale.withinWindow,
    block: sale.block,
    creditOnly: sale.creditOnly,
    creditCustomerName: sale.creditCustomerName,
    others: sale.others,
    lines: sale.lines.map((line) => ({
      saleLineId: line.saleLineId,
      lineNo: line.lineNo,
      productId: line.productId,
      productUnitId: line.productUnitId,
      sku: line.sku,
      name: line.name,
      uomName: line.uomName,
      qty: line.qty.toFixed(),
      unitPrice: line.unitPrice.toFixed(MONEY),
      total: line.total.toFixed(MONEY),
      returnableQty: line.returnableQty.toFixed(),
      returnableAmount: line.returnableAmount.toFixed(MONEY),
    })),
  };
}

function inputOf(body: OfficeReturnRequestDto): OfficeReturnInput {
  return {
    saleId: body.saleId,
    mode: body.mode,
    lines: body.lines.map((line) => ({
      saleLineId: line.saleLineId,
      qty: new Decimal(line.qty),
      damaged: line.damaged ?? false,
    })),
    given: (body.given ?? []).map((line) => ({
      productUnitId: line.productUnitId,
      qty: new Decimal(line.qty),
    })),
    note: body.note ?? null,
  };
}

/** «Супермаркет → Супермаркетын буцаалт» (ADR-0350): a till's sale taken back at the office. */
@ApiTags('pos')
@Controller('pos/office-returns')
export class PosOfficeReturnsController {
  constructor(private readonly returns: PosOfficeReturnsService) {}

  @Get('settings')
  @RequirePermission(WORK)
  @ApiOkResponse({ type: OfficeReturnSettingsDto })
  async settings(): Promise<OfficeReturnSettingsDto> {
    return this.returns.settings();
  }

  @Put('settings')
  @RequirePermission(SETTINGS)
  @ApiOkResponse({ type: OfficeReturnSettingsDto })
  async saveSettings(
    @CurrentUser() ctx: AuthContext,
    @Body() body: OfficeReturnSettingsRequestDto,
  ): Promise<OfficeReturnSettingsDto> {
    return this.returns.saveSettings(ctx, {
      moneyAccountId: body.moneyAccountId ?? null,
      windowDays: body.windowDays,
    });
  }

  /** The sale of a receipt number, with what is left of each line to take back. */
  @Get('sale')
  @RequirePermission(WORK)
  @ApiOkResponse({ type: OfficeReturnableSaleDto })
  async sale(@Query() query: OfficeReturnSaleQueryDto): Promise<OfficeReturnableSaleDto> {
    return saleDto(await this.returns.findSale(query.number));
  }

  /** The sums of a return being chosen (the goods given at today's price); writes nothing. */
  @Post('quote')
  @HttpCode(200)
  @RequirePermission(WORK)
  @ApiOkResponse({ type: OfficeReturnQuoteDto })
  async quote(@Body() body: OfficeReturnRequestDto): Promise<OfficeReturnQuoteDto> {
    const quote = await this.returns.quote(inputOf(body));
    return {
      returned: quote.returned.map(lineDto),
      given: quote.given.map(lineDto),
      returnedTotal: quote.returnedTotal.toFixed(MONEY),
      givenTotal: quote.givenTotal.toFixed(MONEY),
      difference: quote.difference.toFixed(MONEY),
    };
  }

  @Get()
  @RequirePermission(WORK)
  @ApiOkResponse({ type: OfficeReturnPageDto })
  async list(@Query() query: OfficeReturnListQueryDto): Promise<OfficeReturnPageDto> {
    const page = await this.returns.list(query);
    return { data: page.data.map(rowDto), nextCursor: page.nextCursor };
  }

  /** «Буцаалт хийх»: the goods, the entry and the cash voucher at once. */
  @Post()
  @RequirePermission(WORK)
  @Idempotent()
  @ApiOkResponse({ type: OfficeReturnDetailDto })
  async create(
    @CurrentUser() ctx: AuthContext,
    @Body() body: OfficeReturnRequestDto,
  ): Promise<OfficeReturnDetailDto> {
    const id = await this.returns.create(ctx, inputOf(body));
    return detailDto(await this.returns.get(id));
  }

  @Get(':id')
  @RequirePermission(WORK)
  @ApiOkResponse({ type: OfficeReturnDetailDto })
  async get(@Param('id', ParseIntPipe) id: number): Promise<OfficeReturnDetailDto> {
    return detailDto(await this.returns.get(id));
  }
}
