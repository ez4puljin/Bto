import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type {
  EdgeApprovalAsk,
  EdgeApprovalAskStatus,
  EdgeApprovalAskView,
  EdgeApprover,
  EdgeCashier,
} from '@tugeel/shared/pos';
import { AppError } from '../../common/errors/app-error';

/** How long a request waits for a senior cashier, and how long an answer stays usable. */
export const ASK_TTL_MS = 3 * 60_000;
/** At most this many requests are kept at once (a till asks one at a time). */
const MAX_ASKS = 200;

interface Ask {
  id: string;
  tillCode: string;
  cashierUserId: number;
  cashierName: string;
  ask: EdgeApprovalAsk;
  createdAt: number;
  status: EdgeApprovalAskStatus;
  approver: EdgeApprover | null;
}

/** Which tills' requests an approver answers (ADR-0332). */
export type TillFilter = (tillCode: string) => boolean;
const everyTill: TillFilter = () => true;

const notFound = (id: string) =>
  new AppError('POS_APPROVAL_ASK_NOT_FOUND', `approval request ${id} is gone`, { id });

/**
 * Owner 2026-12-08: a void approved by a senior cashier with one press on their own till, without
 * reading out the code (ADR-0270, ADR-0294). The till asks, every senior cashier's till shows it,
 * one of them approves or declines, and the asking till spends the approval once on that void.
 * Requests live only in the edge's memory for a few minutes: a restart drops them and the till
 * falls back to the code.
 */
@Injectable()
export class ApprovalAsksService {
  private readonly asks = new Map<string, Ask>();

  create(tillCode: string, cashier: EdgeCashier, ask: EdgeApprovalAsk): EdgeApprovalAskView {
    this.sweep();
    // A till has one request open at a time: a new one replaces its last.
    for (const [id, open] of this.asks) {
      if (open.tillCode === tillCode && open.status === 'PENDING') this.asks.delete(id);
    }
    if (this.asks.size >= MAX_ASKS) {
      const oldest = this.asks.keys().next().value;
      if (oldest !== undefined) this.asks.delete(oldest);
    }
    const row: Ask = {
      id: randomUUID(),
      tillCode,
      cashierUserId: cashier.userId,
      cashierName: cashier.fullName,
      ask: { purpose: ask.purpose, items: ask.items.map((item) => ({ ...item })) },
      createdAt: Date.now(),
      status: 'PENDING',
      approver: null,
    };
    this.asks.set(row.id, row);
    return view(row);
  }

  /** The asking till follows its own request. */
  one(id: string, tillCode: string): EdgeApprovalAskView {
    this.sweep();
    const row = this.asks.get(id);
    if (!row || row.tillCode !== tillCode) throw notFound(id);
    return view(row);
  }

  /** The asking till gave up (the dialog closed). */
  cancel(id: string, tillCode: string): void {
    const row = this.asks.get(id);
    if (row && row.tillCode === tillCode && row.status !== 'USED') this.asks.delete(id);
  }

  /**
   * What a senior cashier's till shows: the open requests of the tills they approve at
   * (`approvesAt`, ADR-0332: their own tills; every till for the floor organiser), but their own.
   */
  pending(approver: EdgeCashier, approvesAt: TillFilter = everyTill): EdgeApprovalAskView[] {
    assertSenior(approver);
    this.sweep();
    return [...this.asks.values()]
      .filter((row) => row.status === 'PENDING' && row.cashierUserId !== approver.userId)
      .filter((row) => approvesAt(row.tillCode))
      .map(view);
  }

  decide(
    id: string,
    approver: EdgeCashier,
    approve: boolean,
    approvesAt: TillFilter = everyTill,
  ): EdgeApprovalAskView {
    assertSenior(approver);
    this.sweep();
    const row = this.asks.get(id);
    if (!row || !approvesAt(row.tillCode)) throw notFound(id);
    if (row.cashierUserId === approver.userId) {
      throw new AppError('FORBIDDEN', 'a cashier does not approve their own void');
    }
    if (row.status !== 'PENDING') {
      throw new AppError('POS_APPROVAL_ASK_DONE', 'this request was already answered', {
        status: row.status,
        approverName: row.approver?.fullName ?? null,
      });
    }
    row.status = approve ? 'APPROVED' : 'DECLINED';
    row.approver = { userId: approver.userId, fullName: approver.fullName };
    return view(row);
  }

  /** The void spends its approved request once, on the till that asked, for what it asked. */
  consume(id: string, tillCode: string | undefined, purpose: string): EdgeApprover {
    this.sweep();
    const row = this.asks.get(id);
    if (!row || row.tillCode !== (tillCode ?? '') || row.ask.purpose !== purpose) {
      throw notFound(id);
    }
    if (row.status !== 'APPROVED' || !row.approver) {
      throw new AppError('POS_APPROVAL_ASK_NOT_APPROVED', 'the request is not approved', {
        status: row.status,
      });
    }
    row.status = 'USED';
    return row.approver;
  }

  private sweep(): void {
    const now = Date.now();
    for (const [id, row] of this.asks) {
      if (now - row.createdAt > ASK_TTL_MS) this.asks.delete(id);
    }
  }
}

function assertSenior(cashier: EdgeCashier): void {
  if (!cashier.approvalCodes) {
    throw new AppError('FORBIDDEN', 'only a senior cashier approves from their till');
  }
}

function view(row: Ask): EdgeApprovalAskView {
  return {
    id: row.id,
    tillCode: row.tillCode,
    cashierName: row.cashierName,
    createdAt: new Date(row.createdAt).toISOString(),
    status: row.status,
    approverName: row.approver?.fullName ?? null,
    purpose: row.ask.purpose,
    items: row.ask.items,
  };
}
