import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import mn from '@tugeel/shared/i18n/mn.json';
import { Decimal } from '@tugeel/shared/money';
import { inArray } from 'drizzle-orm';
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
import { FinPartiesBridge } from '../../fin-bridge';
import type { AuthContext } from '../../identity';
import { GoodsIssuesService, ReceiptsService } from '../../inventory';
import { CustomersService, SuppliersService } from '../../partners';
import { VOUCHER_MEMO_LABELS, type VoucherMemoLabels } from '../hooks';
import { invoices } from '../schema';
import { FinBooks, VOUCHER_COUNTERPARTY, VOUCHER_MEMO } from './fin-books';

/** The two ledger reports (ADR-0133): receivables and payables by party, and cash and bank. */
export const LEDGER_REPORT_KINDS = ['PARTY', 'MONEY'] as const;
export type LedgerReportKind = (typeof LEDGER_REPORT_KINDS)[number];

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
  /** Customers of this group. */
  customerCategoryId?: number;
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

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly books: FinBooks,
    private readonly reports: FinReports,
    private readonly parties: FinPartiesBridge,
    private readonly customers: CustomersService,
    private readonly suppliers: SuppliersService,
    private readonly receipts: ReceiptsService,
    private readonly issues: GoodsIssuesService,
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
  }

  async accounts(ctx: AuthContext): Promise<FinLedgerAccountOption[]> {
    return this.reports.ledgerAccounts(this.books.user(ctx), {
      company: await this.books.company(),
    });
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
    query: LedgerReportQuery & { accountId: number; partyId?: string },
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
    const rows = byDocument(found.rows);
    const parties = await this.partiesOf(rows.flatMap((row) => (row.partyId ? [row] : [])));
    const orderNumbers = await this.orderNumbersOf(rows);
    const memoLabels = await this.memoLabelsOf(rows);
    return { ...found, rows, parties, orderNumbers, memoLabels };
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
    if (query.customerCategoryId !== undefined) {
      const inGroup = await this.customers.idsInCategory(query.customerCategoryId);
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
      controls: picked && query.kind === 'PARTY' ? undefined : KIND_CONTROLS[query.kind],
      partyIds,
      description: query.description,
      counterAccount: query.counterAccount,
      withCancelled: query.withCancelled === true,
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
      return of('RECEIPT', leading(row.sourceDocId), labels.revalue);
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
