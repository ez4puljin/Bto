import { Inject, Injectable } from '@nestjs/common';
import mn from '@tugeel/shared/i18n/mn.json';
import { Decimal } from '@tugeel/shared/money';
import {
  addDays,
  addMonths,
  BUSINESS_TZ,
  businessDate,
  daysInMonth,
  isIsoDate,
} from '@tugeel/shared/time';
import { and, asc, desc, eq, gte, inArray, lte, or, type SQL, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { onBusinessDays } from '../../../common/db/days';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid, notFound } from '../../../common/errors/app-error';
import { BankStatementsService, MoneyAccountsService, PaymentsService } from '../../finance';
import { AuditService, type AuthContext, UserNamesService } from '../../identity';
import {
  posCashHandins,
  posHandinChanges,
  posCashierHandins,
  posDayCounts,
  posSales,
  posShifts,
  posTenders,
  posTillHandins,
  posTills,
} from '../schema';
import { PosShiftsService } from './pos-shifts.service';

/** The four ways a till is paid that are handed in (ADR-0310); vouchers and points are not. */
export const HANDIN_KINDS = ['CASH', 'TRANSFER', 'CARD', 'CREDIT'] as const;
export type HandinKind = (typeof HANDIN_KINDS)[number];
type Amounts = Record<HandinKind, Decimal>;
type MaybeAmounts = Record<HandinKind, Decimal | null>;

/** A hand-in view covers at most this many days (a month and a little). */
const MAX_DAYS = 62;

export interface HandinShift {
  id: number;
  number: string;
  cashierUserId: number;
  cashierName: string | null;
  /** ADR-0346 #6: who opened the shift (cashierUserId is whose cash it is). */
  openedByUserId: number;
  /** ADR-0346 #6: whom the floor organiser may name as the cash's owner: the opener and the day's cashiers. */
  choices: { userId: number; name: string | null }[];
  status: 'OPEN' | 'CLOSED' | 'HANDED_OVER';
  /**
   * ADR-0346: the shift carries a cash count (closed with one at the till, or handed over). A shift
   * still open or closed by the system at its day's end carries none: its cashiers' cash is typed.
   */
  counted: boolean;
  /** The cash the shift hands in: the hand-over's, else counted less the float kept; null open. */
  cash: Decimal | null;
  variance: Decimal | null;
  handoverNumber: string | null;
  handoverPaymentId: number | null;
  /** ADR-0354: every change of its confirmed hand-in, newest first. */
  changes: HandinChange[];
}

/** ADR-0354: one change of a confirmed cash hand-in (to null: taken back). */
export interface HandinChange {
  at: Date;
  byName: string | null;
  oldAmount: Decimal;
  oldPaymentNumber: string | null;
  newAmount: Decimal | null;
  newPaymentNumber: string | null;
  reason: string | null;
}

/** ADR-0339: a cashier's cash on a till-day: their shift's count, or the amount typed by hand. */
export interface HandinCashierCash {
  cashierUserId: number;
  cashierName: string | null;
  soldCash: Decimal;
  /** ADR-0339 #5 (owner 2026-12-11): the cashier's own sales by kind, net of refunds. */
  sold: Amounts;
  /** What the cashier handed in by kind; null: not known yet. */
  handedIn: MaybeAmounts;
  /** The transfer, card and credit the organiser typed for this cashier (null: not typed). */
  typed: { TRANSFER: Decimal | null; CARD: Decimal | null; CREDIT: Decimal | null };
  /**
   * ADR-0348: the cashier's transfers the bank statement shows from their sender accounts, counted
   * on this till-day; they win over the typed transfer. Null: none arrived (yet).
   */
  statementTransfer: { amount: Decimal; lineCount: number } | null;
  typedBy: string | null;
  typedAt: Date | null;
  hasShift: boolean;
  /**
   * ADR-0346: the banknotes the cashier counted at the till (their latest count of the till-day);
   * the floor organiser confirms it, or types another amount. Null: no count from the till.
   */
  counted: { amount: Decimal; countedAt: Date; counts: { note: number; count: number }[] } | null;
  amount: Decimal | null;
  paymentId: number | null;
  paymentNumber: string | null;
  enteredBy: string | null;
  enteredAt: Date | null;
  updatedBy: string | null;
  updatedAt: Date | null;
  note: string | null;
  /** ADR-0354: every change of the cash typed for the cashier, newest first. */
  changes: HandinChange[];
}

export interface HandinDay {
  tillId: number;
  tillCode: string;
  tillName: string;
  day: string;
  salesCount: number;
  salesTotal: Decimal;
  /** What the filter's sales took (a cashier's filter: that cashier's), net of refunds, by kind. */
  sold: Amounts;
  /** What the whole till took that day, by kind: what the card and credit amounts are typed for. */
  tillSold: Amounts;
  /**
   * Under a cashier's filter, the other cashiers who worked the till that day: then the transfer,
   * card and credit amounts (the whole till-day's) are not this cashier's and stay null.
   */
  sharedWith: string[];
  /** What it handed in; null: not known yet (a shift still open, the card not typed, …). */
  handedIn: MaybeAmounts;
  /** The whole till-day's hand-in, whatever the cashier's filter: what the organiser types. */
  tillHandedIn: MaybeAmounts;
  /** Handed in less sold, where handed in is known. */
  difference: MaybeAmounts;
  /** Every shift's cash handed over (the floor organiser confirmed it). */
  cashConfirmed: boolean;
  shifts: HandinShift[];
  /** ADR-0339: each cashier of the till-day (a cashier's filter: that one) and their cash. */
  cashiers: HandinCashierCash[];
  transferLines: number;
  /** The organiser's provisional transfer (0178); the statement's marked lines win over it. */
  transferTyped: Decimal | null;
  transferConfirmedBy: string | null;
  transferConfirmedAt: Date | null;
  /** The statement of the till's bank account that holds the day, for «Шилжүүлэг» to open. */
  transferStatement: { id: number; statementDate: string } | null;
  transferMoneyAccountId: number | null;
  cardConfirmedBy: string | null;
  cardConfirmedAt: Date | null;
  creditConfirmedBy: string | null;
  creditConfirmedAt: Date | null;
  note: string | null;
}

export interface HandinTotals {
  sold: Amounts;
  /** The sum of what is known. */
  handedIn: Amounts;
  /** The sum of the known differences. */
  difference: Amounts;
  totalDifference: Decimal;
  /** Till-days whose kind is not known yet. */
  missing: Record<HandinKind, number>;
}

export interface HandinView {
  days: HandinDay[];
  totals: HandinTotals;
}

export interface HandinMonthTill {
  tillId: number;
  tillCode: string;
  tillName: string;
  daysWorked: number;
  salesCount: number;
  salesTotal: Decimal;
  totals: HandinTotals;
}

export interface HandinMonth {
  month: string;
  tills: HandinMonthTill[];
  totals: HandinTotals;
  salesTotal: Decimal;
  salesCount: number;
  daysWorked: number;
  /** Each day of the month that sold, by till. */
  daily: { day: string; tillId: number; total: Decimal }[];
  /** The twelve months up to this one, by till. */
  months: { month: string; tillId: number; total: Decimal; days: number }[];
  /** The cashiers' days at the tills in the month. */
  cashiers: {
    userId: number;
    name: string | null;
    daysWorked: number;
    shifts: number;
    salesCount: number;
    salesTotal: Decimal;
    variance: Decimal;
  }[];
}

const ZERO = new Decimal(0);

/** ADR-0346: a shift closed with a count at the till (or handed over), not open or system-closed. */
function isCounted(shift: { status: string; autoClosed: boolean }): boolean {
  return shift.status !== 'OPEN' && !shift.autoClosed;
}
const zeros = (): Amounts => ({ CASH: ZERO, TRANSFER: ZERO, CARD: ZERO, CREDIT: ZERO });
const dayOf = (at: SQL) => sql<string>`to_char((${at}) AT TIME ZONE ${BUSINESS_TZ}, 'YYYY-MM-DD')`;

/**
 * What the supermarket's tills handed in against what they sold, by till and day (ADR-0310, owner
 * 2026-12-09): the shifts' cash as closed and as the floor organiser confirmed it (the shift's
 * hand-over voucher, ADR-0064 #3, so the close's entry is never booked twice), the transfers from
 * the bank statement's lines marked with the till, the card terminal's and the credit amounts the
 * organiser types (posting nothing); the differences, the month's summary and its charts.
 */
@Injectable()
export class PosHandinsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly names: UserNamesService,
    private readonly shifts: PosShiftsService,
    private readonly bank: BankStatementsService,
    private readonly moneyAccounts: MoneyAccountsService,
    private readonly payments: PaymentsService,
  ) {}

  async view(query: {
    from: string;
    to: string;
    tillId?: number | undefined;
    cashierUserId?: number | undefined;
  }): Promise<HandinView> {
    const { from, to } = range(query.from, query.to);
    const tillFilter = query.tillId ? [eq(posSales.tillId, query.tillId)] : [];
    const soldWhere = and(gte(posSales.soldDay, from), lte(posSales.soldDay, to), ...tillFilter);
    const tender = (kind: string) =>
      sql<string>`coalesce(sum(CASE WHEN ${posSales.kind} = 'RETURN' THEN -${posTenders.amount} ELSE ${posTenders.amount} END) FILTER (WHERE ${posTenders.kind} = ${kind}), 0)`;
    const [heads, tenders, rawShiftRows, handins, tills, typedCash, cashierTyped] =
      await Promise.all([
        this.db
          .select({
            tillId: posSales.tillId,
            day: posSales.soldDay,
            cashierUserId: posSales.cashierUserId,
            salesCount: sql<string>`count(*) FILTER (WHERE ${posSales.kind} = 'SALE')`,
            total: sql<string>`coalesce(sum(CASE WHEN ${posSales.kind} = 'RETURN' THEN -${posSales.total} ELSE ${posSales.total} END), 0)`,
          })
          .from(posSales)
          .where(soldWhere)
          .groupBy(posSales.tillId, posSales.soldDay, posSales.cashierUserId),
        this.db
          .select({
            tillId: posSales.tillId,
            day: posSales.soldDay,
            cashierUserId: posSales.cashierUserId,
            CASH: tender('CASH'),
            TRANSFER: tender('TRANSFER'),
            CARD: tender('CARD'),
            CREDIT: tender('CREDIT'),
          })
          .from(posTenders)
          .innerJoin(posSales, eq(posSales.id, posTenders.saleId))
          .where(soldWhere)
          .groupBy(posSales.tillId, posSales.soldDay, posSales.cashierUserId),
        this.db
          .select({
            shift: posShifts,
            day: dayOf(sql`coalesce(${posShifts.closedAt}, ${posShifts.openedAt})`),
          })
          .from(posShifts)
          .where(
            and(
              or(
                onBusinessDays(posShifts.closedAt, { from, to }),
                and(eq(posShifts.status, 'OPEN'), onBusinessDays(posShifts.openedAt, { from, to })),
              ),
              ...(query.tillId ? [eq(posShifts.tillId, query.tillId)] : []),
            ),
          )
          .orderBy(asc(posShifts.openedAt)),
        this.db
          .select()
          .from(posTillHandins)
          .where(
            and(
              gte(posTillHandins.day, from),
              lte(posTillHandins.day, to),
              ...(query.tillId ? [eq(posTillHandins.tillId, query.tillId)] : []),
            ),
          ),
        this.db
          .select({
            id: posTills.id,
            code: posTills.code,
            name: posTills.name,
            transferMoneyAccountId: posTills.transferMoneyAccountId,
          })
          .from(posTills),
        this.db
          .select()
          .from(posCashHandins)
          .where(
            and(
              gte(posCashHandins.day, from),
              lte(posCashHandins.day, to),
              ...(query.tillId ? [eq(posCashHandins.tillId, query.tillId)] : []),
            ),
          ),
        this.db
          .select()
          .from(posCashierHandins)
          .where(
            and(
              gte(posCashierHandins.day, from),
              lte(posCashierHandins.day, to),
              ...(query.tillId ? [eq(posCashierHandins.tillId, query.tillId)] : []),
            ),
          ),
      ]);
    // ADR-0346 #6: a counted shift's cash belongs to the cashier the floor organiser named (a
    // cashier who closed another's shift to hand in their own drawer); the opener otherwise.
    const openerOf = new Map(rawShiftRows.map((row) => [row.shift.id, row.shift.cashierUserId]));
    const shiftRows = rawShiftRows.map((row) => ({
      ...row,
      shift: { ...row.shift, cashierUserId: row.shift.cashOwnerUserId ?? row.shift.cashierUserId },
    }));
    // ADR-0346 (owner 2026-12-12): each cashier's banknote count at the till, the latest of a
    // cashier's till-day; shown to the floor organiser, who confirms it (or types another amount).
    const dayCountRows = await this.db
      .select()
      .from(posDayCounts)
      .where(
        and(
          gte(posDayCounts.day, from),
          lte(posDayCounts.day, to),
          ...(query.tillId ? [eq(posDayCounts.tillId, query.tillId)] : []),
        ),
      )
      .orderBy(asc(posDayCounts.id));
    const tillCounts = new Map<string, typeof posDayCounts.$inferSelect>();
    for (const row of dayCountRows) {
      tillCounts.set(`${row.tillId}|${row.day}|${row.cashierUserId}`, row);
    }
    const transfers = await this.bank.tillTransfers({
      from,
      to,
      ...(query.tillId ? { tillIds: [query.tillId] } : {}),
    });

    // ADR-0348 (owner 2026-12-12): each cashier's transfers from their sender accounts, on the till
    // they worked that day (with several, the one where they took the most by transfer).
    const cashierBank = await this.cashierBank(from, to);

    const key = (tillId: number, day: string) => `${tillId}|${day}`;
    const keys = new Set<string>();
    for (const row of heads) keys.add(key(row.tillId, row.day));
    for (const row of shiftRows) keys.add(key(row.shift.tillId, row.day));
    for (const row of handins) keys.add(key(row.tillId, row.day));
    for (const row of transfers) keys.add(key(row.tillId, row.day));
    for (const row of cashierBank.values()) {
      if (!query.tillId || row.tillId === query.tillId) keys.add(key(row.tillId, row.day));
    }
    for (const row of typedCash) keys.add(key(row.tillId, row.day));
    for (const row of tillCounts.values()) keys.add(key(row.tillId, row.day));
    // Who worked each till-day: the sales' cashiers and the shifts' (owner 2026-12-09: a cashier's
    // filter shows that cashier's sales and cash; the typed and the bank's amounts belong to the
    // whole till-day, so they count only where the cashier worked the till that day alone).
    const workers = new Map<string, Set<number>>();
    const worker = (k: string, userId: number) => {
      const set = workers.get(k) ?? new Set<number>();
      set.add(userId);
      workers.set(k, set);
    };
    for (const row of heads) worker(key(row.tillId, row.day), row.cashierUserId);
    for (const row of shiftRows) worker(key(row.shift.tillId, row.day), row.shift.cashierUserId);
    for (const row of typedCash) worker(key(row.tillId, row.day), row.cashierUserId);
    for (const row of tillCounts.values()) worker(key(row.tillId, row.day), row.cashierUserId);
    for (const row of cashierTyped) worker(key(row.tillId, row.day), row.cashierUserId);
    for (const row of cashierBank.values()) worker(key(row.tillId, row.day), row.cashierUserId);
    const cashier = query.cashierUserId;
    if (cashier) {
      for (const k of [...keys]) if (!workers.get(k)?.has(cashier)) keys.delete(k);
    }
    const mine = (userId: number) => !cashier || userId === cashier;

    const tillById = new Map(tills.map((till) => [till.id, till]));
    const userIds = new Set<number>();
    for (const row of rawShiftRows) {
      userIds.add(row.shift.cashierUserId);
      if (row.shift.cashOwnerUserId) userIds.add(row.shift.cashOwnerUserId);
    }
    for (const row of heads) userIds.add(row.cashierUserId);
    for (const row of handins) {
      if (row.cardConfirmedBy) userIds.add(row.cardConfirmedBy);
      if (row.creditConfirmedBy) userIds.add(row.creditConfirmedBy);
      if (row.transferConfirmedBy) userIds.add(row.transferConfirmedBy);
    }
    for (const row of typedCash) {
      userIds.add(row.cashierUserId);
      userIds.add(row.enteredBy);
      if (row.updatedBy) userIds.add(row.updatedBy);
    }
    for (const row of cashierTyped) userIds.add(row.confirmedBy);
    // ADR-0354: the changes of confirmed cash hand-ins, kept for ever.
    const changeRows = await this.db
      .select()
      .from(posHandinChanges)
      .where(
        and(
          gte(posHandinChanges.day, from),
          lte(posHandinChanges.day, to),
          ...(query.tillId ? [eq(posHandinChanges.tillId, query.tillId)] : []),
        ),
      )
      .orderBy(desc(posHandinChanges.changedAt), desc(posHandinChanges.id));
    for (const row of changeRows) userIds.add(row.changedBy);
    const names = await this.names.namesOf([...userIds]);
    const changeOf = (row: (typeof changeRows)[number]): HandinChange => ({
      at: row.changedAt,
      byName: names.get(row.changedBy) ?? null,
      oldAmount: row.oldAmount,
      oldPaymentNumber: row.oldPaymentNumber,
      newAmount: row.newAmount,
      newPaymentNumber: row.newPaymentNumber,
      reason: row.reason,
    });
    const accounts = await this.moneyAccounts.list();
    const firstBank =
      accounts.filter((row) => row.kind === 'BANK' && row.status === 'ACTIVE').length === 1
        ? (accounts.find((row) => row.kind === 'BANK' && row.status === 'ACTIVE')?.id ?? null)
        : null;

    const days: HandinDay[] = [];
    for (const k of keys) {
      const [tillText, day] = k.split('|') as [string, string];
      const tillId = Number.parseInt(tillText, 10);
      const till = tillById.get(tillId);
      if (!till) continue;
      const ofDay = <T extends { tillId: number; day: string }>(row: T) =>
        row.tillId === tillId && row.day === day;
      const headRows = heads.filter((row) => ofDay(row) && mine(row.cashierUserId));
      const tillSold = zeros();
      const sold = zeros();
      for (const row of tenders.filter(ofDay)) {
        for (const kind of HANDIN_KINDS) {
          const amount = new Decimal(row[kind]);
          tillSold[kind] = tillSold[kind].plus(amount);
          if (mine(row.cashierUserId)) sold[kind] = sold[kind].plus(amount);
        }
      }
      const others = [...(workers.get(k) ?? [])].filter((id) => !mine(id));
      const shifts: HandinShift[] = shiftRows
        .filter((row) => row.shift.tillId === tillId && row.day === day)
        .filter((row) => mine(row.shift.cashierUserId))
        .map(({ shift }) => ({
          id: shift.id,
          number: shift.number,
          cashierUserId: shift.cashierUserId,
          cashierName: names.get(shift.cashierUserId) ?? null,
          openedByUserId: openerOf.get(shift.id) ?? shift.cashierUserId,
          choices: [
            ...new Set([
              openerOf.get(shift.id) ?? shift.cashierUserId,
              ...heads.filter(ofDay).map((row) => row.cashierUserId),
            ]),
          ].map((userId) => ({ userId, name: names.get(userId) ?? null })),
          status: shift.status,
          counted: isCounted(shift),
          cash:
            shift.status === 'OPEN' || shift.autoClosed || shift.countedCash === null
              ? null
              : (shift.handoverAmount ?? shift.countedCash.minus(shift.floatKept ?? ZERO)),
          variance: shift.variance,
          handoverNumber: shift.handoverNumber,
          handoverPaymentId: shift.handoverPaymentId,
          changes: changeRows.filter((row) => row.shiftId === shift.id).map(changeOf),
        }));
      const handin = handins.find((row) => row.tillId === tillId && row.day === day);
      const transfer = transfers.find((row) => row.tillId === tillId && row.day === day);
      // ADR-0346: only a counted shift hands in cash; the others' cashiers have theirs typed.
      const countedShifts = shifts.filter((shift) => shift.counted);
      const cash = countedShifts.reduce((sum, shift) => sum.plus(shift.cash ?? ZERO), ZERO);
      // ADR-0339: the cash typed by hand for a cashier of the day (no shift of theirs closed with a
      // count that day) adds to the shifts' counts.
      const typed = typedCash.filter(
        (row) => row.tillId === tillId && row.day === day && mine(row.cashierUserId),
      );
      // ADR-0346: a cashier's count at the till stands for their cash until the organiser confirms
      // it (the confirmed amount, typed, then wins).
      const countOf = (userId: number) => tillCounts.get(`${tillId}|${day}|${userId}`) ?? null;
      const countedOnly = [...(workers.get(k) ?? [])]
        .filter(mine)
        .filter((userId) => !typed.some((row) => row.cashierUserId === userId))
        .map(countOf)
        .filter((row) => row !== null);
      const typedSum = typed
        .reduce((sum, row) => sum.plus(row.amount), ZERO)
        .plus(countedOnly.reduce((sum, row) => sum.plus(row.total), ZERO));
      // A cashier who sold cash with neither a counted shift nor a typed amount leaves it unknown.
      const cashUnknown = [...(workers.get(k) ?? [])].filter(mine).some((userId) => {
        const own = tenders
          .filter((r) => ofDay(r) && r.cashierUserId === userId)
          .reduce((sum, r) => sum.plus(r.CASH), ZERO);
        return (
          !own.isZero() &&
          !countedShifts.some((shift) => shift.cashierUserId === userId) &&
          !typed.some((row) => row.cashierUserId === userId) &&
          countOf(userId) === null
        );
      });
      const handedCash =
        countedShifts.length > 0 ? cash.plus(typedSum) : cashUnknown ? null : typedSum;
      // ADR-0339 #5 (owner 2026-12-11 «кассчин бүрээр»): every cashier of the till-day with their
      // own sales and hand-in by kind. A transfer, card or credit typed for a cashier is theirs; a
      // cashier alone at the till takes the till-day's own (the statement's lines, the till typing).
      const everyone = [...(workers.get(k) ?? [])].sort((a, b) => a - b);
      const alone = everyone.length <= 1;
      const tillLevel = {
        TRANSFER: transfer?.amount ?? handin?.transferAmount ?? null,
        CARD: handin?.cardAmount ?? null,
        CREDIT: handin?.creditAmount ?? null,
      };
      const typedOfDay = cashierTyped.filter((row) => row.tillId === tillId && row.day === day);
      const allCashiers: HandinCashierCash[] = everyone.map((userId) => {
        const own = zeros();
        for (const row of tenders.filter((r) => ofDay(r) && r.cashierUserId === userId)) {
          for (const kind of HANDIN_KINDS) own[kind] = own[kind].plus(row[kind]);
        }
        const mineTyped = typedOfDay.filter((row) => row.cashierUserId === userId);
        const typedOf = (kind: 'TRANSFER' | 'CARD' | 'CREDIT') =>
          mineTyped.find((row) => row.kind === kind)?.amount ?? null;
        const typedKinds = {
          TRANSFER: typedOf('TRANSFER'),
          CARD: typedOf('CARD'),
          CREDIT: typedOf('CREDIT'),
        };
        const latest = mineTyped.sort(
          (a, b) => b.confirmedAt.getTime() - a.confirmedAt.getTime(),
        )[0];
        // ADR-0348: the statement's transfers from the cashier's sender accounts win over the typed
        // amount; sent for a day they worked several tills, they count on one, the others none.
        const bank = cashierBank.get(`${tillId}|${day}|${userId}`) ?? null;
        const bankElsewhere =
          bank === null &&
          [...cashierBank.values()].some((row) => row.cashierUserId === userId && row.day === day);
        // ADR-0346 (owner 2026-12-12): a cashier who closed their day at the till declared their
        // own transfer, card and credit sales; they stand until the organiser confirms them.
        const declared = countOf(userId) !== null;
        const handedOf = (kind: 'TRANSFER' | 'CARD' | 'CREDIT'): Decimal | null => {
          if (kind === 'TRANSFER' && bank) {
            return alone && transfer ? bank.amount.plus(transfer.amount) : bank.amount;
          }
          return (
            typedKinds[kind] ??
            (kind === 'TRANSFER' && bankElsewhere ? ZERO : null) ??
            (alone ? tillLevel[kind] : null) ??
            (declared || own[kind].isZero() ? own[kind] : null)
          );
        };
        const cashRow =
          typed.find((row) => row.cashierUserId === userId) ??
          typedCash.find(
            (row) => row.tillId === tillId && row.day === day && row.cashierUserId === userId,
          );
        // ADR-0346: only a counted shift is a cashier's hand-in; an open or system-closed one is not.
        const ownShifts = shiftRows.filter(
          (row) =>
            row.shift.tillId === tillId &&
            row.day === day &&
            row.shift.cashierUserId === userId &&
            isCounted(row.shift),
        );
        const shiftCash = ownShifts.some((row) => row.shift.countedCash === null)
          ? null
          : ownShifts.reduce(
              (sum, { shift }) =>
                sum.plus(
                  shift.handoverAmount ??
                    (shift.countedCash ?? ZERO).minus(shift.floatKept ?? ZERO),
                ),
              ZERO,
            );
        const tillCount = countOf(userId);
        const handedCashOf =
          ownShifts.length > 0
            ? shiftCash === null
              ? null
              : shiftCash.plus(cashRow?.amount ?? ZERO)
            : (cashRow?.amount ?? tillCount?.total ?? (own.CASH.isZero() ? ZERO : null));
        return {
          cashierUserId: userId,
          cashierName: names.get(userId) ?? null,
          soldCash: own.CASH,
          sold: own,
          handedIn: {
            CASH: handedCashOf,
            TRANSFER: handedOf('TRANSFER'),
            CARD: handedOf('CARD'),
            CREDIT: handedOf('CREDIT'),
          },
          typed: typedKinds,
          statementTransfer: bank ? { amount: bank.amount, lineCount: bank.lineCount } : null,
          typedBy: latest ? (names.get(latest.confirmedBy) ?? null) : null,
          typedAt: latest?.confirmedAt ?? null,
          hasShift: ownShifts.length > 0,
          counted: tillCount
            ? {
                amount: tillCount.total,
                countedAt: tillCount.countedAt,
                counts: tillCount.counts as { note: number; count: number }[],
              }
            : null,
          amount: cashRow?.amount ?? null,
          paymentId: cashRow?.paymentId ?? null,
          paymentNumber: cashRow?.paymentNumber ?? null,
          enteredBy: cashRow ? (names.get(cashRow.enteredBy) ?? null) : null,
          enteredAt: cashRow?.enteredAt ?? null,
          updatedBy: cashRow?.updatedBy ? (names.get(cashRow.updatedBy) ?? null) : null,
          updatedAt: cashRow?.updatedBy ? cashRow.updatedAt : null,
          note: cashRow?.note ?? null,
          changes: changeRows
            .filter(
              (row) =>
                row.shiftId === null &&
                row.tillId === tillId &&
                row.day === day &&
                row.cashierUserId === userId,
            )
            .map(changeOf),
        };
      });
      const cashiers = allCashiers.filter((row) => mine(row.cashierUserId));
      // The whole till-day's: the statement's lines marked with the till win; else the cashiers'
      // typed amounts summed once any is typed (unknown while one is missing); else the till's own.
      const tillOf = (kind: 'TRANSFER' | 'CARD' | 'CREDIT'): Decimal | null => {
        if (kind === 'TRANSFER') {
          const fromBank = allCashiers.filter((row) => row.statementTransfer !== null);
          if (fromBank.length > 0 && alone) return allCashiers[0]?.handedIn.TRANSFER ?? null;
          if (transfer) {
            return fromBank.reduce(
              (sum, row) => sum.plus(row.statementTransfer?.amount ?? ZERO),
              transfer.amount,
            );
          }
          if (fromBank.length > 0) {
            return allCashiers.some((row) => row.handedIn.TRANSFER === null)
              ? null
              : allCashiers.reduce((sum, row) => sum.plus(row.handedIn.TRANSFER ?? ZERO), ZERO);
          }
        }
        if (!alone && typedOfDay.some((row) => row.kind === kind)) {
          return allCashiers.some((row) => row.handedIn[kind] === null)
            ? null
            : allCashiers.reduce((sum, row) => sum.plus(row.handedIn[kind] ?? ZERO), ZERO);
        }
        return tillLevel[kind] ?? (tillSold[kind].isZero() ? ZERO : null);
      };
      const tillHandedIn: MaybeAmounts = {
        CASH: handedCash,
        TRANSFER: tillOf('TRANSFER'),
        CARD: tillOf('CARD'),
        CREDIT: tillOf('CREDIT'),
      };
      const self = cashier ? allCashiers.find((row) => row.cashierUserId === cashier) : undefined;
      const handedIn: MaybeAmounts =
        cashier && !alone
          ? {
              CASH: handedCash,
              TRANSFER: self?.handedIn.TRANSFER ?? null,
              CARD: self?.handedIn.CARD ?? null,
              CREDIT: self?.handedIn.CREDIT ?? null,
            }
          : tillHandedIn;
      const transferMoneyAccountId = till.transferMoneyAccountId ?? firstBank;
      const transferStatement =
        transfer || transferMoneyAccountId === null || tillSold.TRANSFER.isZero()
          ? null
          : await this.bank.statementOf(transferMoneyAccountId, day);
      days.push({
        tillId,
        tillCode: till.code,
        tillName: till.name,
        day,
        salesCount: headRows.reduce((sum, row) => sum + Number.parseInt(row.salesCount, 10), 0),
        salesTotal: headRows.reduce((sum, row) => sum.plus(row.total), ZERO),
        sold,
        tillSold,
        sharedWith: others.map((id) => names.get(id) ?? `#${id}`),
        handedIn,
        tillHandedIn,
        difference: differenceOf(handedIn, sold),
        cashConfirmed:
          (countedShifts.length > 0 || typed.length > 0) &&
          countedShifts.every((shift) => shift.status === 'HANDED_OVER') &&
          countedOnly.length === 0 &&
          handedCash !== null,
        shifts,
        cashiers,
        transferLines:
          (transfer?.lineCount ?? 0) +
          allCashiers.reduce((sum, row) => sum + (row.statementTransfer?.lineCount ?? 0), 0),
        transferTyped: handin?.transferAmount ?? null,
        transferConfirmedBy: handin?.transferConfirmedBy
          ? (names.get(handin.transferConfirmedBy) ?? null)
          : null,
        transferConfirmedAt: handin?.transferConfirmedAt ?? null,
        transferStatement,
        transferMoneyAccountId,
        cardConfirmedBy: handin?.cardConfirmedBy
          ? (names.get(handin.cardConfirmedBy) ?? null)
          : null,
        cardConfirmedAt: handin?.cardConfirmedAt ?? null,
        creditConfirmedBy: handin?.creditConfirmedBy
          ? (names.get(handin.creditConfirmedBy) ?? null)
          : null,
        creditConfirmedAt: handin?.creditConfirmedAt ?? null,
        note: handin?.note ?? null,
      });
    }
    days.sort((a, b) => b.day.localeCompare(a.day) || a.tillCode.localeCompare(b.tillCode));
    return { days, totals: totalsOf(days) };
  }

  /**
   * ADR-0348: the cashiers' transfers from their sender accounts (the bank statement's), each put on
   * the till the cashier worked that day: with several, the one where they took the most by
   * transfer, then sold the most; a cashier who sold nowhere that day has it on no till. Keyed
   * `till|day|cashier`.
   */
  private async cashierBank(
    from: string,
    to: string,
  ): Promise<
    Map<
      string,
      { tillId: number; day: string; cashierUserId: number; amount: Decimal; lineCount: number }
    >
  > {
    const out = new Map<
      string,
      { tillId: number; day: string; cashierUserId: number; amount: Decimal; lineCount: number }
    >();
    const sent = await this.bank.cashierTransfers({ from, to });
    if (sent.length === 0) return out;
    const transfer = sql<string>`coalesce(sum(CASE WHEN ${posSales.kind} = 'RETURN' THEN -${posTenders.amount} ELSE ${posTenders.amount} END) FILTER (WHERE ${posTenders.kind} = 'TRANSFER'), 0)`;
    const worked = await this.db
      .select({
        tillId: posSales.tillId,
        day: posSales.soldDay,
        cashierUserId: posSales.cashierUserId,
        transfer,
        sales: sql<string>`count(DISTINCT ${posSales.id})`,
      })
      .from(posSales)
      .leftJoin(posTenders, eq(posTenders.saleId, posSales.id))
      .where(
        and(
          gte(posSales.soldDay, from),
          lte(posSales.soldDay, to),
          inArray(posSales.cashierUserId, [...new Set(sent.map((row) => row.cashierUserId))]),
        ),
      )
      .groupBy(posSales.tillId, posSales.soldDay, posSales.cashierUserId);
    for (const row of sent) {
      const tills = worked
        .filter((w) => w.cashierUserId === row.cashierUserId && w.day === row.day)
        .sort(
          (a, b) =>
            new Decimal(b.transfer).comparedTo(new Decimal(a.transfer)) ||
            Number.parseInt(b.sales, 10) - Number.parseInt(a.sales, 10) ||
            a.tillId - b.tillId,
        );
      const till = tills[0];
      if (!till) continue;
      out.set(`${till.tillId}|${row.day}|${row.cashierUserId}`, {
        tillId: till.tillId,
        day: row.day,
        cashierUserId: row.cashierUserId,
        amount: row.amount,
        lineCount: row.lineCount,
      });
    }
    return out;
  }

  /**
   * ADR-0339 (owner 2026-12-11): an authorised person types the cash a cashier handed in for a till
   * and day where no shift of theirs closed that day with a count (a shift left open over several
   * days), and its cash receipt voucher is posted at once into the till's hand-over box against the
   * store's hand-in account. A changed amount cancels the voucher and posts the new one (the row
   * keeps the newest, who typed it first and who changed it last); null takes it back.
   */
  async setCash(
    ctx: AuthContext,
    input: {
      tillId: number;
      day: string;
      cashierUserId: number;
      amount: Decimal | null;
      note: string | null;
    },
  ): Promise<void> {
    assertDay(input.day);
    if (input.day > businessDate()) throw invalid('day', 'past', 'today or earlier');
    if (input.amount !== null && (!input.amount.gt(0) || !input.amount.isInteger())) {
      throw invalid('amount', 'money', 'a positive whole tugrik amount');
    }
    const note = input.note?.trim() || null;
    await inTransaction(this.db, async (tx) => {
      const [till] = await tx
        .select({ id: posTills.id })
        .from(posTills)
        .where(eq(posTills.id, input.tillId));
      if (!till) throw notFound('pos_till', input.tillId);
      const [before] = await tx
        .select()
        .from(posCashHandins)
        .where(
          and(
            eq(posCashHandins.tillId, input.tillId),
            eq(posCashHandins.day, input.day),
            eq(posCashHandins.cashierUserId, input.cashierUserId),
          ),
        )
        .for('update');
      if (before === undefined && input.amount === null) return;
      if (
        before !== undefined &&
        input.amount !== null &&
        before.amount.eq(input.amount) &&
        before.note === note
      ) {
        return;
      }
      if (before === undefined) {
        // Only a cashier who worked the till that day: a sale of theirs there.
        const [sold] = await tx
          .select({ id: posSales.id })
          .from(posSales)
          .where(
            and(
              eq(posSales.tillId, input.tillId),
              eq(posSales.soldDay, input.day),
              eq(posSales.cashierUserId, input.cashierUserId),
            ),
          )
          .limit(1);
        if (!sold) {
          throw invalid('cashierUserId', 'worked', 'a cashier who sold at the till that day');
        }
      }
      let rowId = before?.id ?? 0;
      const amountChanged =
        input.amount === null || before === undefined || !before.amount.eq(input.amount);
      if (amountChanged && before?.paymentId) {
        await this.payments.voidInTx(tx, ctx, before.paymentId, mn.pos.handins.cashChangedReason, {
          tillHandin: true,
          onDate: input.day,
        });
      }
      if (input.amount === null) {
        await tx.delete(posCashHandins).where(eq(posCashHandins.id, before?.id ?? 0));
      } else {
        let voucher =
          before?.paymentId && !amountChanged
            ? { id: before.paymentId, number: before.paymentNumber ?? '' }
            : null;
        if (voucher === null) {
          const box = await this.shifts.defaultHandoverBox(input.tillId, tx);
          if (box === null) throw invalid('moneyAccountId', 'required', 'choose the cash box');
          const account = await this.moneyAccounts.get(box, tx);
          if (account.kind !== 'CASH' || account.status !== 'ACTIVE') {
            throw invalid('moneyAccountId', 'cash', 'an active cash box');
          }
          voucher = await this.shifts.handinVoucherInTx(tx, ctx, {
            tillId: input.tillId,
            moneyAccountId: box,
            day: input.day,
            paidOn: input.day,
            amount: input.amount,
            cashierUserId: input.cashierUserId,
            reference: `${input.day}`,
          });
        }
        if (before) {
          await tx
            .update(posCashHandins)
            .set({
              amount: input.amount,
              paymentId: voucher.id,
              paymentNumber: voucher.number,
              note,
              updatedBy: ctx.userId,
              updatedAt: sql`now()`,
            })
            .where(eq(posCashHandins.id, before.id));
        } else {
          const [created] = await tx
            .insert(posCashHandins)
            .values({
              tillId: input.tillId,
              day: input.day,
              cashierUserId: input.cashierUserId,
              amount: input.amount,
              paymentId: voucher.id,
              paymentNumber: voucher.number,
              note,
              enteredBy: ctx.userId,
            })
            .returning({ id: posCashHandins.id });
          rowId = created?.id ?? 0;
        }
      }
      if (before !== undefined && amountChanged) {
        // ADR-0354: the change kept for ever, shown under the cashier's cash.
        const after =
          input.amount === null
            ? null
            : await tx
                .select({ number: posCashHandins.paymentNumber })
                .from(posCashHandins)
                .where(eq(posCashHandins.id, before.id));
        await tx.insert(posHandinChanges).values({
          tillId: input.tillId,
          day: input.day,
          shiftId: null,
          cashierUserId: input.cashierUserId,
          oldAmount: before.amount,
          oldPaymentNumber: before.paymentNumber,
          newAmount: input.amount,
          newPaymentNumber: after?.[0]?.number ?? null,
          reason: note,
          changedBy: ctx.userId,
        });
      }
      await this.audit.record(tx, ctx, {
        action: before === undefined ? 'CREATE' : input.amount === null ? 'DELETE' : 'UPDATE',
        entity: 'pos_cash_handins',
        entityId: rowId,
        before: before
          ? {
              tillId: input.tillId,
              day: input.day,
              cashierUserId: input.cashierUserId,
              amount: before.amount.toFixed(2),
              payment: before.paymentNumber,
              note: before.note,
            }
          : null,
        after:
          input.amount === null
            ? null
            : {
                tillId: input.tillId,
                day: input.day,
                cashierUserId: input.cashierUserId,
                amount: input.amount.toFixed(2),
                note,
              },
      });
    });
  }

  /**
   * The floor organiser types what the card terminal settled or what was sold on credit for a till
   * and day (ADR-0310): it is the confirmation, kept with who and when; null takes it back. No entry.
   */
  async setAmount(
    ctx: AuthContext,
    input: {
      tillId: number;
      day: string;
      kind: 'CARD' | 'CREDIT' | 'TRANSFER';
      amount: Decimal | null;
      /** ADR-0339 #5: the cashier's own amount; absent: the till-day's. */
      cashierUserId?: number | null | undefined;
    },
  ): Promise<void> {
    assertDay(input.day);
    if (input.cashierUserId) {
      await this.setCashierAmount(ctx, { ...input, cashierUserId: input.cashierUserId });
      return;
    }
    if (input.day > businessDate()) throw invalid('day', 'past', 'today or earlier');
    if (input.amount !== null && (input.amount.isNegative() || input.amount.decimalPlaces() > 2)) {
      throw invalid('amount', 'money', 'a non-negative amount with 2 decimals');
    }
    await inTransaction(this.db, async (tx) => {
      const [till] = await tx
        .select({ id: posTills.id })
        .from(posTills)
        .where(eq(posTills.id, input.tillId));
      if (!till) throw notFound('pos_till', input.tillId);
      const confirmed =
        input.amount === null
          ? { amount: null, by: null, at: null }
          : { amount: input.amount, by: ctx.userId, at: new Date() };
      const set =
        input.kind === 'CARD'
          ? {
              cardAmount: confirmed.amount,
              cardConfirmedBy: confirmed.by,
              cardConfirmedAt: confirmed.at,
            }
          : input.kind === 'CREDIT'
            ? {
                creditAmount: confirmed.amount,
                creditConfirmedBy: confirmed.by,
                creditConfirmedAt: confirmed.at,
              }
            : {
                transferAmount: confirmed.amount,
                transferConfirmedBy: confirmed.by,
                transferConfirmedAt: confirmed.at,
              };
      const [before] = await tx
        .select()
        .from(posTillHandins)
        .where(and(eq(posTillHandins.tillId, input.tillId), eq(posTillHandins.day, input.day)))
        .for('update');
      let id: number;
      if (before) {
        await tx
          .update(posTillHandins)
          .set({ ...set, updatedAt: sql`now()` })
          .where(eq(posTillHandins.id, before.id));
        id = before.id;
      } else {
        const [row] = await tx
          .insert(posTillHandins)
          .values({ tillId: input.tillId, day: input.day, ...set })
          .onConflictDoUpdate({
            target: [posTillHandins.tillId, posTillHandins.day],
            set: { ...set, updatedAt: sql`now()` },
          })
          .returning({ id: posTillHandins.id });
        if (!row) throw new Error('pos_till_handins upsert returned no row');
        id = row.id;
      }
      const field =
        input.kind === 'CARD'
          ? 'cardAmount'
          : input.kind === 'CREDIT'
            ? 'creditAmount'
            : 'transferAmount';
      await this.audit.record(tx, ctx, {
        action: 'UPDATE',
        entity: 'pos_till_handins',
        entityId: id,
        before: {
          tillId: input.tillId,
          day: input.day,
          [field]: (before?.[field] ?? null)?.toFixed(2) ?? null,
        },
        after: {
          tillId: input.tillId,
          day: input.day,
          [field]: input.amount?.toFixed(2) ?? null,
        },
      });
    });
  }

  /**
   * ADR-0339 #5 (owner 2026-12-11 «кассчин бүрээр»): a cashier's transfer, card or credit for a till
   * and day, typed by the floor organiser; kept with who and when, null takes it back. No entry.
   */
  private async setCashierAmount(
    ctx: AuthContext,
    input: {
      tillId: number;
      day: string;
      kind: 'CARD' | 'CREDIT' | 'TRANSFER';
      amount: Decimal | null;
      cashierUserId: number;
    },
  ): Promise<void> {
    if (input.day > businessDate()) throw invalid('day', 'past', 'today or earlier');
    if (input.amount !== null && (input.amount.isNegative() || input.amount.decimalPlaces() > 2)) {
      throw invalid('amount', 'money', 'a non-negative amount with 2 decimals');
    }
    await inTransaction(this.db, async (tx) => {
      const [sold] = await tx
        .select({ id: posSales.id })
        .from(posSales)
        .where(
          and(
            eq(posSales.tillId, input.tillId),
            eq(posSales.soldDay, input.day),
            eq(posSales.cashierUserId, input.cashierUserId),
          ),
        )
        .limit(1);
      if (!sold) {
        throw invalid('cashierUserId', 'worked', 'a cashier who sold at the till that day');
      }
      const where = and(
        eq(posCashierHandins.tillId, input.tillId),
        eq(posCashierHandins.day, input.day),
        eq(posCashierHandins.cashierUserId, input.cashierUserId),
        eq(posCashierHandins.kind, input.kind),
      );
      const [before] = await tx.select().from(posCashierHandins).where(where).for('update');
      let id = before?.id ?? 0;
      if (input.amount === null) {
        if (!before) return;
        await tx.delete(posCashierHandins).where(eq(posCashierHandins.id, before.id));
      } else if (before) {
        await tx
          .update(posCashierHandins)
          .set({
            amount: input.amount,
            confirmedBy: ctx.userId,
            confirmedAt: sql`now()`,
            updatedAt: sql`now()`,
          })
          .where(eq(posCashierHandins.id, before.id));
      } else {
        const [row] = await tx
          .insert(posCashierHandins)
          .values({
            tillId: input.tillId,
            day: input.day,
            cashierUserId: input.cashierUserId,
            kind: input.kind,
            amount: input.amount,
            confirmedBy: ctx.userId,
          })
          .returning({ id: posCashierHandins.id });
        id = row?.id ?? 0;
      }
      await this.audit.record(tx, ctx, {
        action: 'UPDATE',
        entity: 'pos_cashier_handins',
        entityId: id,
        before: before
          ? {
              cashierUserId: input.cashierUserId,
              kind: input.kind,
              amount: before.amount.toFixed(2),
            }
          : null,
        after: {
          tillId: input.tillId,
          day: input.day,
          cashierUserId: input.cashierUserId,
          kind: input.kind,
          amount: input.amount?.toFixed(2) ?? null,
        },
      });
    });
  }

  /**
   * ADR-0346 #6 (owner 2026-12-12): before one shift a day, cashiers sharing a till closed the
   * shift another had opened to hand in their own drawer, so the count stood under the opener. The
   * floor organiser names whose cash a counted shift is: a cashier who sold at that till that day,
   * or the opener again. No money moves; the hand-over, if made, stays as it is.
   */
  async setShiftCashier(ctx: AuthContext, shiftId: number, cashierUserId: number): Promise<void> {
    await inTransaction(this.db, async (tx) => {
      const [shift] = await tx
        .select()
        .from(posShifts)
        .where(eq(posShifts.id, shiftId))
        .for('update');
      if (!shift) throw notFound('pos_shift', shiftId);
      if (shift.closedAt === null || !isCounted(shift)) {
        throw new AppError('POS_SHIFT_STATE_INVALID', `shift ${shift.number} is ${shift.status}`, {
          status: shift.status,
          number: shift.number,
        });
      }
      const day = businessDate(shift.closedAt);
      if (cashierUserId !== shift.cashierUserId) {
        const [sold] = await tx
          .select({ id: posSales.id })
          .from(posSales)
          .where(
            and(
              eq(posSales.tillId, shift.tillId),
              eq(posSales.soldDay, day),
              eq(posSales.cashierUserId, cashierUserId),
            ),
          )
          .limit(1);
        if (!sold) {
          throw invalid('cashierUserId', 'worked', 'a cashier who sold at the till that day');
        }
      }
      const owner = cashierUserId === shift.cashierUserId ? null : cashierUserId;
      if (owner === shift.cashOwnerUserId) return;
      await tx
        .update(posShifts)
        .set({ cashOwnerUserId: owner, updatedAt: sql`now()` })
        .where(eq(posShifts.id, shiftId));
      await this.audit.record(tx, ctx, {
        action: 'UPDATE',
        entity: 'pos_shifts',
        entityId: shiftId,
        before: { cashOwnerUserId: shift.cashOwnerUserId },
        after: { cashOwnerUserId: owner },
      });
    });
  }

  /**
   * The floor organiser confirms a closed shift's cash (ADR-0310): its hand-over (ADR-0064 #3) into
   * the till's or the store's cash box against POS_CASH on the till party, dated the shift's day,
   * the text «<day> <till> - тушаасан бэлэн мөнгө». The amount is the counted cash less the float
   * kept unless the organiser counted otherwise.
   */
  async confirmCash(ctx: AuthContext, shiftId: number, amount: Decimal | null): Promise<void> {
    const [shift] = await this.db
      .select({ closedAt: posShifts.closedAt, status: posShifts.status, number: posShifts.number })
      .from(posShifts)
      .where(eq(posShifts.id, shiftId));
    if (!shift) throw notFound('pos_shift', shiftId);
    if (shift.closedAt === null) {
      throw new AppError('POS_SHIFT_STATE_INVALID', `shift ${shift.number} is ${shift.status}`, {
        status: shift.status,
        number: shift.number,
      });
    }
    await this.shifts.handOver(ctx, shiftId, {
      moneyAccountId: null,
      amount,
      paidOn: businessDate(shift.closedAt),
    });
  }

  /** ADR-0354: a confirmed shift hand-in changed or taken back (null), with its history kept. */
  changeShiftCash(
    ctx: AuthContext,
    shiftId: number,
    amount: Decimal | null,
    reason: string | null,
  ): Promise<void> {
    return this.shifts.changeHandOver(ctx, shiftId, { amount, reason });
  }

  /** ADR-0310: the bank account a till's transfers arrive in (an active bank account), or none. */
  async setTransferAccount(
    ctx: AuthContext,
    tillId: number,
    moneyAccountId: number | null,
  ): Promise<void> {
    if (moneyAccountId !== null) {
      const account = await this.moneyAccounts.get(moneyAccountId);
      if (account.kind !== 'BANK' || account.status !== 'ACTIVE') {
        throw invalid('moneyAccountId', 'bank', 'an active bank account');
      }
    }
    await inTransaction(this.db, async (tx) => {
      const [before] = await tx
        .select({ id: posTills.id, transferMoneyAccountId: posTills.transferMoneyAccountId })
        .from(posTills)
        .where(eq(posTills.id, tillId))
        .for('update');
      if (!before) throw notFound('pos_till', tillId);
      await tx
        .update(posTills)
        .set({ transferMoneyAccountId: moneyAccountId, updatedAt: sql`now()` })
        .where(eq(posTills.id, tillId));
      await this.audit.record(tx, ctx, {
        action: 'UPDATE',
        entity: 'pos_tills',
        entityId: tillId,
        before: { transferMoneyAccountId: before.transferMoneyAccountId },
        after: { transferMoneyAccountId: moneyAccountId },
      });
    });
  }

  /** The month's summary by till, its days and the twelve months to it, and the cashiers' days. */
  async month(month: string): Promise<HandinMonth> {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw invalid('month', 'month', 'YYYY-MM');
    const from = `${month}-01`;
    const to = `${month}-${String(daysInMonth(month)).padStart(2, '0')}`;
    const yearFrom = addMonths(from, -11);
    const view = await this.view({ from, to });
    const net = sql<string>`coalesce(sum(CASE WHEN ${posSales.kind} = 'RETURN' THEN -${posSales.total} ELSE ${posSales.total} END), 0)`;
    const [months, cashierRows, cashierShifts] = await Promise.all([
      this.db
        .select({
          month: sql<string>`substr(${posSales.soldDay}, 1, 7)`,
          tillId: posSales.tillId,
          total: net,
          days: sql<string>`count(DISTINCT ${posSales.soldDay})`,
        })
        .from(posSales)
        .where(and(gte(posSales.soldDay, yearFrom), lte(posSales.soldDay, to)))
        .groupBy(sql`1`, posSales.tillId),
      this.db
        .select({
          userId: posSales.cashierUserId,
          days: sql<string>`count(DISTINCT ${posSales.soldDay})`,
          salesCount: sql<string>`count(*) FILTER (WHERE ${posSales.kind} = 'SALE')`,
          total: net,
        })
        .from(posSales)
        .where(and(gte(posSales.soldDay, from), lte(posSales.soldDay, to)))
        .groupBy(posSales.cashierUserId),
      this.db
        .select({
          userId: posShifts.cashierUserId,
          shifts: sql<string>`count(*)`,
          variance: sql<string>`coalesce(sum(${posShifts.variance}), 0)`,
        })
        .from(posShifts)
        .where(onBusinessDays(posShifts.closedAt, { from, to }))
        .groupBy(posShifts.cashierUserId),
    ]);
    const tillIds = [...new Set([...view.days.map((day) => day.tillId)])];
    const tills: HandinMonthTill[] = tillIds.map((tillId) => {
      const days = view.days.filter((day) => day.tillId === tillId);
      const first = days[0];
      return {
        tillId,
        tillCode: first?.tillCode ?? '',
        tillName: first?.tillName ?? '',
        daysWorked: days.filter((day) => day.salesCount > 0).length,
        salesCount: days.reduce((sum, day) => sum + day.salesCount, 0),
        salesTotal: days.reduce((sum, day) => sum.plus(day.salesTotal), ZERO),
        totals: totalsOf(days),
      };
    });
    tills.sort((a, b) => a.tillCode.localeCompare(b.tillCode));
    const userIds = [
      ...new Set([...cashierRows.map((row) => row.userId), ...cashierShifts.map((r) => r.userId)]),
    ];
    const names = await this.names.namesOf(userIds);
    return {
      month,
      tills,
      totals: view.totals,
      salesTotal: tills.reduce((sum, till) => sum.plus(till.salesTotal), ZERO),
      salesCount: tills.reduce((sum, till) => sum + till.salesCount, 0),
      daysWorked: new Set(view.days.filter((day) => day.salesCount > 0).map((day) => day.day)).size,
      daily: view.days
        .filter((day) => !day.salesTotal.isZero())
        .map((day) => ({ day: day.day, tillId: day.tillId, total: day.salesTotal }))
        .sort((a, b) => a.day.localeCompare(b.day) || a.tillId - b.tillId),
      months: months
        .map((row) => ({
          month: row.month,
          tillId: row.tillId,
          total: new Decimal(row.total),
          days: Number.parseInt(row.days, 10),
        }))
        .sort((a, b) => a.month.localeCompare(b.month) || a.tillId - b.tillId),
      cashiers: userIds
        .map((userId) => {
          const sold = cashierRows.find((row) => row.userId === userId);
          const shifts = cashierShifts.find((row) => row.userId === userId);
          return {
            userId,
            name: names.get(userId) ?? null,
            daysWorked: sold ? Number.parseInt(sold.days, 10) : 0,
            shifts: shifts ? Number.parseInt(shifts.shifts, 10) : 0,
            salesCount: sold ? Number.parseInt(sold.salesCount, 10) : 0,
            salesTotal: new Decimal(sold?.total ?? '0'),
            variance: new Decimal(shifts?.variance ?? '0'),
          };
        })
        .sort((a, b) => b.salesTotal.comparedTo(a.salesTotal)),
    };
  }

  /** The tills with the bank account their transfers arrive in (for «Кассын тайлан»'s settings). */
  async tillAccounts(): Promise<
    { tillId: number; code: string; name: string; moneyAccountId: number | null }[]
  > {
    const rows = await this.db
      .select({
        tillId: posTills.id,
        code: posTills.code,
        name: posTills.name,
        moneyAccountId: posTills.transferMoneyAccountId,
      })
      .from(posTills)
      .where(inArray(posTills.status, ['ACTIVE']))
      .orderBy(asc(posTills.code));
    return rows;
  }
}

function assertDay(day: string): void {
  if (!isIsoDate(day)) {
    throw invalid('day', 'date', 'YYYY-MM-DD');
  }
}

function range(from: string, to: string): { from: string; to: string } {
  assertDay(from);
  assertDay(to);
  if (to < from) throw invalid('to', 'range', 'on or after from');
  if (to > addDays(from, MAX_DAYS - 1)) {
    throw invalid('to', 'range', `at most ${MAX_DAYS} days`);
  }
  return { from, to };
}

function differenceOf(handedIn: MaybeAmounts, sold: Amounts): MaybeAmounts {
  const out = {} as MaybeAmounts;
  for (const kind of HANDIN_KINDS) {
    const handed = handedIn[kind];
    out[kind] = handed === null ? null : handed.minus(sold[kind]);
  }
  return out;
}

export function totalsOf(days: readonly HandinDay[]): HandinTotals {
  const sold = zeros();
  const handedIn = zeros();
  const difference = zeros();
  const missing: Record<HandinKind, number> = { CASH: 0, TRANSFER: 0, CARD: 0, CREDIT: 0 };
  for (const day of days) {
    for (const kind of HANDIN_KINDS) {
      sold[kind] = sold[kind].plus(day.sold[kind]);
      const handed = day.handedIn[kind];
      const diff = day.difference[kind];
      if (handed === null || diff === null) {
        missing[kind] += 1;
        continue;
      }
      handedIn[kind] = handedIn[kind].plus(handed);
      difference[kind] = difference[kind].plus(diff);
    }
  }
  const totalDifference = HANDIN_KINDS.reduce((sum, kind) => sum.plus(difference[kind]), ZERO);
  return { sold, handedIn, difference, totalDifference, missing };
}
