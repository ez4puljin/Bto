import { Injectable } from '@nestjs/common';
import type { PostBody } from '@tugeel/fin-contract';
import mn from '@tugeel/shared/i18n/mn.json';
import { Decimal } from '@tugeel/shared/money';
import { businessDate } from '@tugeel/shared/time';
import type { Tx } from '../../../common/db/db.types';
import { AppError } from '../../../common/errors/app-error';
import {
  FinChartService,
  FinPurge,
  finPurgeRefusal,
  FinReader,
  FinRedate,
  FinReparty,
} from '../../../finance-core';
import { BTO_SOURCE, FIN_DOC_TYPES, FinPartiesBridge, POSTING_KEY_OF_ROLE } from '../../fin-bridge';
import { type Actor, OrgService } from '../../identity';
import {
  type PurchaseBooks,
  type ReceiptBookFacts,
  type ReceiptRevisionBookFacts,
  type ReceiptTakenOutFacts,
  type ReceiptBookTotals,
  StockPostingService,
  type SupplierReturnFacts,
} from '../../inventory';
import { FinBooks } from './fin-books';
import { FinPosting } from './fin-posting';
import { controlTotal, intakeLines, type RoleLine } from './intake-lines';
import { SupplierTermsService } from './supplier-terms.service';
import { receiptCounterKey } from './receipt-counter-key';

const ZERO = new Decimal(0);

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
    private readonly purge: FinPurge,
    private readonly redate: FinRedate,
    private readonly reparty: FinReparty,
    private readonly chart: FinChartService,
    private readonly contracts: SupplierTermsService,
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
    const manual = (await this.stock.costingDiscount(facts.receiptId, tx, facts.version)).minus(
      first ? ZERO : await this.stock.costingDiscount(facts.receiptId, tx, facts.version - 1),
    );
    const contract = await this.contracts.apply(tx, facts);
    const discount = manual.plus(contract.discount);
    const gross = delta.payable.plus(manual);
    const vat = delta.vat.minus(contract.vat);
    const income = delta.stock.plus(vat).minus(delta.payable).plus(contract.discount);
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
      bookDate: facts.bookDate,
      warehouseIds: facts.warehouseIds,
      lines: [
        signed('INVENTORY', delta.stock.minus(variance).minus(cleared)),
        signed('COGS', variance),
        signed('GOODS_RECEIVED', cleared),
        { ...signed('VAT_INPUT', vat), taxBase: delta.vatBase.minus(contract.vatBase).abs() },
        ...(owed === null ? [] : [owed]),
        ...(taken === null ? [] : [taken]),
        signed('PURCHASE_DISCOUNT', income.negated()),
      ],
    });
  }

  /** Version zero is reserved for the one explicit discount adjustment. Normal costings
   * start at one. A separate entry leaves the original bill and stock valuation intact. */
  async backfillInTx(
    tx: Tx,
    actor: Actor,
    facts: ReceiptBookFacts,
    revision: number,
    expected: string,
  ) {
    const saving = await this.contracts.apply(tx, facts, revision);
    if (!saving.discount.gt(0) || !saving.discount.eq(expected)) throw new AppError('CONFLICT');
    const groupRef = receiptGroupRef(facts.receiptId);
    const open = await this.reader.groupOpenInTx(tx, this.books.source(actor), {
      company: await this.books.company(),
      system: BTO_SOURCE,
      groupRef,
      side: 'CREDIT',
    });
    const posted = await this.post(tx, actor, facts.supplierId, {
      docType: FIN_DOC_TYPES.RECEIPT_RECOST.docType,
      docId: `${facts.receiptId}:0`,
      docNo: facts.number,
      documentType: FIN_DOC_TYPES.SUPPLIER_BILL_CREDIT.code,
      date: facts.date,
      bookDate: facts.bookDate,
      warehouseIds: facts.warehouseIds,
      lines: [
        {
          role: 'AP',
          ...(facts.counterAccountCode ? { key: receiptCounterKey(facts.counterAccountCode) } : {}),
          debit: saving.discount,
          credit: ZERO,
          extra: {
            openItem: { groupRef },
            description: mn.finance.stockBooks.purchaseDiscount,
            ...(open.gt(0) ? { settles: [{ target: { groupRef } }] } : {}),
          },
        },
        { ...signed('VAT_INPUT', saving.vat.negated()), taxBase: saving.vatBase },
        signed('PURCHASE_DISCOUNT', saving.vat.minus(saving.discount)),
      ],
    });
    if (!posted) throw new AppError('CONFLICT');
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
      bookDate: facts.bookDate,
      warehouseIds: facts.warehouseIds,
      lines: [signed('INVENTORY', facts.gap), signed('COGS', facts.gap.negated())],
    });
  }

  /**
   * A deleted receipt (ADR-0362): every document its postings made (`GOODS_RECEIPT/<id>`,
   * `RECEIPT_RECOST/<id>:…`, `STOCK/GR:<id>:…`) leaves the books with its entries, open items and
   * the allocations among them. Nothing is reversed. `fin.purge_documents` refuses a document that
   * is settled against one outside the set, or whose month is not open.
   *
   * `taken` (ADR-0434): some of its goods had already left, so all of them were taken out of the
   * stock again. When they went out at another cost than its entries put on the stock account, the
   * difference is booked between the stock and the cost of goods, `RECEIPT_RECOST/deleted:<id>`.
   */
  async receiptDeletedInTx(
    tx: Tx,
    actor: Actor,
    receiptId: number,
    taken?: ReceiptTakenOutFacts,
  ): Promise<unknown[]> {
    const documents = await this.purge.documentsOfSourceInTx(tx, BTO_SOURCE, [
      { docType: FIN_DOC_TYPES.SUPPLIER_BILL.docType, docId: String(receiptId) },
      { docType: FIN_DOC_TYPES.RECEIPT_RECOST.docType, docIdLike: `${receiptId}:%` },
      { docType: FIN_DOC_TYPES.STOCK_VALUE.docType, docIdLike: `GR:${receiptId}:%` },
    ]);
    const ids = documents.map((document) => document.id);
    const booked = taken
      ? new Decimal(await this.purge.keyBalanceInTx(tx, ids, POSTING_KEY_OF_ROLE.INVENTORY.code))
      : ZERO;
    try {
      const purged = await this.purge.purgeInTx(tx, ids);
      await this.contracts.remove(tx, receiptId);
      if (taken) {
        const gap = booked.plus(taken.unpriced).minus(taken.out).toDecimalPlaces(2);
        await this.post(tx, actor, taken.supplierId, {
          docType: FIN_DOC_TYPES.RECEIPT_RECOST.docType,
          docId: `deleted:${receiptId}`,
          docNo: `${taken.number}/x`,
          documentType: FIN_DOC_TYPES.RECEIPT_RECOST.code,
          date: taken.date,
          bookDate: taken.bookDate,
          description: `${mn.finance.stockBooks.receiptDeleted} ${taken.number}`,
          warehouseIds: taken.warehouseIds,
          lines: [signed('INVENTORY', gap), signed('COGS', gap.negated())],
        });
      }
      return purged.map((own) => own.copy);
    } catch (error) {
      const refusal = finPurgeRefusal(error);
      if (refusal === 'SETTLED' || refusal === 'REVERSED') {
        throw new AppError('RECEIPT_PAID', `receipt ${receiptId} is settled in the books`, {});
      }
      if (refusal === 'PERIOD_CLOSED') {
        throw new AppError(
          'RECEIPT_PERIOD_CLOSED',
          `receipt ${receiptId} lies in a closed month`,
          {},
        );
      }
      throw error;
    }
  }

  /**
   * A costed receipt whose delivery note's date was corrected (ADR-0419): its bill, re-costings and
   * edits move to the new date, paid or not, with nothing reversed. The entries go to that day when
   * its month is open and its rules name the accounts they stand on, else to the receipt's own day,
   * else they stay where they are. RECEIPT_DATE_PERIOD_CLOSED when they lie in a closed month.
   */
  async receiptRedatedInTx(
    tx: Tx,
    actor: Actor,
    facts: { receiptId: number; date: string; bookDate: string },
  ): Promise<void> {
    const documents = await this.purge.documentsOfSourceInTx(tx, BTO_SOURCE, [
      { docType: FIN_DOC_TYPES.SUPPLIER_BILL.docType, docId: String(facts.receiptId) },
      { docType: FIN_DOC_TYPES.RECEIPT_RECOST.docType, docIdLike: `${facts.receiptId}:%` },
    ]);
    if (documents.length === 0) return;
    const company = await this.books.company();
    const source = this.books.source(actor);
    const executor = this.books.executor(tx);
    const posted = await this.redate.accountsInTx(
      tx,
      documents.map((document) => document.id),
    );
    let accountingDate: string | null = null;
    for (const date of new Set([facts.date, facts.bookDate])) {
      if ((await this.reader.postingDate(source, { company, date }, executor)) !== date) continue;
      const rules = await this.chart.rules(source, { company, on: date }, executor);
      if (posted.every((line) => rules.get(line.key)?.accountId === line.accountId)) {
        accountingDate = date;
        break;
      }
    }
    try {
      await this.redate.redateInTx(tx, documents, { documentDate: facts.date, accountingDate });
      await this.contracts.redate(tx, facts.receiptId, facts.date);
    } catch (error) {
      if (finPurgeRefusal(error) !== 'PERIOD_CLOSED') throw error;
      throw new AppError(
        'RECEIPT_DATE_PERIOD_CLOSED',
        `receipt ${facts.receiptId} is booked in a closed month`,
        {},
      );
    }
  }

  /**
   * A costed receipt whose supplier was corrected (ADR-0430): its bill, re-costings and edits move
   * to the other supplier's party with nothing reversed. RECEIPT_SUPPLIER_SETTLED when a payment or
   * a return was paired with its payable (the pairing stands on the old supplier),
   * RECEIPT_SUPPLIER_PERIOD_CLOSED when they lie in a closed month. The costing the edit makes then
   * books what the other supplier's VAT and contract change.
   */
  async receiptSupplierChangedInTx(
    tx: Tx,
    actor: Actor,
    facts: { receiptId: number; fromSupplierId: number; toSupplierId: number },
  ): Promise<void> {
    const documents = await this.purge.documentsOfSourceInTx(tx, BTO_SOURCE, [
      { docType: FIN_DOC_TYPES.SUPPLIER_BILL.docType, docId: String(facts.receiptId) },
      { docType: FIN_DOC_TYPES.RECEIPT_RECOST.docType, docIdLike: `${facts.receiptId}:%` },
    ]);
    if (documents.length === 0) return;
    const from = await this.parties.supplierPartyInTx(tx, actor, facts.fromSupplierId);
    const to = await this.parties.supplierPartyInTx(tx, actor, facts.toSupplierId);
    try {
      await this.reparty.repartyInTx(tx, documents, { from, to });
    } catch (error) {
      const refusal = finPurgeRefusal(error);
      if (refusal === 'SETTLED') {
        throw new AppError(
          'RECEIPT_SUPPLIER_SETTLED',
          `receipt ${facts.receiptId} is settled in the books`,
          {},
        );
      }
      if (refusal === 'PERIOD_CLOSED') {
        throw new AppError(
          'RECEIPT_SUPPLIER_PERIOD_CLOSED',
          `receipt ${facts.receiptId} is booked in a closed month`,
          {},
        );
      }
      throw error;
    }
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
      /**
       * The receipt's own day: the entry goes there when the chart has no active account for one of
       * its keys on the delivery note's date (owner 2026-12-18, a note dated before the books).
       */
      bookDate?: string;
      revision?: number;
      /** Said instead of the document's number and the supplier's name. */
      description?: string;
      warehouseIds: readonly number[];
      lines: RoleLine[];
    },
  ): Promise<boolean> {
    await this.parties.supplierPartyInTx(tx, actor, supplierId);
    const party = await this.parties.supplierPartyIn(tx, supplierId);
    const lines = doc.lines.filter((line) => !(line.debit.isZero() && line.credit.isZero()));
    if (lines.length < 2) return false;
    // A closed month never stops a costing or a return: the entry goes on today then (ADR-0233).
    const company = await this.books.company();
    const postingDate = (date: string) =>
      this.reader.postingDate(this.books.source(actor), { company, date }, this.books.executor(tx));
    let accountingDate = await postingDate(doc.date);
    // A delivery note dated before the chart's accounts (a typo, an old note): the receipt's day.
    if (doc.bookDate !== undefined && doc.bookDate !== accountingDate) {
      const source = this.books.source();
      const executor = this.books.executor(tx);
      const rules = await this.chart.rules(source, { company, on: accountingDate }, executor);
      const accountIds = lines.map(
        (line) => rules.get(line.key ?? POSTING_KEY_OF_ROLE[line.role].code)?.accountId ?? null,
      );
      const accounts = await this.chart.accountsByIds(
        source,
        { company, ids: accountIds.filter((id) => id !== null) },
        executor,
      );
      // An account retired since takes no entry either: live's stock account before 2026-11-05.
      const unmapped = accountIds.some(
        (id) => id === null || accounts.get(id)?.status !== 'ACTIVE',
      );
      if (unmapped) accountingDate = await postingDate(doc.bookDate);
    }
    const body: PostBody = {
      action: 'POST',
      documentType: doc.documentType,
      documentDate: doc.date,
      ...(accountingDate === doc.date ? {} : { accountingDate }),
      currency: 'MNT',
      party,
      dueDate: doc.date,
      description: (doc.description ?? `${doc.docNo} — ${party.name}`).slice(0, 300),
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
