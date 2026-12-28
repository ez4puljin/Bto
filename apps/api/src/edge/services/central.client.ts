import { Injectable } from '@nestjs/common';
import type {
  RelayClaimRequest,
  RelayClaimResponse,
  RelayResultResponse,
  RelayResultWire,
} from '@tugeel/shared/mn';
import type {
  ApprovalCodeConsumedWire,
  ApprovalCodeIssuedWire,
  ApprovalCodeIssueWire,
  ApprovalCodeConsumeWire,
  CashierPinChangedWire,
  CashierPinChangeWire,
  CreditCheckRequestWire,
  CreditCheckResponseWire,
  CustomerFeedResponseWire,
  HeartbeatWire,
  QpayInvoiceCreateWire,
  QpayInvoiceWire,
  SnapshotResponseWire,
  SyncEventWire,
  SyncResponseWire,
  VoucherFeedResponseWire,
  LoyaltyFeedResponseWire,
} from '@tugeel/shared/pos';
import { EdgeConfig } from '../config/edge-env';
import { EdgeLinkService } from './edge-link.service';

/** A call to the centre that failed: no answer (offline), or an answer that is not a success. */
export class CentralError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly code: string | null,
    /** The problem's `params`, when the centre sent any. */
    readonly params: Record<string, unknown> | null = null,
  ) {
    super(message);
    this.name = 'CentralError';
  }
}

const TIMEOUT_MS = 30_000;
/**
 * ADR-0290: the centre asks QPay inside these calls; the kiosk waits. Longer than the centre's
 * slowest create (refresh 10 s + token 10 s + invoice 15 s, again after a 401: about 70 s), so a
 * slow create is not taken for an offline centre.
 */
const QPAY_TIMEOUT_MS = 75_000;
/** The centre's public files (StorageService.publicUrl): the only paths `publicFile` fetches. */
const PUBLIC_FILES_PREFIX = '/api/v1/files/public/';
const PHOTO_TIMEOUT_MS = 10_000;

/**
 * The edge's only door to the centre (ADR-0063 #4): the snapshot, the ordered documents and the
 * heartbeat, each with the node's token. Never called inside an edge transaction.
 */
@Injectable()
export class CentralClient {
  private readonly creditTimeoutMs: number;

  constructor(
    config: EdgeConfig,
    private readonly link: EdgeLinkService,
  ) {
    this.creditTimeoutMs = config.get('EDGE_CREDIT_CHECK_TIMEOUT_MS');
  }

  /** ADR-0109: the customers a till may charge, or only the version when `since` names it. */
  customers(since: string | null): Promise<CustomerFeedResponseWire> {
    const query = since ? `?since=${encodeURIComponent(since)}` : '';
    return this.call<CustomerFeedResponseWire>('GET', `/customers${query}`);
  }

  /** ADR-0110: the codes a till may take, or only the version when `since` names it. */
  vouchers(since: string | null): Promise<VoucherFeedResponseWire> {
    const query = since ? `?since=${encodeURIComponent(since)}` : '';
    return this.call<VoucherFeedResponseWire>('GET', `/vouchers${query}`);
  }

  /** ADR-0112: the bonus card's members and tiers, or only the version when `since` names it. */
  loyalty(since: string | null): Promise<LoyaltyFeedResponseWire> {
    const query = since ? `?since=${encodeURIComponent(since)}` : '';
    return this.call<LoyaltyFeedResponseWire>('GET', `/loyalty${query}`);
  }

  /** The centre's credit check before a credit sale; a short wait, the till decides otherwise. */
  creditCheck(request: CreditCheckRequestWire): Promise<CreditCheckResponseWire> {
    return this.call<CreditCheckResponseWire>(
      'POST',
      '/credit-check',
      request,
      this.creditTimeoutMs,
    );
  }

  /** ADR-0270: the centre takes a typed approval code once and names its owner. */
  consumeApprovalCode(
    request: ApprovalCodeConsumeWire,
    timeoutMs: number,
  ): Promise<ApprovalCodeConsumedWire> {
    return this.call<ApprovalCodeConsumedWire>(
      'POST',
      '/approval-codes/consume',
      request,
      timeoutMs,
    );
  }

  /** ADR-0294: a senior cashier's code in force, issued by the centre for the till's menu. */
  issueApprovalCode(
    request: ApprovalCodeIssueWire,
    timeoutMs: number,
  ): Promise<ApprovalCodeIssuedWire> {
    return this.call<ApprovalCodeIssuedWire>('POST', '/approval-codes/issue', request, timeoutMs);
  }

  /** ADR-0360: a cashier's own new PIN, kept by the centre after it checks the old one. */
  changeCashierPin(
    request: CashierPinChangeWire,
    timeoutMs: number,
  ): Promise<CashierPinChangedWire> {
    return this.call<CashierPinChangedWire>('POST', '/cashier-pin', request, timeoutMs);
  }

  /**
   * ADR-0185: one receipt operation for the store PosAPI, or none. This edge replaces receipts
   * (ADR-0417), so the centre may hand it a correction.
   */
  ebarimtClaim(): Promise<RelayClaimResponse> {
    const asks: RelayClaimRequest = { replaces: true };
    return this.call<RelayClaimResponse>('POST', '/ebarimt/claim', asks);
  }

  /**
   * ADR-0185: what PosAPI answered to a claimed operation. The body may carry the lottery and the
   * QR data for the centre's one print: it is never logged here.
   */
  ebarimtResult(result: RelayResultWire): Promise<RelayResultResponse> {
    return this.call<RelayResultResponse>('POST', '/ebarimt/result', result);
  }

  /** ADR-0290: a QPay invoice for a till; the same client id answers the same invoice. */
  qpayCreate(body: QpayInvoiceCreateWire): Promise<QpayInvoiceWire> {
    return this.call<QpayInvoiceWire>('POST', '/qpay/invoices', body, QPAY_TIMEOUT_MS);
  }

  /** ADR-0290: the invoice as the centre keeps it (no QPay call there). */
  qpayStatus(clientId: string, tillCode: string): Promise<QpayInvoiceWire> {
    return this.call<QpayInvoiceWire>('GET', this.qpayPath(clientId, '', tillCode));
  }

  /** ADR-0290: the till's PAID invoices no sale has used (no QPay call there). */
  qpayUnused(tillCode: string): Promise<QpayInvoiceWire[]> {
    return this.call<QpayInvoiceWire[]>(
      'GET',
      `/qpay/unused?tillCode=${encodeURIComponent(tillCode)}`,
    );
  }

  /** ADR-0290: the cashier's «Шалгах»: one payment check at QPay. */
  qpayCheck(clientId: string, tillCode: string): Promise<QpayInvoiceWire> {
    return this.call<QpayInvoiceWire>(
      'POST',
      this.qpayPath(clientId, '/check', tillCode),
      {},
      QPAY_TIMEOUT_MS,
    );
  }

  /** ADR-0290: the cashier's «Цуцлах». */
  qpayCancel(clientId: string, tillCode: string): Promise<QpayInvoiceWire> {
    return this.call<QpayInvoiceWire>(
      'POST',
      this.qpayPath(clientId, '/cancel', tillCode),
      {},
      QPAY_TIMEOUT_MS,
    );
  }

  private qpayPath(clientId: string, action: string, tillCode: string): string {
    return `/qpay/invoices/${encodeURIComponent(clientId)}${action}?tillCode=${encodeURIComponent(tillCode)}`;
  }

  snapshot(since: string | null): Promise<SnapshotResponseWire> {
    const query = since ? `?since=${encodeURIComponent(since)}` : '';
    return this.call<SnapshotResponseWire>('GET', `/snapshot${query}`);
  }

  push(events: readonly SyncEventWire[]): Promise<SyncResponseWire> {
    return this.call<SyncResponseWire>('POST', '/events', { events });
  }

  async heartbeat(beat: HeartbeatWire): Promise<void> {
    await this.call<unknown>('POST', '/heartbeat', beat);
  }

  /**
   * A public file of the centre (a cashier's card photo, owner 2026-11-17) by its public path, or
   * null when the centre does not have it; throws when the centre is away. At most `maxBytes`.
   */
  async publicFile(
    path: string,
    maxBytes: number,
  ): Promise<{ contentType: string; bytes: Buffer } | null> {
    if (!path.startsWith(PUBLIC_FILES_PREFIX) || path.includes('..')) return null;
    const link = this.link.current();
    if (!link) throw new CentralError('edge not linked to a centre', null, 'EDGE_NOT_LINKED');
    let response: Response;
    try {
      response = await fetch(`${link.centralUrl.replace(/\/+$/, '')}${path}`, {
        signal: AbortSignal.timeout(PHOTO_TIMEOUT_MS),
      });
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new CentralError(`centre unreachable: ${reason}`, null, null);
    }
    if (!response.ok) return null;
    const contentType = response.headers.get('content-type') ?? '';
    if (!contentType.startsWith('image/')) return null;
    const bytes = Buffer.from(await response.arrayBuffer());
    return bytes.length > maxBytes ? null : { contentType, bytes };
  }

  private async call<T>(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    timeoutMs: number = TIMEOUT_MS,
  ): Promise<T> {
    // ADR-0136: the centre and the token as the edge was linked (environment or kiosk code).
    const link = this.link.current();
    if (!link) throw new CentralError('edge not linked to a centre', null, 'EDGE_NOT_LINKED');
    const base = `${link.centralUrl.replace(/\/+$/, '')}/api/v1/pos/sync`;
    let response: Response;
    try {
      response = await fetch(`${base}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${link.token}`,
          accept: 'application/json',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new CentralError(`centre unreachable: ${reason}`, null, null);
    }
    if (response.ok) this.link.markAccepted();
    if (!response.ok) {
      const problem = (await response.json().catch(() => null)) as {
        code?: string;
        params?: Record<string, unknown> | null;
      } | null;
      // ADR-0360: a cashier's wrong PIN is a 401 too; only a refused edge token breaks the link.
      if (response.status === 401 && problem?.code !== 'POS_PIN_INVALID') this.link.markRejected();
      throw new CentralError(
        `centre answered ${response.status}${problem?.code ? ` ${problem.code}` : ''}`,
        response.status,
        problem?.code ?? null,
        problem?.params && typeof problem.params === 'object' ? problem.params : null,
      );
    }
    return (await response.json()) as T;
  }
}
