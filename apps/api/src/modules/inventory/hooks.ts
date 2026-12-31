import type { Decimal } from '@tugeel/shared/money';
import type { Db, Tx } from '../../common/db/db.types';
import type { Actor, AuthContext } from '../identity';

/**
 * What inventory asks of finance (ADR-0078): a receipt paid in cash or by bank names a money
 * account, which finance owns. Finance binds this token with `useExisting`; `ReceiptsService`
 * resolves it through `ModuleRef` (`strict: false`) and accepts no account when nothing is bound
 * (the worker, tests that load inventory alone).
 */

export type ReceiptMoneyAccountKind = 'CASH' | 'BANK';

export interface ReceiptMoneyAccount {
  id: number;
  code: string;
  name: string;
  kind: ReceiptMoneyAccountKind;
}

export interface ReceiptMoneyAccounts {
  /** The active cash boxes and bank accounts, by kind then code. */
  active(executor?: Db | Tx): Promise<ReceiptMoneyAccount[]>;
  /** Refuses an unknown or inactive account, or one of the other kind (422 `moneyAccountId`). */
  assertUsable(tx: Tx, id: number, kind: ReceiptMoneyAccountKind): Promise<ReceiptMoneyAccount>;
}

export const RECEIPT_MONEY_ACCOUNTS = Symbol('RECEIPT_MONEY_ACCOUNTS');

/** An account a receipt's bill may credit (ADR-0154); finance's chart, by code. */
export interface ReceiptCounterAccount {
  code: string;
  name: string;
  /** The payable's own account: what a receipt without a choice credits. */
  isDefault: boolean;
}

export interface ReceiptCounterAccounts {
  active(executor?: Db | Tx): Promise<ReceiptCounterAccount[]>;
  /** Refuses a code that is not on the list (422 `counterAccountCode`). */
  assertUsable(tx: Tx, code: string): Promise<ReceiptCounterAccount>;
}

export const RECEIPT_COUNTER_ACCOUNTS = Symbol('RECEIPT_COUNTER_ACCOUNTS');

/** An account a count's difference may be booked to (ADR-0176 #7); finance's chart, by code. */
export interface StockCountAccount {
  code: string;
  name: string;
}

export interface StockCountAccounts {
  active(executor?: Db | Tx): Promise<StockCountAccount[]>;
  /** Refuses a code that is not on the list (422 `accountCode`). */
  assertUsable(tx: Tx, code: string): Promise<StockCountAccount>;
}

export const STOCK_COUNT_ACCOUNTS = Symbol('STOCK_COUNT_ACCOUNTS');

/**
 * ADR-0359 #7: a count shortage charged to employees, taken from their pay instead of becoming a
 * receivable. Payroll owns the rows; bound by the application composition root.
 */
export const COUNT_PAYROLL_DEDUCTIONS = Symbol('COUNT_PAYROLL_DEDUCTIONS');
export interface CountPayrollDeductions {
  recordInTx(
    tx: Tx,
    actor: AuthContext,
    input: {
      sourceKey: string;
      sourceReference: string;
      month: string;
      allocations: readonly { userId: number; amount: string }[];
    },
  ): Promise<void>;
}

/** An account a goods issue may be booked to (ADR-0327); finance's chart, by code. */
export interface IssueAccount {
  code: string;
  name: string;
}

export interface IssueAccounts {
  /** Every active account of the chart that takes a line without a party or money account. */
  active(executor?: Db | Tx): Promise<IssueAccount[]>;
  /**
   * Refuses a code that is not on the list (422 `accountCode`) and makes sure the books can post
   * to it from today (its own posting key with a rule), in the caller's transaction.
   */
  prepareInTx(tx: Tx, actor: AuthContext, code: string): Promise<IssueAccount>;
}

export const ISSUE_ACCOUNTS = Symbol('ISSUE_ACCOUNTS');

/**
 * What inventory asks of pricing (ADR-0099 #5): a receipt line may carry a new warehouse price per
 * base unit, put in force by the receipt's first price check from its business date, in the check's
 * transaction (ADR-0384). Pricing binds this token with `useExisting`; with nothing bound (the worker, tests
 * that load inventory alone) a receipt's sale prices are not applied.
 */
export interface ReceiptSalePrice {
  productId: number;
  /** Whole MNT per base unit, VAT included. */
  warehousePrice: Decimal;
}

export interface ReceiptSalePrices {
  /** Refuses a product without terms in force (SALE_PRICE_NO_TERMS), asked at the posting. */
  assertTermsInTx(tx: Tx, date: string, prices: readonly ReceiptSalePrice[]): Promise<void>;
  /**
   * Puts each price in force from `validFrom`, keeping the profile and whole unit of the terms in
   * force; a price equal to the one in force writes nothing. SALE_PRICE_NO_TERMS for a product
   * without terms in force (its first terms are set on the price page).
   */
  applyInTx(
    tx: Tx,
    actor: Actor,
    validFrom: string,
    prices: readonly ReceiptSalePrice[],
  ): Promise<void>;
}

export const RECEIPT_SALE_PRICES = Symbol('RECEIPT_SALE_PRICES');

/** Printed supplier prices, kept separate from inventory valuation (ADR-0246). */
export interface SupplierReceiptPricingFacts {
  receiptId: number;
  receiptNumber: string;
  supplierId: number;
  postedAt: Date;
  /**
   * FIRST_PRICED: the accountant's first price check, where a receipt's prices start to count
   * (ADR-0384). POST: the keepers' posting, only for receipts posted before that decision.
   * REVISED (ADR-0363): an edit of the posted receipt changed these products' lines; `lines` holds
   * what the receipt says about them now.
   */
  phase: 'POST' | 'FIRST_PRICED' | 'REVISED';
  /**
   * REVISED only: a later price check, not an edit (ADR-0368). A revaluation in the books is no new
   * invoice, so it never changes a sale price by itself: a raise waits for a person.
   */
  recheck?: boolean;
  /** REVISED only: products the edit left without an arrived line on the receipt. */
  removedProductIds?: readonly number[];
  lines: readonly {
    receiptLineId: number;
    productId: number;
    qtyBase: Decimal;
    printedUnitPriceBase: Decimal | null;
    /** Original invoice ratio; pricing rounds only its final derived sale price. */
    printedPriceAmount?: Decimal | null;
    printedPriceQtyBase?: Decimal | null;
  }[];
}

/** Optional pricing adapter: stock-only workers and tests need no pricing module. */
export interface SupplierReceiptPrices {
  lockInTx(tx: Tx): Promise<void>;
  isEnabledInTx(tx: Tx, supplierId: number): Promise<boolean>;
  /** Whether the receipt has priced its products already. */
  pricedInTx(tx: Tx, receiptId: number): Promise<boolean>;
  applyInTx(tx: Tx, actor: Actor, facts: SupplierReceiptPricingFacts): Promise<void>;
}

export const SUPPLIER_RECEIPT_PRICES = Symbol('SUPPLIER_RECEIPT_PRICES');

/**
 * A receipt's figures for the books at one costing version (ADR-0078 #4, F3 ADR-0091): the payable
 * is Σ `doc_amount` less each line's share of the note's discount (VAT included, ADR-0099 #4), the
 * stock Σ `amount` (ex-VAT cost), the input VAT their difference, its base the stock of the lines
 * that carry VAT.
 */
export interface ReceiptBookTotals {
  payable: Decimal;
  vat: Decimal;
  vatBase: Decimal;
  stock: Decimal;
}

/** A receipt that got its prices (version 1) or was costed again (version n ≥ 2, with n − 1's). */
export interface ReceiptBookFacts {
  /** Input to finance only. Never send supplier contract data back to receiving. */
  purchaseLines: { lineId: number; productId: number; gross: Decimal; vatRate: Decimal }[];
  manualDiscount: boolean;
  firstCosting?: boolean;
  /** The first costing under another supplier (ADR-0430): that supplier's contract is chosen anew. */
  supplierChanged?: boolean;
  receiptId: number;
  number: string;
  supplierId: number;
  /** The delivery note's date, else the posting's business date. */
  date: string;
  /** The receipt's own date: the books' day when the chart had no account on `date` (2026-12-18). */
  bookDate?: string;
  version: number;
  totals: ReceiptBookTotals;
  previous: ReceiptBookTotals | null;
  /** The account the bill credits; null: the key AP's (ADR-0154). */
  counterAccountCode: string | null;
  /** The document's warehouses: the books tag it with their branch when they share one (ADR-0106 #4). */
  warehouseIds: number[];
}

/**
 * An edit of a posted receipt (ADR-0336): what the replaced lines were worth in the books (their
 * latest costing, or their provisional value before the first) less what their goods took out of
 * the stock again. The books move the difference between the stock and the cost of goods, so the
 * stock account follows the cost layers; the payable follows in the costing the edit makes.
 */
export interface ReceiptRevisionBookFacts {
  receiptId: number;
  number: string;
  supplierId: number;
  /** The delivery note's date, else the posting's business date. */
  date: string;
  /** The receipt's own date: the books' day when the chart had no account on `date` (2026-12-18). */
  bookDate?: string;
  /** The edit's number on the receipt (1, 2, …). */
  revision: number;
  /** Book value of the replaced lines less the value their reversal took out. */
  gap: Decimal;
  warehouseIds: number[];
}

/**
 * A deleted receipt whose goods were partly gone (ADR-0434): all it brought was taken out of the
 * stock again. What its own entries leave the stock account and what its goods took out differ
 * when they left at another cost: the difference stays between the stock and the cost of goods.
 */
export interface ReceiptTakenOutFacts {
  number: string;
  supplierId: number;
  /** The delivery note's date, else the posting's business date. */
  date: string;
  /** The receipt's own date (as in `ReceiptRevisionBookFacts`). */
  bookDate: string;
  /** The value of its goods still waiting for their prices: in the stock, not yet in the books. */
  unpriced: Decimal;
  /** The value its goods took out of the stock. */
  out: Decimal;
  warehouseIds: number[];
}

/**
 * A goods issue to a supplier (a supplier return, ADR-0081) at the average cost, with its VAT. Since
 * ADR-0117 one part per confirmed warehouse: `docId` is the books' identity of the part
 * (`<issue>:<warehouse>`; the plain issue id for an issue posted before, in one step).
 */
export interface SupplierReturnFacts {
  issueId: number;
  /** The part's identity in the books. */
  docId: string;
  /** The document number the books show for the part (`GI-…/<warehouse code>`). */
  docNo: string;
  supplierId: number;
  date: string;
  cost: Decimal;
  vat: Decimal;
  vatBase: Decimal;
  /**
   * Priced lines (owner 2026-12-08): their return price without VAT less their cost; above zero
   * the payable falls by more than the stock (a credit to the cost of sales), below by less.
   */
  difference: Decimal;
  /** The document's warehouses: the books tag it with their branch when they share one (ADR-0106 #4). */
  warehouseIds: number[];
  /** The book's revision (ADR-0335): an edit of the posted issue books the part again; default 1. */
  revision?: number;
}

/**
 * What inventory tells the books about purchases (F3, ADR-0091): a receipt's bill or a re-costing's
 * difference, and a supplier return, inside the posting's transaction (a refusal rolls it back).
 * Finance binds it with `useExisting`; nothing is booked when nothing is bound (the worker, tests
 * that load inventory alone). A correction (ADR-0117 #5) reverses the corrected part's credit by
 * its `docId` before the new part is booked.
 */
export interface PurchaseBooks {
  receiptCostedInTx(tx: Tx, actor: Actor, facts: ReceiptBookFacts): Promise<void>;
  /** An edit of a posted receipt (ADR-0336): its stock gap, when not zero. */
  receiptRevisedInTx(tx: Tx, actor: Actor, facts: ReceiptRevisionBookFacts): Promise<void>;
  /**
   * A costed receipt whose date was corrected (ADR-0419): its documents in the books move to `date`
   * (their entries to `bookDate` when the accounts of that day are others), nothing reversed.
   * Refused (RECEIPT_DATE_PERIOD_CLOSED) while they lie in a closed month.
   */
  receiptRedatedInTx(
    tx: Tx,
    actor: Actor,
    facts: { receiptId: number; date: string; bookDate: string },
  ): Promise<void>;
  /**
   * A costed receipt that was another supplier's (ADR-0430): its documents in the books move to
   * `toSupplierId`, nothing reversed. Refused while they lie in a closed month
   * (RECEIPT_SUPPLIER_PERIOD_CLOSED) or were paired with a payment (RECEIPT_SUPPLIER_SETTLED).
   */
  receiptSupplierChangedInTx(
    tx: Tx,
    actor: Actor,
    facts: { receiptId: number; fromSupplierId: number; toSupplierId: number },
  ): Promise<void>;
  /**
   * A deleted receipt (ADR-0362): its bill, re-costings and stock entries leave the books with
   * their open items, and come back as a copy for the archive. Refused (RECEIPT_PAID, RECEIPT_PERIOD_CLOSED) while one is settled or closed.
   */
  receiptDeletedInTx(
    tx: Tx,
    actor: Actor,
    receiptId: number,
    taken?: ReceiptTakenOutFacts,
  ): Promise<unknown[]>;
  /** True when a credit was booked (a part with nothing payable books none). */
  supplierReturnPostedInTx(tx: Tx, actor: Actor, facts: SupplierReturnFacts): Promise<boolean>;
  /**
   * Reverses the part's live credit of that revision (default 1), on `date` when its month is open
   * (default today); false when there was none to reverse.
   */
  supplierReturnReversedInTx(
    tx: Tx,
    actor: Actor,
    docId: string,
    reason: string,
    options?: { revision?: number; date?: string },
  ): Promise<boolean>;
}

export const PURCHASE_BOOKS = Symbol('PURCHASE_BOOKS');

/**
 * What inventory tells procurement about a receipt a purchase order made (ADR-0115): the keepers'
 * last confirmation posted it («Нягтлан шалгаж»), the accountant's price check costed it for the
 * first time («Орлого авсан»). Procurement binds it with `useExisting`; inside the posting's or the
 * costing's transaction; nothing happens when nothing is bound or the receipt has no order.
 */
export interface ReceiptProgress {
  receiptPostedInTx(tx: Tx, actor: Actor, receiptId: number): Promise<void>;
  receiptCostedInTx(tx: Tx, actor: Actor, receiptId: number): Promise<void>;
}

export const RECEIPT_PROGRESS = Symbol('RECEIPT_PROGRESS');

/**
 * What a stock line does to the books (F4, ADR-0097; TODO-VERIFY D8): goods received (before or
 * with their bill), sold or taken back from a sale, lost or found, the opening stock, issued for an
 * expense type. Value-neutral moves (transfers, picks, bin moves) book only a non-zero remainder.
 */
export const STOCK_BOOK_KINDS = [
  'RECEIPT',
  'SALE',
  'SALE_RETURN',
  'LOSS',
  'GAIN',
  'OPENING',
  'ISSUE',
  /** The FIFO changeover's difference of the stock's value (ADR-0268): against the cost of sales. */
  'COST_CHANGE',
] as const;
export type StockBookKind = (typeof STOCK_BOOK_KINDS)[number];

/** One kind's value in a posting: positive when stock came in, negative when it left. */
export interface StockBookLine {
  kind: StockBookKind;
  /** A goods issue's expense type code (null for an admin-added type). */
  issueType?: string | null;
  /** A goods issue's expense type (its own account when finance maps one, ADR-0106 #3). */
  issueTypeId?: number | null;
  /**
   * A product count's chosen account (ADR-0176 #7) or a goods issue's (ADR-0327); absent: the
   * kind's own account.
   */
  accountCode?: string | null;
  /** A product count's party for this part of the difference (ADR-0176 #7). */
  party?: StockBookParty;
  /** A count's shortage charged to its party: the stock leaves as cost of sales (ADR-0176 #8). */
  charged?: boolean;
  value: Decimal;
}

/**
 * A goods issue's party (ADR-0117 #2): the staff member, customer, supplier or typed name the goods
 * went to, carried onto the booking so the account report filters by account and party.
 */
export interface StockBookParty {
  kind: 'USER' | 'CUSTOMER' | 'SUPPLIER' | 'OTHER';
  /** The user, customer or supplier id; null for a typed name. */
  id: number | null;
  name: string;
}

/** A stock posting of one document, valued by the ledger's costs. */
export interface StockPostedFacts {
  docType: string;
  docId: number;
  /** Inventory's own document number; null for another module's document. */
  number: string | null;
  /** The posting's business date. */
  date: string;
  /** The first ledger row of this posting: with the document, its durable identity. */
  firstLedgerId: number;
  lines: StockBookLine[];
  /** The document's warehouses: the books tag it with their branch when they share one (ADR-0106 #4). */
  warehouseIds: number[];
  /** A goods issue's party (ADR-0117 #2); absent on every other document. */
  party?: StockBookParty;
}

/**
 * Damage charged to a person (ADR-0117 #3): one confirmed warehouse's part of a «Хүнд тооцох» issue,
 * priced at the sale price, becomes a receivable on the party; `docId` identifies the part
 * (`<issue>:<warehouse>`) and a correction reverses it by that id.
 */
export interface DamageChargeFacts {
  issueId: number;
  docId: string;
  /** `GI-…/<warehouse code>`, the number the books show. */
  docNo: string;
  /** The posting's business date (the charge is due on it). */
  date: string;
  party: StockBookParty;
  /** Σ sale amounts of the part's lines, whole MNT. */
  amount: Decimal;
  warehouseIds: number[];
}

/**
 * A receipt's costing: what moved the stock's value and what had already left (the variance). Not
 * used since ADR-0233 (the supplier's bill books a costing).
 */
export interface StockRevaluedFacts {
  receiptId: number;
  number: string | null;
  version: number;
  date: string;
  absorbed: Decimal;
  variance: Decimal;
  /** The document's warehouses: the books tag it with their branch when they share one (ADR-0106 #4). */
  warehouseIds: number[];
}

/**
 * The stock's value in the books (F4, ADR-0097): every posting, inside the posting's transaction (a
 * refusal rolls it back). A receipt is not told here: its value is booked with its prices through
 * PURCHASE_BOOKS, in the supplier's bill (ADR-0233). Finance binds it with `useExisting`; nothing
 * is booked when nothing is bound (tests that load inventory alone).
 */
export interface StockBooks {
  stockPostedInTx(tx: Tx, actor: Actor, facts: StockPostedFacts): Promise<void>;
  /** A «Хүнд тооцох» part confirmed: the receivable on the party (ADR-0117 #3). */
  damageChargedInTx(tx: Tx, actor: Actor, facts: DamageChargeFacts): Promise<void>;
  /** A correction confirmed: the corrected part's charge reversed (ADR-0117 #5). */
  damageReversedInTx(tx: Tx, actor: Actor, docId: string, reason: string): Promise<void>;
}

export const STOCK_BOOKS = Symbol('STOCK_BOOKS');

/**
 * The sale price of products on a date (ADR-0117 #3): the warehouse price per base unit in force,
 * whole MNT, VAT included, no discount programs. Pricing binds it with `useExisting`; inventory
 * never imports pricing (architecture §4). A product without terms is left out of the map.
 */
export interface SalePriceReader {
  warehousePricesInTx(
    tx: Tx,
    productIds: readonly number[],
    date: string,
  ): Promise<Map<number, Decimal>>;
}

export const SALE_PRICE_READER = Symbol('SALE_PRICE_READER');

/** One product whose approved store-receiving price differs from its last receipt's (ADR-0272). */
export interface StoreReceivingPriceChange {
  productId: number;
  productName: string;
  unitName: string;
  /** Per entered unit of the receiving's line, VAT included as printed. */
  previousPrice: string;
  newPrice: string;
}

/** What the approval of a store receiving tells (ADR-0272), by value. */
export interface StoreReceivingPriceNotice {
  receivingId: number;
  receiptId: number;
  receiptNumber: string;
  supplierName: string;
  changes: StoreReceivingPriceChange[];
}

/**
 * Told inside the approval's transaction when some approved price differs from the product's last
 * receipt price (ADR-0272); notifications binds it, inventory never imports notifications.
 */
export interface StoreReceivingListener {
  onPriceChanges(tx: Tx, notice: StoreReceivingPriceNotice): Promise<void>;
}

export const STORE_RECEIVING_LISTENER = Symbol('STORE_RECEIVING_LISTENER');
