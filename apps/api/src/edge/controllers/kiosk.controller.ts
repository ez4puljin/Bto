import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Decimal } from '@tugeel/shared/money';
import type {
  EdgeBarcodeHit,
  EdgeCardAttempt,
  EdgeDeviceInfo,
  EdgeEbarimtQueue,
  EdgeHealth,
  EdgeLinkState,
  EdgeTillChoice,
  EdgeApprovalAskView,
  EdgeApprovalCode,
  EdgeLoginResponse,
  EdgePinChangeResponse,
  EdgeCartLine,
  EdgeCustomer,
  EdgeMember,
  EdgeVoucher,
  EdgeDaySummary,
  EdgePairResponse,
  EdgeParkedBasket,
  EdgePrintableReceipt,
  EdgeProductHit,
  EdgeQpayInvoice,
  EdgeQuickGroup,
  EdgeQuoteResponse,
  EdgeReceipt,
  EdgeReturnSale,
  EdgeSaleListItem,
  EdgeSession,
  EdgeShiftSummary,
  EdgeSupervisor,
  EdgeTaxpayer,
  EdgeVoidResponse,
  PosapiInfoWire,
} from '@tugeel/shared/pos';
import { receiptLayoutFor } from '@tugeel/shared/pos';
import { businessDate } from '@tugeel/shared/time';
import { eq } from 'drizzle-orm';
import type { Response as ExpressResponse } from 'express';
import { AppError } from '../../common/errors/app-error';
import { EdgeConfig } from '../config/edge-env';
import { EDGE_DB, type EdgeDb } from '../db/edge-db';
import { edgeState } from '../db/schema';
import {
  ApprovalAskDto,
  ApprovalDto,
  CardAttemptDto,
  CardAttemptResultDto,
  CardLookupDto,
  CardSettlementDto,
  DiscardParkedDto,
  EbarimtResolveDto,
  EbarimtSendDataDto,
  LoginDto,
  LinkDto,
  OpenDto,
  PairDto,
  ParkDto,
  PinChangeDto,
  QpayInvoiceDto,
  QuoteDto,
  ReturnDto,
  ReturnSaleQueryDto,
  DayCountRequestDto,
  DayQueryDto,
  MemberPinDto,
  MemberQueryDto,
  SaleDto,
  SearchQueryDto,
  ShiftCloseDto,
  ShiftOpenDto,
  TaxpayerQueryDto,
  VoidDto,
} from '../dto/kiosk.dto';
import { EbarimtService } from '../ebarimt/ebarimt.service';
import { CashierPhotosService } from '../services/cashier-photos.service';
import { TaxpayerClient } from '../ebarimt/taxpayer.client';
import {
  cashierOf,
  DeviceOnly,
  EdgePublic,
  Kiosk,
  type KioskContext,
  KioskGuard,
} from '../guards/kiosk.guard';
import { ApprovalAsksService } from '../services/approval-asks.service';
import { CardAttemptsService } from '../services/card-attempts.service';
import { QpayRelayService } from '../services/qpay-relay.service';
import { CheckoutService } from '../services/checkout.service';
import { CreditGate } from '../services/credit-gate.service';
import { CustomerStore } from '../services/customer.store';
import { LoyaltyStore } from '../services/loyalty.store';
import { VoucherStore } from '../services/voucher.store';
import { TillRecordsService } from '../services/till-records.service';
import { DevicesService } from '../services/devices.service';
import { EdgeLinkService } from '../services/edge-link.service';
import { SyncRunner } from '../services/sync.runner';
import { KioskAuthService } from '../services/kiosk-auth.service';
import { OutboxService } from '../services/outbox.service';
import { EdgeParkedService } from '../services/parked.service';
import { EdgeReturnsService } from '../services/returns.service';
import { EdgeShiftsService } from '../services/shifts.service';
import { SnapshotStore, tillPaymentTypesOf, tillSettingsOf } from '../services/snapshot.store';
import { EdgeVoidsService } from '../services/voids.service';

/** The centre counts as reachable when the last call to it worked within this long. */
const REACHABLE_MS = 120_000;

/**
 * Whose records a till's lists show (owner 2026-12-08): a cashier only their own sales and card
 * charges; a supervisor (`pos.till.supervise`: the senior cashier, the admin) the whole till's.
 */
const ownOnly = (kiosk: KioskContext): number | null => {
  const cashier = cashierOf(kiosk);
  return cashier.supervisor ? null : cashier.userId;
};

/**
 * What the till's browser calls (ADR-0067; the shapes are in @tugeel/shared/pos): health and
 * pairing without a device, the cashier list and the PIN with a device, everything else with a
 * cashier's session too.
 */
@Controller()
@UseGuards(KioskGuard)
export class KioskController {
  constructor(
    @Inject(EDGE_DB) private readonly db: EdgeDb,
    private readonly config: EdgeConfig,
    private readonly store: SnapshotStore,
    private readonly outbox: OutboxService,
    private readonly devices: DevicesService,
    private readonly auth: KioskAuthService,
    private readonly shifts: EdgeShiftsService,
    private readonly checkout: CheckoutService,
    private readonly voids: EdgeVoidsService,
    private readonly parked: EdgeParkedService,
    private readonly returns: EdgeReturnsService,
    private readonly ebarimt: EbarimtService,
    private readonly taxpayers: TaxpayerClient,
    private readonly customers: CustomerStore,
    private readonly credit: CreditGate,
    private readonly vouchers: VoucherStore,
    private readonly loyalty: LoyaltyStore,
    private readonly records: TillRecordsService,
    private readonly link: EdgeLinkService,
    private readonly sync: SyncRunner,
    private readonly photos: CashierPhotosService,
    private readonly cards: CardAttemptsService,
    private readonly qpay: QpayRelayService,
    private readonly asks: ApprovalAsksService,
  ) {}

  /** ADR-0136: whether this edge knows its centre (the kiosk's first screen asks). */
  @Get('link')
  @EdgePublic()
  linkState(): EdgeLinkState {
    return this.link.state();
  }

  /**
   * ADR-0136: links a new edge with an admin's code (or again after the centre refused its token);
   * the first snapshot is pulled at once so the tills can pair.
   */
  @Post('link')
  @HttpCode(200)
  @EdgePublic()
  async linkEdge(@Body() body: LinkDto): Promise<EdgeLinkState> {
    const state = await this.link.linkWith(body);
    void this.sync.pullOnce().catch(() => undefined);
    return state;
  }

  @Get('health')
  @EdgePublic()
  async health(): Promise<EdgeHealth> {
    // Only the contact facts: the row also holds the snapshot and the feeds (megabytes of JSON),
    // and every POS asks this every 10 seconds.
    const [state] = await this.db
      .select({
        lastContactAt: edgeState.lastContactAt,
        lastError: edgeState.lastError,
        pulledAt: edgeState.pulledAt,
        lastPushAt: edgeState.lastPushAt,
      })
      .from(edgeState)
      .where(eq(edgeState.id, 1));
    const loaded = this.store.peek();
    const contact = state?.lastContactAt?.getTime() ?? 0;
    return {
      status: 'ok',
      version: this.config.get('APP_VERSION'),
      node: loaded ? { code: loaded.snapshot.node.code, name: loaded.snapshot.node.name } : null,
      snapshot: {
        version: loaded?.snapshot.version ?? null,
        pulledAt: this.store.lastPulledAt()?.toISOString() ?? null,
        products: loaded?.snapshot.products.length ?? 0,
      },
      central: {
        reachable: !state?.lastError && Date.now() - contact < REACHABLE_MS,
        lastPullAt: state?.pulledAt?.toISOString() ?? null,
        lastPushAt: state?.lastPushAt?.toISOString() ?? null,
      },
      outbox: await this.outbox.counts(),
      ebarimt: await this.ebarimt.summary(),
    };
  }

  @Post('pair')
  @HttpCode(200)
  @EdgePublic()
  async pair(
    @Body() body: PairDto,
    @Headers('user-agent') userAgent: string | undefined,
  ): Promise<EdgePairResponse> {
    const { token, till } = await this.devices.pair(
      body.tillCode,
      body.pairingCode,
      userAgent ?? null,
    );
    return { deviceToken: token, till };
  }

  /** ADR-0138: the active POS of this edge, for the kiosk's start page (`…:7400`). */
  @Get('tills')
  @EdgePublic()
  tills(): EdgeTillChoice[] {
    return [...(this.store.peek()?.tills.values() ?? [])]
      .filter((till) => till.status === 'ACTIVE')
      .map((till) => ({ code: till.code, name: till.name }))
      .sort((a, b) => a.code.localeCompare(b.code, 'mn'));
  }

  /** ADR-0138: a browser that opened `…:7400/K1` is bound to К1 without a code. */
  @Post('open')
  @HttpCode(200)
  @EdgePublic()
  async open(
    @Body() body: OpenDto,
    @Headers('user-agent') userAgent: string | undefined,
  ): Promise<EdgePairResponse> {
    const { token, till } = await this.devices.open(body.tillCode, userAgent ?? null);
    return { deviceToken: token, till };
  }

  /**
   * A cashier's card photo for the sign-in screen (owner 2026-11-17). Public like the centre's
   * file it copies, so an <img> loads it; 404 shows the initial instead.
   */
  @Get('cashiers/:userId/photo')
  @EdgePublic()
  async cashierPhoto(
    @Param('userId', ParseIntPipe) userId: number,
    @Res() response: ExpressResponse,
  ): Promise<void> {
    const photo = await this.photos.photoOf(userId);
    if (!photo) {
      response.status(404).end();
      return;
    }
    response
      .status(200)
      .type(photo.contentType)
      .set('cache-control', 'private, max-age=300')
      .set('x-content-type-options', 'nosniff')
      .send(photo.bytes);
  }

  @Get('device')
  @DeviceOnly()
  device(@Kiosk() kiosk: KioskContext): EdgeDeviceInfo {
    const loaded = this.store.get();
    const till = loaded.tills.get(kiosk.device.tillCode);
    return {
      till: { code: kiosk.device.tillCode, name: till?.name ?? kiosk.device.tillCode },
      cashiers: this.auth.cashiers(kiosk.device.tillCode),
      companyName: loaded.snapshot.company.name,
    };
  }

  @Post('auth/pin')
  @HttpCode(200)
  @DeviceOnly()
  login(@Kiosk() kiosk: KioskContext, @Body() body: LoginDto): Promise<EdgeLoginResponse> {
    return this.auth.login(kiosk.device, body.userId, body.pin);
  }

  /** Sessions are signed, not stored: the kiosk forgets its token; this only says it is gone. */
  @Post('auth/logout')
  @HttpCode(204)
  logout(): void {
    return undefined;
  }

  @Get('session')
  async session(@Kiosk() kiosk: KioskContext): Promise<EdgeSession> {
    const loaded = this.store.get();
    const shift = await this.shifts.current(kiosk.device.tillCode);
    const till = loaded.tills.get(kiosk.device.tillCode);
    return {
      till: {
        ...(till ? { id: till.id } : {}),
        code: kiosk.device.tillCode,
        name: till?.name ?? kiosk.device.tillCode,
      },
      cashier: cashierOf(kiosk),
      // ADR-0346: the signed-in cashier's own figures; each cashier counts their own cash.
      shift: shift ? await this.shifts.summary(shift, cashierOf(kiosk)) : null,
      businessDate: businessDate(),
      companyName: loaded.snapshot.company.name,
      // ADR-0289: the till's own rule and payment types over the store's.
      approvalRequired: tillSettingsOf(loaded, kiosk.device.tillCode).supervisorRequired,
      paymentTypes: tillPaymentTypesOf(loaded, kiosk.device.tillCode),
      receiptLayouts: {
        SALE: receiptLayoutFor(loaded.snapshot.receiptTemplates, 'SALE', till?.saleTemplateId),
        RETURN: receiptLayoutFor(
          loaded.snapshot.receiptTemplates,
          'RETURN',
          till?.returnTemplateId,
        ),
      },
    };
  }

  /**
   * ADR-0360: «ПИН солих» on the till's menu: the signed-in cashier's own new PIN, changed at the
   * centre; the snapshot is pulled at once so the new PIN signs in at this edge (`live`).
   */
  @Post('auth/pin-change')
  @HttpCode(200)
  async changePin(
    @Kiosk() kiosk: KioskContext,
    @Body() body: PinChangeDto,
  ): Promise<EdgePinChangeResponse> {
    const changed = await this.auth.changePin(
      kiosk.device,
      cashierOf(kiosk),
      body.oldPin,
      body.newPin,
    );
    const pulled = await this.sync.pullOnce().catch(() => 'failed' as const);
    return { pinSetAt: changed.pinSetAt, live: pulled !== 'failed' };
  }

  /** ADR-0294: the senior cashier's one-minute void code, on the till's own menu. */
  @Get('approval-code')
  approvalCode(@Kiosk() kiosk: KioskContext): Promise<EdgeApprovalCode> {
    return this.auth.approvalCode(cashierOf(kiosk));
  }

  /** Owner 2026-12-08: a void asked of the senior cashiers' tills instead of the code. */
  @Post('approval-asks')
  @HttpCode(200)
  askApproval(@Kiosk() kiosk: KioskContext, @Body() body: ApprovalAskDto): EdgeApprovalAskView {
    return this.asks.create(kiosk.device.tillCode, cashierOf(kiosk), body);
  }

  /** The senior cashier's till: the other tills' open requests. */
  @Get('approval-asks/pending')
  pendingAsks(@Kiosk() kiosk: KioskContext): EdgeApprovalAskView[] {
    const approver = cashierOf(kiosk);
    return this.asks.pending(approver, (till) => this.auth.approvesAt(approver.userId, till));
  }

  /** The asking till follows its request. */
  @Get('approval-asks/:id')
  approvalAsk(
    @Kiosk() kiosk: KioskContext,
    @Param('id', ParseUUIDPipe) id: string,
  ): EdgeApprovalAskView {
    return this.asks.one(id, kiosk.device.tillCode);
  }

  @Post('approval-asks/:id/cancel')
  @HttpCode(200)
  cancelAsk(@Kiosk() kiosk: KioskContext, @Param('id', ParseUUIDPipe) id: string): { ok: true } {
    this.asks.cancel(id, kiosk.device.tillCode);
    return { ok: true };
  }

  @Post('approval-asks/:id/approve')
  @HttpCode(200)
  approveAsk(
    @Kiosk() kiosk: KioskContext,
    @Param('id', ParseUUIDPipe) id: string,
  ): EdgeApprovalAskView {
    const approver = cashierOf(kiosk);
    return this.asks.decide(id, approver, true, (till) =>
      this.auth.approvesAt(approver.userId, till),
    );
  }

  @Post('approval-asks/:id/decline')
  @HttpCode(200)
  declineAsk(
    @Kiosk() kiosk: KioskContext,
    @Param('id', ParseUUIDPipe) id: string,
  ): EdgeApprovalAskView {
    const approver = cashierOf(kiosk);
    return this.asks.decide(id, approver, false, (till) =>
      this.auth.approvesAt(approver.userId, till),
    );
  }

  @Post('shifts/open')
  @HttpCode(200)
  openShift(@Kiosk() kiosk: KioskContext, @Body() body: ShiftOpenDto): Promise<EdgeShiftSummary> {
    return this.shifts.open(
      kiosk.device.tillCode,
      cashierOf(kiosk),
      new Decimal(body.openingFloat),
    );
  }

  @Post('shifts/close')
  @HttpCode(200)
  closeShift(@Kiosk() kiosk: KioskContext, @Body() body: ShiftCloseDto): Promise<EdgeShiftSummary> {
    return this.shifts.close(kiosk.device.tillCode, {
      countedCash: new Decimal(body.countedCash),
      floatKept: new Decimal(body.floatKept),
      note: body.note?.trim() || null,
    });
  }

  @Get('products/search')
  search(@Kiosk() kiosk: KioskContext, @Query() query: SearchQueryDto): EdgeProductHit[] {
    return this.checkout.search(query.q, kiosk.device.tillCode);
  }

  @Get('products/barcode/:code')
  barcode(@Kiosk() kiosk: KioskContext, @Param('code') code: string): EdgeBarcodeHit {
    return this.checkout.barcode(code, kiosk.device.tillCode);
  }

  @Post('quote')
  @HttpCode(200)
  quote(@Kiosk() kiosk: KioskContext, @Body() body: QuoteDto): Promise<EdgeQuoteResponse> {
    return this.checkout.quoteWithCodes(body.lines, body.codes ?? [], kiosk.device.tillCode);
  }

  /** ADR-0110: a scanned or typed coupon or partner voucher, as the till may take it today. */
  @Get('vouchers/:code')
  voucher(@Param('code') code: string): Promise<EdgeVoucher> {
    return this.vouchers.check(code);
  }

  @Post('sales')
  @HttpCode(200)
  async sell(@Kiosk() kiosk: KioskContext, @Body() body: SaleDto): Promise<EdgePrintableReceipt> {
    const receipt = await this.checkout.sell(kiosk.device.tillCode, cashierOf(kiosk), body);
    return this.ebarimt.afterCommit(kiosk.device.tillCode, receipt.clientId);
  }

  // ADR-0290: QPay. The centre makes and checks the invoice; the kiosk polls this edge only.

  /** A QPay invoice of the amount on the till's QPay type; online only. */
  @Post('qpay/invoices')
  @HttpCode(200)
  createQpay(@Kiosk() kiosk: KioskContext, @Body() body: QpayInvoiceDto): Promise<EdgeQpayInvoice> {
    return this.qpay.create(kiosk.device.tillCode, cashierOf(kiosk), body);
  }

  /** The till's PAID invoices no sale has used: the payment dialog offers them again. */
  @Get('qpay/unused')
  qpayUnused(@Kiosk() kiosk: KioskContext): Promise<EdgeQpayInvoice[]> {
    return this.qpay.unused(kiosk.device.tillCode);
  }

  /** The invoice as the centre keeps it (polled every 2 s; QPay is not asked). */
  @Get('qpay/invoices/:clientId')
  qpayInvoice(
    @Kiosk() kiosk: KioskContext,
    @Param('clientId', ParseUUIDPipe) clientId: string,
  ): Promise<EdgeQpayInvoice> {
    return this.qpay.status(kiosk.device.tillCode, clientId);
  }

  /** «Шалгах»: one payment check at QPay now (at most every 5 s). */
  @Post('qpay/invoices/:clientId/check')
  @HttpCode(200)
  checkQpay(
    @Kiosk() kiosk: KioskContext,
    @Param('clientId', ParseUUIDPipe) clientId: string,
  ): Promise<EdgeQpayInvoice> {
    return this.qpay.check(kiosk.device.tillCode, clientId);
  }

  /** «Цуцлах»: an unpaid invoice is cancelled; a paid one is refused. */
  @Post('qpay/invoices/:clientId/cancel')
  @HttpCode(200)
  cancelQpay(
    @Kiosk() kiosk: KioskContext,
    @Param('clientId', ParseUUIDPipe) clientId: string,
  ): Promise<EdgeQpayInvoice> {
    return this.qpay.cancel(kiosk.device.tillCode, clientId);
  }

  // ADR-0208: the bank card terminal. The browser asks the terminal; the edge keeps the record.

  /** Written before the terminal is asked; refused while the till's last charge has no answer. */
  @Post('card-attempts')
  @HttpCode(200)
  beginCard(@Kiosk() kiosk: KioskContext, @Body() body: CardAttemptDto): Promise<EdgeCardAttempt> {
    return this.cards.begin(kiosk.device.tillCode, cashierOf(kiosk), body);
  }

  /** A charge without an answer, and approved charges no sale has used yet. */
  @Get('card-attempts/open')
  openCards(@Kiosk() kiosk: KioskContext): Promise<EdgeCardAttempt[]> {
    return this.cards.open(kiosk.device.tillCode);
  }

  @Post('card-attempts/:id/result')
  @HttpCode(200)
  finishCard(
    @Kiosk() kiosk: KioskContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CardAttemptResultDto,
  ): Promise<EdgeCardAttempt> {
    return this.cards.finish(kiosk.device.tillCode, cashierOf(kiosk), id, body);
  }

  /**
   * This till's card charges and settlements of a day, newest first («Картын гүйлгээ»): a cashier
   * sees only their own, a supervisor the whole till's (owner 2026-12-08).
   */
  @Get('card-attempts')
  cardsOfDay(
    @Kiosk() kiosk: KioskContext,
    @Query() query: DayQueryDto,
  ): Promise<EdgeCardAttempt[]> {
    return this.cards.ofDay(kiosk.device.tillCode, query.day, ownOnly(kiosk));
  }

  /** What the terminal answered when asked about a charge's reference (`getLastTransaction`). */
  @Post('card-attempts/:id/lookup')
  @HttpCode(200)
  saveCardLookup(
    @Kiosk() kiosk: KioskContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CardLookupDto,
  ): Promise<EdgeCardAttempt> {
    return this.cards.saveLookup(kiosk.device.tillCode, id, body.response);
  }

  /** An approved charge given back on the terminal by hand, before a sale used it. */
  @Post('card-attempts/:id/void')
  @HttpCode(200)
  voidCard(
    @Kiosk() kiosk: KioskContext,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<EdgeCardAttempt> {
    return this.cards.voidApproved(kiosk.device.tillCode, cashierOf(kiosk), id);
  }

  /** The terminal's settlement with the bank, written before the terminal is asked. */
  @Post('card-settlements')
  @HttpCode(200)
  beginSettlement(
    @Kiosk() kiosk: KioskContext,
    @Body() body: CardSettlementDto,
  ): Promise<EdgeCardAttempt> {
    return this.cards.beginSettlement(kiosk.device.tillCode, cashierOf(kiosk), body);
  }

  /** ADR-0109: the customers a sale on credit may charge, from the feed (offline too). */
  @Get('customers')
  findCustomers(@Query() query: SearchQueryDto): Promise<EdgeCustomer[]> {
    return this.customers.find(query.q);
  }

  /** ADR-0408: one customer with what is left of its limit as the centre answers right now. */
  @Get('customers/:id')
  customer(@Param('id', ParseIntPipe) id: number): Promise<EdgeCustomer> {
    return this.credit.standing(id);
  }

  /** ADR-0112: the bonus card member of a phone, with the points this edge may spend. */
  @Get('members')
  member(@Query() query: MemberQueryDto): Promise<EdgeMember> {
    return this.loyalty.byPhoneView(query.phone);
  }

  /**
   * ADR-0112: the member's own PIN checked before the payment; the sale checks it again. Five
   * wrong ones in a row lock the card for 15 minutes.
   */
  @Post('members/:id/pin-check')
  @HttpCode(200)
  async checkMemberPin(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: MemberPinDto,
  ): Promise<{ ok: true }> {
    await this.loyalty.checkPin(id, body.pin);
    return { ok: true };
  }

  /**
   * ADR-0111: this till's sales and returns of a day, newest first: a cashier sees only their
   * own, a supervisor the whole till's (owner 2026-12-08).
   */
  @Get('sales')
  sales(@Kiosk() kiosk: KioskContext, @Query() query: DayQueryDto): Promise<EdgeSaleListItem[]> {
    return this.records.sales(kiosk.device.tillCode, query.day, query.q, ownOnly(kiosk));
  }

  /** ADR-0111: this till's day summary: money by payment type, the banknotes counted last. */
  @Get('day-summary')
  daySummary(@Kiosk() kiosk: KioskContext, @Query() query: DayQueryDto): Promise<EdgeDaySummary> {
    return this.records.daySummary(kiosk.device.tillCode, query.day);
  }

  @Post('day-summary')
  @HttpCode(200)
  countDay(
    @Kiosk() kiosk: KioskContext,
    @Body() body: DayCountRequestDto,
  ): Promise<EdgeDaySummary> {
    return this.records.count(kiosk.device.tillCode, cashierOf(kiosk), body);
  }

  /** The receipt number the sale being rung up is expected to take (owner 2026-11-04). */
  @Get('sales/next-number')
  nextNumber(@Kiosk() kiosk: KioskContext): Promise<{ number: string }> {
    return this.checkout.nextNumber(kiosk.device.tillCode);
  }

  @Get('sales/recent')
  recent(@Kiosk() kiosk: KioskContext): Promise<EdgeReceipt[]> {
    return this.checkout.recent(kiosk.device.tillCode);
  }

  // ADR-0104: quick buttons, approvals, voids, parked baskets and returns.

  @Get('quick-buttons')
  quickButtons(@Kiosk() kiosk: KioskContext): EdgeQuickGroup[] {
    return this.checkout.quickGroups(kiosk.device.tillCode);
  }

  @Get('supervisors')
  supervisors(@Kiosk() kiosk: KioskContext): EdgeSupervisor[] {
    return this.auth.supervisors(kiosk.device.tillCode);
  }

  /**
   * ADR-0110: a supervisor's PIN checked before the payment (the sale's codes); the sale checks it
   * again. A wrong PIN counts toward the lock like a sign-in.
   */
  @Post('approvals/check')
  @HttpCode(200)
  async checkApproval(
    @Kiosk() kiosk: KioskContext,
    @Body() body: ApprovalDto,
  ): Promise<{ approvedByName: string }> {
    const approver = await this.auth.approve(body, kiosk.device.tillCode);
    if (!approver) throw new AppError('POS_SUPERVISOR_REQUIRED', 'a supervisor approves this', {});
    return { approvedByName: approver.fullName };
  }

  @Post('voids')
  @HttpCode(200)
  void(@Kiosk() kiosk: KioskContext, @Body() body: VoidDto): Promise<EdgeVoidResponse> {
    return this.voids.record(kiosk.device.tillCode, cashierOf(kiosk), body);
  }

  @Get('parked')
  parkedList(@Kiosk() kiosk: KioskContext): Promise<EdgeParkedBasket[]> {
    return this.parked.list(kiosk.device.tillCode);
  }

  @Post('parked')
  @HttpCode(200)
  park(@Kiosk() kiosk: KioskContext, @Body() body: ParkDto): Promise<EdgeParkedBasket> {
    return this.parked.park(kiosk.device.tillCode, cashierOf(kiosk), body);
  }

  @Post('parked/:clientId/resume')
  @HttpCode(200)
  resume(
    @Kiosk() kiosk: KioskContext,
    @Param('clientId', ParseUUIDPipe) clientId: string,
  ): Promise<EdgeCartLine[]> {
    return this.parked.resume(kiosk.device.tillCode, clientId);
  }

  @Post('parked/:clientId/discard')
  @HttpCode(204)
  discard(
    @Kiosk() kiosk: KioskContext,
    @Param('clientId', ParseUUIDPipe) clientId: string,
    @Body() body: DiscardParkedDto,
  ): Promise<void> {
    return this.parked.discard(kiosk.device.tillCode, cashierOf(kiosk), clientId, body.approval);
  }

  @Get('returns/sale')
  returnSale(
    @Kiosk() kiosk: KioskContext,
    @Query() query: ReturnSaleQueryDto,
  ): Promise<EdgeReturnSale> {
    return this.returns.findSale(query.number, kiosk.device.tillCode);
  }

  @Post('returns')
  @HttpCode(200)
  async refund(
    @Kiosk() kiosk: KioskContext,
    @Body() body: ReturnDto,
  ): Promise<EdgePrintableReceipt> {
    const receipt = await this.returns.refund(kiosk.device.tillCode, cashierOf(kiosk), body);
    return this.ebarimt.afterCommit(kiosk.device.tillCode, receipt.clientId);
  }

  // ADR-0065: printing, the company lookup and the store PosAPI's list.

  /** A receipt to print: with its lottery and QR while the edge holds them, else a copy. */
  @Get('receipts/:clientId/print')
  print(
    @Kiosk() kiosk: KioskContext,
    @Param('clientId', ParseUUIDPipe) clientId: string,
  ): Promise<EdgePrintableReceipt> {
    return this.ebarimt.printable(kiosk.device.tillCode, clientId);
  }

  @Get('ebarimt/taxpayer')
  taxpayer(@Query() query: TaxpayerQueryDto): Promise<EdgeTaxpayer> {
    return this.taxpayers.lookup(query.no);
  }

  @Get('ebarimt/queue')
  ebarimtQueue(): Promise<EdgeEbarimtQueue> {
    return this.ebarimt.queue();
  }

  @Post('ebarimt/:id/resolve')
  @HttpCode(204)
  async resolve(
    @Kiosk() kiosk: KioskContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: EbarimtResolveDto,
  ): Promise<void> {
    const approver = await this.auth.approve(body.approval, kiosk.device.tillCode);
    await this.ebarimt.resolve(
      id,
      body.outcome,
      {
        reportMonth: body.reportMonth,
        ddtd: body.ddtd?.trim() || null,
        posapiDate: body.posapiDate?.trim() || null,
      },
      approver?.userId ?? null,
    );
  }

  @Post('ebarimt/send-data')
  @HttpCode(200)
  async sendData(
    @Kiosk() kiosk: KioskContext,
    @Body() body: EbarimtSendDataDto,
  ): Promise<PosapiInfoWire> {
    await this.auth.approve(body.approval, kiosk.device.tillCode);
    return this.ebarimt.sendData();
  }
}
