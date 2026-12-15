import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Post, Query } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Decimal } from '@tugeel/shared/money';
import {
  type AuthContext,
  CurrentUser,
  IdempotencyKey,
  Idempotent,
  RequirePermission,
} from '../../identity';
import {
  CreditNoteDetailDto,
  CreditNoteListQueryDto,
  CreditNotePageDto,
  CreditNoteRequestDto,
  InvoiceDetailDto,
  InvoiceListQueryDto,
  InvoicePageDto,
  PaymentDeletedDto,
  PaymentDetailDto,
  PaymentListQueryDto,
  PaymentPageDto,
  PaymentRequestDto,
  VatWaiverReverseRequestDto,
  VoidRequestDto,
} from '../dto/finance.dto';
import { CreditNotesService } from '../services/credit-notes.service';
import { EbarimtReceiptDto, toReceiptDto } from '../../ebarimt';
import { InvoiceEbarimtService } from '../services/invoice-ebarimt.service';
import { InvoiceQueryService } from '../services/invoice-query.service';
import { InvoicingService } from '../services/invoicing.service';
import { PaymentsService } from '../services/payments.service';
import { type InvoiceVatFacts, VatWaiversService } from '../services/vat-waivers.service';
import {
  creditNoteDetailDto,
  creditNoteDto,
  invoiceDetailDto,
  invoiceDto,
  paymentDetailDto,
  paymentDto,
} from './mappers';

const READ = 'finance.read';
const INVOICES = 'finance.invoices.manage';
const PAYMENTS = 'finance.payments.record';
const VAT_WAIVER = 'finance.vat_waiver.manage';

/** Invoices (ADR-0060 #3): issued by the sale, read here, voided by the accountant. */
@ApiTags('finance')
@Controller('invoices')
export class InvoicesController {
  constructor(
    private readonly query: InvoiceQueryService,
    private readonly invoicing: InvoicingService,
    private readonly ebarimt: InvoiceEbarimtService,
    private readonly waivers: VatWaiversService,
  ) {}

  @Get()
  @RequirePermission(READ)
  @ApiOkResponse({ type: InvoicePageDto })
  async list(
    @CurrentUser() ctx: AuthContext,
    @Query() query: InvoiceListQueryDto,
  ): Promise<InvoicePageDto> {
    const page = await this.query.list(ctx, query);
    const vat = await this.waivers.factsOf(page.data);
    return {
      data: page.data.map((invoice) => invoiceDto(invoice, factsFor(vat, invoice.id))),
      nextCursor: page.nextCursor,
      total: page.total,
    };
  }

  @Get(':id')
  @RequirePermission(READ)
  @ApiOkResponse({ type: InvoiceDetailDto })
  get(@Param('id', ParseIntPipe) id: number): Promise<InvoiceDetailDto> {
    return this.detail(id);
  }

  /**
   * «НӨАТ хасуулах» (ADR-0240): the customer takes no VAT receipt for this invoice and the
   * receivable falls by the waiver's percent of it, in one entry. 409 `INVOICE_STATE_INVALID` with
   * `status` VOID, VAT_WAIVED, NOTHING_LEFT or B2B_RECEIPT when it cannot be waived.
   */
  @Post(':id/vat-waiver')
  @HttpCode(200)
  @RequirePermission(VAT_WAIVER)
  @Idempotent()
  @ApiOkResponse({ type: InvoiceDetailDto })
  async waiveVat(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<InvoiceDetailDto> {
    await this.waivers.waive(ctx, id);
    return this.detail(id);
  }

  /** «Буцаах» (ADR-0240 #5): the waiver's entry is reversed and the invoice takes VAT again. */
  @Post(':id/vat-waiver/reverse')
  @HttpCode(200)
  @RequirePermission(VAT_WAIVER)
  @Idempotent()
  @ApiOkResponse({ type: InvoiceDetailDto })
  async reverseVatWaiver(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: VatWaiverReverseRequestDto,
  ): Promise<InvoiceDetailDto> {
    await this.waivers.reverse(ctx, id, body.reason ?? null);
    return this.detail(id);
  }

  /**
   * «Дахин бэлтгэх» (ADR-0185): an invoice's e-Barimt receipt in ERROR is built again from the
   * invoice and waits for the store edge. Not idempotent-keyed: it creates no document.
   */
  @Post(':id/ebarimt')
  @HttpCode(200)
  @RequirePermission(INVOICES)
  @ApiOkResponse({ type: EbarimtReceiptDto })
  async prepareReceipt(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<EbarimtReceiptDto> {
    return toReceiptDto(await this.ebarimt.retry(ctx, id));
  }

  @Post(':id/void')
  @HttpCode(200)
  @RequirePermission(INVOICES)
  @Idempotent()
  @ApiOkResponse({ type: InvoiceDetailDto })
  async void(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: VoidRequestDto,
  ): Promise<InvoiceDetailDto> {
    await this.invoicing.void(ctx, id, body.reason);
    return this.detail(id);
  }

  private async detail(id: number): Promise<InvoiceDetailDto> {
    const invoice = await this.query.get(id);
    const vat = await this.waivers.factsOf([invoice]);
    return invoiceDetailDto(invoice, await this.ebarimt.stateOf(id), factsFor(vat, id));
  }
}

function factsFor(facts: Map<number, InvoiceVatFacts>, invoiceId: number): InvoiceVatFacts {
  const own = facts.get(invoiceId);
  if (!own) throw new Error(`no VAT facts for invoice ${invoiceId}`);
  return own;
}

/** Credit notes (ADR-0060 #6): goods back, the receivable reduced. */
@ApiTags('finance')
@Controller('credit-notes')
export class CreditNotesController {
  constructor(private readonly notes: CreditNotesService) {}

  @Get()
  @RequirePermission(READ)
  @ApiOkResponse({ type: CreditNotePageDto })
  async list(@Query() query: CreditNoteListQueryDto): Promise<CreditNotePageDto> {
    const page = await this.notes.list(query);
    return { data: page.data.map(creditNoteDto), nextCursor: page.nextCursor };
  }

  @Get(':id')
  @RequirePermission(READ)
  @ApiOkResponse({ type: CreditNoteDetailDto })
  async get(@Param('id', ParseIntPipe) id: number): Promise<CreditNoteDetailDto> {
    return creditNoteDetailDto(await this.notes.get(id));
  }

  @Post()
  @RequirePermission(INVOICES)
  @Idempotent()
  @ApiCreatedResponse({ type: CreditNoteDetailDto })
  async create(
    @CurrentUser() ctx: AuthContext,
    @Body() body: CreditNoteRequestDto,
  ): Promise<CreditNoteDetailDto> {
    return creditNoteDetailDto(
      await this.notes.create(ctx, {
        invoiceId: body.invoiceId,
        reason: body.reason,
        noteDate: body.noteDate ?? null,
        warehouseId: body.warehouseId ?? null,
        binId: body.binId ?? null,
        lines: body.lines.map((line) => ({
          invoiceLineId: line.invoiceLineId,
          qty: new Decimal(line.qty),
        })),
      }),
    );
  }
}

/** The vouchers of the cash and bank books (ADR-0060 #5). */
@ApiTags('finance')
@Controller('payments')
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Get()
  @RequirePermission(READ)
  @ApiOkResponse({ type: PaymentPageDto })
  async list(
    @CurrentUser() ctx: AuthContext,
    @Query() query: PaymentListQueryDto,
  ): Promise<PaymentPageDto> {
    const page = await this.payments.list(ctx, query);
    return { data: page.data.map(paymentDto), nextCursor: page.nextCursor, total: page.total };
  }

  @Get(':id')
  @RequirePermission(READ)
  @ApiOkResponse({ type: PaymentDetailDto })
  async get(@Param('id', ParseIntPipe) id: number): Promise<PaymentDetailDto> {
    return paymentDetailDto(await this.payments.get(id));
  }

  @Post()
  @RequirePermission(PAYMENTS)
  @Idempotent()
  @ApiCreatedResponse({ type: PaymentDetailDto })
  async record(
    @CurrentUser() ctx: AuthContext,
    @Body() body: PaymentRequestDto,
    @IdempotencyKey() key?: string,
  ): Promise<PaymentDetailDto> {
    return paymentDetailDto(
      await this.payments.record(ctx, {
        kind: body.kind,
        moneyAccountId: body.moneyAccountId,
        customerId: body.customerId ?? null,
        glAccountId: body.glAccountId ?? null,
        amount: new Decimal(body.amount),
        paidOn: body.paidOn,
        description: body.description ?? null,
        reference: body.reference ?? null,
        counterpartyName: body.counterpartyName ?? null,
        collectedBy: body.collectedBy ?? null,
        allocations: body.allocations?.map((allocation) => ({
          invoiceId: allocation.invoiceId,
          amount: new Decimal(allocation.amount),
        })),
        key: key ?? null,
      }),
    );
  }

  @Post(':id/void')
  @HttpCode(200)
  @RequirePermission(PAYMENTS)
  @Idempotent()
  @ApiOkResponse({ type: PaymentDetailDto })
  async void(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: VoidRequestDto,
  ): Promise<PaymentDetailDto> {
    return paymentDetailDto(await this.payments.void(ctx, id, body.reason));
  }

  /**
   * ADR-0362 #10: a posted voucher deleted for good. Nothing is reversed, the invoices it settled
   * are open again, and a whole copy waits in «Архив».
   */
  @Post(':id/delete')
  @HttpCode(200)
  @RequirePermission(PAYMENTS)
  @ApiOkResponse({ type: PaymentDeletedDto })
  remove(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: VoidRequestDto,
  ): Promise<PaymentDeletedDto> {
    return this.payments.remove(ctx, id, body.reason);
  }
}
