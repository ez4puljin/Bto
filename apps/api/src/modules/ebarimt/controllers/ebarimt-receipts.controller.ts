import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import type { Permission } from '@tugeel/shared/auth';
import { AppError } from '../../../common/errors/app-error';
import { Authenticated, type AuthContext, CurrentUser, RequirePermission } from '../../identity';
import {
  EbarimtCancelResolveDto,
  EbarimtOrderPrintListDto,
  EbarimtOrderPrintRequestDto,
  EbarimtPrintableReceiptDto,
  EbarimtReceiptAttentionDto,
  EbarimtReceiptDetailDto,
  EbarimtReceiptDto,
  EbarimtReceiptListQueryDto,
  EbarimtReceiptPageDto,
  EbarimtReceiptResolveDto,
} from '../dto/ebarimt.dto';
import { EbarimtRelayService } from '../services/ebarimt-relay.service';
import {
  EbarimtReceiptsService,
  type ReceiptDetail,
  type ReceiptView,
} from '../services/ebarimt-receipts.service';

const READ: Permission = 'finance.read';
/** «НӨАТ-ын баримт» alone, without the rest of «Санхүү» (ADR-0344). */
const EBARIMT_READ: Permission = 'finance.ebarimt.read';
const MANAGE = 'finance.invoices.manage';
/** Whoever reads an order prints its sales document, and with it the order's receipt (ADR-0352). */
const ORDER_READ: Permission = 'sales.orders.read';

/**
 * `@RequirePermission` asks for every right it lists; reading and printing a receipt takes either
 * `finance.read` or `finance.ebarimt.read` (ADR-0344), so those routes are `@Authenticated()` and
 * check here.
 */
function requireReader(ctx: AuthContext): void {
  if (!ctx.permissions.has(READ) && !ctx.permissions.has(EBARIMT_READ)) {
    throw new AppError('FORBIDDEN', 'none of the rights this route takes', {
      reason: 'PERMISSION',
      permission: EBARIMT_READ,
    });
  }
}

export const toReceiptDto = (view: ReceiptView): EbarimtReceiptDto => ({
  id: view.id,
  sourceSystem: view.sourceSystem,
  sourceDocType: view.sourceDocType,
  sourceDocId: view.sourceDocId,
  docNumber: view.docNumber,
  orderNumber: view.orderNumber,
  buyerName: view.buyerName,
  receiptType: view.receiptType,
  status: view.status,
  errorCode: view.errorCode,
  message: view.message,
  customerTin: view.customerTin,
  consumerNo: view.consumerNo,
  total: view.total.toFixed(2),
  vatTotal: view.vatTotal.toFixed(2),
  cityTaxTotal: view.cityTaxTotal.toFixed(2),
  attempt: view.attempt,
  claimedAt: view.claimedAt?.toISOString() ?? null,
  claimedNodeCode: view.claimedNodeCode,
  ddtd: view.ddtd,
  posapiDate: view.posapiDate,
  issuedAt: view.issuedAt?.toISOString() ?? null,
  inactiveId: view.inactiveId,
  cancelStatus: view.cancelStatus,
  cancelReason: view.cancelReason,
  cancelMessage: view.cancelMessage,
  cancelledAt: view.cancelledAt?.toISOString() ?? null,
  printable: view.printable,
  createdAt: view.createdAt.toISOString(),
});

export const toReceiptDetailDto = (detail: ReceiptDetail): EbarimtReceiptDetailDto => ({
  ...toReceiptDto(detail),
  lines: detail.lines,
  payments: detail.payments,
  merchantTin: detail.merchantTin,
  merchantName: detail.merchantName,
});

/**
 * «Санхүү → e-Barimt баримт» (ADR-0185): the wholesale receipts with their state, the accountant's
 * decision on one PosAPI left unanswered, and the print. Preparing one again after an ERROR is the
 * source document's route (`POST /invoices/:id/ebarimt`): only its owner can rebuild the request.
 */
@ApiTags('ebarimt')
@Controller('ebarimt/receipts')
export class EbarimtReceiptsController {
  constructor(
    private readonly receipts: EbarimtReceiptsService,
    private readonly relay: EbarimtRelayService,
  ) {}

  @Get()
  @Authenticated()
  @ApiOkResponse({ type: EbarimtReceiptPageDto })
  async list(
    @CurrentUser() ctx: AuthContext,
    @Query() query: EbarimtReceiptListQueryDto,
  ): Promise<EbarimtReceiptPageDto> {
    requireReader(ctx);
    const page = await this.receipts.list(query);
    return { data: page.data.map(toReceiptDto), nextCursor: page.nextCursor };
  }

  /**
   * The receipts of orders for their sales documents (owner 2026-12-14, ADR-0352): the e-Barimt
   * receipt with its lottery and QR prints on the order's own document, for whoever may read the
   * order. A POST, never cached, like the print of one receipt.
   */
  @Post('orders/print')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @Authenticated()
  @ApiOkResponse({ type: EbarimtOrderPrintListDto })
  async printForOrders(
    @CurrentUser() ctx: AuthContext,
    @Body() body: EbarimtOrderPrintRequestDto,
  ): Promise<EbarimtOrderPrintListDto> {
    if (!ctx.permissions.has(ORDER_READ)) requireReader(ctx);
    const found = await this.receipts.printableForOrders(body.orderNumbers);
    return {
      data: found.map((row) => ({
        orderNumber: row.orderNumber,
        status: row.status,
        printable: row.printable
          ? {
              receipt: toReceiptDetailDto(row.printable.receipt),
              secrets: row.printable.secrets,
              copy: row.printable.copy,
            }
          : null,
      })),
    };
  }

  // Declared before the routes of one receipt, so `attention` is never read as an id.
  @Get('attention')
  @Authenticated()
  @ApiOkResponse({ type: EbarimtReceiptAttentionDto })
  async attention(@CurrentUser() ctx: AuthContext): Promise<EbarimtReceiptAttentionDto> {
    requireReader(ctx);
    const seen = this.relay.lastSeen();
    return {
      ...(await this.receipts.attention()),
      relaySeenAt: seen?.at.toISOString() ?? null,
      relayNodeCode: seen?.nodeCode ?? null,
    };
  }

  @Get(':id')
  @Authenticated()
  @ApiOkResponse({ type: EbarimtReceiptDetailDto })
  async get(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<EbarimtReceiptDetailDto> {
    requireReader(ctx);
    return toReceiptDetailDto(await this.receipts.get(id));
  }

  /**
   * The receipt to print. A POST: the first call hands out the lottery and the QR data and forgets
   * them (ADR-0185 #6); every later one answers a copy. Never cached.
   */
  @Post(':id/print')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @Authenticated()
  @ApiOkResponse({ type: EbarimtPrintableReceiptDto })
  async print(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<EbarimtPrintableReceiptDto> {
    requireReader(ctx);
    const printable = await this.receipts.printable(id);
    return {
      receipt: toReceiptDetailDto(printable.receipt),
      secrets: printable.secrets,
      copy: printable.copy,
    };
  }

  @Post(':id/resolve')
  @HttpCode(200)
  @RequirePermission(MANAGE)
  @ApiOkResponse({ type: EbarimtReceiptDetailDto })
  async resolve(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: EbarimtReceiptResolveDto,
  ): Promise<EbarimtReceiptDetailDto> {
    return toReceiptDetailDto(await this.receipts.resolve(ctx, id, body));
  }

  @Post(':id/cancel-resolve')
  @HttpCode(200)
  @RequirePermission(MANAGE)
  @ApiOkResponse({ type: EbarimtReceiptDetailDto })
  async resolveCancel(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: EbarimtCancelResolveDto,
  ): Promise<EbarimtReceiptDetailDto> {
    return toReceiptDetailDto(await this.receipts.resolveCancel(ctx, id, body.outcome));
  }
}
