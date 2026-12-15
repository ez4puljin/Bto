import { Injectable } from '@nestjs/common';
import type { PostBody } from '@tugeel/fin-contract';
import mn from '@tugeel/shared/i18n/mn.json';
import { Decimal } from '@tugeel/shared/money';
import { sql } from 'drizzle-orm';
import { businessDate } from '@tugeel/shared/time';
import type { Tx } from '../../../common/db/db.types';
import { AppError } from '../../../common/errors/app-error';
import { FinReader } from '../../../finance-core';
import { BTO_SOURCE, FIN_DOC_TYPES, FinPartiesBridge } from '../../fin-bridge';
import { type Actor, OrgService } from '../../identity';
import {
  type PurchaseBooks,
  type ReceiptBookFacts,
  type ReceiptRevisionBookFacts,
  type ReceiptBookTotals,
  StockPostingService,
  type SupplierReturnFacts,
} from '../../inventory';
import { FinBooks } from './fin-books';
import { FinPosting } from './fin-posting';
import { controlTotal, intakeLines, type RoleLine } from './intake-lines';
import { receiptCounterKey } from './receipt-counter-key';

const ZERO = new Decimal(0);

/** An error's message with its causes' (the driver's text sits under drizzle's). */
function errorText(error: unknown): string {
  const parts: string[] = [];
  for (let at: unknown = error, depth = 0; at instanceof Error && depth < 5; depth += 1) {
    parts.push(at.message);
    at = at.cause;
  }
  return parts.join(' | ');
}

/** The open items of one receipt's payable share this group (its bill and its re-costings). */
export const receiptGroupRef = (receiptId: number): string => `receipt:${receiptId}`;

/**
 * The supplier's payable from Bto's purchases (F3, ADR-0091), bound as inventory's PURCHASE_BOOKS
 * and posted through the Finance Core's intake inside the receipt's or the issue's transaction, as
 * source BTO with the staff member as the actor (a warehouse user needs no finance right):
 * - a receipt that gets its prices (costing version 1) is the supplier's bill
 *   `BTO/GOODS_RECEIPT/<id>`, one entry straight from the stock to the payable (ADR-0233): Dr stock
 *   (the costed value less what had already left), Dr cost of goods sold (that part: goods sold
 *   before the prices came), Dr input VAT / Cr payable, due on the receipt's date;
 * - the delivery note's discounts are income (ADR-0236): the stock goes in at the price before
 *   them, the payable is credited with the note's full amount and debited with the discount (the
 *   debit settles the bill's own item, so the note's amount less the discount stays open), and
 *   «Худалдан авалтын хөнгөлөлт» (the key PURCHASE_DISCOUNT) is credited with the discount without
 *   its VAT; a receipt costed before that decision has them inside its cost and books none;
 * - a later costing books only the differences of the same lines
 *   `BTO/RECEIPT_RECOST/<id>:<version>`: a bill when the payable takes a credit (its own debit
 *   settles it first, then the receipt's open bills), a credit settling the receipt's open bill
 *   when it takes only a debit, a journal when only the stock, the cost of sales and the VAT move;
 * - a supplier return `BTO/SUPPLIER_RETURN/<id>`: Dr payable / Cr stock, Cr input VAT, left open
 *   for the accountant to pair (TODO-VERIFY D8); a line priced by the return (owner 2026-12-08)
 *   credits the payable its price, VAT inside, the difference to its cost on the cost of sales.
 * Both receipt entries are dated the receipt's date, or today when that month is closed. The
 * confirmation of a receipt books nothing (its quantities only); goods received 310201 is no longer
 * used, except to clear what a receipt confirmed before ADR-0233 had credited there.
 * The accounts are the rules of the keys AP, VAT_INPUT, INVENTORY, COGS and PURCHASE_DISCOUNT
 * (temporary, TODO-VERIFY D16).
 */
@Injectable()
export class SupplierBillsService implements PurchaseBooks {
  constructor(
    private readonly intake: FinPosting,
    private readonly books: FinBooks,
    private readonly parties: FinPartiesBridge,
    private readonly reader: FinReader,
    private readonly org: OrgService,
    private readonly stock: StockPostingService,
  ) {}

  /**
   * `facts.previous` null: the whole receipt as one bill (its first costing; the development
   * re-post at its latest). `revision`: the bill's revision when a re-post books it again.
   */
  async receiptCostedInTx(
    tx: Tx,
    actor: Actor,
    facts: ReceiptBookFacts,
    revision = 1,
  ): Promise<void> {
    const groupRef = receiptGroupRef(facts.receiptId);
    // The account chosen on the receipt has a key of its own (ADR-0154), its re-costings too.
    const counterKey = facts.counterAccountCode
      ? { key: receiptCounterKey(facts.counterAccountCode) }
      : {};
    const first = facts.previous === null;
    const delta = facts.previous === null ? facts.totals : difference(facts.totals, facts.previous);
    // What the costing charged to goods that had already left; the rest of the value is stock.
    const variance = await this.stock.costingVariance(
      facts.receiptId,
      tx,
      first ? undefined : facts.version,
    );
    const cleared = first ? await this.bookedAtConfirmation(tx, actor, facts.receiptId) : ZERO;
    // The discounts the costing keeps out of the cost (ADR-0236): the payable is credited before
    // them and debited with them, and what the stock and the VAT exceed the payable by is income.
    const discount = (await this.stock.costingDiscount(facts.receiptId, tx, facts.version)).minus(
      first ? ZERO : await this.stock.costingDiscount(facts.receiptId, tx, facts.version - 1),
    );
    const gross = delta.payable.plus(discount);
    const income = delta.stock.plus(delta.vat).minus(delta.payable);
    // Two movements of the payable, each on the side of its sign; equal sides are one line.
    const credit = above(gross).plus(above(discount.negated()));
    const debit = above(gross.negated()).plus(above(discount));
    const source = first
      ? {
          docType: FIN_DOC_TYPES.SUPPLIER_BILL.docType,
          docId: String(facts.receiptId),
          docNo: facts.number,
          revision,
        }
      : {
          docType: FIN_DOC_TYPES.RECEIPT_RECOST.docType,
          docId: `${facts.receiptId}:${facts.version}`,
          docNo: `${facts.number}/${facts.version}`,
          revision: 1,
        };
    // A debit first closes its own document's credit; what is left settles what is still open of
    // the receipt's bills, and the rest stays open.
    const billsOpen = debit.gt(credit)
      ? await this.reader.groupOpenInTx(tx, this.books.source(actor), {
          company: await this.books.company(),
          system: BTO_SOURCE,
          groupRef,
          side: 'CREDIT',
        })
      : ZERO;
    const settles = [
      ...(credit.gt(0)
        ? [
            {
              target: {
                system: BTO_SOURCE,
                docType: source.docType,
                docId: source.docId,
                ...(source.revision > 1 ? { revision: source.revision } : {}),
              },
            },
          ]
        : []),
      ...(billsOpen.gt(0) ? [{ target: { groupRef } }] : []),
    ];
    const label = { description: mn.finance.stockBooks.purchaseDiscount };
    const owed: RoleLine | null = credit.gt(0)
      ? {
          role: 'AP',
          ...counterKey,
          debit: ZERO,
          credit,
          extra: {
            openItem: { dueDate: facts.date, groupRef },
            // A discount taken back by a re-costing, alone on the line.
            ...(gross.lte(0) ? label : {}),
          },
        }
      : null;
    const taken: RoleLine | null = debit.gt(0)
      ? {
          role: 'AP',
          ...counterKey,
          debit,
          credit: ZERO,
          extra: {
            openItem: { groupRef },
            ...(settles.length > 0 ? { settles } : {}),
            ...(gross.gte(0) ? label : {}),
          },
        }
      : null;
    const type =
      owed !== null
        ? FIN_DOC_TYPES.SUPPLIER_BILL
        : taken !== null
          ? FIN_DOC_TYPES.SUPPLIER_BILL_CREDIT
          : FIN_DOC_TYPES.RECEIPT_RECOST;
    await this.post(tx, actor, facts.supplierId, {
      docType: source.docType,
      docId: source.docId,
      docNo: source.docNo,
      ...(source.revision > 1 ? { revision: source.revision } : {}),
      documentType: type.code,
      date: facts.date,
      warehouseIds: facts.warehouseIds,
      lines: [
        signed('INVENTORY', delta.stock.minus(variance).minus(cleared)),
        signed('COGS', variance),
        signed('GOODS_RECEIVED', cleared),
        { ...signed('VAT_INPUT', delta.vat), taxBase: delta.vatBase.abs() },
        ...(owed === null ? [] : [owed]),
        ...(taken === null ? [] : [taken]),
        signed('PURCHASE_DISCOUNT', income.negated()),
      ],
    });
  }

  /**
   * An edit of a posted receipt (ADR-0336): the replaced lines' book value less what their goods
   * took out of the stock again moves between the stock and the cost of goods, on the receipt's
   * date (today when its month is closed), `RECEIPT_RECOST/<receipt>:e<edit>`.
   */
  async receiptRevisedInTx(tx: Tx, actor: Actor, facts: ReceiptRevisionBookFacts): Promise<void> {
    if (facts.gap.isZero()) return;
    await this.post(tx, actor, facts.supplierId, {
      docType: FIN_DOC_TYPES.RECEIPT_RECOST.docType,
      docId: `${facts.receiptId}:e${facts.revision}`,
      docNo: `${facts.number}/e${facts.revision}`,
      documentType: FIN_DOC_TYPES.RECEIPT_RECOST.code,
      date: facts.date,
      warehouseIds: facts.warehouseIds,
      lines: [signed('INVENTORY', facts.gap), signed('COGS', facts.gap.negated())],
    });
  }

  /**
   * A deleted receipt (ADR-0362): every document its postings made (`GOODS_RECEIPT/<id>`,
   * `RECEIPT_RECOST/<id>:…`, `STOCK/GR:<id>:…`) leaves the books with its entries, open items and
   * the allocations among them. Nothing is reversed. `fin.purge_documents` refuses a document that
   * is settled against one outside the set, or whose month is not open.
   */
  async receiptDeletedInTx(tx: Tx, receiptId: number): Promise<unknown[]> {
    const { rows } = await tx.execute<{ id: string; company_id: string }>(sql`
      SELECT d.id::text AS id, d.company_id::text AS company_id
        FROM fin.documents d JOIN fin.source_systems s ON s.id = d.source_system_id
       WHERE s.code = ${BTO_SOURCE}
         AND ((d.source_doc_type = ${FIN_DOC_TYPES.SUPPLIER_BILL.docType} AND d.source_doc_id = ${String(receiptId)})
           OR (d.source_doc_type = ${FIN_DOC_TYPES.RECEIPT_RECOST.docType} AND d.source_doc_id LIKE ${`${receiptId}:%`})
           OR (d.source_doc_type = ${FIN_DOC_TYPES.STOCK_VALUE.docType} AND d.source_doc_id LIKE ${`GR:${receiptId}:%`}))`);
    const byCompany = new Map<string, string[]>();
    for (const row of rows) {
      byCompany.set(row.company_id, [...(byCompany.get(row.company_id) ?? []), row.id]);
    }
    const copies: unknown[] = [];
    for (const [company, ids] of byCompany) {
      try {
        const { rows: purged } = await tx.execute<{ copy: unknown }>(
          sql`SELECT fin.purge_documents(${company}::bigint, ${`{${ids.join(',')}}`}::bigint[]) AS copy`,
        );
        copies.push(purged[0]?.copy ?? null);
      } catch (error) {
        const text = errorText(error);
        if (text.includes('FIN_PURGE_SETTLED') || text.includes('FIN_PURGE_REVERSED')) {
          throw new AppError('RECEIPT_PAID', `receipt ${receiptId} is settled in the books`, {});
        }
        if (text.includes('FIN_PERIOD_CLOSED')) {
          throw new AppError(
            'RECEIPT_PERIOD_CLOSED',
            `receipt ${receiptId} lies in a closed month`,
            {},
          );
        }
        throw error;
      }
    }
    return copies;
  }

  /**
   * What a receipt confirmed before ADR-0233 credited to goods received (310201) for its stock at
   * the provisional cost, `BTO/STOCK/GR:<id>:<first ledger row>`: its bill clears that instead of
   * debiting the stock a second time. Zero for every receipt confirmed since.
   */
  private async bookedAtConfirmation(tx: Tx, actor: Actor, receiptId: number): Promise<Decimal> {
    const entry = await this.stock.receiptEntry(receiptId, tx);
    if (entry === null || entry.value.isZero()) return ZERO;
    const docId = `GR:${receiptId}:${entry.firstLedgerId}`;
    const known = await this.reader.documentsOfSource(
      this.books.source(actor),
      {
        company: await this.books.company(),
        system: BTO_SOURCE,
        docType: FIN_DOC_TYPES.STOCK_VALUE.docType,
        docIds: [docId],
      },
      this.books.executor(tx),
    );
    const document = known.get(docId);
    return document && document.reversal === null ? entry.value : ZERO;
  }

  /** One confirmed part of a supplier return (ADR-0117 #2), `BTO/SUPPLIER_RETURN/<issue>:<warehouse>`. */
  async supplierReturnPostedInTx(
    tx: Tx,
    actor: Actor,
    facts: SupplierReturnFacts,
  ): Promise<boolean> {
    const payable = facts.cost.plus(facts.vat).plus(facts.difference);
    if (!payable.gt(0)) return false;
    return this.post(tx, actor, facts.supplierId, {
      docType: FIN_DOC_TYPES.SUPPLIER_RETURN.docType,
      docId: facts.docId,
      docNo: facts.docNo,
      ...(facts.revision && facts.revision > 1 ? { revision: facts.revision } : {}),
      documentType: FIN_DOC_TYPES.SUPPLIER_RETURN.code,
      date: facts.date,
      warehouseIds: facts.warehouseIds,
      lines: [
        { role: 'AP', debit: payable, credit: ZERO },
        { role: 'INVENTORY', debit: ZERO, credit: facts.cost },
        { role: 'VAT_INPUT', debit: ZERO, credit: facts.vat, taxBase: facts.vatBase },
        // A return priced above its cost lowers the cost of sales, below it raises it.
        signed('COGS', facts.difference.negated()),
      ],
    });
  }

  /**
   * A correction of a posted supplier return (ADR-0117 #5) or an edit of it (ADR-0335): the part's
   * live credit of that revision is reversed, dated `date` while its month is open (an edit gives
   * the part's own date, so the pair hides itself, ADR-0326), else today; nothing to reverse (a
   * part that booked no payable) is not an error.
   */
  async supplierReturnReversedInTx(
    tx: Tx,
    actor: Actor,
    docId: string,
    reason: string,
    options: { revision?: number; date?: string } = {},
  ): Promise<boolean> {
    const revision = options.revision ?? 1;
    const company = await this.books.company();
    const known = await this.reader.documentsOfSource(
      this.books.source(actor),
      {
        company,
        system: BTO_SOURCE,
        docType: FIN_DOC_TYPES.SUPPLIER_RETURN.docType,
        docIds: [docId],
        revision,
      },
      this.books.executor(tx),
    );
    const live = known.get(docId);
    if (!live || live.reversal !== null) return false;
    const accountingDate = options.date
      ? await this.reader.postingDate(
          this.books.source(actor),
          { company, date: options.date },
          this.books.executor(tx),
        )
      : businessDate();
    await this.intake.submitInTx(tx, this.books.source(actor), {
      source: {
        system: BTO_SOURCE,
        docType: FIN_DOC_TYPES.SUPPLIER_RETURN.docType,
        docId,
        ...(revision > 1 ? { revision } : {}),
      },
      body: { action: 'REVERSE', accountingDate, reason: reason.slice(0, 500) },
    });
    return true;
  }

  /** One purchase document of the supplier, its zero lines left out. */
  private async post(
    tx: Tx,
    actor: Actor,
    supplierId: number,
    doc: {
      docType: string;
      docId: string;
      docNo: string;
      documentType: string;
      date: string;
      revision?: number;
      warehouseIds: readonly number[];
      lines: RoleLine[];
    },
  ): Promise<boolean> {
    await this.parties.supplierPartyInTx(tx, actor, supplierId);
    const party = await this.parties.supplierPartyIn(tx, supplierId);
    const lines = doc.lines.filter((line) => !(line.debit.isZero() && line.credit.isZero()));
    if (lines.length < 2) return false;
    // A closed month never stops a costing or a return: the entry goes on today then (ADR-0233).
    const accountingDate = await this.reader.postingDate(
      this.books.source(actor),
      { company: await this.books.company(), date: doc.date },
      this.books.executor(tx),
    );
    const body: PostBody = {
      action: 'POST',
      documentType: doc.documentType,
      documentDate: doc.date,
      ...(accountingDate === doc.date ? {} : { accountingDate }),
      currency: 'MNT',
      party,
      dueDate: doc.date,
      description: `${doc.docNo} — ${party.name}`.slice(0, 300),
      controlTotal: controlTotal(lines),
      lines: intakeLines(lines),
    };
    await this.intake.submitInTx(
      tx,
      this.books.source(actor),
      {
        source: {
          system: BTO_SOURCE,
          docType: doc.docType,
          docId: doc.docId,
          docNo: doc.docNo,
          ...(doc.revision && doc.revision > 1 ? { revision: doc.revision } : {}),
        },
        body,
      },
      await this.org.branchOfWarehouses(doc.warehouseIds, tx),
    );
    return true;
  }
}

/** This version's totals less the replaced version's. */
function difference(now: ReceiptBookTotals, before: ReceiptBookTotals): ReceiptBookTotals {
  return {
    payable: now.payable.minus(before.payable),
    vat: now.vat.minus(before.vat),
    vatBase: now.vatBase.minus(before.vatBase),
    stock: now.stock.minus(before.stock),
  };
}

/** The amount when it is above zero, else zero. */
function above(amount: Decimal): Decimal {
  return amount.gt(0) ? amount : ZERO;
}

/** A line on the side of its amount's sign (a debit when it grows). */
function signed(role: RoleLine['role'], amount: Decimal): RoleLine {
  return amount.gte(0)
    ? { role, debit: amount, credit: ZERO }
    : { role, debit: ZERO, credit: amount.negated() };
}
