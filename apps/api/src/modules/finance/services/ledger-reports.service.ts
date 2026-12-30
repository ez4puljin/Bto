import { SupplierTermsService } from './supplier-terms.service';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { OTHER_COMPANY_ACCOUNT_CODES } from '@tugeel/shared/finance';
import mn from '@tugeel/shared/i18n/mn.json';
import { Decimal } from '@tugeel/shared/money';
import { inArray, or } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import {
  type ExcelColumn,
  type ExcelRow,
  tableWorkbook,
} from '../../../common/excel/table-workbook';
import {
  type FinLedgerAccountOption,
  type FinLedgerControl,
  type FinLedgerFilter,
  type FinLedgerLines,
  type FinLedgerReportRow,
  FinReports,
} from '../../../finance-core';
import { ERKHET_BOOKS } from '@tugeel/shared/erkhet';
import { BTO_SOURCE, FIN_DOC_TYPES, FinPartiesBridge } from '../../fin-bridge';
import { type AuthContext, UserNamesService } from '../../identity';
import { GoodsIssuesService, ReceiptsService } from '../../inventory';
import { CustomersService, SuppliersService } from '../../partners';
import { SalesOrderQueryService } from '../../sales';
import {
  LEDGER_TILLS,
  type LedgerTills,
  VOUCHER_MEMO_LABELS,
  type VoucherMemoLabels,
} from '../hooks';
import { bankStatementLines, creditNotes, invoices } from '../schema';
import { FinBooks, VOUCHER_COUNTERPARTY, VOUCHER_MEMO } from './fin-books';

/** The two ledger reports (ADR-0133): receivables and payables by party, and cash and bank. */
export const LEDGER_REPORT_KINDS = ['PARTY', 'MONEY'] as const;
export type LedgerReportKind = (typeof LEDGER_REPORT_KINDS)[number];

/** A line without another company's accounts among its counter accounts (`D:` or `C:` + code). */
const ownCounters = (row: FinLedgerLine): FinLedgerLine => ({
  ...row,
  counters: row.counters.filter((side) => !OTHER_COMPANY_ACCOUNT_CODES.includes(side.slice(2))),
});

/** The accounts each report shows unless the caller picks accounts or groups. */
const KIND_CONTROLS: Record<LedgerReportKind, readonly FinLedgerControl[]> = {
  PARTY: ['RECEIVABLE', 'PAYABLE', 'ADVANCE_RECEIVED', 'ADVANCE_PAID'],
  MONEY: ['MONEY'],
};

/** What the report's prompt asks (Erkhet's «Тайлан авах» window). */
export interface LedgerReportQuery {
  kind: LedgerReportKind;
  from: string;
  to: string;
  accountIds?: readonly number[];
  groupCodes?: readonly string[];
  customerIds?: readonly number[];
  supplierIds?: readonly number[];
  /** Customers of this group and of the groups below it. */
  customerCategoryId?: number;
  /** Customers of these groups and of the groups below them (ADR-0379). */
  customerCategoryIds?: readonly number[];
  description?: string;
  counterAccount?: string;
  /** Also rows without an opening or a turnover. */
  withEmpty?: boolean;
  /** Also an entry taken back on its own day and that reversal (ADR-0326). */
  withCancelled?: boolean;
}

/** The party of a row as Bto knows it. */
export interface LedgerParty {
  partyId: string;
  kind: 'CUSTOMER' | 'SUPPLIER' | 'OTHER';
  /** The customer's or supplier's id in Bto. */
  refId: number | null;
  code: string | null;
  name: string;
}

export interface LedgerReportRow extends Omit<FinLedgerReportRow, 'partyId' | 'partyName'> {
  party: LedgerParty | null;
}

export interface LedgerReport {
  kind: LedgerReportKind;
  from: string;
  to: string;
  rows: LedgerReportRow[];
  totals: { opening: Decimal; debit: Decimal; credit: Decimal; closing: Decimal };
}

/**
 * Who made a line (owner 2026-12-17, «Үүсгэсэн хэрэглэгч»): `user:<id>` the staff member who
 * created the receipt, the issue or the order (or posted the voucher), `till:<id>` a supermarket
 * till, `bank` a bank statement, `app` the customer app, `erkhet` a copy of Erkhet, `system`.
 */
export interface LedgerCreator {
  key: string;
  label: string;
}

/** «Үүсгэсэн хэрэглэгч»'s view: every line of the report one creator made (owner 2026-12-17). */
export interface LedgerCreatorLines {
  /** Everyone who made a line of the report, with their line counts, by name. */
  creators: (LedgerCreator & { lines: number })[];
  /** The chosen creator's lines, by account and party; none without a choice. */
  rows: (FinLedgerLine & { accountId: number })[];
  accounts: { accountId: number; code: string; name: string }[];
  parties: Map<string, LedgerParty>;
  orderNumbers: Map<string, string>;
  memoLabels: Map<number, string>;
  creatorOf: Map<number, LedgerCreator>;
  discounts: Map<number, Decimal>;
  truncated: boolean;
}

export interface LedgerLines extends FinLedgerLines {
  /** Bto's parties of the lines, by the core's party id. */
  parties: Map<string, LedgerParty>;
  /**
   * The sales order (the board's card) behind each sales invoice's line, by the line's source
   * document id: from the document's `orderNumber` attribute, or the invoice for one posted before
   * the attribute was written (2026-12-12, owner).
   */
  orderNumbers: Map<string, string>;
  /**
   * A voucher text shown otherwise, by the line id (`VOUCHER_MEMO_LABELS`): a till's old hand-in
   * reads like the new ones (owner 2026-12-14).
   */
  memoLabels: Map<number, string>;
  /** Who made each line, by line id; empty unless asked (`withCreators`). */
  creators: Map<number, LedgerCreator>;
  /** What the discounts took off a receipt's payable, by line id (ADR-0424). */
  discounts: Map<number, Decimal>;
}

/**
 * Erkhet's ledger reports on Bto's books (ADR-0133): «Авлага өглөгийн тайлан» — the receivable,
 * payable and advance accounts per account × party — and «Мөнгөн хөрөнгийн тайлан» — the cash
 * and bank accounts: the opening, the period's debit and credit and the closing, with the lines
 * behind each row. Through the Finance Core's `FinReports`; `finance.read`.
 */
@Injectable()
export class LedgerReportsService implements OnModuleInit {
  private memoLabeller: VoucherMemoLabels | null = null;
  private ledgerTills: LedgerTills | null = null;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly books: FinBooks,
    private readonly reports: FinReports,
    private readonly parties: FinPartiesBridge,
    private readonly customers: CustomersService,
    private readonly suppliers: SuppliersService,
    private readonly contracts: SupplierTermsService,
    private readonly receipts: ReceiptsService,
    private readonly issues: GoodsIssuesService,
    private readonly orders: SalesOrderQueryService,
    private readonly userNames: UserNamesService,
    private readonly moduleRef: ModuleRef,
  ) {}

  onModuleInit(): void {
    try {
      this.memoLabeller = this.moduleRef.get<VoucherMemoLabels>(VOUCHER_MEMO_LABELS, {
        strict: false,
      });
    } catch {
      this.memoLabeller = null;
    }
    try {
      this.ledgerTills = this.moduleRef.get<LedgerTills>(LEDGER_TILLS, { strict: false });
    } catch {
      this.ledgerTills = null;
    }
  }

  /** The accounts to pick from; another company's is not offered (ADR-0423). */
  async accounts(ctx: AuthContext): Promise<FinLedgerAccountOption[]> {
    const accounts = await this.reports.ledgerAccounts(this.books.user(ctx), {
      company: await this.books.company(),
    });
    return accounts.filter((account) => !OTHER_COMPANY_ACCOUNT_CODES.includes(account.code));
  }

  async report(ctx: AuthContext, query: LedgerReportQuery): Promise<LedgerReport> {
    const filter = await this.filterOf(query);
    const totals = {
      opening: new Decimal(0),
      debit: new Decimal(0),
      credit: new Decimal(0),
      closing: new Decimal(0),
    };
    if (filter === null)
      return { kind: query.kind, from: query.from, to: query.to, rows: [], totals };
    const found = await this.reports.ledgerReport(this.books.user(ctx), {
      ...filter,
      byParty: query.kind === 'PARTY',
      withEmpty: query.withEmpty,
    });
    // ADR-0306: a supplier and its buyer card are one partner, so their rows on one account merge
    // into the supplier's row.
    const partnerOf = await this.partnersOf(
      found.flatMap((row) => (row.partyId ? [row.partyId] : [])),
    );
    const canonical = (partyId: string | null) =>
      partyId === null ? null : (partnerOf.get(partyId)?.supplierParty ?? partyId);
    const known = await this.partiesOf(
      found.flatMap((row) => {
        const own = canonical(row.partyId);
        return own === null ? [] : [{ partyId: own, partyName: row.partyName }];
      }),
    );
    const merged = new Map<string, LedgerReportRow>();
    for (const { partyId: found_party, partyName, ...row } of found) {
      totals.opening = totals.opening.plus(row.opening);
      totals.debit = totals.debit.plus(row.debit);
      totals.credit = totals.credit.plus(row.credit);
      totals.closing = totals.closing.plus(row.closing);
      const partyId = canonical(found_party);
      const key = `${row.accountId}:${partyId ?? ''}`;
      const same = merged.get(key);
      if (same) {
        same.opening = same.opening.plus(row.opening);
        same.debit = same.debit.plus(row.debit);
        same.credit = same.credit.plus(row.credit);
        same.closing = same.closing.plus(row.closing);
        continue;
      }
      merged.set(key, {
        ...row,
        party: partyId === null ? null : (known.get(partyId) ?? other(partyId, partyName)),
      });
    }
    const rows = [...merged.values()];
    return { kind: query.kind, from: query.from, to: query.to, rows, totals };
  }

  /** The lines of one row: the account and the party (`none`: lines without one; unset: all). */
  async lines(
    ctx: AuthContext,
    query: LedgerReportQuery & { accountId: number; partyId?: string; withCreators?: boolean },
  ): Promise<LedgerLines> {
    const filter = await this.filterOf(query);
    if (filter === null)
      return {
        opening: new Decimal(0),
        rows: [],
        truncated: false,
        parties: new Map(),
        orderNumbers: new Map(),
        memoLabels: new Map(),
        creators: new Map(),
        discounts: new Map(),
      };
    // A merged partner row (ADR-0306) opens the lines of both of its cards.
    const pair =
      query.partyId === undefined || query.partyId === 'none'
        ? undefined
        : (await this.partnersOf([query.partyId])).get(query.partyId);
    const found = await this.reports.ledgerLines(this.books.user(ctx), {
      ...filter,
      accountId: query.accountId,
      ...(pair
        ? { partyIds: [pair.supplierParty, pair.customerParty] }
        : { partyId: query.partyId === 'none' ? null : query.partyId }),
    });
    const rows =
      query.kind === 'PARTY'
        ? finalReceipts(
            byDocument(found.rows.map(ownCounters)),
            found.opening,
            (await this.accounts(ctx)).find((account) => account.accountId === query.accountId)
              ?.code,
          )
        : byDocument(found.rows);
    const discounts = await this.discountsOf(rows);
    const parties = await this.partiesOf(rows.flatMap((row) => (row.partyId ? [row] : [])));
    const orderNumbers = await this.orderNumbersOf(rows);
    const memoLabels = await this.memoLabelsOf(rows);
    const creators = query.withCreators
      ? await this.creatorsOf(rows)
      : new Map<number, LedgerCreator>();
    return { ...found, rows, parties, orderNumbers, memoLabels, creators, discounts };
  }

  /**
   * «Үүсгэсэн хэрэглэгч» (owner 2026-12-17): every line of the report's accounts in the period
   * under its conditions, who made each, and the chosen creator's lines with their sums; no
   * opening (a creator has no balance of their own).
   */
  async byCreator(
    ctx: AuthContext,
    query: LedgerReportQuery & { creator?: string },
  ): Promise<LedgerCreatorLines> {
    const empty: LedgerCreatorLines = {
      creators: [],
      rows: [],
      accounts: [],
      parties: new Map(),
      orderNumbers: new Map(),
      memoLabels: new Map(),
      creatorOf: new Map(),
      discounts: new Map(),
      truncated: false,
    };
    const filter = await this.filterOf(query);
    if (filter === null) return empty;
    const report = await this.report(ctx, query);
    const accounts = new Map<number, { accountId: number; code: string; name: string }>();
    for (const row of report.rows) {
      if (row.debit.isZero() && row.credit.isZero()) continue;
      accounts.set(row.accountId, { accountId: row.accountId, code: row.code, name: row.name });
    }
    let truncated = false;
    const all: (FinLedgerLine & { accountId: number })[] = [];
    // One account at a time: a pooled connection each, never the whole pool at once.
    for (const account of accounts.values()) {
      const found = await this.reports.ledgerLines(this.books.user(ctx), {
        ...filter,
        accountId: account.accountId,
        limit: MAX_CREATOR_LINES,
      });
      truncated ||= found.truncated;
      // Lines of one party next to each other, so a document's lines merge as on the report.
      const byParty = [...found.rows].sort((a, b) =>
        (a.partyId ?? '').localeCompare(b.partyId ?? ''),
      );
      const documents =
        query.kind === 'PARTY'
          ? finalReceipts(byDocument(byParty.map(ownCounters)), found.opening, account.code)
          : byDocument(byParty);
      for (const row of documents) all.push({ ...row, accountId: account.accountId });
    }
    const creatorOf = await this.creatorsOf(all);
    const counts = new Map<string, LedgerCreator & { lines: number }>();
    for (const row of all) {
      const creator = creatorOf.get(row.lineId) ?? unknownCreator();
      const known = counts.get(creator.key);
      if (known) known.lines += 1;
      else counts.set(creator.key, { ...creator, lines: 1 });
    }
    const creators = [...counts.values()].sort((a, b) => a.label.localeCompare(b.label, 'mn'));
    const chosen = query.creator;
    if (!chosen) return { ...empty, creators, accounts: [...accounts.values()], truncated };
    const picked = all.filter(
      (row) => (creatorOf.get(row.lineId) ?? unknownCreator()).key === chosen,
    );
    // ADR-0306: a supplier and its buyer card are one partner, as on the report's rows.
    const partnerOf = await this.partnersOf(
      picked.flatMap((row) => (row.partyId ? [row.partyId] : [])),
    );
    const rows = picked.map((row) => {
      const partyId =
        row.partyId === null ? null : (partnerOf.get(row.partyId)?.supplierParty ?? row.partyId);
      return partyId === row.partyId ? row : { ...row, partyId };
    });
    const [parties, orderNumbers, memoLabels, discounts] = await Promise.all([
      this.partiesOf(rows.flatMap((row) => (row.partyId ? [row] : []))),
      this.orderNumbersOf(rows),
      this.memoLabelsOf(rows),
      this.discountsOf(rows),
    ]);
    return {
      creators,
      rows,
      accounts: [...accounts.values()],
      parties,
      orderNumbers,
      memoLabels,
      creatorOf,
      discounts,
      truncated,
    };
  }

  /**
   * What the discounts took off each receipt's payable, by line id: the receipt's discounts as
   * they stand now, said beside its final amount on the supplier's side alone.
   */
  private async discountsOf(
    rows: readonly (FinLedgerLine & { discounted?: boolean })[],
  ): Promise<Map<number, Decimal>> {
    const receiptOf = new Map<number, number>();
    for (const row of rows) {
      const id = row.discounted ? receiptOfLine(row) : null;
      if (id !== null) receiptOf.set(row.lineId, Number.parseInt(id, 10));
    }
    if (receiptOf.size === 0) return new Map();
    const ids = [...receiptOf.values()];
    const [totals, contracts] = await Promise.all([
      this.receipts.discountTotalsOf(ids),
      this.contracts.amounts(ids),
    ]);
    const out = new Map<number, Decimal>();
    for (const [lineId, receiptId] of receiptOf) {
      const total = totals.get(receiptId) ?? contracts.get(receiptId);
      if (total) out.set(lineId, total);
    }
    return out;
  }

  /**
   * Who made each line (owner 2026-12-17): a goods receipt's or issue's creator, a sale's order's
   * creator (the rep), the customer app or the system, a till sale's, return's or close's till, a
   * bank statement's line, a copy of Erkhet; any other line its entry's poster.
   */
  private async creatorsOf(rows: readonly FinLedgerLine[]): Promise<Map<number, LedgerCreator>> {
    const labels = mn.reports.ledger.creators;
    const receiptIds = new Set<number>();
    const issueIds = new Set<number>();
    const invoiceIds = new Set<number>();
    const noteIds = new Set<number>();
    const shiftIds = new Set<number>();
    const finDocs = new Set<number>();
    const finEntries = new Set<number>();
    const userIds = new Set<number>();
    const source = (row: FinLedgerLine) => creatorSourceOf(row);
    for (const row of rows) {
      const of = source(row);
      if (of?.kind === 'RECEIPT') receiptIds.add(of.id);
      else if (of?.kind === 'ISSUE') issueIds.add(of.id);
      else if (of?.kind === 'INVOICE') invoiceIds.add(of.id);
      else if (of?.kind === 'CREDIT_NOTE') noteIds.add(of.id);
      else if (of?.kind === 'SHIFT') shiftIds.add(of.id);
      if (row.system === 'FIN') {
        if (row.documentId !== null) finDocs.add(row.documentId);
        finEntries.add(row.entryId);
      }
      const staff = staffOf(row.actor);
      if (staff !== null) userIds.add(staff);
    }
    const noTills = {
      invoices: new Map<number, { tillId: number; label: string }>(),
      creditNotes: new Map<number, { tillId: number; label: string }>(),
      shifts: new Map<number, { tillId: number; label: string }>(),
    };
    const [receiptBy, issueBy, invoiceRows, noteRows, tills, bankRows] = await Promise.all([
      this.receipts.creatorsOf([...receiptIds]),
      this.issues.creatorsOf([...issueIds]),
      invoiceIds.size
        ? this.db
            .select({ id: invoices.id, orderId: invoices.orderId, createdBy: invoices.createdBy })
            .from(invoices)
            .where(inArray(invoices.id, [...invoiceIds]))
        : [],
      noteIds.size
        ? this.db
            .select({ id: creditNotes.id, createdBy: creditNotes.createdBy })
            .from(creditNotes)
            .where(inArray(creditNotes.id, [...noteIds]))
        : [],
      this.ledgerTills && invoiceIds.size + noteIds.size + shiftIds.size > 0
        ? this.ledgerTills.tillsOf({
            invoiceIds: [...invoiceIds],
            creditNoteIds: [...noteIds],
            shiftIds: [...shiftIds],
          })
        : noTills,
      finDocs.size + finEntries.size > 0
        ? this.db
            .select({
              paymentId: bankStatementLines.paymentId,
              entryId: bankStatementLines.journalEntryId,
            })
            .from(bankStatementLines)
            .where(
              or(
                finDocs.size ? inArray(bankStatementLines.paymentId, [...finDocs]) : undefined,
                finEntries.size
                  ? inArray(bankStatementLines.journalEntryId, [...finEntries])
                  : undefined,
              ),
            )
        : [],
    ]);
    const orderBy = await this.orders.creatorsOf(
      invoiceRows.flatMap((row) => (row.orderId === null ? [] : [row.orderId])),
    );
    const invoiceBy = new Map(invoiceRows.map((row) => [row.id, row]));
    const noteBy = new Map(noteRows.map((row) => [row.id, row.createdBy]));
    const bankDocs = new Set(bankRows.flatMap((row) => (row.paymentId ? [row.paymentId] : [])));
    const bankEntries = new Set(bankRows.flatMap((row) => (row.entryId ? [row.entryId] : [])));
    for (const id of receiptBy.values()) userIds.add(id);
    for (const id of issueBy.values()) userIds.add(id);
    for (const row of invoiceRows) if (row.createdBy !== null) userIds.add(row.createdBy);
    for (const id of noteBy.values()) if (id !== null) userIds.add(id);
    for (const order of orderBy.values())
      if (order.createdBy !== null) userIds.add(order.createdBy);
    const names = await this.userNames.namesOf([...userIds]);
    const user = (id: number | null | undefined): LedgerCreator | null =>
      id === null || id === undefined
        ? null
        : { key: `user:${id}`, label: names.get(id) ?? `#${id}` };
    const till = (found: { tillId: number; label: string } | undefined): LedgerCreator | null =>
      found ? { key: `till:${found.tillId}`, label: found.label } : null;
    const out = new Map<number, LedgerCreator>();
    for (const row of rows) {
      const of = source(row);
      let creator: LedgerCreator | null = null;
      switch (of?.kind) {
        case 'RECEIPT':
          creator = user(receiptBy.get(of.id));
          break;
        case 'ISSUE':
          creator = user(issueBy.get(of.id));
          break;
        case 'INVOICE': {
          const invoice = invoiceBy.get(of.id);
          const order = invoice?.orderId ? orderBy.get(invoice.orderId) : undefined;
          creator =
            till(tills.invoices.get(of.id)) ??
            (order?.app
              ? { key: 'app', label: labels.app }
              : order?.auto
                ? { key: 'system', label: labels.system }
                : (user(order?.createdBy) ?? user(invoice?.createdBy)));
          break;
        }
        case 'CREDIT_NOTE':
          creator = till(tills.creditNotes.get(of.id)) ?? user(noteBy.get(of.id));
          break;
        case 'SHIFT':
          creator = till(tills.shifts.get(of.id));
          break;
        case 'ERKHET':
          creator = { key: 'erkhet', label: labels.erkhet };
          break;
        default:
          break;
      }
      if (
        creator === null &&
        row.system === 'FIN' &&
        ((row.documentId !== null && bankDocs.has(row.documentId)) || bankEntries.has(row.entryId))
      ) {
        creator = { key: 'bank', label: labels.bank };
      }
      creator ??=
        user(staffOf(row.actor)) ??
        (row.actor.kind === 'SYSTEM' ? { key: 'system', label: labels.system } : null);
      if (creator) out.set(row.lineId, creator);
    }
    return out;
  }

  /**
   * The labels, by line id, of the vouchers' texts that another module names otherwise, and a Bto
   * document's own «Гүйлгээний утга» in place of its number (owner 2026-12-15 for receipts,
   * 2026-12-16 for issues and supplier returns): a goods receipt's padaan discount line reads
   * «Падааны хөнгөлөлт — <утга>»; a supplier return or a damage charge without a note is named by
   * its kind, so it never reads as a bare number.
   */
  private async memoLabelsOf(rows: FinLedgerLines['rows']): Promise<Map<number, string>> {
    const out = new Map<number, string>();
    const docLines = rows.flatMap((row) => {
      const doc = noteSourceOf(row);
      return doc ? [{ lineId: row.lineId, ...doc }] : [];
    });
    const [receiptNotes, issueNotes] = await Promise.all([
      this.receipts.notesOf(docLines.flatMap((line) => (line.kind === 'RECEIPT' ? [line.id] : []))),
      this.issues.notesOf(docLines.flatMap((line) => (line.kind === 'ISSUE' ? [line.id] : []))),
    ]);
    for (const line of docLines) {
      const note = (line.kind === 'RECEIPT' ? receiptNotes : issueNotes).get(line.id);
      const label = note ? (line.prefix ? `${line.prefix} — ${note}` : note) : line.fallback;
      if (label) out.set(line.lineId, label);
    }
    if (this.memoLabeller === null) return out;
    const vouchers = rows.flatMap((row) => {
      const memo = row.documentAttributes[VOUCHER_MEMO]?.trim();
      if (!memo) return [];
      const counterparty = row.documentAttributes[VOUCHER_COUNTERPARTY]?.trim() || null;
      return [{ lineId: row.lineId, memo, counterparty }];
    });
    if (vouchers.length === 0) return out;
    const labels = await this.memoLabeller.labels(vouchers);
    vouchers.forEach((voucher, index) => {
      const label = labels[index];
      if (label) out.set(voucher.lineId, label);
    });
    return out;
  }

  /** The order numbers of the sales invoices among these lines, by the line's source document id. */
  private async orderNumbersOf(rows: FinLedgerLines['rows']): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const missing = new Map<number, string>();
    for (const row of rows) {
      if (row.system === 'FIN' || row.sourceDocType !== 'SALES_INVOICE' || !row.sourceDocId) {
        continue;
      }
      const attribute = row.documentAttributes.orderNumber?.trim();
      if (attribute) {
        out.set(row.sourceDocId, attribute);
        continue;
      }
      const match = /^(\d+)(?::\d+)?$/.exec(row.sourceDocId);
      if (match?.[1]) missing.set(Number.parseInt(match[1], 10), row.sourceDocId);
    }
    if (missing.size === 0) return out;
    const found = await this.db
      .select({ id: invoices.id, orderNumber: invoices.orderNumber })
      .from(invoices)
      .where(inArray(invoices.id, [...missing.keys()]));
    for (const invoice of found) {
      const sourceDocId = missing.get(invoice.id);
      if (sourceDocId && invoice.orderNumber) out.set(sourceDocId, invoice.orderNumber);
    }
    return out;
  }

  /** The report as an Excel sheet: one row per account × party, the totals last. */
  async workbook(ctx: AuthContext, query: LedgerReportQuery): Promise<Buffer> {
    const report = await this.report(ctx, query);
    const labels = mn.reports.ledger.columns;
    const title = mn.reports.ledger.titles[query.kind];
    const columns: ExcelColumn[] = [
      { name: labels.accountCode, kind: 'text' },
      { name: labels.accountName, kind: 'text' },
      ...(query.kind === 'PARTY'
        ? [
            { name: labels.partyCode, kind: 'text' } as const,
            { name: labels.partyName, kind: 'text' } as const,
          ]
        : []),
      { name: labels.openingDebit, kind: 'number' },
      { name: labels.openingCredit, kind: 'number' },
      { name: labels.debit, kind: 'number' },
      { name: labels.credit, kind: 'number' },
      { name: labels.closingDebit, kind: 'number' },
      { name: labels.closingCredit, kind: 'number' },
    ];
    const sides = (value: Decimal): [string, string] => [
      value.gt(0) ? value.toFixed(2) : '0.00',
      value.lt(0) ? value.negated().toFixed(2) : '0.00',
    ];
    const rows: ExcelRow[] = report.rows.map((row) => [
      row.code,
      row.name,
      ...(query.kind === 'PARTY' ? [row.party?.code ?? null, row.party?.name ?? null] : []),
      ...sides(row.opening),
      row.debit.toFixed(2),
      row.credit.toFixed(2),
      ...sides(row.closing),
    ]);
    rows.push([
      null,
      labels.total,
      ...(query.kind === 'PARTY' ? [null, null] : []),
      ...sides(report.totals.opening),
      report.totals.debit.toFixed(2),
      report.totals.credit.toFixed(2),
      ...sides(report.totals.closing),
    ]);
    return tableWorkbook(`${title} ${query.from} – ${query.to}`, { yes: '', no: '' }, (sheet) =>
      Promise.resolve(sheet.addRows(columns, rows)),
    );
  }

  /** The core's filter of a query; null when the chosen parties have no party in the core. */
  private async filterOf(query: LedgerReportQuery): Promise<FinLedgerFilter | null> {
    const picked = (query.accountIds?.length ?? 0) > 0 || (query.groupCodes?.length ?? 0) > 0;
    const customerIds = new Set(query.customerIds ?? []);
    const groups = [
      ...new Set([
        ...(query.customerCategoryId === undefined ? [] : [query.customerCategoryId]),
        ...(query.customerCategoryIds ?? []),
      ]),
    ];
    if (groups.length > 0) {
      const inGroup = await this.customers.idsInCategories(groups);
      if (customerIds.size === 0) for (const id of inGroup) customerIds.add(id);
      else for (const id of [...customerIds]) if (!inGroup.includes(id)) customerIds.delete(id);
      if (customerIds.size === 0) return null;
    }
    const supplierIds = new Set(query.supplierIds ?? []);
    let partyIds: string[] | undefined;
    if (customerIds.size > 0 || supplierIds.size > 0) {
      // ADR-0306: a supplier and its buyer card are one partner, so either brings both sides.
      const links = await this.customers.partnerLinks([...customerIds], [...supplierIds]);
      for (const link of links) {
        customerIds.add(link.customerId);
        supplierIds.add(link.supplierId);
      }
      const [ofCustomers, ofSuppliers] = await Promise.all([
        this.parties.partiesOfCustomers([...customerIds]),
        this.parties.partiesOfSuppliers([...supplierIds]),
      ]);
      partyIds = [...ofCustomers.values(), ...ofSuppliers.values()];
      if (partyIds.length === 0) return null;
    }
    return {
      company: await this.books.company(),
      from: query.from,
      to: query.to,
      accountIds: query.accountIds,
      groupCodes: query.groupCodes,
      ...(query.kind === 'PARTY' ? { exceptCodes: OTHER_COMPANY_ACCOUNT_CODES } : {}),
      controls: picked && query.kind === 'PARTY' ? undefined : KIND_CONTROLS[query.kind],
      partyIds,
      description: query.description,
      counterAccount: query.counterAccount,
      withCancelled: query.withCancelled === true,
      // A receipt counts once, at what it came to after its discounts and corrections (ADR-0424).
      ...(query.kind === 'PARTY' ? { netted: RECEIPT_DOCUMENTS } : {}),
    };
  }

  /**
   * The supplier ↔ buyer-card pairs (ADR-0306) among these core parties, by either party's id:
   * the supplier's party and the buyer card's party.
   */
  private async partnersOf(
    partyIds: readonly string[],
  ): Promise<Map<string, { supplierParty: string; customerParty: string }>> {
    const out = new Map<string, { supplierParty: string; customerParty: string }>();
    const ids = [...new Set(partyIds)];
    if (ids.length === 0) return out;
    const [customerOf, supplierOf] = await Promise.all([
      this.parties.customersOfParties(ids),
      this.parties.suppliersOfParties(ids),
    ]);
    const links = await this.customers.partnerLinks(
      [...new Set(customerOf.values())],
      [...new Set(supplierOf.values())],
    );
    if (links.length === 0) return out;
    const [ofCustomers, ofSuppliers] = await Promise.all([
      this.parties.partiesOfCustomers(links.map((link) => link.customerId)),
      this.parties.partiesOfSuppliers(links.map((link) => link.supplierId)),
    ]);
    for (const link of links) {
      const customerParty = ofCustomers.get(link.customerId);
      const supplierParty = ofSuppliers.get(link.supplierId);
      if (customerParty === undefined || supplierParty === undefined) continue;
      const pair = { supplierParty, customerParty };
      out.set(customerParty, pair);
      out.set(supplierParty, pair);
    }
    return out;
  }

  /** Bto's customers and suppliers behind the core's parties of these rows. */
  private async partiesOf(
    rows: readonly { partyId: string | null; partyName: string | null }[],
  ): Promise<Map<string, LedgerParty>> {
    const ids = [...new Set(rows.flatMap((row) => (row.partyId ? [row.partyId] : [])))];
    const names = new Map(rows.map((row) => [row.partyId, row.partyName]));
    const [customerOf, supplierOf] = await Promise.all([
      this.parties.customersOfParties(ids),
      this.parties.suppliersOfParties(ids),
    ]);
    const [customers, suppliers] = await Promise.all([
      this.customers.getMany([...new Set(customerOf.values())]),
      this.suppliers.getMany([...new Set(supplierOf.values())]),
    ]);
    const customerById = new Map(customers.map((row) => [row.id, row]));
    const supplierById = new Map(suppliers.map((row) => [row.id, row]));
    const out = new Map<string, LedgerParty>();
    for (const partyId of ids) {
      const customer = customerById.get(customerOf.get(partyId) ?? 0);
      const supplier = supplierById.get(supplierOf.get(partyId) ?? 0);
      if (customer) {
        out.set(partyId, {
          partyId,
          kind: 'CUSTOMER',
          refId: customer.id,
          code: customer.code,
          name: customer.name,
        });
      } else if (supplier) {
        out.set(partyId, {
          partyId,
          kind: 'SUPPLIER',
          refId: supplier.id,
          code: supplier.code,
          name: supplier.name,
        });
      } else {
        out.set(partyId, other(partyId, names.get(partyId) ?? null));
      }
    }
    return out;
  }
}

type FinLedgerLine = FinLedgerLines['rows'][number];

/** The most lines of one account «Үүсгэсэн хэрэглэгч»'s view reads. */
const MAX_CREATOR_LINES = 20_000;

/** A line nobody can be named for. */
function unknownCreator(): LedgerCreator {
  return { key: 'unknown', label: mn.reports.ledger.creators.unknown };
}

/** The staff member an entry's poster names (`user:<id>`), or null. */
function staffOf(actor: FinLedgerLine['actor']): number | null {
  if (actor.kind !== 'STAFF') return null;
  const match = /^user:(\d+)$/.exec(actor.ref);
  return match?.[1] ? Number.parseInt(match[1], 10) : null;
}

const ERKHET_DOC_TYPES: readonly string[] = [
  ERKHET_BOOKS.trDocType,
  ERKHET_BOOKS.openingDocType,
  ERKHET_BOOKS.allocationDocType,
];

/** The Bto document whose maker names a line, or null for a voucher, a manual entry and the rest. */
function creatorSourceOf(row: FinLedgerLine): {
  kind: 'RECEIPT' | 'ISSUE' | 'INVOICE' | 'CREDIT_NOTE' | 'SHIFT' | 'ERKHET';
  id: number;
} | null {
  if (row.system === 'FIN' || !row.sourceDocType) return null;
  if (ERKHET_DOC_TYPES.includes(row.sourceDocType)) return { kind: 'ERKHET', id: 0 };
  if (!row.sourceDocId) return null;
  const leading = /^(\d+)/.exec(row.sourceDocId)?.[1];
  const id = leading ? Number.parseInt(leading, 10) : null;
  switch (row.sourceDocType) {
    case 'GOODS_RECEIPT':
    case 'RECEIPT_RECOST':
    case 'STOCK_REVALUE':
      return id === null ? null : { kind: 'RECEIPT', id };
    case 'SUPPLIER_RETURN':
    case 'DAMAGE_CHARGE':
      return id === null ? null : { kind: 'ISSUE', id };
    case 'SALES_INVOICE':
      return id === null ? null : { kind: 'INVOICE', id };
    case 'SALES_RETURN':
      return id === null ? null : { kind: 'CREDIT_NOTE', id };
    case 'POS_SHIFT':
      return id === null ? null : { kind: 'SHIFT', id };
    case 'STOCK': {
      const match = /^(GR|GI):(\d+)/.exec(row.sourceDocId);
      if (!match?.[2]) return null;
      return { kind: match[1] === 'GR' ? 'RECEIPT' : 'ISSUE', id: Number.parseInt(match[2], 10) };
    }
    default:
      return null;
  }
}

/**
 * One line per source document (owner 2026-12-12, «баримтаар дүнгээр»): a document posted in
 * several entries — a supplier return's part per warehouse, a stock document's entries — is one
 * line with its debit and credit summed, the other side's accounts joined and the balance after its
 * last entry. Only neighbouring lines of one day, source and party merge; a voucher, a manual entry
 * or a line without a source stays its own line, and so does a receipt's padaan discount.
 */
export function byDocument(rows: readonly FinLedgerLine[]): FinLedgerLine[] {
  const out: FinLedgerLine[] = [];
  let lastKey: string | null = null;
  for (const row of rows) {
    const key = documentKey(row);
    const last = out.at(-1);
    if (last && key !== null && key === lastKey) {
      out[out.length - 1] = {
        ...last,
        lineDescription: last.lineDescription === row.lineDescription ? last.lineDescription : null,
        debit: last.debit.plus(row.debit),
        credit: last.credit.plus(row.credit),
        counters: [...new Set([...last.counters, ...row.counters])].sort(),
        balanceAfter: row.balanceAfter,
      };
      continue;
    }
    out.push(row);
    lastKey = key;
  }
  return out;
}

/** A goods receipt's documents in the books: its bill and what its later corrections booked. */
const RECEIPT_DOCUMENTS = {
  system: BTO_SOURCE,
  docTypes: [FIN_DOC_TYPES.SUPPLIER_BILL.docType, FIN_DOC_TYPES.RECEIPT_RECOST.docType],
} as const;

/** The receipt a line of `RECEIPT_DOCUMENTS` books, as the core nets it (`netted`); else null. */
function receiptOfLine(row: FinLedgerLine): string | null {
  if (row.system !== RECEIPT_DOCUMENTS.system || !row.sourceDocId) return null;
  if (!RECEIPT_DOCUMENTS.docTypes.some((docType) => docType === row.sourceDocType)) return null;
  return row.sourceDocId.split(':')[0] || null;
}

/**
 * One line per goods receipt at what it came to (ADR-0424, owner 2026-12-28 «Анхны үнэ биш одоогийн
 * засвар хийгдээд эцсийн дүнгүүд нь харагддаг»): its bill, the discounts and every later correction
 * of the period, on the account and with the party of the line, stand where the bill stood, on the
 * side of their net. A receipt corrected away to nothing (it went to another supplier) leaves no
 * line; one its discounts took to zero stays. A correction whose bill lies before the period keeps
 * its kind and reads by the receipt's own number. The balances run again over the lines that are
 * left, so the last one is the ledger's.
 */
export function finalReceipts(
  rows: readonly FinLedgerLine[],
  opening: Decimal,
  ownCode?: string,
): (FinLedgerLine & { discounted?: boolean })[] {
  const groups = new Map<string, FinLedgerLine[]>();
  const keyOf = (row: FinLedgerLine) => {
    const receipt = receiptOfLine(row);
    return receipt === null ? null : `${receipt}|${row.partyId ?? ''}`;
  };
  for (const row of rows) {
    const key = keyOf(row);
    if (key === null) continue;
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  const isBill = (row: FinLedgerLine) => row.sourceDocType === FIN_DOC_TYPES.SUPPLIER_BILL.docType;
  const isDiscount = (row: FinLedgerLine) =>
    row.lineDescription === mn.finance.stockBooks.purchaseDiscount;
  const sum = (lines: readonly FinLedgerLine[]) =>
    lines.reduce((total, line) => total.plus(line.debit).minus(line.credit), new Decimal(0));
  const out: (FinLedgerLine & { discounted?: boolean })[] = [];
  let balance = opening;
  for (const row of rows) {
    const key = keyOf(row);
    if (key === null) {
      balance = balance.plus(row.debit).minus(row.credit);
      out.push({ ...row, balanceAfter: balance });
      continue;
    }
    const group = groups.get(key) ?? [row];
    const bill = group.find((line) => isBill(line) && !isDiscount(line));
    const place = bill ?? group[0] ?? row;
    if (place !== row) continue;
    const net = sum(group);
    const discounted = group.some(isDiscount);
    if (net.isZero() && (!discounted || sum(group.filter((line) => !isDiscount(line))).isZero())) {
      continue;
    }
    balance = balance.plus(net);
    const counters = bill
      ? bill.counters
      : [...new Set(group.flatMap((line) => line.counters))].sort();
    out.push({
      ...place,
      sourceDocId: receiptOfLine(place),
      sourceDocNo: place.sourceDocNo?.replace(/\/e?\d+$/, '') ?? null,
      lineDescription: null,
      debit: net.gt(0) ? net : new Decimal(0),
      credit: net.lt(0) ? net.negated() : new Decimal(0),
      // With a discount the bill debits its own account too, which is no other side.
      counters: counters.filter((counter) => counter.slice(2) !== ownCode),
      balanceAfter: balance,
      ...(discounted ? { discounted } : {}),
    });
  }
  return out;
}

/** The source document a line belongs to, null when it merges with nothing. */
function documentKey(row: FinLedgerLine): string | null {
  if (row.system === 'FIN' || !row.sourceDocType || !row.sourceDocId) return null;
  const doc =
    row.sourceDocType === 'STOCK'
      ? /^([A-Z]+:\d+)/.exec(row.sourceDocId)?.[1]
      : /^(\d+)/.exec(row.sourceDocId)?.[1];
  if (!doc) return null;
  // A receipt's padaan discount (the payable it takes off) stays its own line under the receipt,
  // named «Падааны хөнгөлөлт» (owner 2026-12-15): one line with both a debit and a credit hid it.
  const part = row.lineDescription === mn.finance.stockBooks.purchaseDiscount ? 'discount' : '';
  return [row.entryDate, row.system, row.sourceDocType, doc, row.partyId ?? '', part].join('|');
}

/**
 * The Bto document whose «Гүйлгээний утга» names a line: a goods receipt (its bill, recost or stock
 * entry) or a goods issue (its stock entry, a supplier return's or a damage charge's part), with
 * the prefix its note takes and the label when it has none; null for any other line.
 */
function noteSourceOf(row: FinLedgerLine): {
  kind: 'RECEIPT' | 'ISSUE';
  id: number;
  prefix: string | null;
  fallback: string | null;
} | null {
  if (row.system === 'FIN' || !row.sourceDocType || !row.sourceDocId) return null;
  const leading = (text: string) => {
    const match = /^(\d+)/.exec(text);
    return match?.[1] ? Number.parseInt(match[1], 10) : null;
  };
  const labels = mn.finance.stockBooks;
  const of = (
    kind: 'RECEIPT' | 'ISSUE',
    id: number | null,
    prefix: string | null = null,
    fallback: string | null = null,
  ) => (id === null ? null : { kind, id, prefix, fallback });
  switch (row.sourceDocType) {
    case 'GOODS_RECEIPT':
      return of(
        'RECEIPT',
        leading(row.sourceDocId),
        row.lineDescription === labels.purchaseDiscount ? labels.purchaseDiscount : null,
      );
    case 'RECEIPT_RECOST':
      return of('RECEIPT', leading(row.sourceDocId), labels.revalue, labels.revalue);
    case 'SUPPLIER_RETURN':
      return of(
        'ISSUE',
        leading(row.sourceDocId),
        null,
        mn.inventory.issueExpenseTypes.SUPPLIER_RETURN,
      );
    case 'DAMAGE_CHARGE':
      return of('ISSUE', leading(row.sourceDocId), null, labels.damage);
    case 'STOCK': {
      const match = /^(GR|GI):(\d+)/.exec(row.sourceDocId);
      if (!match?.[2]) return null;
      return of(match[1] === 'GR' ? 'RECEIPT' : 'ISSUE', Number.parseInt(match[2], 10));
    }
    default:
      return null;
  }
}

function other(partyId: string, name: string | null): LedgerParty {
  return { partyId, kind: 'OTHER', refId: null, code: null, name: name ?? '' };
}
