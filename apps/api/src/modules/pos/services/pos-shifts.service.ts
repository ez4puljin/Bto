import { shiftCityTax } from './pos-city-tax';
import { Inject, Injectable } from '@nestjs/common';
import mn from '@tugeel/shared/i18n/mn.json';
import type { GlRole } from '@tugeel/shared/finance';
import { Decimal } from '@tugeel/shared/money';
import {
  cashVariance,
  expectedCash,
  handoverAmount,
  POS_LIMITS,
  type TenderKind,
} from '@tugeel/shared/pos';
import { businessDate } from '@tugeel/shared/time';
import { and, asc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid, notFound } from '../../../common/errors/app-error';
import {
  GlAccountsService,
  type JournalLineInput,
  JournalService,
  MoneyAccountsService,
  PaymentsService,
} from '../../finance';
import { type Actor, AuditService, type AuthContext, UserNamesService } from '../../identity';
import type { Accepted, ShiftCloseDoc, ShiftOpenDoc } from '../sale-doc';
import { posHandinChanges, posSaleLoyalty, posSales, posShifts, posTenders } from '../schema';
import type { EdgeNode } from './pos-edge-nodes.service';
import { PosCashiersService } from './pos-cashiers.service';
import { PosSettingsService } from './pos-settings.service';
import { PosTillsService } from './pos-tills.service';

export type ShiftRow = typeof posShifts.$inferSelect;

/** What a shift sold and took back, from its accepted documents. */
export interface ShiftTotals {
  salesCount: number;
  returnsCount: number;
  cashSales: Decimal;
  cashRefunds: Decimal;
  cardSales: Decimal;
  cardRefunds: Decimal;
  salesTotal: Decimal;
  returnsTotal: Decimal;
  salesVat: Decimal;
  returnsVat: Decimal;
  /** ADR-0109: the CREDIT tenders of the sales, and of the returns (taken off the debts). */
  creditSales: Decimal;
  creditRefunds: Decimal;
  /** ADR-0110: the VOUCHER tenders of the sales (a voucher's part is never refunded). */
  voucherSales: Decimal;
  /** ADR-0111: bank transfers taken at the till, and given back. */
  transferSales: Decimal;
  transferRefunds: Decimal;
  /**
   * ADR-0112: the POINTS tenders of the sales and of the returns (points given back), and the
   * points the sales earned and the returns took back.
   */
  pointsSales: Decimal;
  pointsRefunds: Decimal;
  pointsEarned: Decimal;
  pointsClawback: Decimal;
}

/** One payment type's money on a shift (ADR-0111), in the till's order; null type = older tenders. */
export interface ShiftPayment {
  paymentTypeId: number | null;
  name: string | null;
  kind: TenderKind;
  sales: Decimal;
  refunds: Decimal;
}

/**
 * What the shift's credit sales and their returns booked on their own invoices and credit notes
 * (ADR-0109): left out of the close's entry, which books the rest.
 */
export interface ShiftBooked {
  salesTotal: Decimal;
  salesVat: Decimal;
  returnsTotal: Decimal;
  returnsVat: Decimal;
  /** Cash taken by the invoiced sales less cash paid back by the credited returns. */
  cash: Decimal;
  card: Decimal;
  transfer: Decimal;
}

const NOTHING_BOOKED: ShiftBooked = {
  salesTotal: new Decimal(0),
  salesVat: new Decimal(0),
  returnsTotal: new Decimal(0),
  returnsVat: new Decimal(0),
  cash: new Decimal(0),
  card: new Decimal(0),
  transfer: new Decimal(0),
};

export interface HandoverInput {
  moneyAccountId: number | null;
  amount: Decimal | null;
  paidOn: string | null;
}

const ZERO = new Decimal(0);
const MONEY_SCALE = 2;

/**
 * Shifts (ADR-0064): opened and closed at the till and replayed here; the close books the shift's
 * money in one journal entry, the hand-over records the cash the accountant received.
 */
@Injectable()
export class PosShiftsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly names: UserNamesService,
    private readonly tills: PosTillsService,
    private readonly cashiers: PosCashiersService,
    private readonly settings: PosSettingsService,
    private readonly journal: JournalService,
    private readonly accounts: GlAccountsService,
    private readonly payments: PaymentsService,
    private readonly moneyAccounts: MoneyAccountsService,
  ) {}

  /** A shift opened at a till: one open shift per till; a repeated document is a duplicate. */
  async acceptOpen(tx: Tx, actor: Actor, node: EdgeNode, doc: ShiftOpenDoc): Promise<Accepted> {
    const existing = await this.byClientId(tx, node.id, doc.clientId);
    if (existing) return { id: existing.id, number: existing.number, created: false };
    const till = await this.tills.activeByCode(node.id, doc.tillCode, tx);
    await this.cashiers.assertActive(doc.cashierUserId, tx);
    const access = await this.tills.accessOf(till.id, tx);
    if (access.cashiers && !access.cashiers.has(doc.cashierUserId)) {
      throw new AppError(
        'POS_CASHIER_NOT_ON_TILL',
        `cashier ${doc.cashierUserId} is not on ${till.code}`,
        {
          userId: doc.cashierUserId,
          tillCode: till.code,
        },
      );
    }
    await this.cashiers.assertWorksTill(tx, doc.cashierUserId, till);
    if (doc.openingFloat.isNegative() || doc.openingFloat.decimalPlaces() > MONEY_SCALE) {
      throw invalid('openingFloat', 'money', 'a non-negative amount with 2 decimals');
    }
    const [open] = await tx
      .select({ id: posShifts.id, number: posShifts.number })
      .from(posShifts)
      .where(and(eq(posShifts.tillId, till.id), eq(posShifts.status, 'OPEN')));
    if (open) {
      throw new AppError('POS_TILL_BUSY', `till ${till.code} has the open shift ${open.number}`, {
        tillCode: till.code,
        number: open.number,
      });
    }
    const [row] = await tx
      .insert(posShifts)
      .values({
        clientId: doc.clientId,
        edgeNodeId: node.id,
        tillId: till.id,
        cashierUserId: doc.cashierUserId,
        number: doc.number,
        openedAt: doc.openedAt,
        openingFloat: doc.openingFloat,
      })
      .onConflictDoNothing({ target: [posShifts.edgeNodeId, posShifts.clientId] })
      .returning({ id: posShifts.id, number: posShifts.number });
    if (!row) {
      const raced = await this.byClientId(tx, node.id, doc.clientId);
      if (!raced) throw new Error('pos_shifts insert returned no row');
      return { id: raced.id, number: raced.number, created: false };
    }
    await this.audit.record(tx, actor, {
      action: 'OPEN',
      entity: 'pos_shifts',
      entityId: row.id,
      after: {
        number: doc.number,
        tillCode: till.code,
        cashierUserId: doc.cashierUserId,
        openingFloat: doc.openingFloat.toFixed(MONEY_SCALE),
      },
    });
    return { id: row.id, number: row.number, created: true };
  }

  /** The open shift a document belongs to, locked for the rest of the transaction. */
  async lockOpen(tx: Tx, nodeId: number, clientId: string): Promise<ShiftRow> {
    const [row] = await tx
      .select()
      .from(posShifts)
      .where(and(eq(posShifts.edgeNodeId, nodeId), eq(posShifts.clientId, clientId)))
      .for('update');
    if (!row) {
      throw new AppError('POS_SHIFT_STATE_INVALID', `shift ${clientId} is unknown`, {
        status: 'MISSING',
      });
    }
    if (row.status !== 'OPEN') {
      throw new AppError('POS_SHIFT_STATE_INVALID', `shift ${row.number} is ${row.status}`, {
        status: row.status,
        number: row.number,
      });
    }
    return row;
  }

  /**
   * The close (ADR-0064 #2): the shift's totals from its documents, the expected cash, the
   * variance, and one balanced journal entry — Dr POS_CASH (counted − float), Dr CARD_CLEARING,
   * Dr SALES_RETURN and VAT_PAYABLE for the returns, Cr POS_SALES and VAT_PAYABLE for the sales,
   * the variance on CASH_VARIANCE. A repeated close is a duplicate.
   */
  async acceptClose(
    tx: Tx,
    actor: Actor,
    node: Pick<EdgeNode, 'id'>,
    doc: ShiftCloseDoc,
  ): Promise<Accepted> {
    const [row] = await tx
      .select()
      .from(posShifts)
      .where(and(eq(posShifts.edgeNodeId, node.id), eq(posShifts.clientId, doc.clientId)))
      .for('update');
    if (!row) {
      throw new AppError('POS_SHIFT_STATE_INVALID', `shift ${doc.clientId} is unknown`, {
        status: 'MISSING',
      });
    }
    if (row.status !== 'OPEN') return { id: row.id, number: row.number, created: false };
    for (const [path, value] of [
      ['countedCash', doc.countedCash],
      ['floatKept', doc.floatKept],
    ] as const) {
      if (value.isNegative() || value.decimalPlaces() > MONEY_SCALE) {
        throw invalid(path, 'money', 'a non-negative amount with 2 decimals');
      }
    }
    const note =
      (doc.note?.trim() || null) ?? (doc.autoClosed ? mn.pos.shifts.autoClosedNote : null);
    if (note && note.length > POS_LIMITS.maxNote) {
      throw invalid('note', 'length', `at most ${POS_LIMITS.maxNote} characters`);
    }
    const totals = await this.totals(row.id, tx);
    const booked = await this.booked(row.id, tx);
    const expected = expectedCash({
      openingFloat: row.openingFloat,
      cashSales: totals.cashSales,
      cashRefunds: totals.cashRefunds,
    });
    // ADR-0346 (owner 2026-12-12): a shift the system closed at the end of its day was not counted.
    // Its cash is booked as expected (no variance, as a close at the centre, ADR-0140) and the shift
    // is marked: the cash handed in is confirmed per cashier and its vouchers show the difference.
    const counted = doc.autoClosed ? expected : doc.countedCash;
    const variance = cashVariance(counted, expected);
    const closeDay = businessDate(doc.closedAt);
    const entry = await this.bookClose(tx, actor, row, totals, counted, variance, closeDay, booked);
    await tx
      .update(posShifts)
      .set({
        status: 'CLOSED',
        closedAt: doc.closedAt,
        countedCash: counted,
        floatKept: doc.autoClosed ? new Decimal(0) : doc.floatKept,
        expectedCash: expected,
        variance,
        autoClosed: doc.autoClosed,
        note,
        salesCount: totals.salesCount,
        returnsCount: totals.returnsCount,
        cashSales: totals.cashSales,
        cashRefunds: totals.cashRefunds,
        cardSales: totals.cardSales,
        cardRefunds: totals.cardRefunds,
        salesTotal: totals.salesTotal,
        returnsTotal: totals.returnsTotal,
        salesVat: totals.salesVat,
        returnsVat: totals.returnsVat,
        creditSales: totals.creditSales,
        creditRefunds: totals.creditRefunds,
        voucherSales: totals.voucherSales,
        transferSales: totals.transferSales,
        transferRefunds: totals.transferRefunds,
        pointsSales: totals.pointsSales,
        pointsRefunds: totals.pointsRefunds,
        pointsEarned: totals.pointsEarned,
        pointsClawback: totals.pointsClawback,
        journalEntryId: entry?.id ?? null,
        journalNumber: entry?.number ?? null,
        updatedAt: sql`now()`,
      })
      .where(eq(posShifts.id, row.id));
    await this.audit.record(tx, actor, {
      action: 'CLOSE',
      entity: 'pos_shifts',
      entityId: row.id,
      after: {
        number: row.number,
        countedCash: counted.toFixed(MONEY_SCALE),
        autoClosed: doc.autoClosed,
        expectedCash: expected.toFixed(MONEY_SCALE),
        variance: variance.toFixed(MONEY_SCALE),
        salesCount: totals.salesCount,
        returnsCount: totals.returnsCount,
        journalEntry: entry?.number ?? null,
      },
    });
    return { id: row.id, number: row.number, created: true };
  }

  /**
   * ADR-0140: an admin closes from the centre a shift its edge can no longer close (the edge was
   * replaced or lost): the cash counted is taken as the cash expected (no variance), nothing is kept
   * in the drawer, and the close books as any other (ADR-0064 #2). The shift's documents the edge
   * still sends later are refused and wait in the rejections for a replay.
   */
  async closeAtCentre(ctx: AuthContext, shiftId: number, note: string | null): Promise<void> {
    await inTransaction(this.db, async (tx) => {
      const [row] = await tx
        .select()
        .from(posShifts)
        .where(eq(posShifts.id, shiftId))
        .for('update');
      if (!row) throw notFound('pos_shift', shiftId);
      if (row.status !== 'OPEN') {
        throw new AppError('POS_SHIFT_STATE_INVALID', `shift ${row.number} is ${row.status}`, {
          status: row.status,
          number: row.number,
        });
      }
      const totals = await this.totals(row.id, tx);
      const expected = expectedCash({
        openingFloat: row.openingFloat,
        cashSales: totals.cashSales,
        cashRefunds: totals.cashRefunds,
      });
      await this.acceptClose(
        tx,
        ctx,
        { id: row.edgeNodeId },
        {
          clientId: row.clientId,
          closedAt: new Date(),
          countedCash: expected,
          floatKept: new Decimal(0),
          note: note?.trim() || mn.pos.shifts.closedAtCentreNote,
          autoClosed: false,
        },
      );
      await this.audit.record(tx, ctx, {
        action: 'CLOSE_AT_CENTRE',
        entity: 'pos_shifts',
        entityId: row.id,
        after: { number: row.number, countedCash: expected.toFixed(MONEY_SCALE) },
      });
    });
  }

  /** The box a till's shift is handed into by default (ADR-0289): the till's own, else the store's. */
  async defaultHandoverBox(tillId: number, executor: Db | Tx = this.db): Promise<number | null> {
    const till = await this.tills.get(tillId, executor);
    if (till.handoverMoneyAccountId !== null) return till.handoverMoneyAccountId;
    return (await this.settings.get(executor)).handoverMoneyAccountId;
  }

  /**
   * The accountant received the shift's cash (ADR-0064 #3): an OTHER_IN voucher on the chosen cash
   * box against the POS_CASH account, in the same transaction as the shift's new status.
   */
  async handOver(ctx: AuthContext, shiftId: number, input: HandoverInput): Promise<void> {
    await inTransaction(this.db, async (tx) => {
      const [row] = await tx
        .select()
        .from(posShifts)
        .where(eq(posShifts.id, shiftId))
        .for('update');
      if (!row) throw notFound('pos_shift', shiftId);
      // ADR-0346: a shift the system closed carries no count; its cashiers' cash is typed instead.
      if (
        row.status !== 'CLOSED' ||
        row.autoClosed ||
        row.countedCash === null ||
        row.floatKept === null
      ) {
        throw new AppError('POS_SHIFT_STATE_INVALID', `shift ${row.number} is ${row.status}`, {
          status: row.status,
          number: row.number,
        });
      }
      // ADR-0289: the chosen box, else the till's own, else the store's; a closed one is refused
      // (never the store's box in its place).
      const moneyAccountId =
        input.moneyAccountId ?? (await this.defaultHandoverBox(row.tillId, tx));
      if (moneyAccountId === null) {
        throw invalid('moneyAccountId', 'required', 'choose the cash box');
      }
      const account = await this.moneyAccounts.get(moneyAccountId, tx);
      if (account.kind !== 'CASH' || account.status !== 'ACTIVE') {
        throw invalid('moneyAccountId', 'cash', 'an active cash box');
      }
      const amount = input.amount ?? handoverAmount(row.countedCash, row.floatKept);
      if (!amount.gt(0) || amount.decimalPlaces() > MONEY_SCALE) {
        throw invalid('amount', 'money', 'a positive amount with 2 decimals');
      }
      // Owner 2026-12-14: the till (with its hall) and who handed it in, no day (handinText).
      const voucher = await this.handinVoucherInTx(tx, ctx, {
        tillId: row.tillId,
        moneyAccountId,
        day: businessDate(row.closedAt ?? undefined),
        paidOn: input.paidOn ?? businessDate(),
        amount,
        cashierUserId: row.cashierUserId,
        reference: row.number,
      });
      await tx
        .update(posShifts)
        .set({
          status: 'HANDED_OVER',
          handoverPaymentId: voucher.id,
          handoverNumber: voucher.number,
          handoverAmount: amount,
          handedOverAt: sql`now()`,
          handedOverBy: ctx.userId,
          updatedAt: sql`now()`,
        })
        .where(eq(posShifts.id, shiftId));
      await this.audit.record(tx, ctx, {
        action: 'HANDOVER',
        entity: 'pos_shifts',
        entityId: shiftId,
        after: { number: row.number, voucher: voucher.number, amount: amount.toFixed(MONEY_SCALE) },
      });
    });
  }

  /**
   * ADR-0354 (owner 2026-12-14 «ЗБ баталсан дүнг засах боломжтой болго. Зассанаар 100101 гүйлгээг
   * шинэчлэгддэг байх. Түүх үргэлж үлддэг байна»): a confirmed shift hand-in changed or taken back.
   * The old voucher is reversed on its own day and, for a new amount, a new one posted on that day
   * into the same box, so no day's cash moves but by the difference; the change is kept for ever in
   * `pos_handin_changes`. null takes the hand-in back: the shift is closed and unconfirmed again.
   */
  async changeHandOver(
    ctx: AuthContext,
    shiftId: number,
    input: { amount: Decimal | null; reason: string | null },
  ): Promise<void> {
    if (
      input.amount !== null &&
      (!input.amount.gt(0) || input.amount.decimalPlaces() > MONEY_SCALE)
    ) {
      throw invalid('amount', 'money', 'a positive amount with 2 decimals');
    }
    const reason = input.reason?.trim() || null;
    await inTransaction(this.db, async (tx) => {
      const [row] = await tx
        .select()
        .from(posShifts)
        .where(eq(posShifts.id, shiftId))
        .for('update');
      if (!row) throw notFound('pos_shift', shiftId);
      if (
        row.status !== 'HANDED_OVER' ||
        row.handoverPaymentId === null ||
        row.handoverAmount === null
      ) {
        throw new AppError('POS_SHIFT_STATE_INVALID', `shift ${row.number} is ${row.status}`, {
          status: row.status,
          number: row.number,
        });
      }
      if (input.amount !== null && row.handoverAmount.eq(input.amount)) return;
      const old = await this.payments.get(row.handoverPaymentId);
      // A voucher already taken back in Finance («Төлбөр» → Хүчингүй) leaves the shift pointing at
      // it: the change then only frees the shift (and books the new amount), nothing to reverse.
      if (old.status !== 'VOID') {
        await this.payments.voidInTx(
          tx,
          ctx,
          row.handoverPaymentId,
          reason ?? mn.pos.handins.cashChangedReason,
          { tillHandin: true, onDate: old.paidOn },
        );
      }
      const voucher =
        input.amount === null
          ? null
          : await this.handinVoucherInTx(tx, ctx, {
              tillId: row.tillId,
              moneyAccountId: old.moneyAccountId,
              day: businessDate(row.closedAt ?? undefined),
              paidOn: old.paidOn,
              amount: input.amount,
              cashierUserId: row.cashOwnerUserId ?? row.cashierUserId,
              reference: row.number,
            });
      await tx
        .update(posShifts)
        .set(
          voucher === null || input.amount === null
            ? {
                status: 'CLOSED',
                handoverPaymentId: null,
                handoverNumber: null,
                handoverAmount: null,
                handedOverAt: null,
                handedOverBy: null,
                updatedAt: sql`now()`,
              }
            : {
                handoverPaymentId: voucher.id,
                handoverNumber: voucher.number,
                handoverAmount: input.amount,
                handedOverAt: sql`now()`,
                handedOverBy: ctx.userId,
                updatedAt: sql`now()`,
              },
        )
        .where(eq(posShifts.id, shiftId));
      await tx.insert(posHandinChanges).values({
        tillId: row.tillId,
        day: businessDate(row.closedAt ?? undefined),
        shiftId,
        cashierUserId: row.cashOwnerUserId ?? row.cashierUserId,
        oldAmount: row.handoverAmount,
        oldPaymentNumber: row.handoverNumber,
        newAmount: input.amount,
        newPaymentNumber: voucher?.number ?? null,
        reason,
        changedBy: ctx.userId,
      });
      await this.audit.record(tx, ctx, {
        action: 'UPDATE',
        entity: 'pos_shifts',
        entityId: shiftId,
        before: { voucher: row.handoverNumber, amount: row.handoverAmount.toFixed(MONEY_SCALE) },
        after: {
          voucher: voucher?.number ?? null,
          amount: input.amount?.toFixed(MONEY_SCALE) ?? null,
          reason,
        },
      });
    });
  }

  /**
   * A till's handed-in cash received into a cash box (ADR-0064 #3, ADR-0339): an OTHER_IN voucher
   * against the store's hand-in account (`pos_settings.handin_gl_account_id`, else the POS_CASH
   * role's), on the till party when the store names one (ADR-0300), with the text of `handinText`
   * (owner 2026-12-14). The caller has checked the box.
   */
  async handinVoucherInTx(
    tx: Tx,
    ctx: AuthContext,
    input: {
      tillId: number;
      moneyAccountId: number;
      day: string;
      paidOn: string;
      amount: Decimal;
      cashierUserId: number;
      reference: string;
      key?: string | null;
    },
  ): Promise<{ id: number; number: string }> {
    const settings = await this.settings.get(tx);
    const glAccountId =
      settings.handinGlAccountId ?? (await this.accounts.byRole('POS_CASH', tx)).id;
    const till = await this.tills.get(input.tillId, tx);
    const cashierName = (await this.names.namesOf([input.cashierUserId])).get(input.cashierUserId);
    return this.payments.recordInTx(
      tx,
      ctx,
      {
        kind: 'OTHER_IN',
        moneyAccountId: input.moneyAccountId,
        customerId: null,
        // ADR-0300: the cash leaves the till party's account when the shift's close put it there.
        otherCustomerId: settings.tillPartyCustomerId,
        glAccountId,
        amount: input.amount,
        paidOn: input.paidOn,
        description: handinText(till.warehouseName, till.name, cashierName ?? null),
        reference: input.reference,
        counterpartyName: cashierName ?? null,
        collectedBy: input.cashierUserId,
        ...(input.key ? { key: input.key } : {}),
      },
      // ADR-0346: the floor organiser confirms it without finance rights of their own.
      { tillHandin: true },
    );
  }

  /** The shift's money from its accepted documents (live for an open shift). */
  async totals(shiftId: number, executor: Db | Tx = this.db): Promise<ShiftTotals> {
    const sale = (kind: 'SALE' | 'RETURN', column: 'total' | 'vat_total') =>
      sql<string>`coalesce(sum(CASE WHEN ${posSales.kind} = ${kind} THEN ${sql.raw(`"pos_sales"."${column}"`)} ELSE 0 END), 0)`;
    const [header] = await executor
      .select({
        salesCount: sql<string>`count(*) FILTER (WHERE ${posSales.kind} = 'SALE')`,
        returnsCount: sql<string>`count(*) FILTER (WHERE ${posSales.kind} = 'RETURN')`,
        salesTotal: sale('SALE', 'total'),
        returnsTotal: sale('RETURN', 'total'),
        salesVat: sale('SALE', 'vat_total'),
        returnsVat: sale('RETURN', 'vat_total'),
      })
      .from(posSales)
      .where(eq(posSales.shiftId, shiftId));
    const tender = (kind: 'SALE' | 'RETURN', tenderKind: TenderKind) =>
      sql<string>`coalesce(sum(CASE WHEN ${posSales.kind} = ${kind} AND ${posTenders.kind} = ${tenderKind} THEN ${posTenders.amount} ELSE 0 END), 0)`;
    const [tenders] = await executor
      .select({
        cashSales: tender('SALE', 'CASH'),
        cashRefunds: tender('RETURN', 'CASH'),
        cardSales: tender('SALE', 'CARD'),
        cardRefunds: tender('RETURN', 'CARD'),
        creditSales: tender('SALE', 'CREDIT'),
        creditRefunds: tender('RETURN', 'CREDIT'),
        voucherSales: tender('SALE', 'VOUCHER'),
        transferSales: tender('SALE', 'TRANSFER'),
        transferRefunds: tender('RETURN', 'TRANSFER'),
        pointsSales: tender('SALE', 'POINTS'),
        pointsRefunds: tender('RETURN', 'POINTS'),
      })
      .from(posTenders)
      .innerJoin(posSales, eq(posSales.id, posTenders.saleId))
      .where(eq(posSales.shiftId, shiftId));
    const [points] = await executor
      .select({
        earned: sql<string>`coalesce(sum(${posSaleLoyalty.earned}), 0)`,
        clawback: sql<string>`coalesce(sum(${posSaleLoyalty.clawback}), 0)`,
      })
      .from(posSaleLoyalty)
      .innerJoin(posSales, eq(posSales.id, posSaleLoyalty.saleId))
      .where(eq(posSales.shiftId, shiftId));
    const money = (value: string | undefined) => new Decimal(value ?? '0');
    return {
      salesCount: Number.parseInt(header?.salesCount ?? '0', 10),
      returnsCount: Number.parseInt(header?.returnsCount ?? '0', 10),
      cashSales: money(tenders?.cashSales),
      cashRefunds: money(tenders?.cashRefunds),
      cardSales: money(tenders?.cardSales),
      cardRefunds: money(tenders?.cardRefunds),
      salesTotal: money(header?.salesTotal),
      returnsTotal: money(header?.returnsTotal),
      salesVat: money(header?.salesVat),
      returnsVat: money(header?.returnsVat),
      creditSales: money(tenders?.creditSales),
      creditRefunds: money(tenders?.creditRefunds),
      voucherSales: money(tenders?.voucherSales),
      transferSales: money(tenders?.transferSales),
      transferRefunds: money(tenders?.transferRefunds),
      pointsSales: money(tenders?.pointsSales),
      pointsRefunds: money(tenders?.pointsRefunds),
      pointsEarned: money(points?.earned),
      pointsClawback: money(points?.clawback),
    };
  }

  /** The shift's money by payment type (ADR-0111): the till's lines of its Z. */
  async paymentsByType(shiftId: number, executor: Db | Tx = this.db): Promise<ShiftPayment[]> {
    const rows = await executor
      .select({
        paymentTypeId: posTenders.paymentTypeId,
        name: sql<string | null>`max(${posTenders.paymentTypeName})`,
        kind: posTenders.kind,
        sales: sql<string>`coalesce(sum(${posTenders.amount}) FILTER (WHERE ${posSales.kind} = 'SALE'), 0)`,
        refunds: sql<string>`coalesce(sum(${posTenders.amount}) FILTER (WHERE ${posSales.kind} = 'RETURN'), 0)`,
        first: sql<number>`min(${posTenders.id})`,
      })
      .from(posTenders)
      .innerJoin(posSales, eq(posSales.id, posTenders.saleId))
      .where(eq(posSales.shiftId, shiftId))
      .groupBy(posTenders.paymentTypeId, posTenders.kind)
      .orderBy(sql`min(${posTenders.id})`);
    return rows.map((row) => ({
      paymentTypeId: row.paymentTypeId,
      name: row.name,
      kind: row.kind,
      sales: new Decimal(row.sales),
      refunds: new Decimal(row.refunds),
    }));
  }

  /** The part of the shift its credit sales and returns booked themselves (ADR-0109). */
  async booked(shiftId: number, executor: Db | Tx = this.db): Promise<ShiftBooked> {
    const own = sql`(${posSales.invoiceId} IS NOT NULL OR ${posSales.creditNoteId} IS NOT NULL)`;
    const sale = (kind: 'SALE' | 'RETURN', column: 'total' | 'vat_total') =>
      sql<string>`coalesce(sum(CASE WHEN ${posSales.kind} = ${kind} AND ${own} THEN ${sql.raw(`"pos_sales"."${column}"`)} ELSE 0 END), 0)`;
    const [header] = await executor
      .select({
        salesTotal: sale('SALE', 'total'),
        salesVat: sale('SALE', 'vat_total'),
        returnsTotal: sale('RETURN', 'total'),
        returnsVat: sale('RETURN', 'vat_total'),
      })
      .from(posSales)
      .where(eq(posSales.shiftId, shiftId));
    const paid = (tenderKind: 'CASH' | 'CARD' | 'TRANSFER') =>
      sql<string>`coalesce(sum(CASE WHEN ${posTenders.kind} = ${tenderKind} AND ${own} THEN (CASE WHEN ${posSales.kind} = 'SALE' THEN ${posTenders.amount} ELSE -${posTenders.amount} END) ELSE 0 END), 0)`;
    const [tenders] = await executor
      .select({ cash: paid('CASH'), card: paid('CARD'), transfer: paid('TRANSFER') })
      .from(posTenders)
      .innerJoin(posSales, eq(posSales.id, posTenders.saleId))
      .where(eq(posSales.shiftId, shiftId));
    const money = (value: string | undefined) => new Decimal(value ?? '0');
    return {
      salesTotal: money(header?.salesTotal),
      salesVat: money(header?.salesVat),
      returnsTotal: money(header?.returnsTotal),
      returnsVat: money(header?.returnsVat),
      cash: money(tenders?.cash),
      card: money(tenders?.card),
      transfer: money(tenders?.transfer),
    };
  }

  /** A shift by the uuid its till gave it, in any state. */
  async byClientId(tx: Tx, nodeId: number, clientId: string): Promise<ShiftRow | null> {
    const [row] = await tx
      .select()
      .from(posShifts)
      .where(and(eq(posShifts.edgeNodeId, nodeId), eq(posShifts.clientId, clientId)));
    return row ?? null;
  }

  /**
   * The development re-post of F1's ledger (ADR-0089): a closed shift whose entry went with Finance
   * I's journal is booked again from the totals kept on it, dated its close day, and keeps the new
   * entry's id and number. Null when the shift has its entry, is still open, or moved nothing.
   */
  async repostCloseInTx(
    tx: Tx,
    actor: Actor,
    shiftId: number,
  ): Promise<{ id: number; number: string } | null> {
    const [row] = await tx.select().from(posShifts).where(eq(posShifts.id, shiftId)).for('update');
    if (!row || row.status === 'OPEN' || row.journalEntryId !== null || row.closedAt === null) {
      return null;
    }
    // ADR-0346: a shift closed by the system without a count booked its cash as expected.
    const counted = row.countedCash ?? row.expectedCash;
    if (counted === null) return null;
    const entry = await this.bookClose(
      tx,
      actor,
      row,
      row,
      counted,
      row.variance ?? new Decimal(0),
      businessDate(row.closedAt),
      await this.booked(row.id, tx),
    );
    if (!entry) return null;
    await tx
      .update(posShifts)
      .set({ journalEntryId: entry.id, journalNumber: entry.number, updatedAt: sql`now()` })
      .where(eq(posShifts.id, row.id));
    return entry;
  }

  /**
   * ADR-0367: a closed shift one of whose sales was deleted at the office. Its close entry has
   * already left the books with nothing reversed (`PosCreditService.saleDeletedInTx`); this books it
   * again from the shift's documents as they are now, dated the close day, and keeps the new totals
   * on the shift. The cash the cashier counted stays; what was expected and the variance follow
   * (a shift the system closed without a count, ADR-0346, books its cash as expected again).
   */
  async rebookCloseInTx(tx: Tx, actor: Actor, shiftId: number): Promise<void> {
    const [row] = await tx.select().from(posShifts).where(eq(posShifts.id, shiftId)).for('update');
    if (!row || row.status === 'OPEN' || row.closedAt === null) return;
    const totals = await this.totals(row.id, tx);
    const expected = expectedCash({
      openingFloat: row.openingFloat,
      cashSales: totals.cashSales,
      cashRefunds: totals.cashRefunds,
    });
    const counted = row.autoClosed ? expected : (row.countedCash ?? expected);
    const variance = cashVariance(counted, expected);
    const entry = await this.bookClose(
      tx,
      actor,
      row,
      totals,
      counted,
      variance,
      businessDate(row.closedAt),
      await this.booked(row.id, tx),
    );
    await tx
      .update(posShifts)
      .set({
        countedCash: counted,
        expectedCash: expected,
        variance,
        salesCount: totals.salesCount,
        returnsCount: totals.returnsCount,
        cashSales: totals.cashSales,
        cashRefunds: totals.cashRefunds,
        cardSales: totals.cardSales,
        cardRefunds: totals.cardRefunds,
        salesTotal: totals.salesTotal,
        returnsTotal: totals.returnsTotal,
        salesVat: totals.salesVat,
        returnsVat: totals.returnsVat,
        creditSales: totals.creditSales,
        creditRefunds: totals.creditRefunds,
        voucherSales: totals.voucherSales,
        transferSales: totals.transferSales,
        transferRefunds: totals.transferRefunds,
        pointsSales: totals.pointsSales,
        pointsRefunds: totals.pointsRefunds,
        pointsEarned: totals.pointsEarned,
        pointsClawback: totals.pointsClawback,
        journalEntryId: entry?.id ?? null,
        journalNumber: entry?.number ?? null,
        updatedAt: sql`now()`,
      })
      .where(eq(posShifts.id, row.id));
  }

  /** The closed shifts without an entry, oldest close first (the development re-post). */
  async closedWithoutEntry(): Promise<number[]> {
    const rows = await this.db
      .select({ id: posShifts.id })
      .from(posShifts)
      .where(and(isNull(posShifts.journalEntryId), isNotNull(posShifts.closedAt)))
      .orderBy(asc(posShifts.closedAt), asc(posShifts.id));
    return rows.map((row) => row.id);
  }

  /** The close entry; null when nothing moved and the count matched. */
  private async bookClose(
    tx: Tx,
    actor: Actor,
    shift: ShiftRow,
    totals: Parameters<typeof shiftCloseLines>[0]['totals'],
    countedCash: Decimal,
    variance: Decimal,
    closeDay: string,
    booked: ShiftBooked,
  ): Promise<{ id: number; number: string } | null> {
    // ADR-0300: the cash and card stand on the store's till party when the admin named one (the
    // chart puts them on receivable accounts, the owner's 120104 / 120105).
    const tillParty = (await this.settings.get(tx)).tillPartyCustomerId;
    const lines = shiftCloseLines({
      city: await shiftCityTax(tx, shift.id),
      openingFloat: shift.openingFloat,
      countedCash,
      variance,
      totals,
      booked,
    }).map((line) =>
      tillParty !== null && (line.role === 'POS_CASH' || line.role === 'CARD_CLEARING')
        ? { ...line, customerId: tillParty }
        : line,
    );
    if (lines.length === 0) return null;
    if (tillParty === null) {
      // Refused (the close waits in the rejections) rather than failing the till's whole batch.
      for (const role of ['POS_CASH', 'CARD_CLEARING'] as const) {
        if (!lines.some((line) => line.role === role)) continue;
        if (await this.accounts.roleIsByParty(role, tx)) {
          throw new AppError(
            'POS_TILL_PARTY_MISSING',
            `the ${role} account is kept by party and the store names no till party`,
            { role },
          );
        }
      }
    }
    const till = await this.tills.get(shift.tillId, tx);
    const cashierName = (await this.names.namesOf([shift.cashierUserId])).get(shift.cashierUserId);
    const entry = await this.journal.post(tx, actor, {
      entryDate: closeDay,
      // ADR-0123: the till's own sales floor, not the edge's.
      warehouseIds: [till.warehouseId],
      description: label(shift.number, [till.name, cashierName].filter(Boolean).join(' · ')),
      source: 'AUTO_POS_SHIFT',
      sourceType: 'POS_SHIFT',
      sourceId: shift.id,
      lines,
    });
    return entry;
  }
}

/**
 * A shift close's entry (ADR-0064 #2): Dr POS_CASH (counted − float), Dr CARD_CLEARING, Dr
 * SALES_RETURN and VAT_PAYABLE for the returns, Cr POS_SALES and VAT_PAYABLE for the sales, the
 * variance on CASH_VARIANCE; zero lines skipped, none at all when nothing moved. Also used by the
 * development re-post (`pnpm finance:repost-journal`, ADR-0089) from the totals kept on the shift.
 * ADR-0109: what the credit sales and their returns booked on their own invoices and credit notes
 * (their revenue, VAT, and the cash and card the till took or paid back for them) is left out;
 * the counted cash, the expected cash and the variance are the drawer's, unchanged. ADR-0110: Dr
 * VOUCHER_CLEARING for what partner vouchers paid; each partner's bill credits it. ADR-0112 (the
 * bonus card, TODO-VERIFY D16): Dr LOYALTY_LIABILITY for the points spent and Cr for the points
 * given back; the points earned Dr LOYALTY_EXPENSE / Cr LOYALTY_LIABILITY, those taken back the
 * reverse.
 */
export function shiftCloseLines(input: {
  city?: { sales: Decimal; returns: Decimal; base: Decimal };
  openingFloat: Decimal;
  countedCash: Decimal;
  variance: Decimal;
  totals: Pick<
    ShiftTotals,
    'cardSales' | 'cardRefunds' | 'returnsTotal' | 'returnsVat' | 'salesTotal' | 'salesVat'
  > &
    Partial<
      Pick<
        ShiftTotals,
        | 'voucherSales'
        | 'transferSales'
        | 'transferRefunds'
        | 'pointsSales'
        | 'pointsRefunds'
        | 'pointsEarned'
        | 'pointsClawback'
      >
    >;
  booked?: ShiftBooked;
}): JournalLineInput[] {
  const { totals } = input;
  const booked = input.booked ?? NOTHING_BOOKED;
  const city = input.city ?? { sales: ZERO, returns: ZERO, base: ZERO };
  const salesTotal = totals.salesTotal.minus(booked.salesTotal).minus(city.sales);
  const salesVat = totals.salesVat.minus(booked.salesVat);
  const returnsTotal = totals.returnsTotal.minus(booked.returnsTotal).minus(city.returns);
  const returnsVat = totals.returnsVat.minus(booked.returnsVat);
  const signed: { role: GlRole; amount: Decimal }[] = [
    // Positive = debit, negative = credit.
    { role: 'POS_CASH', amount: input.countedCash.minus(input.openingFloat).minus(booked.cash) },
    {
      role: 'CARD_CLEARING',
      amount: totals.cardSales.minus(totals.cardRefunds).minus(booked.card),
    },
    { role: 'VOUCHER_CLEARING', amount: totals.voucherSales ?? ZERO },
    {
      role: 'LOYALTY_LIABILITY',
      amount: (totals.pointsSales ?? ZERO)
        .minus(totals.pointsRefunds ?? ZERO)
        .minus(totals.pointsEarned ?? ZERO)
        .plus(totals.pointsClawback ?? ZERO),
    },
    {
      role: 'LOYALTY_EXPENSE',
      amount: (totals.pointsEarned ?? ZERO).minus(totals.pointsClawback ?? ZERO),
    },
    {
      role: 'TRANSFER_CLEARING',
      amount: (totals.transferSales ?? ZERO)
        .minus(totals.transferRefunds ?? ZERO)
        .minus(booked.transfer),
    },
    { role: 'CASH_VARIANCE', amount: input.variance.negated() },
    { role: 'SALES_RETURN', amount: returnsTotal.minus(returnsVat) },
    { role: 'POS_SALES', amount: salesTotal.minus(salesVat).negated() },
    { role: 'VAT_PAYABLE', amount: returnsVat.minus(salesVat) },
    { role: 'CITY_TAX_PAYABLE', amount: city.returns.minus(city.sales) },
  ];
  // The VAT line's taxable base: the net of VAT the sales less the returns, as a till credit
  // sale's own invoice carries it (the intake needs a base on a tax line, ADR-0300).
  const vatBase = salesTotal.minus(salesVat).minus(returnsTotal.minus(returnsVat)).abs();
  return signed
    .filter((entry) => !entry.amount.isZero())
    .map((entry) => ({
      role: entry.role,
      debit: entry.amount.gt(0) ? entry.amount : ZERO,
      credit: entry.amount.lt(0) ? entry.amount.negated() : ZERO,
      ...(entry.role === 'VAT_PAYABLE' ? { taxBase: vatBase } : {}),
      ...(entry.role === 'CITY_TAX_PAYABLE' ? { taxBase: city.base } : {}),
    }));
}

/**
 * The hand-over voucher's text (owner 2026-12-14): the till, with its hall unless its name already
 * says it, and the cashier who handed it in, no day (the row shows its date) — «Пос1 - Үндсэн заал
 * - Баянмөнх тушаасан бэлэн мөнгө». ADR-0310's «2026-12-08 Пос1 - тушаасан бэлэн мөнгө» stays on
 * the vouchers posted before and reads the same way in the reports (`PosHandinLabelsService`).
 */
export function handinText(
  hallName: string | null,
  tillName: string,
  cashierName: string | null,
): string {
  const hall = hallName?.trim();
  const till = tillName.trim();
  const place = hall && !till.includes(hall) ? `${hall} - ${till}` : till;
  const who = cashierName?.trim();
  return (
    who ? `${place} - ${who} ${mn.pos.handins.cashText}` : `${place} ${mn.pos.handins.cashWord}`
  ).slice(0, 300);
}

/** The text of 2026-12-14's first form, «<hall> - <till> бэлэн мөнгө», kept on a few vouchers. */
export function firstHandinText(hallName: string | null, tillName: string): string {
  const hall = hallName?.trim();
  const till = `${tillName} ${mn.pos.handins.cashWord}`;
  return (hall ? `${hall} - ${till}` : till).slice(0, 300);
}

const OLD_HANDIN = new RegExp(
  `^\\d{4}-\\d{2}-\\d{2} (.+) - ${mn.pos.handins.cashText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`,
);

/** The till's name in a hand-in text of ADR-0310 («<day> <till> - тушаасан бэлэн мөнгө»), or null. */
export function oldHandinTill(memo: string): string | null {
  return OLD_HANDIN.exec(memo.trim())?.[1]?.trim() || null;
}

function label(number: string, who: string | null | undefined): string {
  const name = who?.trim();
  return name ? `${number} — ${name}`.slice(0, 300) : number;
}
