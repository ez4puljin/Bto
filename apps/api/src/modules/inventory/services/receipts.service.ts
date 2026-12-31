import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import {
  allocateReceiptDiscounts,
  canRecost,
  costingDeadline,
  formatReceiptNumber,
  lineAmountOf,
  ReceiptDiscountError,
  type ReceiptDiscountKind,
  receiptDiscountOutsideCost,
  type ReceiptOrigin,
  type ReceiptPaymentMethod,
  receiptLineCost,
  RECEIPT_NUMBER_SCOPE,
  receiptLineVat,
  receiptNumberPeriod,
  unitCostOf,
  valueOf,
} from '@tugeel/shared/inventory';
import { Decimal } from '@tugeel/shared/money';
import type { ExpiryReceiptSource } from '@tugeel/shared/expiry';
import { businessDate, isIsoDate } from '@tugeel/shared/time';
import { and, desc, eq, ilike, inArray, isNull, lt, or, type SQL, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { escapeLike } from '../../../common/db/like';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid, notFound } from '../../../common/errors/app-error';
import { DEFAULT_PAGE_LIMIT, decodeCursor, toPage } from '../../../common/pagination/page';
import { BarcodeService, CatalogService, UnitConversionService } from '../../catalog';
import {
  type Actor,
  actorUserId,
  type AuthContext,
  AuditService,
  OrgService,
  ScopeService,
  StorageService,
  UserNamesService,
  NumberingService,
} from '../../identity';
import { ProductSuppliersService, SuppliersService } from '../../partners';
import {
  RECEIPT_MONEY_ACCOUNTS,
  RECEIPT_PROGRESS,
  RECEIPT_SALE_PRICES,
  SUPPLIER_RECEIPT_PRICES,
  type SupplierReceiptPrices,
  RECEIPT_COUNTER_ACCOUNTS,
  type ReceiptCounterAccount,
  type ReceiptCounterAccounts,
  type ReceiptMoneyAccount,
  type ReceiptMoneyAccounts,
  type ReceiptBookFacts,
  type ReceiptBookTotals,
  type ReceiptProgress,
  type ReceiptSalePrices,
  type ReceiptTakenOutFacts,
} from '../hooks';
import {
  bins,
  binStock,
  goodsReceiptConfirmations,
  goodsReceiptDiscountLines,
  goodsReceiptDiscounts,
  goodsReceiptLines,
  goodsReceiptRevisions,
  goodsReceipts,
  RECEIPT_STATUSES,
  storeReceivings,
  warehouseStock,
} from '../schema';
import { BinsService } from './bins.service';
import type { IssueRevision, IssueRevisionChange } from './goods-issues.service';
import { ProductLocationsService } from './product-locations.service';
import { PurchaseBooksService } from './purchase-books.service';
import { type Movement, StockPostingService, type Valuation } from './stock-posting.service';
import { ArchiveService } from './archive.service';
import { notifyStockResync } from './stock-notify';
import { optionalText } from './support';

type ReceiptRow = typeof goodsReceipts.$inferSelect;
type LineRow = typeof goodsReceiptLines.$inferSelect;

/** The awaited lines one list shows; far more than wait at any time. */
const MAX_AWAITED_LINES = 2000;

/** Goods not here yet (ADR-0421): the line lies in TRANSIT until its arrival is confirmed. */
const isAwaited = (line: LineRow): boolean => line.arrivalWarehouseId !== null;
/** The warehouse a line is for: where its goods lie, or where they go when they arrive. */
const placeOf = (line: LineRow): number => line.arrivalWarehouseId ?? line.warehouseId;
/** The provisional cost awaited goods come into TRANSIT at; nothing for goods that are here. */
const awaitedCostOf = (costs: ReadonlyMap<number, Decimal>, line: LineRow) => {
  const unitCost = costs.get(line.id);
  return unitCost === undefined ? {} : { unitCost };
};
/** When these goods of a receipt came, for the order of the product's receipts. */
const cameAt = (postedAt: Date, lines: readonly LineRow[]): Date =>
  lines.reduce(
    (latest, { arrivedAt }) => (arrivedAt && arrivedAt > latest ? arrivedAt : latest),
    postedAt,
  );
export type ReceiptStatus = (typeof RECEIPT_STATUSES)[number];

const COSTS = 'inventory.costs.manage';
/** A receipt line's new sale price is a price change (ADR-0099 #5). */
const PRICES = 'pricing.prices.manage';

/** Shelves a receipt line may go to besides the receiving area (ADR-0033 #1). */
const SHELF_TYPES = ['STORAGE', 'PICKING'];

export interface ReceiptLineInput {
  productUnitId: number;
  /** The counted quantity; ignored on a line the purchase order expects (it starts unchecked). */
  enteredQty: Decimal;
  /**
   * What a purchase order expects (ADR-0115): the line starts at zero, unchecked, and waits for
   * the keeper's count. Absent on a line typed by hand, which is checked as it is entered.
   */
  expectedQty?: Decimal | null;
  /**
   * The warehouse or hall the line's goods go into (ADR-0412); absent, the product's home. The home
   * stays as it is, except that a product without one takes the named place as its home (ADR-0099 #1).
   */
  warehouseId?: number | null;
  /** The delivery note's price per entered unit (ADR-0078; cost holders only). */
  docUnitPrice?: Decimal | null;
  /** Printed reference per entered unit; never changes free-goods accounting. */
  printedUnitPrice?: Decimal | null;
  /** Or its line amount, VAT included as printed. */
  docAmount?: Decimal | null;
  /** Free goods (бонус), costed at zero. */
  freeGoods?: boolean;
  /** A new warehouse price per base unit, in force from the posting (price holders only). */
  salePrice?: Decimal | null;
}

export interface ReceiptLinePatch {
  /** The counted quantity; marks the line checked. Zero («ирээгүй») only on an expected line. */
  enteredQty?: Decimal;
  /**
   * The counted quantity in base units (boxes × loose pieces, ADR-0118 #5); marks the line checked.
   * When it does not divide by the line's factor the line switches to the product's base unit, so
   * `qty_base` stays exact.
   */
  arrivedQtyBase?: Decimal;
  /** The keeper's note on a difference; null clears it. */
  note?: string | null;
  /** A price per entered unit; null clears the price. */
  docUnitPrice?: Decimal | null;
  /** Printed reference per entered unit; never changes free-goods accounting. */
  printedUnitPrice?: Decimal | null;
  /** A line amount; null clears the price. */
  docAmount?: Decimal | null;
  freeGoods?: boolean;
  /** A new warehouse price per base unit; null clears it. */
  salePrice?: Decimal | null;
  /** The warehouse or hall the line's goods go into instead (ADR-0412). */
  warehouseId?: number;
}

export interface ReceiptInput {
  supplierId: number;
  supplierDocNo?: string | null;
  supplierDocDate?: string | null;
  note?: string | null;
  /** Default CREDIT (ADR-0078). */
  paymentMethod?: ReceiptPaymentMethod;
  /** The cash box or bank account of a CASH / BANK receipt; required by the posting. */
  moneyAccountId?: number | null;
  counterAccountCode?: string | null;
  /** The delivery note's total pieces and amount (ADR-0115). */
  noteTotalQty?: Decimal | null;
  noteTotalAmount?: Decimal | null;
  /** Set by the importer and procurement; the window makes MANUAL receipts. */
  origin?: ReceiptOrigin;
  originRef?: string | null;
  /** The day the goods are expected when they come later (ADR-0421); null: they are here. */
  expectedOn?: string | null;
  lines?: readonly ReceiptLineInput[];
}

/** What a store receiving's approval makes into a goods receipt (ADR-0272). */
export interface StoreReceiptInput {
  supplierId: number;
  /** The STORE warehouse every line goes to. */
  warehouseId: number;
  supplierDocNo: string | null;
  note: string | null;
  /** The store receiving's reference, kept as the receipt's origin reference. */
  originRef: string;
  /** The delivery note's photo, already a confirmed `inventory.receipt_note` file. */
  notePhotoFileId: number | null;
  lines: readonly { productUnitId: number; enteredQty: Decimal; unitPrice: Decimal }[];
}

export interface ReceiptPatch {
  supplierId?: number;
  supplierDocNo?: string | null;
  supplierDocDate?: string | null;
  note?: string | null;
  paymentMethod?: ReceiptPaymentMethod;
  moneyAccountId?: number | null;
  counterAccountCode?: string | null;
  noteTotalQty?: Decimal | null;
  noteTotalAmount?: Decimal | null;
  /** An uploaded photo of the delivery note (kind `inventory.receipt_note`); null removes it. */
  notePhotoFileId?: number | null;
  /** The day the goods are expected when they come later (ADR-0421); null: they are here. */
  expectedOn?: string | null;
}

/**
 * A discount as typed (ADR-0103): on chosen lines (`LINES`) or on the whole note (`NOTE`, at most
 * one), a percentage or an amount.
 */
export interface ReceiptDiscountRequest {
  kind: ReceiptDiscountKind;
  pct: Decimal | null;
  amount: Decimal | null;
  /** The lines of a LINES discount (priced, not free goods); none for NOTE. */
  lineIds: readonly number[];
  /** A NOTE discount on the lines before the chosen products' discounts (ADR-0374). */
  onGross: boolean;
}

export interface ReceiptDiscountView extends ReceiptDiscountRequest {
  id: number;
  /** The discount in tugriks on the lines priced so far; null while it exceeds them. */
  total: Decimal | null;
}

export interface ReceiptLine {
  id: number;
  productId: number;
  productSku: string;
  productName: string;
  productUnitId: number;
  unitName: string;
  /** A boxed line on a draft order receipt whose base unit is actually PCS. */
  pieceUnitId?: number;
  /** The product's current box unit (BOX), to show the line's quantity in boxes; null when none. */
  box?: { factor: Decimal; baseUnitName: string } | null;
  /** The product's current units, base first: what an edit may write the line in (ADR-0419). */
  units: { id: number; name: string; factor: Decimal }[];
  /** The line unit's primary barcode (else its oldest); null when it has none. */
  barcode: string | null;
  enteredQty: Decimal;
  factorSnapshot: Decimal;
  qtyBase: Decimal;
  /** Where the line's goods go: its product's home (ADR-0099 #1) or a chosen place (ADR-0412). */
  warehouseId: number;
  warehouseName: string;
  /** The product's home when the line lies elsewhere; null at home or without one (ADR-0412). */
  homeWarehouseName: string | null;
  binId: number;
  binCode: string;
  lotId: number | null;
  /** Net weight of one base unit in kilograms; NULL when the product has none recorded. */
  weightKg: Decimal | null;
  /** The new warehouse price per base unit the posting puts in force (ADR-0099 #5). */
  salePrice: Decimal | null;
  /** The delivery note's price (ADR-0078): the draft's, else the latest costing's. Cost data. */
  docUnitPrice: Decimal | null;
  printedUnitPrice: Decimal | null;
  printedPriceFactor: Decimal | null;
  docAmount: Decimal | null;
  freeGoods: boolean;
  /** The line's share of the receipt's discounts (ADR-0099 #4, ADR-0103). */
  discountAmount: Decimal | null;
  /** `docAmount` less its discount share: what the supplier is owed for the line. */
  netAmount: Decimal | null;
  /** The VAT inside `netAmount` (0 for a product without VAT or a receipt without it). */
  vatAmount: Decimal | null;
  /** The line's cost: `docAmount` without its VAT, before the discount (ADR-0236). */
  costAmount: Decimal | null;
  /** What the purchase order expected (ADR-0115); null on a line not on the order. */
  expectedQty: Decimal | null;
  /** When the keeper checked the count; null while the line waits for its check. */
  checkedAt: Date | null;
  /** The keeper's note on a difference (ADR-0118). */
  note: string | null;
  /** The goods are not here yet (ADR-0421): they lie in TRANSIT, `warehouseId` is where they go. */
  awaited: boolean;
  /** The day they are awaited on, or were until they arrived; null: never awaited. */
  expectedOn: string | null;
  /** When awaited goods were confirmed here. */
  arrivedAt: Date | null;
}

/** One line of an arrival (ADR-0421): all of it, or the part that came. */
export interface ReceiptArrivalLineInput {
  lineId: number;
  /** What came, in the line's unit; undefined: all of it. */
  enteredQty?: Decimal;
  /** Another warehouse or hall than the one the line named. */
  warehouseId?: number;
}

/** A posted receipt some of whose goods have not arrived yet (ADR-0421). */
export interface AwaitedReceipt {
  receiptId: number;
  number: string | null;
  supplierId: number;
  supplierName: string;
  note: string | null;
  /** The earliest day its goods are awaited on. */
  expectedOn: string;
  createdByName: string | null;
  lines: ReceiptLine[];
}

/** A keeper's confirmation of a receipt's lines in one warehouse (ADR-0115). */
export interface ReceiptConfirmation {
  warehouseId: number;
  confirmedBy: string | null;
  confirmedAt: Date;
}

export interface ReceiptTotals {
  /** Σ delivery-note amounts of the priced lines, VAT included, before the discount. */
  docTotal: Decimal;
  /** The receipt's discounts in tugriks. */
  discountTotal: Decimal;
  /** A discount exceeds the lines it applies to: the posting will refuse it. */
  discountTooLarge: boolean;
  /** `docTotal` less the discount: the payable. */
  netTotal: Decimal;
  vatTotal: Decimal;
  costTotal: Decimal;
  /** Lines with a price or marked free, of all lines. */
  pricedLines: number;
  /** Σ base quantity × weight of the lines whose product has a weight (kg). */
  weightKg: Decimal;
  /** Σ base quantity of the lines: the pieces the delivery note's total is checked against. */
  qtyBase: Decimal;
  /** Lines that wait for the keeper's check. */
  uncheckedLines: number;
  /** Lines whose product has no weight recorded. */
  weightMissing: number;
}

export interface ReceiptDetail {
  id: number;
  number: string | null;
  /** The warehouses of its lines, by name. */
  warehouses: { id: number; name: string }[];
  supplierId: number;
  supplierCode: string;
  supplierName: string;
  supplierDocNo: string | null;
  supplierDocDate: string | null;
  status: ReceiptStatus;
  costingStatus: 'PENDING' | 'COSTED' | null;
  costingVersion: number;
  /** Last business date a costed receipt may be costed again. */
  recostUntil: string | null;
  /** The day typed on the receipt for goods that come later (ADR-0421); null: they were here. */
  expectedOn: string | null;
  note: string | null;
  paymentMethod: ReceiptPaymentMethod;
  moneyAccountId: number | null;
  moneyAccountName: string | null;
  /** The account the bill credits; null: the payable's own, named by `counterAccountName`. */
  counterAccountCode: string | null;
  counterAccountName: string | null;
  supplierVatPayer: boolean;
  /** VAT inside the delivery-note prices; frozen at posting. */
  vatRatePct: Decimal;
  /** Cost data, like the prices (ADR-0103). */
  discounts: ReceiptDiscountView[];
  /** The delivery note's totals as typed (ADR-0115). */
  noteTotalQty: Decimal | null;
  noteTotalAmount: Decimal | null;
  hasNotePhoto: boolean;
  origin: ReceiptOrigin;
  /** The purchase order's number of an ORDER receipt. */
  originRef: string | null;
  /** The warehouses whose keepers confirmed their lines (a draft's; the last one posts). */
  confirmations: ReceiptConfirmation[];
  /** The accountant who confirmed the prices last («Баталсан нягтлан»), and when; null while pending. */
  costedBy: string | null;
  costedAt: Date | null;
  effectiveDate: string | null;
  postedAt: Date | null;
  createdAt: Date;
  /** Who made the receipt (owner 2026-12-28); null: the system. */
  createdByName: string | null;
  updatedAt: Date;
  lines: ReceiptLine[];
  /** Cost data, like the lines' prices. */
  totals: ReceiptTotals;
  /** The edits of the posted receipt, oldest first (ADR-0336): «Засварын түүх». */
  revisions: IssueRevision[];
}

/** One line of a posted receipt's edit (ADR-0336): an existing line kept or changed, or a new one. */
export interface ReceiptRevisionLineInput {
  /** The live line this one keeps or changes; absent: a new line. */
  lineId?: number | null;
  productUnitId: number;
  enteredQty: Decimal;
  /** The delivery note's price per entered unit, VAT included; undefined keeps the line's. */
  unitPrice?: Decimal | null;
  /** The line's whole amount instead of its price (ADR-0419): kept to the tugrik. */
  amount?: Decimal;
  /** Free goods (бонус); undefined keeps the line's. */
  freeGoods?: boolean;
  /**
   * The warehouse or store the line's goods lie in; undefined keeps the line's (owner 2026-12-16:
   * a product found to belong to another warehouse after its receipt moves there with the receipt).
   */
  warehouseId?: number;
}

/** What deleting a posted receipt does to the stock (ADR-0434). */
export interface ReceiptDeletion {
  /** Some of its goods are gone: the delete has to be asked for with `goodsUsed`. */
  goodsUsed: boolean;
  products: {
    productId: number;
    productSku: string;
    productName: string;
    /** The product's base unit, which every quantity here counts. */
    unitName: string;
    warehouseId: number;
    warehouseName: string;
    qty: Decimal;
    onHand: Decimal;
    onHandAfter: Decimal;
    used: boolean;
    /** What counts and adjustments changed there since the receipt, signed. */
    corrected: Decimal;
  }[];
}

/** An awaited line of which a part arrived (ADR-0421), split inside its receipt's edit. */
interface LineSplit {
  sourceId: number;
  arrived: Decimal;
  rest: Decimal;
  restExpectedOn: string;
}

export interface ReceiptSummary {
  counterAccountCode: string | null;
  id: number;
  number: string | null;
  supplierId: number;
  supplierName: string;
  supplierDocNo: string | null;
  /** «Гүйлгээний утга»: the receipt's note, shown in the list (owner 2026-12-16). */
  note: string | null;
  supplierDocDate: string | null;
  status: ReceiptStatus;
  costingStatus: 'PENDING' | 'COSTED' | null;
  paymentMethod: ReceiptPaymentMethod;
  origin: ReceiptOrigin;
  originRef: string | null;
  lineCount: number;
  /** Σ base quantity × the product's weight, kg, over the lines whose product has a weight. */
  weightKg: Decimal;
  /** Lines whose product has no weight (left out of `weightKg`). */
  weightMissing: number;
  /** The payable: the latest costing's, else the typed prices less the discount. Cost data. */
  netAmount: Decimal | null;
  effectiveDate: string | null;
  createdAt: Date;
  /** Who made the receipt (owner 2026-12-28); null: the system. */
  createdByName: string | null;
  /** The draft's expected day, else the earliest day its goods are awaited on (ADR-0421). */
  expectedOn: string | null;
  /** Lines whose goods have not arrived yet. */
  awaitedLines: number;
}

/** A posted receipt as «Ebarimt» sums it (ADR-0168). */
export interface PostedReceiptFact {
  id: number;
  number: string | null;
  supplierId: number;
  supplierDocNo: string | null;
  /** The delivery note's date, else the posting's: the day the receipts list files it under. */
  day: string;
  /** The account the bill credits; null: the payable's own. */
  counterAccountCode: string | null;
  costingStatus: 'PENDING' | 'COSTED' | null;
  lineCount: number;
  warehouses: string;
  note: string | null;
  /**
   * What the supplier is owed: the costing's payable; before the price check, the delivery note's
   * total, else the typed prices less the discount; null when nothing says yet.
   */
  netAmount: Decimal | null;
  createdBy: number | null;
}

export interface ReceiptQuery {
  /** Receipts with a line in this warehouse. */
  warehouseId?: number;
  status?: ReceiptStatus;
  /** Posted receipts the accountant has not costed yet. */
  costingPending?: boolean;
  /** Posted receipts some of whose goods have not arrived yet (ADR-0421). */
  awaited?: boolean;
  supplierId?: number;
  /** Receipts with a line of this product. */
  productId?: number;
  /** The delivery note's date (else the posting's) on or after / on or before. */
  from?: string;
  to?: string;
  /** Number or supplier document number. */
  q?: string;
  cursor?: string;
  limit?: number;
}

export interface CostLineInput {
  lineId: number;
  /** Line amount as on the delivery note, VAT included (ADR-0078); its cost is the amount less VAT. */
  amount?: Decimal;
  /** Or a price per entered unit (converted with round(price × entered qty, 2)). */
  unitPrice?: Decimal;
  freeGoods?: boolean;
  /** Printed reference per entered unit on first costing, independent of free-goods cost. */
  printedUnitPrice?: Decimal | null;
}

/** The accountant may correct the delivery note's total amount with the price check (ADR-0115). */
export interface CostNoteInput {
  noteTotalAmount?: Decimal;
}

/** A product's latest delivery-note price (ADR-0099 #3), before the note's discount. */
export interface LastReceiptPrice {
  productId: number;
  receiptId: number;
  receiptNumber: string;
  /** The delivery note's date, else the posting's. */
  date: string;
  supplierName: string;
  unitName: string;
  /** Per entered unit, VAT included as printed. */
  unitPrice: Decimal;
  /** Per base unit. */
  basePrice: Decimal;
}

/** What `discountsOutOfCostInTx` did to a receipt's lines (ADR-0236). */
export interface DiscountCostChange {
  receiptId: number;
  number: string;
  /** The costing version it wrote. */
  version: number;
  lines: {
    lineId: number;
    productId: number;
    warehouseId: number;
    qtyBase: Decimal;
    discountAmount: Decimal;
    /** The line's cost with its discount inside, and before the discount. */
    costBefore: Decimal;
    costAfter: Decimal;
    /** The difference by where it went: the stock on hand (the average), the goods that left. */
    toStock: Decimal;
    toCostOfSales: Decimal;
    /** The product's average cost in its warehouse, before and after. */
    avgBefore: Decimal;
    avgAfter: Decimal;
  }[];
}

/** The costing's discounts: given, they replace the receipt's (an empty list clears them). */
export interface CostDiscountInput {
  discounts?: readonly ReceiptDiscountRequest[];
}

export interface CostedReceiptLine {
  lineId: number;
  productId: number;
  productName: string;
  unitName: string;
  enteredQty: Decimal;
  qtyBase: Decimal;
  provisionalUnitCost: Decimal;
  amount: Decimal | null;
  /** What was typed, VAT included (ADR-0078). */
  docAmount: Decimal | null;
  /** The line's share of the discount (ADR-0099 #4). */
  discountAmount: Decimal | null;
  unitCost: Decimal | null;
  freeGoods: boolean;
  /** The draft's price per entered unit (typed, or the purchase order's last price). */
  docUnitPrice: Decimal | null;
  printedUnitPrice: Decimal | null;
  printedPriceFactor: Decimal | null;
  /** The product's price on the receipt posted before this one (ADR-0115), per entered unit. */
  previousUnitPrice: Decimal | null;
  /** The previous price per base unit, its receipt's date and supplier. */
  previousBasePrice: Decimal | null;
  previousDate: string | null;
  previousSupplierName: string | null;
}

export interface ReceiptCosting {
  receiptId: number;
  number: string | null;
  status: ReceiptStatus;
  costingStatus: 'PENDING' | 'COSTED' | null;
  costingVersion: number;
  /** Last business date a costed receipt may be costed again. */
  recostUntil: string | null;
  costedAt: Date | null;
  vatRatePct: Decimal;
  discounts: ReceiptDiscountView[];
  total: Decimal | null;
  docTotal: Decimal | null;
  /** The delivery note's totals (ADR-0115): the price check matches the payable within 1₮. */
  noteTotalQty: Decimal | null;
  noteTotalAmount: Decimal | null;
  hasNotePhoto: boolean;
  /** The arrived lines (a line that did not arrive takes no price). */
  lines: CostedReceiptLine[];
  /** What the receipt came to at first and after each correction that changed it (ADR-0424). */
  payableHistory: ReceiptPayableStep[];
}

export interface ReceiptPayableStep {
  version: number;
  at: Date;
  byName: string | null;
  payable: Decimal;
}

/**
 * Goods receipts (GR-, SPEC §5.4, ADR-0033, ADR-0078, ADR-0099, ADR-0115): one window for the
 * delivery note. Each line goes to its product's home or the place chosen on it (ADR-0412), so one
 * note may fill several warehouses; anyone with the receipt right edits a draft, whatever their warehouse scope.
 * A cost holder may type the note's prices and its discount on the draft (VAT included as printed),
 * a price holder a new sale price per line. A purchase order's arrival makes a draft whose lines
 * wait for the keeper's count. Each warehouse's keeper confirms the lines there (their scope); the
 * last confirmation checks the note's pieces and posts: the stock comes in on the fixed shelf, else
 * the sellable «Тавиургүй» shelf, and the sale prices come into force. Only the accountant's price
 * check then costs the receipt and makes the supplier's bill (ADR-0115 amends ADR-0078 #3). Every
 * action locks the receipt header first and reads its lines after (ADR-0034). Draft edits are not
 * audited; creation, confirmations, posting, cancelling and costing are.
 */
@Injectable()
export class ReceiptsService implements OnModuleInit {
  /** Honest line provenance: a caller selects an actual posted receipt, never a latest-price guess.
   * This is cost data; HTTP callers must enforce inventory.costs.manage. Locking the header
   * serializes approval with accountant re-costing, and is only used inside the caller's tx. */
  async expirySources(
    productId: number,
    executor: Db | Tx = this.db,
    lineId?: number,
    lock = false,
  ): Promise<ExpiryReceiptSource[]> {
    const rows = await executor
      .select({ line: goodsReceiptLines, receipt: goodsReceipts })
      .from(goodsReceiptLines)
      .innerJoin(goodsReceipts, eq(goodsReceiptLines.receiptId, goodsReceipts.id))
      .where(
        and(
          eq(goodsReceiptLines.productId, productId),
          isNull(goodsReceiptLines.supersededAt),
          // Goods not here yet have no expiry to look at (ADR-0421).
          isNull(goodsReceiptLines.arrivalWarehouseId),
          eq(goodsReceipts.status, 'POSTED'),
          lineId === undefined ? undefined : eq(goodsReceiptLines.id, lineId),
        ),
      )
      .orderBy(desc(goodsReceipts.id), desc(goodsReceiptLines.id))
      .limit(200);
    const result: ExpiryReceiptSource[] = [];
    const receiptIds = [...new Set(rows.map(({ receipt }) => receipt.id))].sort((a, b) => a - b);
    if (lock)
      for (const receiptId of receiptIds)
        await executor
          .select({ id: goodsReceipts.id })
          .from(goodsReceipts)
          .where(eq(goodsReceipts.id, receiptId))
          .for('update');
    // Read both versions in one batch after the locks; a price correction may have committed
    // while publication waited, and a selector page must not issue two queries per line.
    const costings = await this.posting.sourceCostings(receiptIds, executor);
    for (const { line, receipt } of rows) {
      const latest = costings.get(line.id)?.current;
      const first = costings.get(line.id)?.first;
      result.push({
        receiptLineId: line.id,
        receiptId: receipt.id,
        receiptNumber: receipt.number ?? '',
        receiptDate: receipt.effectiveDate ?? '',
        warehouseId: line.warehouseId,
        qtyBase: line.qtyBase.toFixed(),
        first: first
          ? {
              version: first.version,
              qtyBase: first.qtyBase.toFixed(),
              grossAmount: first.docAmount?.toFixed() ?? null,
              discountAmount: first.discountAmount?.toFixed() ?? null,
              freeGoods: first.freeGoods,
            }
          : null,
        current:
          latest && line.qtyBase.gt(0)
            ? {
                version: latest.version,
                accountingAmount: latest.amount.toFixed(),
                unitCost: latest.amount.div(line.qtyBase).toFixed(8),
                grossAmount: latest.docAmount?.toFixed() ?? null,
                discountAmount: latest.discountAmount?.toFixed() ?? null,
                supplierNetAmount:
                  latest.docAmount?.minus(latest.discountAmount ?? 0).toFixed() ?? null,
                freeGoods: latest.freeGoods,
              }
            : null,
        promotionEvidence: !first
          ? 'UNAVAILABLE'
          : first.freeGoods
            ? 'FREE_GOODS'
            : first.discountAmount === null
              ? 'UNAVAILABLE'
              : first.discountAmount.gt(0)
                ? 'DISCOUNT'
                : 'NONE',
      });
    }
    return result;
  }
  private moneyAccounts: ReceiptMoneyAccounts | null = null;
  private counterAccountsHook: ReceiptCounterAccounts | null = null;
  private salePrices: ReceiptSalePrices | null = null;
  private supplierPrices: SupplierReceiptPrices | null = null;
  private progress: ReceiptProgress | null = null;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly archive: ArchiveService,
    private readonly bins: BinsService,
    private readonly catalog: CatalogService,
    private readonly locations: ProductLocationsService,
    private readonly org: OrgService,
    private readonly posting: StockPostingService,
    private readonly suppliers: SuppliersService,
    private readonly links: ProductSuppliersService,
    private readonly units: UnitConversionService,
    private readonly purchases: PurchaseBooksService,
    private readonly scope: ScopeService,
    private readonly storage: StorageService,
    private readonly userNames: UserNamesService,
    private readonly moduleRef: ModuleRef,
    private readonly numbering: NumberingService,
    private readonly barcodes: BarcodeService,
  ) {}

  onModuleInit(): void {
    try {
      this.supplierPrices = this.moduleRef.get<SupplierReceiptPrices>(SUPPLIER_RECEIPT_PRICES, {
        strict: false,
      });
    } catch {
      this.supplierPrices = null;
    }
    try {
      this.progress = this.moduleRef.get<ReceiptProgress>(RECEIPT_PROGRESS, { strict: false });
    } catch {
      this.progress = null;
    }
    try {
      this.moneyAccounts = this.moduleRef.get<ReceiptMoneyAccounts>(RECEIPT_MONEY_ACCOUNTS, {
        strict: false,
      });
    } catch {
      this.moneyAccounts = null;
    }
    try {
      this.counterAccountsHook = this.moduleRef.get<ReceiptCounterAccounts>(
        RECEIPT_COUNTER_ACCOUNTS,
        {
          strict: false,
        },
      );
    } catch {
      this.counterAccountsHook = null;
    }
    try {
      this.salePrices = this.moduleRef.get<ReceiptSalePrices>(RECEIPT_SALE_PRICES, {
        strict: false,
      });
    } catch {
      this.salePrices = null;
    }
  }

  /** The accounts a receipt's bill may credit (finance's; empty without finance, ADR-0154). */
  async counterAccounts(executor?: Db | Tx): Promise<ReceiptCounterAccount[]> {
    return this.counterAccountsHook ? this.counterAccountsHook.active(executor ?? this.db) : [];
  }

  /** The cash boxes and bank accounts a receipt may name (finance's; empty without finance). */
  async paymentAccounts(): Promise<ReceiptMoneyAccount[]> {
    return this.moneyAccounts ? this.moneyAccounts.active(this.db) : [];
  }

  async create(ctx: AuthContext, input: ReceiptInput): Promise<ReceiptDetail> {
    if ((input.lines ?? []).some(hasPrice)) assertCosts(ctx);
    if ((input.lines ?? []).some(hasSalePrice)) assertPrices(ctx);
    return inTransaction(this.db, async (tx) => {
      const id = await this.createInTx(tx, ctx, input);
      return this.get(id, tx);
    });
  }

  async createInTx(tx: Tx, actor: Actor, input: ReceiptInput): Promise<number> {
    await this.suppliers.assertActive(tx, input.supplierId);
    const paymentMethod = input.paymentMethod ?? 'CREDIT';
    const moneyAccountId = await this.checkPayment(tx, paymentMethod, input.moneyAccountId);
    const counterAccountCode = await this.checkCounter(tx, input.counterAccountCode);
    const supplierDocDate = input.supplierDocDate ?? null;
    const expectedOn = input.expectedOn ?? null;
    if (expectedOn !== null) assertAwaitable(input.origin ?? 'MANUAL', expectedOn);
    const [row] = await tx
      .insert(goodsReceipts)
      .values({
        // Numbered at the first save, not at the posting (owner 2026-11-05, ADR-0153).
        number: await this.allocateNumber(tx),
        supplierId: input.supplierId,
        supplierDocNo: optionalText(input.supplierDocNo) ?? null,
        supplierDocDate,
        note: optionalText(input.note) ?? null,
        paymentMethod,
        moneyAccountId,
        counterAccountCode,
        vatRatePct: await this.vatRateOf(tx, input.supplierId, supplierDocDate),
        noteTotalQty: noteQtyOf(input.noteTotalQty),
        noteTotalAmount: noteAmountOf(input.noteTotalAmount),
        origin: input.origin ?? 'MANUAL',
        originRef: optionalText(input.originRef) ?? null,
        expectedOn,
        createdBy: actorUserId(actor),
      })
      .returning();
    if (!row) throw new Error('receipt insert returned no row');
    for (const line of input.lines ?? []) await this.insertLine(tx, actor, row, line);
    await this.audit.record(tx, actor, {
      action: 'CREATE',
      entity: 'goods_receipts',
      entityId: row.id,
      after: row,
    });
    return row.id;
  }

  /**
   * The discounts of a draft made in this transaction from a read delivery note (ADR-0420), its
   * lines named by their place in the draft. They come from the stored reading like its prices, so
   * no cost right is asked.
   */
  async discountNewDraftInTx(
    tx: Tx,
    receiptId: number,
    discounts: readonly (Omit<ReceiptDiscountRequest, 'lineIds'> & { lines: readonly number[] })[],
  ): Promise<void> {
    const lines = await this.linesOf(tx, receiptId);
    await this.writeDiscounts(
      tx,
      receiptId,
      lines,
      discounts.map(({ lines: places, ...discount }) => ({
        ...discount,
        lineIds: places.flatMap((place) => lines[place]?.id ?? []),
      })),
    );
  }

  /**
   * A store receiving's approval (ADR-0272), in its transaction: a goods receipt of origin STORE
   * whose lines all lie in the store warehouse, priced from the delivery note, with the note's
   * photo and totals taken from the lines the floor organizer approved; posted at once (the
   * organizer's approval is the count's confirmation) and costed at the approved prices, with the
   * organizer as the confirmer (ADR-0414): the supplier's bill is made in the same transaction, no
   * accountant's price check is awaited. Returns the receipt's id and number.
   */
  async createStoreReceiptInTx(
    tx: Tx,
    ctx: AuthContext,
    input: StoreReceiptInput,
  ): Promise<{ id: number; number: string }> {
    if (input.lines.length === 0)
      throw invalid('lines', 'empty', 'a receipt needs at least one line');
    const id = await this.createInTx(tx, ctx, {
      supplierId: input.supplierId,
      supplierDocNo: input.supplierDocNo,
      note: input.note,
      origin: 'STORE',
      originRef: input.originRef,
      lines: [],
    });
    let header = await this.lockHeader(tx, id);
    for (const line of input.lines) {
      await this.insertLine(
        tx,
        ctx,
        header,
        {
          productUnitId: line.productUnitId,
          enteredQty: line.enteredQty,
          docUnitPrice: line.unitPrice,
        },
        input.warehouseId,
      );
    }
    const lines = await this.linesOf(tx, id);
    const noteTotalQty = lines.reduce((sum, line) => sum.plus(line.qtyBase), new Decimal(0));
    const noteTotalAmount = lines.reduce(
      (sum, line) => sum.plus(line.docAmount ?? new Decimal(0)),
      new Decimal(0),
    );
    await tx
      .update(goodsReceipts)
      .set({ noteTotalQty, noteTotalAmount, notePhotoFileId: input.notePhotoFileId })
      .where(eq(goodsReceipts.id, id));
    // The prices' lock comes before the stock's, as in every costing.
    await this.supplierPrices?.lockInTx(tx);
    header = await this.lockHeader(tx, id);
    await this.postLocked(tx, ctx, header, lines);
    header = await this.lockHeader(tx, id);
    await this.costLocked(tx, ctx, header, { lines: matchedCosts(lines) });
    return { id, number: header.number ?? '' };
  }

  /** The receipts of matched delivery notes nobody costed yet: those posted before ADR-0414. */
  async uncostedStoreReceipts(numbers?: readonly string[]): Promise<number[]> {
    const rows = await this.db
      .select({ id: goodsReceipts.id })
      .from(goodsReceipts)
      .where(
        and(
          eq(goodsReceipts.origin, 'STORE'),
          eq(goodsReceipts.status, 'POSTED'),
          eq(goodsReceipts.costingStatus, 'PENDING'),
          ...(numbers ? [inArray(goodsReceipts.number, [...numbers])] : []),
        ),
      )
      .orderBy(goodsReceipts.id);
    return rows.map((row) => row.id);
  }

  /**
   * Costs one of them at its approved prices in the name of the person whose approval posted it,
   * as the approval itself does since ADR-0414 (`cost-matched-receipts.ts`).
   */
  async costMatchedInTx(tx: Tx, id: number): Promise<{ number: string; payable: Decimal }> {
    await this.supplierPrices?.lockInTx(tx);
    const header = await this.lockHeader(tx, id);
    if (
      header.origin !== 'STORE' ||
      header.status !== 'POSTED' ||
      header.costingVersion > 0 ||
      header.postedBy === null
    ) {
      throw new AppError('DOC_STATE_INVALID', `receipt ${id} is not an uncosted store receipt`, {
        status: header.status,
      });
    }
    const lines = (await this.linesOf(tx, id)).filter((line) => !line.qtyBase.isZero());
    await this.costLocked(tx, { kind: 'STAFF', userId: header.postedBy }, header, {
      lines: matchedCosts(lines),
    });
    const costed = await this.lockHeader(tx, id);
    return { number: header.number ?? '', payable: costed.noteTotalAmount ?? new Decimal(0) };
  }

  /**
   * `R-YYYYMMDD-NNNN` by the day the receipt is created, counted afresh each day (owner
   * 2026-12-02); the database's clock decides the day, as a posting's does. Receipts numbered
   * before keep their `GR-YYYY-NNNNNN`.
   */
  private async allocateNumber(tx: Tx): Promise<string> {
    const { rows } = await tx.execute<{ now: string | Date }>(sql`SELECT now() AS now`);
    const now = rows[0]?.now;
    const day = businessDate(now instanceof Date ? now : new Date(now ?? Date.now()));
    const value = await this.numbering.next(tx, RECEIPT_NUMBER_SCOPE, receiptNumberPeriod(day));
    return formatReceiptNumber(day, value);
  }

  async update(_ctx: AuthContext, id: number, patch: ReceiptPatch): Promise<ReceiptDetail> {
    // The photo must have arrived before the transaction (an HTTP HEAD with Spaces).
    if (patch.notePhotoFileId) {
      await this.storage.verifyUploaded(patch.notePhotoFileId, NOTE_PHOTO);
    }
    return inTransaction(this.db, async (tx) => {
      const header = await this.lockDraft(tx, id);
      if (patch.notePhotoFileId !== undefined && patch.notePhotoFileId !== header.notePhotoFileId) {
        if (patch.notePhotoFileId !== null) {
          await this.storage.confirm(tx, patch.notePhotoFileId, NOTE_PHOTO);
        }
        if (header.notePhotoFileId !== null) {
          await this.storage.markDeleted(tx, header.notePhotoFileId);
        }
      }
      if (
        patch.supplierId !== undefined &&
        patch.supplierId !== header.supplierId &&
        header.origin === 'ORDER'
      ) {
        throw new AppError('RECEIPT_FROM_ORDER', `receipt ${id} belongs to a purchase order`, {
          originRef: header.originRef,
        });
      }
      if (patch.expectedOn && patch.expectedOn !== header.expectedOn) {
        assertAwaitable(header.origin, patch.expectedOn);
      }
      const supplierId = patch.supplierId ?? header.supplierId;
      if (supplierId !== header.supplierId) await this.suppliers.assertActive(tx, supplierId);
      const supplierDocDate =
        patch.supplierDocDate === undefined ? header.supplierDocDate : patch.supplierDocDate;
      const paymentMethod = patch.paymentMethod ?? header.paymentMethod;
      const moneyAccountId = await this.checkPayment(
        tx,
        paymentMethod,
        patch.moneyAccountId === undefined
          ? paymentMethod === 'CREDIT'
            ? null
            : header.moneyAccountId
          : patch.moneyAccountId,
      );
      await tx
        .update(goodsReceipts)
        .set({
          supplierId,
          ...(patch.supplierDocNo === undefined
            ? {}
            : { supplierDocNo: optionalText(patch.supplierDocNo) ?? null }),
          supplierDocDate,
          ...(patch.note === undefined ? {} : { note: optionalText(patch.note) ?? null }),
          paymentMethod,
          moneyAccountId,
          ...(patch.counterAccountCode === undefined
            ? {}
            : { counterAccountCode: await this.checkCounter(tx, patch.counterAccountCode) }),
          vatRatePct: await this.vatRateOf(tx, supplierId, supplierDocDate),
          ...(patch.noteTotalQty === undefined
            ? {}
            : { noteTotalQty: noteQtyOf(patch.noteTotalQty) }),
          ...(patch.noteTotalAmount === undefined
            ? {}
            : { noteTotalAmount: noteAmountOf(patch.noteTotalAmount) }),
          ...(patch.notePhotoFileId === undefined
            ? {}
            : { notePhotoFileId: patch.notePhotoFileId }),
          ...(patch.expectedOn === undefined ? {} : { expectedOn: patch.expectedOn }),
          updatedAt: sql`now()`,
        })
        .where(eq(goodsReceipts.id, id));
      return this.get(id, tx);
    });
  }

  /** The delivery note's photo (receipt and cost holders; the route checks the right). */
  async notePhoto(id: number): Promise<Awaited<ReturnType<StorageService['openPrivate']>>> {
    const [header] = await this.db
      .select({ fileId: goodsReceipts.notePhotoFileId })
      .from(goodsReceipts)
      .where(eq(goodsReceipts.id, id));
    if (!header) throw notFound('goods receipt', id);
    if (header.fileId === null) throw notFound('delivery note photo', id);
    return this.storage.openPrivate(header.fileId, NOTE_PHOTO);
  }

  /**
   * A draft's discounts, replaced as a whole (ADR-0103, cost holders): line discounts name lines of
   * this receipt that are not free goods; at most one note discount. Whether a discount fits its
   * lines is checked by the posting and the costing (the prices may come later).
   */
  setDiscounts(
    ctx: AuthContext,
    id: number,
    discounts: readonly ReceiptDiscountRequest[],
  ): Promise<ReceiptDetail> {
    assertCosts(ctx);
    return inTransaction(this.db, async (tx) => {
      await this.lockDraft(tx, id);
      await this.writeDiscounts(tx, id, await this.linesOf(tx, id), discounts);
      await this.touch(tx, id);
      return this.get(id, tx);
    });
  }

  addLine(ctx: AuthContext, receiptId: number, line: ReceiptLineInput): Promise<ReceiptDetail> {
    if (hasPrice(line)) assertCosts(ctx);
    if (hasSalePrice(line)) assertPrices(ctx);
    return inTransaction(this.db, async (tx) => {
      const header = await this.lockDraft(tx, receiptId);
      // A line added by hand is counted as it is entered; only the order expects quantities.
      const lineId = await this.insertLine(tx, ctx, header, { ...line, expectedQty: null });
      if (header.origin === 'ORDER') {
        // The order's history shows goods the keeper added (ADR-0118 #6).
        const [added] = await tx
          .select()
          .from(goodsReceiptLines)
          .where(eq(goodsReceiptLines.id, lineId));
        await this.audit.record(tx, ctx, {
          action: 'LINE_ADD',
          entity: 'goods_receipts',
          entityId: receiptId,
          after: added ? lineFacts(added) : { lineId },
        });
      }
      await this.touch(tx, receiptId);
      return this.get(receiptId, tx);
    });
  }

  updateLine(ctx: AuthContext, lineId: number, patch: ReceiptLinePatch): Promise<ReceiptDetail> {
    if (
      patch.printedUnitPrice !== undefined ||
      patch.docUnitPrice !== undefined ||
      patch.docAmount !== undefined ||
      patch.freeGoods !== undefined
    ) {
      assertCosts(ctx);
    }
    if (patch.salePrice !== undefined) assertPrices(ctx);
    return inTransaction(this.db, async (tx) => {
      const { receiptId } = await this.countLineInTx(tx, ctx, lineId, patch);
      return this.get(receiptId, tx);
    });
  }

  /**
   * One line of a draft changed inside the caller's transaction (the receipt window, the scanner
   * screen and the purchase order's page all write here, ADR-0118 #5). Locks the receipt, refuses a
   * confirmed warehouse, converts the quantity, re-applies a price per unit, and marks a counted
   * line checked. On a receipt made from an order the change is audited (`COUNT`) so the order's
   * history is complete. Returns the receipt id and the line before and after.
   */
  async countLineInTx(
    tx: Tx,
    actor: Actor,
    lineId: number,
    patch: ReceiptLinePatch,
  ): Promise<{ receiptId: number; before: LineRow; after: LineRow }> {
    const { header, line } = await this.lockLine(tx, lineId);
    await this.assertNotConfirmed(tx, header.id, line.warehouseId);
    if (patch.enteredQty !== undefined && patch.arrivedQtyBase !== undefined) {
      throw invalid('arrivedQtyBase', 'exclusive', 'send enteredQty or arrivedQtyBase, not both');
    }
    const counted = patch.enteredQty !== undefined || patch.arrivedQtyBase !== undefined;
    const target =
      patch.warehouseId === undefined || patch.warehouseId === line.warehouseId
        ? null
        : patch.warehouseId;
    if (target !== null) {
      await this.assertReceivesGoods(tx, target);
      await this.assertNotConfirmed(tx, header.id, target);
    }
    // Boxes × pieces: an exact base quantity; the line keeps its unit when it divides, else it is
    // counted in pieces (the product's base unit) so qty_base never rounds.
    let unitId = line.productUnitId;
    let expectedQty = line.expectedQty;
    let docUnitPrice = line.docUnitPrice;
    let enteredQty = patch.enteredQty ?? line.enteredQty;
    if (patch.arrivedQtyBase !== undefined) {
      const base = patch.arrivedQtyBase;
      if (base.isNegative() || base.decimalPlaces() > 3) {
        throw invalid('arrivedQtyBase', 'qty', 'a base quantity has at most 3 decimals');
      }
      const factor = line.factorSnapshot;
      if (base.isZero() || base.mod(factor).isZero()) {
        enteredQty = base.div(factor);
      } else {
        const baseUnit = (await this.units.baseUnits([line.productId], tx)).get(line.productId);
        if (!baseUnit) throw notFound('product unit', line.productId);
        unitId = baseUnit.unitId;
        enteredQty = base;
        expectedQty = expectedQty === null ? null : expectedQty.times(factor);
        docUnitPrice = docUnitPrice === null ? null : docUnitPrice.div(factor).toDecimalPlaces(2);
      }
    }
    if (enteredQty.isZero() && line.expectedQty === null) {
      throw invalid('enteredQty', 'positive', 'only a line on the order may arrive empty');
    }
    const converted = await this.convert(unitId, enteredQty, tx);
    // Unchanged form echoes must not rebind an original BOX ratio to the current PCS unit.
    const reference = draftPrintedBasis(line, patch, converted.qtyBase, converted.factorSnapshot);
    const salePrice = patch.salePrice === undefined ? line.salePrice : patch.salePrice;
    if (salePrice !== null) assertSalePrice(salePrice);
    const priced =
      patch.docUnitPrice !== undefined ||
      patch.docAmount !== undefined ||
      patch.freeGoods !== undefined
        ? priceOf(patch, enteredQty)
        : // A price per unit follows a new quantity; a typed amount stays as typed.
          docUnitPrice !== null
          ? priceOf({ docUnitPrice }, enteredQty)
          : {
              docUnitPrice: null,
              docAmount: line.docAmount,
              freeGoods: line.freeGoods,
            };
    const note =
      patch.note === undefined ? line.note : (optionalText(patch.note ?? undefined) ?? null);
    const [after] = await tx
      .update(goodsReceiptLines)
      .set({
        productUnitId: converted.unitId,
        enteredQty,
        factorSnapshot: converted.factorSnapshot,
        qtyBase: converted.qtyBase,
        expectedQty,
        ...priced,
        printedUnitPrice: reference.amount,
        printedPriceFactor: reference.qtyBase,
        salePrice,
        note,
        ...(target === null
          ? {}
          : { warehouseId: target, binId: await this.draftBinOf(tx, target, line.productId) }),
        // A counted quantity is the keeper's check (ADR-0115).
        ...(counted ? { checkedAt: sql`now()` } : {}),
        updatedAt: sql`now()`,
      })
      .where(eq(goodsReceiptLines.id, lineId))
      .returning();
    if (!after) throw notFound('receipt line', lineId);
    if (
      header.origin === 'ORDER' &&
      (counted || target !== null || (patch.note !== undefined && note !== line.note))
    ) {
      await this.audit.record(tx, actor, {
        action: 'COUNT',
        entity: 'goods_receipts',
        entityId: header.id,
        before: lineFacts(line),
        after: lineFacts(after),
      });
    }
    await this.touch(tx, header.id);
    return { receiptId: header.id, before: line, after };
  }

  removeLine(ctx: AuthContext, lineId: number): Promise<ReceiptDetail> {
    return inTransaction(this.db, async (tx) => {
      const { header, line } = await this.lockLine(tx, lineId);
      await this.assertNotConfirmed(tx, header.id, line.warehouseId);
      if (line.expectedQty !== null) {
        // The order's lines stay: «ирээгүй» sets their count to zero instead.
        throw invalid('lineId', 'ordered', 'a line on the order is marked as not arrived');
      }
      await tx.delete(goodsReceiptLines).where(eq(goodsReceiptLines.id, lineId));
      if (header.origin === 'ORDER') {
        await this.audit.record(tx, ctx, {
          action: 'LINE_REMOVE',
          entity: 'goods_receipts',
          entityId: header.id,
          before: lineFacts(line),
        });
      }
      // A line discount whose last line went goes with it (ADR-0103).
      await tx.execute(sql`
        DELETE FROM goods_receipt_discounts d
         WHERE d.receipt_id = ${header.id} AND d.kind = 'LINES'
           AND NOT EXISTS (SELECT 1 FROM goods_receipt_discount_lines l WHERE l.discount_id = d.id)`);
      await this.touch(tx, header.id);
      return this.get(header.id, tx);
    });
  }

  /**
   * The keeper's confirmation (ADR-0115): confirms the lines in every warehouse of the receipt the
   * caller may write for (their scope; everywhere without one), each line checked; the last
   * warehouse's confirmation posts the receipt. A confirmed warehouse's lines are frozen until the
   * confirmation is withdrawn.
   */
  confirm(ctx: AuthContext, id: number): Promise<ReceiptDetail> {
    return inTransaction(this.db, async (tx) => {
      const header = await this.lockHeader(tx, id);
      assertDraft(header);
      const lines = await this.linesOf(tx, id);
      if (lines.length === 0) throw invalid('lines', 'empty', 'a receipt needs at least one line');
      const warehouseIds = [...new Set(lines.map((line) => line.warehouseId))].sort(
        (a, b) => a - b,
      );
      const mine = warehouseIds.filter((warehouseId) =>
        this.scope.canWriteWarehouse(ctx, warehouseId),
      );
      if (mine.length === 0) {
        throw new AppError('FORBIDDEN', `receipt ${id} has no lines in the caller's warehouses`, {
          reason: 'WAREHOUSE_SCOPE',
        });
      }
      const confirmed = new Set((await this.confirmationsOf(tx, id)).map((row) => row.warehouseId));
      const fresh = mine.filter((warehouseId) => !confirmed.has(warehouseId));
      for (const warehouseId of fresh) {
        const unchecked = lines.filter(
          (line) => line.warehouseId === warehouseId && line.checkedAt === null,
        ).length;
        if (unchecked > 0) {
          throw new AppError('RECEIPT_LINES_UNCHECKED', `receipt ${id} has unchecked lines`, {
            warehouseId,
            count: unchecked,
          });
        }
      }
      if (fresh.length > 0) {
        await tx.insert(goodsReceiptConfirmations).values(
          fresh.map((warehouseId) => ({
            receiptId: id,
            warehouseId,
            confirmedBy: actorUserId(ctx),
          })),
        );
        await this.audit.record(tx, ctx, {
          action: 'CONFIRM',
          entity: 'goods_receipts',
          entityId: id,
          after: { warehouseIds: fresh },
        });
      }
      const complete = warehouseIds.every(
        (warehouseId) => confirmed.has(warehouseId) || mine.includes(warehouseId),
      );
      if (complete) await this.postLocked(tx, ctx, header, lines);
      else await this.touch(tx, id);
      return this.get(id, tx);
    });
  }

  /** Withdraws a warehouse's confirmation while the receipt is a draft (that warehouse's scope). */
  withdraw(ctx: AuthContext, id: number, warehouseId: number): Promise<ReceiptDetail> {
    return inTransaction(this.db, async (tx) => {
      await this.lockDraft(tx, id);
      this.scope.assertCanWriteWarehouse(ctx, warehouseId);
      const removed = await tx
        .delete(goodsReceiptConfirmations)
        .where(
          and(
            eq(goodsReceiptConfirmations.receiptId, id),
            eq(goodsReceiptConfirmations.warehouseId, warehouseId),
          ),
        )
        .returning();
      if (removed.length === 0) throw notFound('receipt confirmation', warehouseId);
      await this.audit.record(tx, ctx, {
        action: 'WITHDRAW',
        entity: 'goods_receipts',
        entityId: id,
        before: { warehouseId },
      });
      await this.touch(tx, id);
      return this.get(id, tx);
    });
  }

  /**
   * DRAFT → POSTED, once every warehouse is confirmed: the note's pieces must equal the lines'
   * (ADR-0115); the arrived lines come in, each on its product's fixed shelf, else the warehouse's
   * sellable «Тавиургүй» shelf (never the receiving area), at the provisional cost (ADR-0033);
   * each product not yet linked to the supplier is linked (ADR-0103). The receipt stays PENDING for
   * the accountant's price check, priced or not (ADR-0115 amends ADR-0078 #3), and only that check
   * lets its prices reach the sale prices and «Үнэ хянах» (ADR-0384). Goods expected later
   * (`expectedOn`, ADR-0421) come in at TRANSIT and wait there for their arrival (`arrive`).
   */
  private async postLocked(
    tx: Tx,
    ctx: AuthContext,
    header: ReceiptRow,
    allLines: readonly LineRow[],
  ): Promise<void> {
    const id = header.id;
    await this.suppliers.assertActive(tx, header.supplierId);
    if (header.paymentMethod !== 'CREDIT') {
      if (header.moneyAccountId === null) {
        throw invalid(
          'moneyAccountId',
          'required',
          'a receipt paid in cash or by bank names its account',
        );
      }
      await this.checkPayment(tx, header.paymentMethod, header.moneyAccountId);
    }
    // Only the pieces: the note's amount is no longer typed or checked (ADR-0347, owner 2026-12-12).
    if (header.noteTotalQty === null) {
      throw new AppError('RECEIPT_NOTE_MISSING', `receipt ${id} has no delivery-note totals`, {
        field: 'noteTotalQty',
      });
    }
    const counted = allLines.reduce((sum, line) => sum.plus(line.qtyBase), new Decimal(0));
    if (!header.noteTotalQty.equals(counted)) {
      throw new AppError('RECEIPT_NOTE_QTY_MISMATCH', `receipt ${id} counts other pieces`, {
        note: header.noteTotalQty.toString(),
        counted: counted.toString(),
      });
    }
    let lines = allLines.filter((line) => !line.qtyBase.isZero());
    if (lines.length === 0) {
      throw new AppError('RECEIPT_NOTHING_ARRIVED', `nothing of receipt ${id} arrived`);
    }
    for (const line of lines) {
      // A unit superseded since the line was entered refuses the posting (UNIT_SUPERSEDED).
      await this.units.toBase(line.productUnitId, line.enteredQty, tx);
    }
    if (header.expectedOn !== null) lines = await this.awaitLinesInTx(tx, lines, header.expectedOn);
    const awaitedCosts = await this.awaitedCosts(tx, lines);
    // The goods go where each line says, at the product's home or not (ADR-0412): the window names
    // the lines that go elsewhere before the confirmation.
    const binIds = await this.shelvesOf(tx, ctx, lines);
    for (const line of lines) {
      const binId = binIds.get(line.id);
      if (binId !== undefined && binId !== line.binId) {
        await tx.update(goodsReceiptLines).set({ binId }).where(eq(goodsReceiptLines.id, line.id));
      }
    }
    // Refused here, where the line can still be edited; in force from the price check (ADR-0384).
    const salePrices = salePricesOf(lines);
    if (salePrices.length > 0)
      await this.salePrices?.assertTermsInTx(tx, businessDate(), salePrices);
    // The VAT rate is frozen with the posting, on the delivery note's date.
    const vatRatePct = await this.vatRateOf(tx, header.supplierId, header.supplierDocDate);
    await tx.update(goodsReceipts).set({ vatRatePct }).where(eq(goodsReceipts.id, id));
    // Nothing comes in for an INACTIVE product (owner 2026-11-30, ADR-0258 #5); a line marked
    // «Ирээгүй» brings nothing and is not asked. Last before the stock rows (architecture §5.3).
    // Under FOR SHARE: a deactivation (FOR UPDATE) waits for this posting, or it for that one.
    await this.assertActiveProducts(
      tx,
      lines.map((line) => line.productId),
      true,
    );
    // A draft saved before ADR-0153 has no number yet: it gets today's R-YYYYMMDD-NNNN here, never
    // the stock posting's yearly GR- number.
    if (header.number === null) {
      await tx
        .update(goodsReceipts)
        .set({ number: await this.allocateNumber(tx) })
        .where(eq(goodsReceipts.id, id));
    }
    const result = await this.posting.post(tx, ctx, {
      docs: [{ docType: 'GR', docId: id, expectedStatus: 'DRAFT', nextStatus: 'POSTED' }],
      movements: lines.map((line) => ({
        docType: 'GR' as const,
        docId: id,
        docLineId: line.id,
        movementType: 'RECEIPT' as const,
        leg: 1,
        warehouseId: line.warehouseId,
        binId: binIds.get(line.id) ?? line.binId,
        productId: line.productId,
        lotId: line.lotId,
        qtyBase: line.qtyBase,
        enteredQty: line.enteredQty,
        productUnitId: line.productUnitId,
        factorSnapshot: line.factorSnapshot,
        ...awaitedCostOf(awaitedCosts, line),
      })),
    });
    await this.linkSupplierInTx(tx, ctx, header.supplierId, lines);
    await this.audit.record(tx, ctx, {
      action: 'POST',
      entity: 'goods_receipts',
      entityId: id,
      before: header,
      after: {
        number: result.numbers.get(id),
        vatRatePct,
        lines: allLines.map((line) => ({
          ...line,
          printedUnitPrice: undefined,
          printedPriceFactor: undefined,
        })),
      },
    });
    await this.progress?.receiptPostedInTx(tx, ctx, id);
  }

  /**
   * Puts lines among the awaited (ADR-0421), before their goods come in: they will lie in TRANSIT,
   * the place each named becomes where it goes when it arrives. Returns the lines as they are now.
   */
  private async awaitLinesInTx(
    tx: Tx,
    lines: readonly LineRow[],
    expectedOn: string,
  ): Promise<LineRow[]> {
    const transit = await this.org.getTransitWarehouse(tx);
    const bin = await this.bins.systemBin(transit.id, 'TRANSIT', tx);
    const rows: LineRow[] = [];
    for (const line of lines) {
      const place = { warehouseId: transit.id, binId: bin.id };
      const arrivalWarehouseId = placeOf(line);
      await tx
        .update(goodsReceiptLines)
        .set({ ...place, arrivalWarehouseId, expectedOn, updatedAt: sql`now()` })
        .where(eq(goodsReceiptLines.id, line.id));
      rows.push({ ...line, ...place, arrivalWarehouseId, expectedOn });
    }
    return rows;
  }

  /**
   * What awaited goods come into TRANSIT at until their price check: the average of the product
   * where they go, as goods received there would. By line.
   */
  private async awaitedCosts(tx: Tx, lines: readonly LineRow[]): Promise<Map<number, Decimal>> {
    const awaited = lines.filter(isAwaited);
    if (awaited.length === 0) return new Map();
    const rows = await tx
      .select({
        warehouseId: warehouseStock.warehouseId,
        productId: warehouseStock.productId,
        avgCost: warehouseStock.avgCost,
      })
      .from(warehouseStock)
      .where(
        and(
          inArray(warehouseStock.warehouseId, [...new Set(awaited.map(placeOf))]),
          inArray(warehouseStock.productId, [...new Set(awaited.map((line) => line.productId))]),
          isNull(warehouseStock.lotId),
        ),
      );
    const averages = new Map(rows.map((row) => [`${row.warehouseId}:${row.productId}`, row]));
    return new Map(
      awaited.map((line) => [
        line.id,
        averages.get(`${placeOf(line)}:${line.productId}`)?.avgCost ?? new Decimal(0),
      ]),
    );
  }

  /** The part of a split line that has not come yet (ADR-0421), beside the part that did. */
  private async insertRestInTx(
    tx: Tx,
    arrived: LineRow,
    part: LineSplit,
    whole: Decimal | null,
    price: Decimal | null,
  ): Promise<LineRow> {
    const { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, ...own } = arrived;
    const amount = whole === null ? null : whole.minus(arrived.docAmount ?? 0);
    const [row] = await tx
      .insert(goodsReceiptLines)
      .values({
        ...own,
        enteredQty: part.rest,
        qtyBase: (await this.convert(arrived.productUnitId, part.rest, tx)).qtyBase,
        docAmount: amount,
        docUnitPrice:
          amount !== null && price !== null && lineAmountOf(price, part.rest).eq(amount)
            ? price
            : null,
        expectedQty: null,
        expectedOn: part.restExpectedOn,
      })
      .returning();
    if (!row) throw new Error('receipt line insert returned no row');
    return row;
  }

  /**
   * Awaited goods are here (ADR-0421, owner 2026-12-28 «Огноо болоход бараа нь ирсэн эсэхийг
   * баталдаг ба баталсан бол үлдэгдэл нь сонгосон байршил дээрээ шууд нэмэгддэг»): the lines named,
   * whole or the part that came, leave TRANSIT for the place each names (or another chosen here) at
   * the cost they wait at, under the receipt's own number and today's date. The supplier's bill does
   * not change. The rest of a line that came in part waits on, on `restExpectedOn` when given. The
   * prices of a receipt already checked reach the sale prices now, as at a price check. Only the
   * keepers of the places the goods go to confirm them.
   */
  arrive(
    ctx: AuthContext,
    id: number,
    input: {
      lines: readonly ReceiptArrivalLineInput[];
      restExpectedOn?: string | null;
    },
  ): Promise<ReceiptDetail> {
    return inTransaction(this.db, async (tx) => {
      await this.lockPosted(tx, id);
      const chosen = await this.awaitedLines(
        tx,
        id,
        input.lines.map((line) => line.lineId),
      );
      if (input.restExpectedOn) assertComing('restExpectedOn', input.restExpectedOn);
      const arrivals = input.lines.map((asked) => {
        const line = chosen.get(asked.lineId);
        if (!line) throw new Error(`receipt line ${asked.lineId} vanished`);
        const qty = asked.enteredQty ?? line.enteredQty;
        if (!qty.gt(0) || qty.gt(line.enteredQty)) {
          throw invalid('enteredQty', 'range', 'more than zero, at most what is awaited');
        }
        return { line, qty, place: asked.warehouseId ?? placeOf(line) };
      });
      for (const { line, place } of arrivals) {
        if (place !== placeOf(line)) await this.assertReceivesGoods(tx, place);
        this.scope.assertCanWriteWarehouse(ctx, place);
      }
      const views = new Map(
        (
          await this.describeLines(
            tx,
            arrivals.map(({ line }) => line),
          )
        ).map((view) => [view.id, view]),
      );
      const names = new Map<number, string>();
      for (const place of new Set(arrivals.map((arrival) => arrival.place))) {
        names.set(place, (await this.org.getWarehouse(place, tx)).name);
      }
      const parts = arrivals.flatMap(({ line, qty }): LineSplit[] =>
        qty.eq(line.enteredQty)
          ? []
          : [
              {
                sourceId: line.id,
                arrived: qty,
                rest: line.enteredQty.minus(qty),
                restExpectedOn: input.restExpectedOn ?? line.expectedOn ?? businessDate(),
              },
            ],
      );
      const changes = arrivals.map(({ line, qty, place }): IssueRevisionChange => {
        const view = views.get(line.id);
        const unitName = view?.unitName ?? '';
        const placeName = names.get(place) ?? '';
        const part = parts.find((one) => one.sourceId === line.id);
        return {
          ...emptyChange('ARRIVED'),
          productSku: view?.productSku ?? '',
          productName: view?.productName ?? '',
          unitName,
          warehouseName: placeName,
          warehouseNameBefore: view && view.warehouseName !== placeName ? view.warehouseName : null,
          qtyAfter: `${qty.toFixed()} ${unitName}`,
          // What is still awaited of the line, and until when.
          ...(part
            ? {
                qtyBefore: `${part.rest.toFixed()} ${unitName}`,
                noteAfter: part.restExpectedOn,
              }
            : {}),
        };
      });

      // A line of which a part came is split first, inside the receipt, where it waits.
      let revision: number | null = null;
      const successor =
        parts.length === 0
          ? new Map<number, number>()
          : await this.reviseInTx(
              tx,
              ctx,
              id,
              { lines: await this.splitInput(tx, id, parts) },
              { parts, changes },
            );
      if (parts.length === 0) revision = await this.saveRevision(tx, ctx, id, changes, null);
      const header = await this.lockPosted(tx, id);

      const placeById = new Map(
        arrivals.map(({ line, place }) => [successor.get(line.id) ?? line.id, place]),
      );
      const { rows: clock } = await tx.execute<{ now: string | Date }>(sql`SELECT now() AS now`);
      const now = new Date(clock[0]?.now ?? Date.now());
      const waiting = (await this.linesOf(tx, id)).filter((line) => placeById.has(line.id));
      const came = waiting.map((line): LineRow => ({
        ...line,
        warehouseId: placeById.get(line.id) ?? placeOf(line),
        arrivalWarehouseId: null,
        arrivedAt: now,
        arrivedBy: actorUserId(ctx),
      }));
      // The prices' lock comes before the stock's, as in every costing.
      if (header.costingVersion > 0) await this.supplierPrices?.lockInTx(tx);
      const shelves = await this.shelvesOf(tx, ctx, came);
      for (const line of came) {
        line.binId = shelves.get(line.id) ?? line.binId;
        await tx
          .update(goodsReceiptLines)
          .set({
            warehouseId: line.warehouseId,
            binId: line.binId,
            arrivalWarehouseId: null,
            arrivedAt: line.arrivedAt,
            arrivedBy: line.arrivedBy,
            updatedAt: now,
          })
          .where(eq(goodsReceiptLines.id, line.id));
      }
      const legOf = (line: LineRow, type: 'TRANSFER_OUT' | 'TRANSFER_IN'): Movement => ({
        docType: 'GR',
        docId: id,
        docLineId: line.id,
        movementType: type,
        leg: type === 'TRANSFER_OUT' ? 1 : 2,
        warehouseId: line.warehouseId,
        binId: line.binId,
        productId: line.productId,
        lotId: line.lotId,
        qtyBase: type === 'TRANSFER_OUT' ? line.qtyBase.negated() : line.qtyBase,
        enteredQty: line.enteredQty,
        productUnitId: line.productUnitId,
        factorSnapshot: line.factorSnapshot,
      });
      await this.posting.post(tx, ctx, {
        docs: [
          {
            docType: 'GR',
            docId: id,
            expectedStatus: 'POSTED',
            nextStatus: 'POSTED',
            partial: true,
          },
        ],
        movements: [
          ...waiting.map((line) => legOf(line, 'TRANSFER_OUT')),
          ...came.map((line) => legOf(line, 'TRANSFER_IN')),
        ],
      });
      await tx.update(goodsReceipts).set({ updatedAt: now }).where(eq(goodsReceipts.id, id));
      await this.audit.record(tx, ctx, {
        action: 'ARRIVE',
        entity: 'goods_receipts',
        entityId: id,
        after: {
          ...(revision === null ? {} : { revision }),
          lines: came.map((line) => ({
            lineId: line.id,
            productId: line.productId,
            warehouseId: line.warehouseId,
            qtyBase: line.qtyBase.toString(),
          })),
        },
      });
      if (header.costingVersion > 0) await this.priceArrivedInTx(tx, ctx, header, came, now);
      return this.get(id, tx);
    });
  }

  /** The whole content of a receipt with the lines of which a part came at that part. */
  private async splitInput(
    tx: Tx,
    id: number,
    parts: readonly LineSplit[],
  ): Promise<ReceiptRevisionLineInput[]> {
    const partOf = new Map(parts.map((part) => [part.sourceId, part]));
    const latest = await this.posting.costingOf(id, tx);
    return (await this.linesOf(tx, id)).map((line) => {
      const part = partOf.get(line.id);
      const input = {
        lineId: line.id,
        productUnitId: line.productUnitId,
        enteredQty: part?.arrived ?? line.enteredQty,
      };
      if (!part) return input;
      const valuation = latest.get(line.id);
      if (valuation?.freeGoods ?? line.freeGoods) return input;
      const whole = valuation ? (valuation.docAmount ?? valuation.amount) : line.docAmount;
      if (whole === null) return input;
      const amount = whole.times(part.arrived).dividedBy(line.enteredQty).toDecimalPlaces(2);
      return { ...input, amount };
    });
  }

  /**
   * Arrived goods of a receipt whose prices the accountant already checked put them to work, as the
   * check itself does for goods that are here (ADR-0384, ADR-0421).
   */
  private async priceArrivedInTx(
    tx: Tx,
    ctx: AuthContext,
    header: ReceiptRow,
    came: readonly LineRow[],
    now: Date,
  ): Promise<void> {
    if (this.salePrices && !(await this.supplierPrices?.isEnabledInTx(tx, header.supplierId))) {
      const salePrices = salePricesOf(came);
      if (salePrices.length > 0) {
        await this.salePrices.applyInTx(tx, ctx, businessDate(now), salePrices);
      }
    }
    if (!this.supplierPrices) return;
    const recosted = await this.recostedBases(tx, header.id, came);
    await this.supplierPrices.applyInTx(tx, ctx, {
      receiptId: header.id,
      receiptNumber: header.number ?? '',
      supplierId: header.supplierId,
      postedAt: now,
      phase: 'FIRST_PRICED',
      lines: came.map((line) => ({
        receiptLineId: line.id,
        productId: line.productId,
        qtyBase: line.qtyBase,
        ...ratioFacts(recosted.get(line.id) ?? printedBasisOf(line)),
      })),
    });
  }

  /**
   * Goods that did not come are awaited on another day (ADR-0421, «Хэрэв ирээгүй бол дахин огноо
   * сонгож хойшлуулах», «зарим барааг хойшлуулж болдог»): the lines named only; no stock and no
   * books move.
   */
  postpone(
    ctx: AuthContext,
    id: number,
    input: { lineIds: readonly number[]; expectedOn: string; reason?: string | null },
  ): Promise<ReceiptDetail> {
    return inTransaction(this.db, async (tx) => {
      await this.lockPosted(tx, id);
      const chosen = [...(await this.awaitedLines(tx, id, input.lineIds)).values()];
      assertComing('expectedOn', input.expectedOn);
      const moved = chosen.filter((line) => line.expectedOn !== input.expectedOn);
      if (moved.length === 0) return this.get(id, tx);
      const before = new Map(moved.map((line) => [line.id, line.expectedOn]));
      const changes = (await this.describeLines(tx, moved)).map((view): IssueRevisionChange => ({
        ...emptyChange('POSTPONED'),
        productSku: view.productSku,
        productName: view.productName,
        unitName: view.unitName,
        warehouseName: view.warehouseName,
        qtyAfter: `${view.enteredQty.toFixed()} ${view.unitName}`,
        noteBefore: before.get(view.id) ?? null,
        noteAfter: input.expectedOn,
      }));
      await tx
        .update(goodsReceiptLines)
        .set({ expectedOn: input.expectedOn, updatedAt: sql`now()` })
        .where(
          inArray(
            goodsReceiptLines.id,
            moved.map((line) => line.id),
          ),
        );
      await this.touch(tx, id);
      const revision = await this.saveRevision(tx, ctx, id, changes, input.reason);
      await this.audit.record(tx, ctx, {
        action: 'POSTPONE',
        entity: 'goods_receipts',
        entityId: id,
        before: { lines: [...before].map(([lineId, expectedOn]) => ({ lineId, expectedOn })) },
        after: { revision, expectedOn: input.expectedOn },
      });
      return this.get(id, tx);
    });
  }

  /** The receipts whose goods are awaited, the earliest day first, with the awaited lines alone. */
  async awaited(query: { warehouseId?: number } = {}): Promise<AwaitedReceipt[]> {
    const rows = await this.db
      .select({ line: goodsReceiptLines, receipt: goodsReceipts })
      .from(goodsReceiptLines)
      .innerJoin(goodsReceipts, eq(goodsReceipts.id, goodsReceiptLines.receiptId))
      .where(
        and(
          sql`${goodsReceiptLines.arrivalWarehouseId} IS NOT NULL`,
          isNull(goodsReceiptLines.supersededAt),
          eq(goodsReceipts.status, 'POSTED'),
          query.warehouseId === undefined
            ? undefined
            : eq(goodsReceiptLines.arrivalWarehouseId, query.warehouseId),
        ),
      )
      .orderBy(goodsReceiptLines.expectedOn, goodsReceipts.id, goodsReceiptLines.id)
      .limit(MAX_AWAITED_LINES);
    const views = new Map(
      (
        await this.describeLines(
          this.db,
          rows.map((row) => row.line),
        )
      ).map((view) => [view.id, view]),
    );
    const suppliers = new Map(
      (await this.suppliers.getMany([...new Set(rows.map((row) => row.receipt.supplierId))])).map(
        (supplier) => [supplier.id, supplier.name],
      ),
    );
    const people = await this.userNames.namesOf([
      ...new Set(rows.flatMap(({ receipt }) => receipt.createdBy ?? [])),
    ]);
    const result = new Map<number, AwaitedReceipt>();
    for (const { line, receipt } of rows) {
      const view = views.get(line.id);
      if (!view || line.expectedOn === null) continue;
      const entry = result.get(receipt.id) ?? {
        receiptId: receipt.id,
        number: receipt.number,
        supplierId: receipt.supplierId,
        supplierName: suppliers.get(receipt.supplierId) ?? '',
        note: receipt.note,
        expectedOn: line.expectedOn,
        createdByName: receipt.createdBy === null ? null : (people.get(receipt.createdBy) ?? null),
        lines: [],
      };
      entry.lines.push(view);
      result.set(receipt.id, entry);
    }
    return [...result.values()];
  }

  private async lockPosted(tx: Tx, id: number): Promise<ReceiptRow> {
    const header = await this.lockHeader(tx, id);
    if (header.status !== 'POSTED') {
      throw new AppError('DOC_STATE_INVALID', `receipt ${id} is ${header.status}`, {
        status: header.status,
      });
    }
    return header;
  }

  /** The named lines of a locked receipt, every one still awaited (RECEIPT_LINE_NOT_AWAITED). */
  private async awaitedLines(
    tx: Tx,
    id: number,
    lineIds: readonly number[],
  ): Promise<Map<number, LineRow>> {
    if (lineIds.length === 0) throw invalid('lines', 'empty', 'choose the goods');
    if (new Set(lineIds).size !== lineIds.length) throw invalid('lines', 'unique', 'a line once');
    const waiting = new Map(
      (await this.linesOf(tx, id)).filter(isAwaited).map((line) => [line.id, line]),
    );
    return new Map(
      lineIds.map((lineId) => {
        const line = waiting.get(lineId);
        if (!line) {
          throw new AppError(
            'RECEIPT_LINE_NOT_AWAITED',
            `line ${lineId} of receipt ${id} is not awaited`,
            { lineId },
          );
        }
        return [lineId, line];
      }),
    );
  }

  /**
   * Where each arrived line goes (ADR-0115): its product's fixed shelf in the line's warehouse while
   * it can take goods (not archived, a shelf), else that warehouse's «Тавиургүй» shelf, which is
   * sellable — shelves are not used today, so received goods must be on sale at once. Awaited goods
   * stay where they wait (ADR-0421).
   */
  private async shelvesOf(
    tx: Tx,
    actor: Actor,
    lines: readonly LineRow[],
  ): Promise<Map<number, number>> {
    const result = new Map<number, number>();
    const here = lines.filter((line) => !isAwaited(line));
    for (const warehouseId of new Set(here.map((line) => line.warehouseId))) {
      const own = here.filter((line) => line.warehouseId === warehouseId);
      const fixed = await this.locations.defaultBinOf(
        warehouseId,
        own.map((line) => line.productId),
        tx,
      );
      let noShelf: number | null = null;
      for (const line of own) {
        const fixedId = fixed.get(line.productId);
        const bin = fixedId === undefined ? undefined : await this.bins.get(fixedId, tx);
        if (bin && !bin.archivedAt && SHELF_TYPES.includes(bin.type)) {
          result.set(line.id, bin.id);
          continue;
        }
        noShelf ??= (await this.bins.ensureNoShelfInTx(tx, actor, warehouseId)).id;
        result.set(line.id, noShelf);
      }
    }
    return result;
  }

  /**
   * Cancels a purchase order's draft when the order steps back from «Ирсэн» (procurement, in its
   * transaction): refused once a keeper confirmed a warehouse (RECEIPT_WAREHOUSE_CONFIRMED).
   */
  /**
   * Locks a draft receipt for the caller's transaction (ADR-0118: the purchase order's page locks
   * the receipt before the order, the order the confirmation hook takes) and returns its id.
   */
  async lockDraftInTx(tx: Tx, id: number): Promise<{ id: number; origin: ReceiptOrigin }> {
    const header = await this.lockDraft(tx, id);
    return { id: header.id, origin: header.origin };
  }

  /** When each receipt last changed (ADR-0118: the order page's stale check). */
  async updatedAtOf(
    ids: readonly number[],
    executor: Db | Tx = this.db,
  ): Promise<Map<number, Date>> {
    if (ids.length === 0) return new Map();
    const rows = await executor
      .select({ id: goodsReceipts.id, updatedAt: goodsReceipts.updatedAt })
      .from(goodsReceipts)
      .where(inArray(goodsReceipts.id, [...ids]));
    return new Map(rows.map((row) => [row.id, row.updatedAt]));
  }

  async cancelOrderDraftInTx(tx: Tx, actor: Actor, id: number): Promise<void> {
    const header = await this.lockDraft(tx, id);
    if ((await this.confirmationsOf(tx, id)).length > 0) {
      throw new AppError('RECEIPT_WAREHOUSE_CONFIRMED', `receipt ${id} has confirmations`, {
        receiptId: id,
      });
    }
    await this.cancelLocked(tx, actor, header);
  }

  cancel(ctx: AuthContext, id: number): Promise<ReceiptDetail> {
    return inTransaction(this.db, async (tx) => {
      const header = await this.lockDraft(tx, id);
      if (header.origin === 'ORDER') {
        // The order steps back from «Ирсэн» instead, keeping the two in step.
        throw new AppError('RECEIPT_FROM_ORDER', `receipt ${id} belongs to a purchase order`, {
          originRef: header.originRef,
        });
      }
      await this.cancelLocked(tx, ctx, header);
      return this.get(id, tx);
    });
  }

  /**
   * Deletes a POSTED receipt into «Архив» (ADR-0362, owner 2026-12-15): the receipt, its lines and
   * history, every stock row it wrote and every entry it made in the books leave their tables,
   * nothing is reversed, a whole copy of those rows is kept in `archived_documents`, and one audit
   * line says who deleted what and why. Refused unless the goods it still
   * holds are untouched (RECEIPT_GOODS_USED; with `goodsUsed`, ADR-0434, all it brought is taken out
   * of the stock instead, which may go below zero), nothing of its payable is settled (RECEIPT_PAID), its
   * month is open (RECEIPT_PERIOD_CLOSED), no expiry record names a line (RECEIPT_LINE_EXPIRY) and
   * it was typed by hand (RECEIPT_FROM_ORDER).
   */
  remove(
    ctx: AuthContext,
    id: number,
    reason: string,
    options: { goodsUsed?: boolean } = {},
  ): Promise<{ id: number; number: string; archiveId: number }> {
    return inTransaction(this.db, async (tx) => {
      const header = await this.lockHeader(tx, id);
      if (header.status !== 'POSTED') {
        throw new AppError('DOC_STATE_INVALID', `receipt ${id} is ${header.status}`, {
          status: header.status,
        });
      }
      if (header.number === null) throw new Error(`posted receipt ${id} has no number`);
      const why = optionalText(reason);
      if (!why) throw invalid('reason', 'required', 'say why the receipt is deleted');
      if (header.origin !== 'MANUAL') {
        throw new AppError('RECEIPT_FROM_ORDER', `receipt ${id} came from ${header.origin}`, {
          originRef: header.originRef,
        });
      }
      const { rows: named } = await tx.execute<{ line_id: string }>(sql`
        SELECT l.id::text AS line_id FROM goods_receipt_lines l
         WHERE l.receipt_id = ${id}
           AND (EXISTS (SELECT 1 FROM expiry_item_sources s WHERE s.receipt_line_id = l.id)
             OR EXISTS (SELECT 1 FROM expiry_markdowns m WHERE m.receipt_line_id = l.id))
         LIMIT 1`);
      if (named.length > 0) {
        throw new AppError(
          'RECEIPT_LINE_EXPIRY',
          `receipt line ${named[0]?.line_id} has expiry records`,
          { lineId: int(named[0]?.line_id ?? '0') },
        );
      }
      const used = await this.usedGoods(tx, id);
      if (used.size > 0 && !options.goodsUsed) {
        throw new AppError('RECEIPT_GOODS_USED', `goods of receipt ${id} have moved on`, {
          products: used.size,
        });
      }
      const lines = await this.linesOf(tx, id);
      const [supplier] =
        header.supplierId === null ? [] : await this.suppliers.getMany([header.supplierId], tx);
      const taken = used.size > 0 ? await this.takeOutInTx(tx, ctx, header, lines) : undefined;
      const books = await this.purchases.receiptDeletedInTx(tx, ctx, id, taken);
      const { rows: purged } = await tx.execute<{ copy: { stockValue?: string | number } | null }>(
        sql`SELECT purge_goods_receipt(${id}::bigint) AS copy`,
      );
      const stock = purged[0]?.copy ?? null;
      const archiveId = await this.archive.addInTx(tx, ctx, {
        kind: 'GOODS_RECEIPT',
        docId: id,
        number: header.number,
        docDate: header.effectiveDate,
        party: supplier?.name ?? null,
        amount:
          taken?.out.toDecimalPlaces(2) ??
          (stock?.stockValue == null ? null : new Decimal(stock.stockValue).toDecimalPlaces(2)),
        reason: why,
        payload: { stock, books },
      });
      await this.audit.record(tx, ctx, {
        action: 'DELETE',
        entity: 'goods_receipts',
        entityId: id,
        before: {
          number: header.number,
          supplierId: header.supplierId,
          effectiveDate: header.effectiveDate,
          postedAt: header.postedAt,
          costingVersion: header.costingVersion,
          lines: lines.map((line) => ({
            productId: line.productId,
            enteredQty: line.enteredQty.toString(),
          })),
        },
        after: { archived: true, archiveId, reason: why, ...(taken ? { goodsUsed: true } : {}) },
      });
      await notifyStockResync(tx);
      return { id, number: header.number, archiveId };
    });
  }

  /**
   * What deleting a posted receipt does to the stock (ADR-0434), before it is done: per product and
   * place, what the receipt brought, what is there now and what stays after it, whether some of its
   * goods are gone already, and what a count or an adjustment changed there since (a count that
   * already took the doubled goods out makes the delete take them out twice).
   */
  async deletion(id: number, executor: Db | Tx = this.db): Promise<ReceiptDeletion> {
    const [header] = await executor
      .select({ status: goodsReceipts.status, effectiveDate: goodsReceipts.effectiveDate })
      .from(goodsReceipts)
      .where(eq(goodsReceipts.id, id));
    if (!header) throw notFound('goods receipt', id);
    if (header.status !== 'POSTED') {
      throw new AppError('DOC_STATE_INVALID', `receipt ${id} is ${header.status}`, {
        status: header.status,
      });
    }
    const used = await this.usedGoods(executor, id);
    const { rows } = await executor.execute<{
      warehouse_id: string;
      product_id: string;
      qty: string;
      on_hand: string;
      corrected: string;
    }>(sql`
      SELECT g.warehouse_id::text, g.product_id::text, g.qty::text,
             coalesce((SELECT sum(w.on_hand) FROM warehouse_stock w
                        WHERE w.warehouse_id = g.warehouse_id AND w.product_id = g.product_id), 0)::text AS on_hand,
             coalesce((SELECT sum(c.qty_base) FROM stock_ledger c
                        WHERE c.warehouse_id = g.warehouse_id AND c.product_id = g.product_id
                          AND c.doc_type IN ('ST', 'ADJ') AND c.id > g.first_id
                          AND c.effective_date >= ${header.effectiveDate}::date), 0)::text AS corrected
        FROM (SELECT warehouse_id, product_id, sum(qty_base) AS qty, min(id) AS first_id
                FROM stock_ledger WHERE doc_type = 'GR' AND doc_id = ${id}
               GROUP BY warehouse_id, product_id HAVING sum(qty_base) <> 0) g
       ORDER BY g.first_id`);
    const productIds = [...new Set(rows.map((row) => int(row.product_id)))];
    const products = new Map(
      (await this.catalog.getMany(productIds, executor)).map((product) => [product.id, product]),
    );
    const bases = await this.units.baseUnits(productIds, executor);
    const warehouses = new Map<number, string>();
    for (const warehouseId of new Set(rows.map((row) => int(row.warehouse_id)))) {
      warehouses.set(warehouseId, (await this.org.getWarehouse(warehouseId, executor)).name);
    }
    return {
      goodsUsed: used.size > 0,
      products: rows.map((row) => {
        const productId = int(row.product_id);
        const warehouseId = int(row.warehouse_id);
        const qty = new Decimal(row.qty);
        const onHand = new Decimal(row.on_hand);
        return {
          productId,
          productSku: products.get(productId)?.sku ?? '',
          productName: products.get(productId)?.name ?? '',
          unitName: bases.get(productId)?.uomName ?? '',
          warehouseId,
          warehouseName: warehouses.get(warehouseId) ?? '',
          qty,
          onHand,
          onHandAfter: onHand.minus(qty),
          used: used.has(`${warehouseId}:${productId}`),
          corrected: new Decimal(row.corrected),
        };
      }),
    };
  }

  /**
   * The places and products (`warehouse:product`) of a posted receipt that do not hold all it
   * brought any more: its cost layers were drawn on, or a shelf has fewer pieces than it put there.
   */
  private async usedGoods(executor: Db | Tx, id: number): Promise<Set<string>> {
    const { rows } = await executor.execute<{ warehouse_id: string; product_id: string }>(sql`
      SELECT coalesce(l.warehouse_id, c.warehouse_id)::text AS warehouse_id,
             coalesce(l.product_id, c.product_id)::text AS product_id
        FROM (SELECT warehouse_id, product_id, lot_id, sum(qty_base) AS q FROM stock_ledger
               WHERE doc_type = 'GR' AND doc_id = ${id} GROUP BY 1, 2, 3) l
        FULL JOIN (SELECT warehouse_id, product_id, lot_id, sum(qty_left) AS q FROM stock_cost_layers
                    WHERE source_doc_type = 'GR' AND source_doc_id = ${id} GROUP BY 1, 2, 3) c
          ON c.warehouse_id = l.warehouse_id AND c.product_id = l.product_id
         AND c.lot_id IS NOT DISTINCT FROM l.lot_id
       WHERE coalesce(l.q, 0) <> coalesce(c.q, 0)
      UNION
      SELECT l.warehouse_id::text, l.product_id::text
        FROM (SELECT warehouse_id, bin_id, product_id, lot_id, sum(qty_base) AS q FROM stock_ledger
               WHERE doc_type = 'GR' AND doc_id = ${id} GROUP BY 1, 2, 3, 4) l
        LEFT JOIN bin_stock b ON b.warehouse_id = l.warehouse_id AND b.bin_id = l.bin_id
                             AND b.product_id = l.product_id AND b.lot_id IS NOT DISTINCT FROM l.lot_id
       WHERE l.q > coalesce(b.on_hand, 0)`);
    return new Set(rows.map((row) => `${row.warehouse_id}:${row.product_id}`));
  }

  /**
   * ADR-0434: all a posted receipt still brought goes out of the stock again, on the way to its
   * deletion, each line's own cost layer first and then the oldest; what no layer covers leaves the
   * balance below zero (ADR-0341). Every line leaves its own shelf: the receipt's rows are deleted
   * next, so what the shelves hold is what the other documents put there. Returns what the books need.
   */
  private async takeOutInTx(
    tx: Tx,
    actor: Actor,
    header: ReceiptRow,
    lines: readonly LineRow[],
  ): Promise<ReceiptTakenOutFacts> {
    const outgoing = lines.filter((line) => line.qtyBase.gt(0));
    const costs = header.costingVersion > 0 ? null : await this.posting.receiptCosts(header.id, tx);
    const { unitCosts } = await this.posting.post(tx, actor, {
      docs: [
        {
          docType: 'GR',
          docId: header.id,
          expectedStatus: 'POSTED',
          nextStatus: 'POSTED',
          partial: true,
        },
      ],
      movements: outgoing.map((line) => ({
        docType: 'GR',
        docId: header.id,
        docLineId: line.id,
        movementType: 'RECEIPT_REVERSAL',
        leg: 1,
        warehouseId: line.warehouseId,
        binId: line.binId,
        productId: line.productId,
        lotId: line.lotId,
        qtyBase: line.qtyBase.negated(),
        enteredQty: line.enteredQty,
        productUnitId: line.productUnitId,
        factorSnapshot: line.factorSnapshot,
      })),
    });
    let out = new Decimal(0);
    let unpriced = new Decimal(0);
    for (const line of outgoing) {
      const cost = unitCosts.get(`${line.id}:RECEIPT_REVERSAL:1`);
      if (cost === undefined) throw new Error(`receipt line ${line.id} did not go out`);
      out = out.plus(valueOf(line.qtyBase, cost));
      if (costs) unpriced = unpriced.plus(valueOf(line.qtyBase, costs.get(line.id) ?? 0));
    }
    const bookDate = header.effectiveDate ?? businessDate();
    return {
      number: header.number ?? '',
      supplierId: header.supplierId,
      date: header.supplierDocDate ?? bookDate,
      bookDate,
      unpriced,
      out,
      warehouseIds: [...new Set(outgoing.map(placeOf))],
    };
  }

  /**
   * Cancels drafts an import made, in the import's transaction (ADR-0078 #7): refused unless each is
   * still a draft untouched since the import (IMPORT_REVERT_BLOCKED by the caller's check).
   */
  async cancelDraftsInTx(
    tx: Tx,
    actor: Actor,
    ids: readonly number[],
  ): Promise<{ id: number; touched: boolean; status: ReceiptStatus }[]> {
    const states: { id: number; touched: boolean; status: ReceiptStatus }[] = [];
    for (const id of [...ids].sort((a, b) => a - b)) {
      const header = await this.lockHeader(tx, id);
      states.push({
        id,
        status: header.status,
        touched: header.updatedAt.getTime() !== header.createdAt.getTime(),
      });
    }
    if (states.some((state) => state.status !== 'DRAFT' || state.touched)) return states;
    for (const id of ids) await this.cancelLocked(tx, actor, await this.lockHeader(tx, id));
    return states;
  }

  /**
   * The accountant's costing (ADR-0033, ADR-0078 #4): every line at once, by the delivery note's
   * amount or price per entered unit (VAT included as printed), bonus lines at zero. Each line's cost
   * is its amount less the VAT at the receipt's frozen rate. `costingVersion` is the version the
   * form was opened at. The receipt's discounts (ADR-0103) lower the payable and not the lines'
   * cost (ADR-0236: the books take them as income); discounts given here replace the receipt's. This is the accountant's price check (ADR-0115): only the arrived
   * lines take a price, the payable must match the delivery note's total within 1₮ (the total may
   * be corrected here), and only this makes the supplier's bill.
   */
  cost(
    ctx: AuthContext,
    id: number,
    input: CostDiscountInput &
      CostNoteInput & { costingVersion: number; lines: readonly CostLineInput[] },
  ): Promise<ReceiptCosting> {
    return inTransaction(this.db, async (tx) => {
      const header = await this.lockHeader(tx, id);
      if (header.status !== 'POSTED') {
        throw new AppError('DOC_STATE_INVALID', `receipt ${id} is ${header.status}`, {
          status: header.status,
        });
      }
      if (header.costingVersion !== input.costingVersion) {
        throw new AppError('CONFLICT', `receipt ${id} was costed meanwhile`, {
          costingVersion: header.costingVersion,
        });
      }
      if (header.costingVersion > 0 && header.effectiveDate) {
        const deadline = costingDeadline(header.effectiveDate);
        if (!canRecost(header.effectiveDate, businessDate())) {
          throw new AppError('COSTING_CLOSED', `receipt ${id} could be costed until ${deadline}`, {
            deadline,
          });
        }
      }
      return this.costLocked(tx, ctx, header, input);
    });
  }

  /**
   * One costing of a locked, posted receipt (`cost`), also the one an edit of a costed receipt
   * makes (ADR-0336, `noteFollows`: the delivery note's total becomes the new payable).
   */
  private async costLocked(
    tx: Tx,
    ctx: Actor,
    header: ReceiptRow,
    input: CostDiscountInput & CostNoteInput & { lines: readonly CostLineInput[] },
    options: {
      noteFollows?: boolean;
      previous?: ReceiptBookTotals | null;
      supplierChanged?: boolean;
    } = {},
  ): Promise<ReceiptCosting> {
    const id = header.id;
    await this.supplierPrices?.lockInTx(tx);
    const costedBefore =
      header.costingVersion > 0
        ? await this.posting.costingOf(id, tx)
        : new Map<number, Valuation>();
    // A line that did not arrive has no stock to cost.
    const lines = (await this.linesOf(tx, id)).filter((line) => !line.qtyBase.isZero());
    const given = new Map(input.lines.map((line) => [line.lineId, line]));
    if (
      given.size !== input.lines.length ||
      lines.some((line) => !given.has(line.id)) ||
      given.size !== lines.length
    ) {
      throw invalid('lines', 'complete', 'cost every arrived line of the receipt once');
    }
    const rates = await this.lineVatRates(tx, lines, header.vatRatePct);
    const version = header.costingVersion + 1;
    // The books take the difference from the version this costing replaces (F3, ADR-0091).
    const previous =
      options.previous !== undefined
        ? options.previous
        : version > 1
          ? (await this.bookFacts(id, tx, null)).totals
          : null;
    const typed = new Map(
      lines.map((line) => {
        const cost = given.get(line.id);
        if (!cost) throw new Error(`line ${line.id} not costed`);
        return [line.id, lineAmount(cost, line.enteredQty)];
      }),
    );
    const free = (line: LineRow) => given.get(line.id)?.freeGoods ?? false;
    if (input.discounts !== undefined) {
      // Free goods as this costing has them, not as the draft typed them.
      await this.writeDiscounts(
        tx,
        id,
        lines.map((line) => ({ ...line, freeGoods: free(line) })),
        input.discounts,
      );
    }
    const discounts = await this.discountsOf(tx, id);
    const { shares } = sharesOf(
      lines.map((line) => ({
        id: line.id,
        amount: free(line) ? null : (typed.get(line.id) ?? new Decimal(0)),
      })),
      discounts,
    );
    const payable = lines.reduce(
      (sum, line) =>
        free(line)
          ? sum
          : sum.plus((typed.get(line.id) ?? new Decimal(0)).minus(shares.get(line.id) ?? 0)),
      new Decimal(0),
    );
    // The receipt's total is its lines' (ADR-0347, owner 2026-12-12 «Бүр авч хаях»): the note's
    // amount is no longer typed nor checked; the column keeps the payable for the lists.
    const noteTotalAmount = payable.toDecimalPlaces(2);
    if (version === 1) {
      for (const line of lines) {
        const cost = given.get(line.id);
        if (!cost) throw new Error('missing costing line');
        if (cost.printedUnitPrice !== undefined && cost.printedUnitPrice !== null)
          assertPrintedPrice(cost.printedUnitPrice);
        if (
          line.printedUnitPrice !== null &&
          cost.printedUnitPrice !== undefined &&
          cost.printedUnitPrice !== null &&
          !line.printedUnitPrice.eq(cost.printedUnitPrice)
        ) {
          throw invalid(
            'printedUnitPrice',
            'frozen',
            'an existing posted printed reference is immutable',
          );
        }
        const reference = firstPrintedBasis(line, cost);
        if (
          !sameMoney(line.printedUnitPrice, reference.amount) ||
          !sameMoney(line.printedPriceFactor, reference.qtyBase)
        ) {
          await tx
            .update(goodsReceiptLines)
            .set({ printedUnitPrice: reference.amount, printedPriceFactor: reference.qtyBase })
            .where(eq(goodsReceiptLines.id, line.id));
        }
      }
    } else if (input.lines.some((line) => line.printedUnitPrice !== undefined)) {
      throw invalid(
        'printedUnitPrice',
        'frozen',
        'printed supplier references freeze on the first costing',
      );
    }
    await this.posting.revalue(tx, ctx, {
      docId: id,
      version,
      lines: lines.map((line) => {
        const docAmount = typed.get(line.id) ?? new Decimal(0);
        const share = free(line) ? null : (shares.get(line.id) ?? new Decimal(0));
        return {
          docLineId: line.id,
          warehouseId: line.warehouseId,
          productId: line.productId,
          lotId: line.lotId,
          qtyBase: line.qtyBase,
          // The cost before the discount (ADR-0236): the discount is income in the books.
          amount: receiptLineCost(docAmount, rates.get(line.id) ?? 0),
          docAmount,
          discountAmount: share,
          freeGoods: free(line),
        };
      }),
    });
    await tx
      .update(goodsReceipts)
      .set({
        costingStatus: 'COSTED',
        costingVersion: version,
        costedAt: sql`now()`,
        costedBy: actorUserId(ctx),
        noteTotalAmount,
        updatedAt: sql`now()`,
      })
      .where(eq(goodsReceipts.id, id));
    await this.audit.record(tx, ctx, {
      action: 'COST',
      entity: 'goods_receipts',
      entityId: id,
      after: {
        version,
        vatRatePct: header.vatRatePct,
        noteTotalAmount,
        discounts,
        lines: lines.map((line) => ({
          lineId: line.id,
          productId: line.productId,
          docAmount: typed.get(line.id) ?? null,
        })),
      },
    });
    await this.purchases.receiptCostedInTx(tx, ctx, {
      ...(await this.bookFacts(id, tx, previous)),
      firstCosting: version === 1,
      ...(options.supplierChanged ? { supplierChanged: true } : {}),
    });
    // The first price check puts the receipt's prices to work (ADR-0384): the sale prices typed on
    // it, then the supplier's prices. A receipt posted before ADR-0384 did the first at its posting.
    if (
      version === 1 &&
      this.salePrices &&
      !(await this.supplierPrices?.isEnabledInTx(tx, header.supplierId)) &&
      !(await this.supplierPrices?.pricedInTx(tx, id))
    ) {
      const salePrices = salePricesOf(lines.filter((line) => !isAwaited(line)));
      if (salePrices.length > 0) {
        await this.salePrices.applyInTx(tx, ctx, businessDate(), salePrices);
      }
    }
    // Goods still awaited reach the sale prices when they arrive (ADR-0421); those that arrived
    // before this check count from their arrival among the product's receipts.
    if (version === 1 && this.supplierPrices && header.postedAt) {
      const moments = new Map<number, LineRow[]>();
      for (const line of lines) {
        if (isAwaited(line)) continue;
        const at = (line.arrivedAt ?? header.postedAt).getTime();
        moments.set(at, [...(moments.get(at) ?? []), line]);
      }
      for (const [at, came] of [...moments].sort(([a], [b]) => a - b)) {
        await this.supplierPrices.applyInTx(tx, ctx, {
          receiptId: id,
          receiptNumber: header.number ?? '',
          supplierId: header.supplierId,
          postedAt: new Date(at),
          phase: 'FIRST_PRICED',
          lines: came.map((line) => {
            const cost = given.get(line.id);
            if (!cost) throw new Error('missing costing line');
            return {
              receiptLineId: line.id,
              productId: line.productId,
              qtyBase: line.qtyBase,
              ...ratioFacts(firstPrintedBasis(line, cost)),
            };
          }),
        });
      }
    }
    // A price changed at a later price check reaches the review as an edit's does (ADR-0368). An
    // edit that costs its receipt again prices its products itself, once, after this.
    if (version > 1 && !options.noteFollows && this.supplierPrices && header.postedAt) {
      const changed = new Set(
        lines
          .filter((line) => {
            if (isAwaited(line)) return false;
            const was = costedBefore.get(line.id);
            return (
              was === undefined ||
              was.freeGoods !== free(line) ||
              !sameMoney(was.docAmount ?? was.amount, typed.get(line.id) ?? null)
            );
          })
          .map((line) => line.productId),
      );
      if (changed.size > 0) {
        const recosted = await this.recostedBases(tx, id, lines);
        const priced = lines.filter((line) => changed.has(line.productId) && !isAwaited(line));
        await this.supplierPrices.applyInTx(tx, ctx, {
          receiptId: id,
          receiptNumber: header.number ?? '',
          supplierId: header.supplierId,
          postedAt: cameAt(header.postedAt, priced),
          phase: 'REVISED',
          recheck: true,
          lines: priced.map((line) => ({
            receiptLineId: line.id,
            productId: line.productId,
            qtyBase: line.qtyBase,
            ...ratioFacts(recosted.get(line.id) ?? printedBasisOf(line)),
          })),
        });
      }
    }
    if (version === 1) await this.progress?.receiptCostedInTx(tx, ctx, id);
    return this.costing(id, tx);
  }

  /**
   * The supplier's price of each line whose price a later costing changed (ADR-0368): its printed
   * reference froze at the first costing, so the price it stands at now is the reference instead.
   * A line still at the price it was first costed at is absent.
   */
  private async recostedBases(
    tx: Tx,
    receiptId: number,
    lines: readonly LineRow[],
  ): Promise<Map<number, PrintedBasis>> {
    const first = await this.posting.costingOf(receiptId, tx, undefined, 'first');
    const latest = await this.posting.costingOf(receiptId, tx);
    const bases = new Map<number, PrintedBasis>();
    for (const line of lines) {
      const was = first.get(line.id);
      const now = latest.get(line.id);
      if (!was || !now || now.freeGoods || now.docAmount === null || !line.enteredQty.gt(0))
        continue;
      if (!was.freeGoods && sameMoney(was.docAmount, now.docAmount)) continue;
      const unit = now.docAmount.div(line.enteredQty).toDecimalPlaces(2);
      bases.set(
        line.id,
        referenceOf(
          lineAmountOf(unit, line.enteredQty).eq(now.docAmount)
            ? { docUnitPrice: unit }
            : { docAmount: now.docAmount },
          line.factorSnapshot,
          line.qtyBase,
        ),
      );
    }
    return bases;
  }

  /**
   * ADR-0336 (owner 2026-12-11, «Шууд засдаг байна. Нэмэлт засварын гүйлгээ бусад зүйлс хийхгүй,
   * харин тухайн баримт доторхи түүх дотроо хэн яаж зассан нь харагддаг байна»): a POSTED receipt is
   * edited in place under its own number. `lines` is the whole new content. Each line removed or
   * changed is kept as history (`superseded_at`) and its goods go out again, its own cost layer
   * first; each changed or new line comes in, in one posting. The books move what the replaced
   * lines were worth less what their goods took out between the stock and the cost of goods, and a
   * costed receipt is costed again at once (the delivery note's total follows its new payable), on
   * the receipt's own date. One `goods_receipt_revisions` row says who changed what.
   *
   * ADR-0419 (owner 2026-12-28 «хайрцаг нэгжээр авсан орлогыг нэгжийг ширхэг болгож засах», «ямар ч
   * өртөг баталсан орлогоны огноо засах»): a line written in another unit for the same goods and
   * amount changes on its own row, so no stock and no books move; and a priced receipt's date
   * changes too, its documents in the books moving to the new day.
   *
   * ADR-0430 (owner 2026-12-31 «баталсан орлого нийлүүлэгч солих боломжтой болго»): the supplier
   * changes too, priced or not. The goods stay; a priced receipt's documents in the books move to the
   * other supplier and it is costed again with that supplier's VAT and contract.
   */
  revise(
    ctx: AuthContext,
    id: number,
    input: {
      lines: readonly ReceiptRevisionLineInput[];
      reason?: string | null;
      /** The new «Гүйлгээний утга»; undefined keeps it (owner 2026-12-14). */
      note?: string | null;
      /** The delivery note's date; undefined keeps it (owner 2026-12-18, priced too 2026-12-28). */
      supplierDocDate?: string | null;
      /** The supplier the goods came from; undefined keeps it (ADR-0430). */
      supplierId?: number;
    },
  ): Promise<ReceiptDetail> {
    return inTransaction(this.db, async (tx) => {
      await this.reviseInTx(tx, ctx, id, input);
      return this.get(id, tx);
    });
  }

  /**
   * The edit itself (`revise`). Awaited goods (ADR-0421) are edited where they wait: another
   * warehouse changes only where they will go, and nothing of them reaches the sale prices. With
   * `split` the edit is an arrival's: awaited lines of which a part came become two, the amount and
   * the discounts shared between them, and the history says `changes` instead.
   */
  private async reviseInTx(
    tx: Tx,
    ctx: AuthContext,
    id: number,
    input: Parameters<ReceiptsService['revise']>[2],
    split?: { parts: readonly LineSplit[]; changes: IssueRevisionChange[] },
  ): Promise<Map<number, number>> {
    let header = await this.lockHeader(tx, id);
    if (header.status !== 'POSTED') {
      throw new AppError('DOC_STATE_INVALID', `receipt ${id} is ${header.status}`, {
        status: header.status,
      });
    }
    if (header.number === null) throw new Error(`posted receipt ${id} has no number`);
    if (input.lines.length === 0) {
      throw invalid('lines', 'empty', 'a receipt needs at least one line');
    }
    const costed = header.costingVersion > 0;
    const live = await this.linesOf(tx, id);
    const liveById = new Map(live.map((line) => [line.id, line]));
    const latest = costed ? await this.posting.costingOf(id, tx) : new Map<number, Valuation>();
    /** A line's price per entered unit as it stands: its costing's, else the typed one. */
    const unitPriceOf = (line: LineRow): Decimal | null => {
      const valuation = latest.get(line.id);
      if (valuation) {
        if (valuation.freeGoods || line.enteredQty.isZero()) return null;
        return (valuation.docAmount ?? valuation.amount)
          .dividedBy(line.enteredQty)
          .toDecimalPlaces(2);
      }
      if (line.docUnitPrice !== null) return line.docUnitPrice;
      if (line.docAmount === null || line.enteredQty.isZero()) return null;
      return line.docAmount.dividedBy(line.enteredQty).toDecimalPlaces(2);
    };
    const freeOf = (line: LineRow) => latest.get(line.id)?.freeGoods ?? line.freeGoods;
    const kept = new Set<number>();
    const wanted: { source: LineRow | null; input: ReceiptRevisionLineInput }[] = [];
    for (const line of input.lines) {
      const source = line.lineId == null ? null : (liveById.get(line.lineId) ?? null);
      if (line.lineId != null && (source === null || kept.has(line.lineId))) {
        throw invalid('lineId', 'exists', `line ${line.lineId} is not a line of this receipt`);
      }
      // A line that did not arrive («Ирээгүй») may stay as it is; any other line brings goods.
      const untouchedEmpty =
        source !== null && source.enteredQty.isZero() && line.enteredQty.isZero();
      if (!line.enteredQty.gt(0) && !untouchedEmpty) {
        throw invalid('enteredQty', 'min', 'more than zero');
      }
      if (line.unitPrice != null) assertMoney('unitPrice', line.unitPrice);
      if (line.amount !== undefined) {
        assertMoney('amount', line.amount);
        if (line.unitPrice != null) throw invalid('amount', 'oneOf', 'a price or an amount');
        if (line.enteredQty.isZero()) throw invalid('amount', 'qty', 'no goods, no amount');
      }
      if (source) kept.add(source.id);
      wanted.push({ source, input: line });
    }
    const freeGoodsOf = (entry: (typeof wanted)[number]) =>
      entry.input.freeGoods ?? (entry.source ? freeOf(entry.source) : false);
    /** The lines asked for in another unit, with what the count comes to in it (ADR-0419). */
    const inOtherUnit = new Map<
      (typeof wanted)[number],
      Awaited<ReturnType<ReceiptsService['convert']>>
    >();
    for (const entry of wanted) {
      if (!entry.source || entry.source.productUnitId === entry.input.productUnitId) continue;
      const converted = await this.convert(entry.input.productUnitId, entry.input.enteredQty, tx);
      if (converted.productId !== entry.source.productId) {
        throw invalid('productUnitId', 'product', 'a line keeps its product');
      }
      inOtherUnit.set(entry, converted);
    }
    /** A line's whole amount as it stands: its costing's, else the typed one; null for a bonus. */
    const amountOf = (line: LineRow): Decimal | null => {
      if (freeOf(line)) return null;
      const valuation = latest.get(line.id);
      return valuation ? (valuation.docAmount ?? valuation.amount) : line.docAmount;
    };
    /**
     * A line's whole amount when the price per unit only follows it: the one typed, or, in
     * another unit with no price typed, the line's own for the same goods (20 boxes are 600
     * pieces) and for the same number whose unit alone was wrong (3,960 pieces typed as 3,960
     * boxes). Null: the price decides.
     */
    const wholeAmountOf = (entry: (typeof wanted)[number]): Decimal | null => {
      if (freeGoodsOf(entry)) return null;
      if (entry.input.amount !== undefined) return entry.input.amount;
      const converted = inOtherUnit.get(entry);
      if (!converted || !entry.source) return null;
      if (entry.input.unitPrice !== undefined || converted.qtyBase.isZero()) return null;
      return converted.qtyBase.eq(entry.source.qtyBase) ||
        entry.input.enteredQty.eq(entry.source.enteredQty)
        ? amountOf(entry.source)
        : null;
    };
    const priceOf = (entry: (typeof wanted)[number]): Decimal | null => {
      if (entry.input.unitPrice !== undefined) {
        return entry.input.unitPrice?.toDecimalPlaces(2) ?? null;
      }
      const whole = wholeAmountOf(entry);
      if (whole) return whole.dividedBy(entry.input.enteredQty).toDecimalPlaces(2);
      if (!entry.source) return null;
      const price = unitPriceOf(entry.source);
      const converted = inOtherUnit.get(entry);
      // Another count in another unit: the price per base unit stays.
      return converted && price
        ? price
            .times(converted.factorSnapshot)
            .dividedBy(entry.source.factorSnapshot)
            .toDecimalPlaces(2)
        : price;
    };
    /** Where a kept line's goods are to lie: the warehouse asked for, else its own. */
    const warehouseOf = (entry: (typeof wanted)[number]) =>
      entry.input.warehouseId ?? (entry.source ? placeOf(entry.source) : undefined);
    const moved = (entry: (typeof wanted)[number]) =>
      entry.source !== null && warehouseOf(entry) !== placeOf(entry.source);
    /** Unit, count, bonus and price as they stand, wherever the goods lie. */
    const sameContent = (entry: (typeof wanted)[number]) =>
      entry.source !== null &&
      entry.source.productUnitId === entry.input.productUnitId &&
      entry.source.enteredQty.equals(entry.input.enteredQty) &&
      freeGoodsOf(entry) === freeOf(entry.source) &&
      (entry.input.amount === undefined || sameMoney(entry.input.amount, amountOf(entry.source))) &&
      (priceOf(entry)?.toFixed(2) ?? null) === (unitPriceOf(entry.source)?.toFixed(2) ?? null);
    /**
     * The same goods at the same amount, written in another unit in the same place (ADR-0419):
     * the line's own row takes the unit; no stock, cost or debt moves.
     */
    const rewritten = (entry: (typeof wanted)[number]) => {
      const converted = inOtherUnit.get(entry);
      if (!converted || !entry.source || moved(entry)) return false;
      if (converted.qtyBase.isZero() || !converted.qtyBase.eq(entry.source.qtyBase)) return false;
      const free = freeGoodsOf(entry);
      if (free !== freeOf(entry.source)) return false;
      const { unitPrice, amount, enteredQty } = entry.input;
      if (free || (unitPrice === undefined && amount === undefined)) return true;
      const typed = amount ?? (unitPrice == null ? null : lineAmountOf(unitPrice, enteredQty));
      return sameMoney(typed, amountOf(entry.source));
    };
    const same = (entry: (typeof wanted)[number]) =>
      (sameContent(entry) && !moved(entry)) || rewritten(entry);
    /** Only the place changes (owner 2026-12-25): every amount and mark stays to the mongo. */
    const moveOnly = (entry: (typeof wanted)[number]) => sameContent(entry) && moved(entry);
    const removed = live.filter((line) => !kept.has(line.id));
    const changed = wanted.filter((entry) => !same(entry));
    // «Гүйлгээний утга» (owner 2026-12-14 «Батлагдсан барааны орлогоны гүйлгээний утгыг засдаг
    // болго»): only text, so it moves no stock and no books; it goes into the same history.
    const noteAfter = input.note === undefined ? header.note : (optionalText(input.note) ?? null);
    const noteChange: IssueRevisionChange | null =
      noteAfter === header.note
        ? null
        : {
            kind: 'NOTE',
            productSku: '',
            productName: '',
            unitName: '',
            warehouseName: '',
            warehouseNameBefore: null,
            qtyBefore: null,
            qtyAfter: null,
            priceBefore: null,
            priceAfter: null,
            noteBefore: header.note,
            noteAfter,
          };
    // The delivery note's date (owner 2026-12-18): a mistyped date kept «Үнэ батлах» from
    // booking. Once the prices are confirmed the bill moves with it (ADR-0419).
    const docDateAfter =
      input.supplierDocDate === undefined ? header.supplierDocDate : input.supplierDocDate;
    const docDateChange: IssueRevisionChange | null =
      docDateAfter === header.supplierDocDate
        ? null
        : {
            kind: 'DOC_DATE',
            productSku: '',
            productName: '',
            unitName: '',
            warehouseName: '',
            warehouseNameBefore: null,
            qtyBefore: null,
            qtyAfter: null,
            priceBefore: null,
            priceAfter: null,
            noteBefore: header.supplierDocDate,
            noteAfter: docDateAfter,
          };
    if (docDateChange !== null && costed && docDateAfter !== null) {
      if (docDateAfter > businessDate()) {
        throw invalid('supplierDocDate', 'future', 'the books take no date after today');
      }
    }
    // The supplier (ADR-0430): the receipt was entered under a wrong one.
    const supplierId = input.supplierId ?? header.supplierId;
    let supplierChange: IssueRevisionChange | null = null;
    if (supplierId !== header.supplierId) {
      await this.suppliers.assertActive(tx, supplierId);
      const names = new Map(
        (await this.suppliers.getMany([header.supplierId, supplierId], tx)).map((supplier) => [
          supplier.id,
          `${supplier.name} (${supplier.code})`,
        ]),
      );
      supplierChange = {
        kind: 'SUPPLIER',
        productSku: '',
        productName: '',
        unitName: '',
        warehouseName: '',
        warehouseNameBefore: null,
        qtyBefore: null,
        qtyAfter: null,
        priceBefore: null,
        priceAfter: null,
        noteBefore: names.get(header.supplierId) ?? null,
        noteAfter: names.get(supplierId) ?? null,
      };
    }
    // The supplier's VAT status is read on the note's date: a new date reads it again. A priced
    // receipt keeps the rate it was priced at unless the company's own differs between the dates;
    // another supplier brings its own.
    let vatRatePct = header.vatRatePct;
    if (docDateChange !== null || supplierChange !== null) {
      const rate = await this.vatRateOf(tx, supplierId, docDateAfter);
      if (
        !costed ||
        supplierChange !== null ||
        !rate.eq(await this.vatRateOf(tx, header.supplierId, header.supplierDocDate))
      ) {
        vatRatePct = rate;
      }
    }
    // Another supplier's VAT and contract come in with a costing at the same prices.
    const recosts = costed && (supplierChange !== null || !vatRatePct.eq(header.vatRatePct));
    const receivedOn = header.effectiveDate ?? businessDate();
    /** What stands under the receipt's supplier elsewhere follows the new one (ADR-0430). */
    const moveSupplier = async (lines: readonly LineRow[]) => {
      if (supplierChange === null) return;
      await tx
        .update(storeReceivings)
        .set({ supplierId, updatedAt: new Date() })
        .where(eq(storeReceivings.receiptId, id));
      await this.linkSupplierInTx(
        tx,
        ctx,
        supplierId,
        lines.filter((line) => line.qtyBase.gt(0)),
      );
      if (!costed) return;
      await this.purchases.receiptSupplierChangedInTx(tx, ctx, {
        receiptId: id,
        fromSupplierId: header.supplierId,
        toSupplierId: supplierId,
      });
    };
    /** The books of a priced receipt follow its new date. */
    const redateBooks = async () => {
      if (docDateChange === null || !costed) return;
      await this.purchases.receiptRedatedInTx(tx, ctx, {
        receiptId: id,
        date: docDateAfter ?? receivedOn,
        bookDate: receivedOn,
      });
    };
    const headerChanges = [supplierChange, noteChange, docDateChange].filter(
      (change): change is IssueRevisionChange => change !== null,
    );
    const rewrites = wanted.filter(rewritten);
    const unitChanges: IssueRevisionChange[] = [];
    if (removed.length === 0 && changed.length === 0 && !recosts) {
      if (headerChanges.length === 0 && rewrites.length === 0) return new Map();
      unitChanges.push(...(await this.rewriteUnitsInTx(tx, rewrites, inOtherUnit, amountOf)));
      await tx
        .update(goodsReceipts)
        .set({
          supplierId,
          note: noteAfter,
          supplierDocDate: docDateAfter,
          vatRatePct,
          updatedAt: new Date(),
        })
        .where(eq(goodsReceipts.id, id));
      await moveSupplier(live);
      await redateBooks();
      const revision = await this.saveRevision(
        tx,
        ctx,
        id,
        [...unitChanges, ...headerChanges],
        input.reason,
      );
      await this.audit.record(tx, ctx, {
        action: 'REVISE',
        entity: 'goods_receipts',
        entityId: id,
        before: {
          note: header.note,
          supplierDocDate: header.supplierDocDate,
          ...(supplierChange ? { supplierId: header.supplierId } : {}),
        },
        after: {
          revision,
          note: noteAfter,
          ...(supplierChange ? { supplierId } : {}),
          supplierDocDate: docDateAfter,
          ...(unitChanges.length > 0
            ? { units: unitChanges.map((change) => `${change.qtyBefore} = ${change.qtyAfter}`) }
            : {}),
        },
      });
      return new Map();
    }
    const replaced = [
      ...removed,
      ...changed.flatMap((entry) => (entry.source ? [entry.source] : [])),
    ];
    // A line an expiry record names (ADR-0127) stays as it is.
    if (replaced.length > 0) {
      const { rows: named } = await tx.execute<{ line_id: string }>(sql`
          SELECT receipt_line_id::text AS line_id FROM expiry_item_sources
           WHERE receipt_line_id IN (${sql.join(
             replaced.map((line) => sql`${line.id}`),
             sql`, `,
           )})
          UNION
          SELECT receipt_line_id::text FROM expiry_markdowns
           WHERE receipt_line_id IN (${sql.join(
             replaced.map((line) => sql`${line.id}`),
             sql`, `,
           )})`);
      if (named.length > 0) {
        throw new AppError(
          'RECEIPT_LINE_EXPIRY',
          `receipt line ${named[0]?.line_id} has expiry records`,
          {
            lineId: int(named[0]?.line_id ?? '0'),
          },
        );
      }
    }
    for (const entry of changed) {
      if (entry.source === null) continue;
      const converted = await this.convert(entry.input.productUnitId, entry.input.enteredQty, tx);
      if (converted.productId !== entry.source.productId) {
        throw invalid('productUnitId', 'product', 'a line keeps its product');
      }
      if (moved(entry)) {
        // A store receiving's lines stay in its store (ADR-0272); an office receipt's line moves
        // to another active warehouse or to a store's hall (owner 2026-12-25).
        if (header.origin === 'STORE') {
          throw invalid('warehouseId', 'store', "a store receiving's lines stay in its store");
        }
        await this.assertReceivesGoods(tx, warehouseOf(entry) ?? 0);
      }
    }
    // A costed receipt is costed again with the edit: a new line needs its price.
    if (costed) {
      for (const entry of changed) {
        if (!freeGoodsOf(entry) && priceOf(entry) === null) {
          throw invalid('unitPrice', 'required', "a priced receipt needs every line's price");
        }
      }
    }
    const previous = costed ? (await this.bookFacts(id, tx, null)).totals : null;
    const provisional = costed ? null : await this.posting.receiptCosts(id, tx);
    const before = await this.describeLines(tx, live);
    const beforeById = new Map(before.map((line) => [line.id, line]));
    const at = (line: { enteredQty: Decimal; unitName: string }) =>
      `${line.enteredQty.toFixed()} ${line.unitName}`;
    const changes: IssueRevisionChange[] = removed.map((line) => {
      const view = beforeById.get(line.id);
      return {
        kind: 'REMOVED',
        productSku: view?.productSku ?? '',
        productName: view?.productName ?? '',
        unitName: view?.unitName ?? '',
        warehouseName: view?.warehouseName ?? '',
        warehouseNameBefore: null,
        qtyBefore: view ? at(view) : null,
        qtyAfter: null,
        priceBefore: unitPriceOf(line)?.toFixed(2) ?? null,
        priceAfter: null,
      };
    });

    const now = new Date();
    const by = actorUserId(ctx);
    changes.push(...(await this.rewriteUnitsInTx(tx, rewrites, inOtherUnit, amountOf)));
    if (replaced.length > 0) {
      await tx
        .update(goodsReceiptLines)
        .set({ supersededAt: now, supersededBy: by, updatedAt: now })
        .where(
          inArray(
            goodsReceiptLines.id,
            replaced.map((line) => line.id),
          ),
        );
    }
    // The receipt's new lines: a changed line keeps its warehouse (unless moved), shelf and
    // references; a new one goes where a line typed on the draft would.
    const recosted = costed ? await this.recostedBases(tx, id, live) : null;
    const fresh = new Map<number, LineRow>();
    /** Each replaced line's successor, for the discounts that named it. */
    const successor = new Map<number, number>();
    const partOf = new Map((split?.parts ?? []).map((part) => [part.sourceId, part]));
    /** What did not come yet of a line of which a part arrived (ADR-0421). */
    const rests = new Map<number, number>();
    // While all of the receipt is awaited, a line added to it is awaited with it.
    const held = live.filter((line) => line.qtyBase.gt(0));
    const awaitedOn = held.every(isAwaited)
      ? held.reduce<string | null>(
          (day, line) => (day === null || (line.expectedOn ?? '') > day ? line.expectedOn : day),
          null,
        )
      : null;
    const amounts = new Map<number, Decimal | null>();
    const storeWarehouseId = header.origin === 'STORE' ? live[0]?.warehouseId : undefined;
    for (const entry of wanted) {
      if (same(entry)) continue;
      const price = priceOf(entry);
      const free = freeGoodsOf(entry);
      const qty = entry.input.enteredQty;
      const whole = wholeAmountOf(entry);
      /** The price per unit, unless it is only the rounded share of a whole amount. */
      const exactPrice =
        price !== null && (whole === null || lineAmountOf(price, qty).eq(whole)) ? price : null;
      let lineId: number;
      if (entry.source) {
        const source = entry.source;
        const converted = await this.convert(entry.input.productUnitId, qty, tx);
        const sameAmount = sameMoney(whole, amountOf(source));
        // The supplier's price follows a corrected price or unit (ADR-0363); an edit of the
        // count alone, the same goods in another unit, and a bonus line keep the line's own.
        const repriced =
          !free &&
          !partOf.has(source.id) &&
          !(whole !== null && sameAmount && converted.qtyBase.eq(source.qtyBase)) &&
          ((whole !== null && !sameAmount && qty.eq(source.enteredQty)) ||
            source.productUnitId !== converted.unitId ||
            (price?.toFixed(2) ?? null) !== (unitPriceOf(source)?.toFixed(2) ?? null));
        const printed = repriced
          ? referenceOf(
              exactPrice === null && whole !== null
                ? { docAmount: whole }
                : { docUnitPrice: price },
              converted.factorSnapshot,
              converted.qtyBase,
            )
          : ((free ? undefined : recosted?.get(source.id)) ?? {
              amount: source.printedUnitPrice,
              qtyBase: source.printedPriceFactor,
            });
        const awaited = isAwaited(source);
        const place = warehouseOf(entry) ?? placeOf(source);
        const warehouseId = awaited ? source.warehouseId : place;
        // A moved line waits on the new warehouse's receiving shelf; its own shelf is found below.
        const binId =
          warehouseId === source.warehouseId
            ? source.binId
            : (await this.bins.systemBin(warehouseId, 'RECEIVING', tx)).id;
        const [row] = await tx
          .insert(goodsReceiptLines)
          .values({
            receiptId: id,
            productId: source.productId,
            productUnitId: converted.unitId,
            enteredQty: qty,
            factorSnapshot: converted.factorSnapshot,
            qtyBase: converted.qtyBase,
            lotId: source.lotId,
            warehouseId,
            binId,
            docUnitPrice: moveOnly(entry)
              ? source.docUnitPrice
              : free || price === null
                ? null
                : exactPrice,
            docAmount: moveOnly(entry)
              ? source.docAmount
              : free || price === null
                ? null
                : (whole ?? lineAmountOf(price, qty)),
            freeGoods: free,
            printedUnitPrice: printed.amount,
            printedPriceFactor: printed.qtyBase,
            salePrice: source.salePrice,
            expectedQty: expectedIn(source, converted.factorSnapshot),
            checkedAt: moveOnly(entry) ? source.checkedAt : now,
            note: source.note,
            expectedOn: source.expectedOn,
            arrivalWarehouseId: awaited ? place : null,
            arrivedAt: source.arrivedAt,
            arrivedBy: source.arrivedBy,
          })
          .returning();
        if (!row) throw new Error('receipt line insert returned no row');
        lineId = row.id;
        successor.set(source.id, lineId);
        const part = partOf.get(source.id);
        if (part) {
          const rest = await this.insertRestInTx(
            tx,
            row,
            part,
            amountOf(source),
            unitPriceOf(source),
          );
          rests.set(source.id, rest.id);
          fresh.set(rest.id, rest);
          amounts.set(
            rest.id,
            free ? new Decimal(0) : price === null ? null : (rest.docAmount ?? new Decimal(0)),
          );
        }
      } else {
        lineId = await this.insertLine(
          tx,
          ctx,
          header,
          {
            productUnitId: entry.input.productUnitId,
            enteredQty: qty,
            ...(free
              ? {}
              : exactPrice === null && whole !== null
                ? { docAmount: whole }
                : { docUnitPrice: price }),
            freeGoods: free,
          },
          storeWarehouseId,
          { posted: true },
        );
        if (awaitedOn !== null) {
          const [added] = await tx
            .select()
            .from(goodsReceiptLines)
            .where(eq(goodsReceiptLines.id, lineId));
          if (added) await this.awaitLinesInTx(tx, [added], awaitedOn);
        }
      }
      const [row] = await tx
        .select()
        .from(goodsReceiptLines)
        .where(eq(goodsReceiptLines.id, lineId));
      if (!row) throw new Error(`receipt line ${lineId} vanished`);
      fresh.set(row.id, row);
      const valuation = entry.source ? latest.get(entry.source.id) : undefined;
      amounts.set(
        row.id,
        moveOnly(entry) && valuation && !free
          ? (valuation.docAmount ?? valuation.amount)
          : free
            ? new Decimal(0)
            : price === null
              ? null
              : (whole ?? lineAmountOf(price, qty)),
      );
      const was = entry.source ? beforeById.get(entry.source.id) : undefined;
      const [view] = await this.describeLines(tx, [row]);
      if (!view) continue;
      changes.push({
        kind: was ? 'CHANGED' : 'ADDED',
        productSku: view.productSku,
        productName: view.productName,
        unitName: view.unitName,
        warehouseName: view.warehouseName,
        warehouseNameBefore:
          was && was.warehouseName !== view.warehouseName ? was.warehouseName : null,
        qtyBefore: was ? at(was) : null,
        qtyAfter: at(view),
        priceBefore: entry.source ? (unitPriceOf(entry.source)?.toFixed(2) ?? null) : null,
        priceAfter: free ? null : (price?.toFixed(2) ?? null),
        ...(entry.input.amount !== undefined && !free
          ? {
              amountBefore: entry.source ? (amountOf(entry.source)?.toFixed(2) ?? null) : null,
              amountAfter: entry.input.amount.toFixed(2),
            }
          : {}),
      });
    }
    const added = [...fresh.values()];
    const movedOnly = new Set(
      changed.flatMap((entry) =>
        entry.source && moveOnly(entry) ? [successor.get(entry.source.id)] : [],
      ),
    );
    const onlyMoves = removed.length === 0 && changed.every(moveOnly);
    const arrived = added.filter((line) => line.qtyBase.gt(0));
    if (arrived.length > 0) {
      for (const product of new Set(arrived.map((line) => line.productId))) {
        // The goods of an arrival are the company's already, whatever the product is by now.
        if (!split) await this.assertActiveProducts(tx, [product], true);
      }
      const binIds = await this.shelvesOf(tx, ctx, arrived);
      for (const line of arrived) {
        const binId = binIds.get(line.id);
        if (binId !== undefined && binId !== line.binId) {
          await tx
            .update(goodsReceiptLines)
            .set({ binId })
            .where(eq(goodsReceiptLines.id, line.id));
          line.binId = binId;
        }
      }
    }

    // Under the receipt's number: the new lines come in first, so goods partly sold since can
    // still be counted again; then the replaced lines go out, their own cost layer first.
    const outgoing = replaced.filter((line) => line.qtyBase.gt(0));
    const part = [
      {
        docType: 'GR' as const,
        docId: id,
        expectedStatus: 'POSTED',
        nextStatus: 'POSTED',
        partial: true,
      },
    ];
    const awaitedCosts = await this.awaitedCosts(tx, arrived);
    const movementOf = (line: LineRow, movementType: 'RECEIPT' | 'RECEIPT_REVERSAL'): Movement => ({
      docType: 'GR',
      docId: id,
      docLineId: line.id,
      movementType,
      leg: 1,
      warehouseId: line.warehouseId,
      binId: line.binId,
      productId: line.productId,
      lotId: line.lotId,
      qtyBase: movementType === 'RECEIPT' ? line.qtyBase : line.qtyBase.negated(),
      enteredQty: line.enteredQty,
      productUnitId: line.productUnitId,
      factorSnapshot: line.factorSnapshot,
      ...(movementType === 'RECEIPT' ? awaitedCostOf(awaitedCosts, line) : {}),
    });
    if (arrived.length > 0) {
      await this.posting.post(tx, ctx, {
        docs: part,
        movements: arrived.map((line) => movementOf(line, 'RECEIPT')),
      });
    }
    const reversals: Movement[] = [];
    for (const line of outgoing) reversals.push(...(await this.reversalLegs(tx, line, movementOf)));
    const result =
      reversals.length > 0
        ? await this.posting.post(tx, ctx, { docs: part, movements: reversals })
        : null;
    // What the replaced lines were worth in the books less what their goods took out again.
    let gap = new Decimal(0);
    for (const line of outgoing) {
      const worth = costed
        ? (latest.get(line.id)?.amount ?? new Decimal(0))
        : valueOf(line.qtyBase, provisional?.get(line.id) ?? new Decimal(0));
      let out = new Decimal(0);
      for (const leg of reversals.filter((one) => one.docLineId === line.id)) {
        const cost = result?.unitCosts.get(`${line.id}:RECEIPT_REVERSAL:${leg.leg}`);
        if (cost === undefined) throw new Error(`receipt line ${line.id} did not go out`);
        out = out.plus(valueOf(leg.qtyBase.negated(), cost));
      }
      gap = gap.plus(worth).minus(out);
    }
    const current = await this.linesOf(tx, id);
    const noteTotalQty = current.reduce((sum, line) => sum.plus(line.qtyBase), new Decimal(0));
    let noteTotalAmount = header.noteTotalAmount;
    if (!costed && noteTotalAmount !== null) {
      // The note's total moves by what the edit changed in the typed amounts.
      const was = replaced.reduce((sum, line) => sum.plus(line.docAmount ?? 0), new Decimal(0));
      const now_ = added.reduce((sum, line) => sum.plus(line.docAmount ?? 0), new Decimal(0));
      noteTotalAmount = Decimal.max(0, noteTotalAmount.plus(now_).minus(was));
    }
    await tx
      .update(goodsReceipts)
      .set({
        noteTotalQty: onlyMoves ? header.noteTotalQty : noteTotalQty,
        noteTotalAmount,
        supplierId,
        note: noteAfter,
        supplierDocDate: docDateAfter,
        vatRatePct,
        updatedAt: now,
      })
      .where(eq(goodsReceipts.id, id));
    await moveSupplier(current);
    await redateBooks();

    changes.push(...headerChanges);
    if (split) changes.splice(0, changes.length, ...split.changes);
    const reason = optionalText(input.reason) ?? null;
    const revision = await this.saveRevision(tx, ctx, id, changes, reason);
    await this.purchases.receiptRevisedInTx(tx, ctx, {
      receiptId: id,
      number: header.number,
      supplierId,
      date: docDateAfter ?? header.effectiveDate ?? businessDate(),
      bookDate: header.effectiveDate ?? businessDate(),
      revision,
      gap: gap.toDecimalPlaces(2),
      warehouseIds: [...new Set([...replaced, ...added].map(placeOf))],
    });
    const brought = arrived.filter((line) => !movedOnly.has(line.id));
    if (brought.length > 0) await this.linkSupplierInTx(tx, ctx, supplierId, brought);
    await this.audit.record(tx, ctx, {
      action: 'REVISE',
      entity: 'goods_receipts',
      entityId: id,
      before: {
        lines: replaced.map((line) => line.id),
        ...(docDateChange ? { supplierDocDate: header.supplierDocDate } : {}),
        ...(supplierChange ? { supplierId: header.supplierId } : {}),
      },
      after: {
        revision,
        lines: added.map((line) => line.id),
        reason,
        gap: gap.toFixed(2),
        ...(docDateChange ? { supplierDocDate: docDateAfter } : {}),
        ...(supplierChange ? { supplierId } : {}),
      },
    });

    if (costed) {
      // The discounts follow the lines that replaced theirs; a line removed leaves them.
      const stored = await this.discountsOf(tx, id);
      const discounts = stored.flatMap((discount) => {
        if (discount.kind !== 'LINES') return [discount];
        const lineIds = discount.lineIds.flatMap((lineId) => {
          if (liveById.has(lineId) && kept.has(lineId) && !successor.has(lineId)) {
            const entry = wanted.find((one) => one.source?.id === lineId);
            return entry && same(entry) ? [lineId] : [];
          }
          const next = successor.get(lineId);
          const rest = rests.get(lineId);
          return [next, rest].filter((one): one is number => one !== undefined);
        });
        return lineIds.length === 0 ? [] : [{ ...discount, lineIds }];
      });
      const pricedLines = current.filter((line) => !line.qtyBase.isZero());
      header = await this.lockHeader(tx, id);
      await this.costLocked(
        tx,
        ctx,
        header,
        {
          discounts: discounts.map((discount) => ({
            kind: discount.kind,
            pct: discount.pct,
            amount: discount.amount,
            lineIds: discount.lineIds,
            onGross: discount.onGross,
          })),
          lines: pricedLines.map((line) => {
            const own = amounts.get(line.id);
            const valuation = latest.get(line.id);
            const free = fresh.has(line.id) ? line.freeGoods : (valuation?.freeGoods ?? false);
            const amount =
              own !== undefined
                ? own
                : valuation
                  ? (valuation.docAmount ?? valuation.amount)
                  : line.docAmount;
            return {
              lineId: line.id,
              freeGoods: free,
              ...(free ? {} : { amount: amount ?? new Decimal(0) }),
            };
          }),
        },
        { noteFollows: true, previous, supplierChanged: supplierChange !== null },
      );
      if (onlyMoves || split) {
        // Moving or splitting the goods is no price check: who confirmed the prices, and when, stays.
        await tx
          .update(goodsReceipts)
          .set({
            costedAt: header.costedAt,
            costedBy: header.costedBy,
            noteTotalAmount: header.noteTotalAmount,
          })
          .where(eq(goodsReceipts.id, id));
      }
    }
    // The products the edit touched are priced again from the receipt as it stands (ADR-0363):
    // «Үнэ хянах» and the base price must not keep a price the edit corrected.
    if (this.supplierPrices && header.postedAt) {
      // A line that only moved keeps its price: its product is not priced again.
      const touched = new Set(
        [
          ...removed,
          ...changed.flatMap((entry) => (entry.source && !moveOnly(entry) ? [entry.source] : [])),
          ...added.filter((line) => !movedOnly.has(line.id)),
        ]
          // Goods not here yet have priced nothing (ADR-0421): their arrival will.
          .filter((line) => !isAwaited(line))
          .map((line) => line.productId),
      );
      const standing = current.filter(
        (line) => touched.has(line.productId) && line.qtyBase.gt(0) && !isAwaited(line),
      );
      const bases = costed
        ? await this.recostedBases(tx, id, standing)
        : new Map<number, PrintedBasis>();
      if (touched.size > 0)
        await this.supplierPrices.applyInTx(tx, ctx, {
          receiptId: id,
          receiptNumber: header.number ?? '',
          supplierId,
          postedAt: cameAt(header.postedAt, standing),
          phase: 'REVISED',
          removedProductIds: [...touched].filter(
            (productId) => !standing.some((line) => line.productId === productId),
          ),
          lines: standing.map((line) => ({
            receiptLineId: line.id,
            productId: line.productId,
            qtyBase: line.qtyBase,
            ...ratioFacts(bases.get(line.id) ?? printedBasisOf(line)),
          })),
        });
    }
    return successor;
  }

  /**
   * Lines of a posted receipt written in another unit for the same goods and amount (ADR-0419), each
   * on its own row; returns what the history says. The price per unit follows when it divides the
   * amount exactly, else the amount alone stays. The printed supplier price is kept per base unit.
   */
  private async rewriteUnitsInTx(
    tx: Tx,
    entries: readonly { source: LineRow | null; input: ReceiptRevisionLineInput }[],
    inOtherUnit: ReadonlyMap<
      { source: LineRow | null; input: ReceiptRevisionLineInput },
      Awaited<ReturnType<ReceiptsService['convert']>>
    >,
    amountOf: (line: LineRow) => Decimal | null,
  ): Promise<IssueRevisionChange[]> {
    const changes: IssueRevisionChange[] = [];
    for (const entry of entries) {
      const { source, input } = entry;
      const converted = inOtherUnit.get(entry);
      if (!source || !converted) continue;
      const qty = input.enteredQty;
      const unitPrice =
        source.docUnitPrice === null || source.docAmount === null
          ? null
          : source.docAmount.dividedBy(qty).toDecimalPlaces(2);
      const [row] = await tx
        .update(goodsReceiptLines)
        .set({
          productUnitId: converted.unitId,
          enteredQty: qty,
          factorSnapshot: converted.factorSnapshot,
          docUnitPrice:
            unitPrice !== null && sameMoney(lineAmountOf(unitPrice, qty), source.docAmount)
              ? unitPrice
              : null,
          expectedQty: expectedIn(source, converted.factorSnapshot),
          updatedAt: new Date(),
        })
        .where(eq(goodsReceiptLines.id, source.id))
        .returning();
      if (!row) throw new Error(`receipt line ${source.id} vanished`);
      const [was] = await this.describeLines(tx, [source]);
      const [view] = await this.describeLines(tx, [row]);
      if (!was || !view) continue;
      const priceIn = (count: Decimal) =>
        amountOf(source)?.dividedBy(count).toDecimalPlaces(2).toFixed(2) ?? null;
      changes.push({
        kind: 'UNIT',
        productSku: view.productSku,
        productName: view.productName,
        unitName: view.unitName,
        warehouseName: view.warehouseName,
        warehouseNameBefore: null,
        qtyBefore: `${was.enteredQty.toFixed()} ${was.unitName}`,
        qtyAfter: `${view.enteredQty.toFixed()} ${view.unitName}`,
        priceBefore: priceIn(source.enteredQty),
        priceAfter: priceIn(qty),
      });
    }
    return changes;
  }

  /**
   * A replaced line's goods going out again (ADR-0336), from the shelves of its warehouse that hold
   * the product now: its own shelf first, then the fullest. One leg per shelf, in base units when
   * there are several; what no shelf holds stays on the line's own (STOCK_INSUFFICIENT).
   */
  private async reversalLegs(
    tx: Tx,
    line: LineRow,
    movementOf: (line: LineRow, type: 'RECEIPT_REVERSAL') => Movement,
  ): Promise<Movement[]> {
    const whole = movementOf(line, 'RECEIPT_REVERSAL');
    const held = await tx
      .select({ binId: binStock.binId, onHand: binStock.onHand })
      .from(binStock)
      .innerJoin(bins, eq(bins.id, binStock.binId))
      .where(
        and(
          eq(binStock.warehouseId, line.warehouseId),
          eq(binStock.productId, line.productId),
          line.lotId === null ? isNull(binStock.lotId) : eq(binStock.lotId, line.lotId),
          isNull(bins.archivedAt),
        ),
      );
    const own = held.find((row) => row.binId === line.binId)?.onHand ?? new Decimal(0);
    if (own.gte(line.qtyBase)) return [whole];
    const order = [
      { binId: line.binId, onHand: own },
      ...held
        .filter((row) => row.binId !== line.binId && row.onHand.gt(0))
        .sort((a, b) => b.onHand.comparedTo(a.onHand) || a.binId - b.binId),
    ];
    const takes = new Map<number, Decimal>();
    let need = line.qtyBase;
    for (const row of order) {
      if (need.lte(0)) break;
      const take = Decimal.min(need, row.onHand);
      if (take.lte(0)) continue;
      takes.set(row.binId, take);
      need = need.minus(take);
    }
    if (need.gt(0)) takes.set(line.binId, (takes.get(line.binId) ?? new Decimal(0)).plus(need));
    if (takes.size === 1) return [{ ...whole, binId: [...takes.keys()][0] ?? line.binId }];
    const base = (await this.units.baseUnits([line.productId], tx)).get(line.productId);
    if (!base) throw new Error(`product ${line.productId} has no base unit`);
    const legs = [...takes.entries()];
    if (legs.length > 9) throw invalid('lines', 'shelves', 'the goods lie on too many shelves');
    return legs.map(([binId, qty], index) => ({
      ...whole,
      leg: index + 1,
      binId,
      qtyBase: qty.negated(),
      enteredQty: qty,
      productUnitId: base.unitId,
      factorSnapshot: new Decimal(1),
    }));
  }

  /** One more line of the receipt's «Засварын түүх»; returns its number. */
  private async saveRevision(
    tx: Tx,
    ctx: AuthContext,
    receiptId: number,
    changes: IssueRevisionChange[],
    reason: string | null | undefined,
  ): Promise<number> {
    const [last] = await tx
      .select({ revision: sql<number>`coalesce(max(${goodsReceiptRevisions.revision}), 0)::int` })
      .from(goodsReceiptRevisions)
      .where(eq(goodsReceiptRevisions.receiptId, receiptId));
    const revision = (last?.revision ?? 0) + 1;
    await tx.insert(goodsReceiptRevisions).values({
      receiptId,
      revision,
      changes,
      reason: optionalText(reason ?? undefined) ?? null,
      createdBy: actorUserId(ctx),
    });
    return revision;
  }

  /** The saved edits of a receipt, oldest first, with their makers' names. */
  private async revisionsOf(executor: Db | Tx, receiptId: number): Promise<IssueRevision[]> {
    const rows = await executor
      .select()
      .from(goodsReceiptRevisions)
      .where(eq(goodsReceiptRevisions.receiptId, receiptId))
      .orderBy(goodsReceiptRevisions.revision);
    if (rows.length === 0) return [];
    const people = await this.userNames.namesOf(
      rows.flatMap((row) => (row.createdBy === null ? [] : [row.createdBy])),
      executor,
    );
    return rows.map((row) => ({
      revision: row.revision,
      createdAt: row.createdAt,
      createdByName: row.createdBy === null ? null : (people.get(row.createdBy) ?? null),
      reason: row.reason,
      changes: row.changes as IssueRevisionChange[],
    }));
  }

  /** The receipt of a document number (`GR-…`), or null. */
  async idOfNumber(number: string): Promise<number | null> {
    const [row] = await this.db
      .select({ id: goodsReceipts.id })
      .from(goodsReceipts)
      .where(eq(goodsReceipts.number, number.trim()));
    return row?.id ?? null;
  }

  /**
   * Brings a receipt costed before ADR-0236 to its method (the one-off `finance:purchase-discounts`
   * command): a new costing version at the same delivery-note amounts and discounts, with every
   * line's cost raised to the price before its discount. The stock takes the difference as any
   * re-costing (the average for what is on hand, the variance for what left), and the books the
   * discount as income against the payable. Not bound by the re-costing deadline: the prices do
   * not change. Null when no line has its discount inside its cost.
   */
  async discountsOutOfCostInTx(
    tx: Tx,
    actor: Actor,
    id: number,
  ): Promise<DiscountCostChange | null> {
    const header = await this.lockHeader(tx, id);
    if (header.status !== 'POSTED' || header.costingVersion === 0) {
      throw new AppError('DOC_STATE_INVALID', `receipt ${id} is not posted and costed`, {
        status: header.status,
      });
    }
    const lines = (await this.linesOf(tx, id)).filter((line) => !line.qtyBase.isZero());
    const latest = await this.posting.costingOf(id, tx);
    const rates = await this.lineVatRates(tx, lines, header.vatRatePct);
    const zero = new Decimal(0);
    const costed = lines.flatMap((line) => {
      const valuation = latest.get(line.id);
      if (!valuation) return [];
      const inside =
        !valuation.freeGoods &&
        valuation.docAmount !== null &&
        (valuation.discountAmount ?? zero).gt(0) &&
        !receiptDiscountOutsideCost(valuation, header.vatRatePct);
      return [
        {
          line,
          valuation,
          amount: inside
            ? receiptLineCost(valuation.docAmount ?? zero, rates.get(line.id) ?? 0)
            : valuation.amount,
        },
      ];
    });
    if (costed.every((row) => row.amount.eq(row.valuation.amount))) return null;
    const version = header.costingVersion + 1;
    const previous = (await this.bookFacts(id, tx, null)).totals;
    const valuations = await this.posting.revalue(tx, actor, {
      docId: id,
      version,
      lines: costed.map(({ line, valuation, amount }) => ({
        docLineId: line.id,
        warehouseId: line.warehouseId,
        productId: line.productId,
        lotId: line.lotId,
        qtyBase: line.qtyBase,
        amount,
        docAmount: valuation.docAmount,
        discountAmount: valuation.discountAmount,
        freeGoods: valuation.freeGoods,
      })),
    });
    await tx
      .update(goodsReceipts)
      .set({ costingVersion: version, updatedAt: sql`now()` })
      .where(eq(goodsReceipts.id, id));
    await this.audit.record(tx, actor, {
      action: 'COST',
      entity: 'goods_receipts',
      entityId: id,
      after: {
        version,
        reason: 'ADR-0236',
        lines: costed.map(({ line, amount }) => ({ lineId: line.id, amount })),
      },
    });
    await this.purchases.receiptCostedInTx(tx, actor, await this.bookFacts(id, tx, previous));
    const byLine = new Map(valuations.map((valuation) => [valuation.docLineId, valuation]));
    return {
      receiptId: id,
      number: header.number ?? '',
      version,
      lines: costed.map(({ line, valuation, amount }) => {
        const now = byLine.get(line.id);
        return {
          lineId: line.id,
          productId: line.productId,
          warehouseId: line.warehouseId,
          qtyBase: line.qtyBase,
          discountAmount: valuation.discountAmount ?? zero,
          costBefore: valuation.amount,
          costAfter: amount,
          toStock: now?.absorbed ?? zero,
          toCostOfSales: now?.variance ?? zero,
          avgBefore: now?.avgBefore ?? zero,
          avgAfter: now?.avgAfter ?? zero,
        };
      }),
    };
  }

  async costing(id: number, executor: Db | Tx = this.db): Promise<ReceiptCosting> {
    const [header] = await executor.select().from(goodsReceipts).where(eq(goodsReceipts.id, id));
    if (!header) throw notFound('goods receipt', id);
    const lines = await this.describeLines(
      executor,
      (await this.linesOf(executor, id)).filter((line) => !line.qtyBase.isZero()),
    );
    const provisional = await this.posting.receiptCosts(id, executor);
    const latest = await this.posting.costingOf(id, executor);
    // The price check shows each product's price on the receipt posted before this one (ADR-0115).
    const previous = new Map(
      (
        await this.lastPrices(
          lines.map((line) => line.productId),
          { exceptReceiptId: id, postedBefore: header.postedAt },
          executor,
        )
      ).map((price) => [price.productId, price]),
    );
    const costed = lines.map((line) => {
      const valuation = latest.get(line.id);
      const before = previous.get(line.productId);
      return {
        lineId: line.id,
        productId: line.productId,
        productName: line.productName,
        unitName: line.unitName,
        enteredQty: line.enteredQty,
        qtyBase: line.qtyBase,
        provisionalUnitCost: provisional.get(line.id) ?? new Decimal(0),
        amount: valuation?.amount ?? null,
        docAmount: valuation ? (valuation.docAmount ?? valuation.amount) : line.docAmount,
        discountAmount: valuation?.discountAmount ?? null,
        unitCost: valuation ? unitCostOf(valuation.amount, line.qtyBase) : null,
        freeGoods: valuation?.freeGoods ?? line.freeGoods,
        docUnitPrice: line.docUnitPrice,
        printedUnitPrice: line.printedUnitPrice,
        printedPriceFactor: line.printedPriceFactor,
        // Per this line's unit: the base price times the line's factor.
        previousUnitPrice: before
          ? before.basePrice.times(line.factorSnapshot).toDecimalPlaces(2)
          : null,
        previousBasePrice: before?.basePrice ?? null,
        previousDate: before?.date ?? null,
        previousSupplierName: before?.supplierName ?? null,
      };
    });
    const sum = (pick: (line: (typeof costed)[number]) => Decimal | null) =>
      costed.reduce((total, line) => total.plus(pick(line) ?? 0), new Decimal(0));
    return {
      receiptId: id,
      number: header.number,
      status: header.status,
      costingStatus: header.costingStatus,
      costingVersion: header.costingVersion,
      recostUntil: header.effectiveDate ? costingDeadline(header.effectiveDate) : null,
      costedAt: header.costedAt,
      vatRatePct: header.vatRatePct,
      discounts: discountViews(
        await this.discountsOf(executor, id),
        costed.map((line) => ({
          id: line.lineId,
          amount: line.freeGoods ? null : line.docAmount,
        })),
      ),
      total: header.costingVersion > 0 ? sum((line) => line.amount) : null,
      docTotal: header.costingVersion > 0 ? sum((line) => line.docAmount) : null,
      noteTotalQty: header.noteTotalQty,
      noteTotalAmount: header.noteTotalAmount,
      hasNotePhoto: header.notePhotoFileId !== null,
      lines: costed,
      payableHistory: await this.payableHistory(id, executor),
    };
  }

  /** The costings that changed what the receipt came to, the first one first, with who made them. */
  private async payableHistory(id: number, executor: Db | Tx): Promise<ReceiptPayableStep[]> {
    const versions = await this.posting.payableHistory(id, executor);
    const steps = versions.filter(
      (step, index) => index === 0 || !step.payable.eq(versions[index - 1]?.payable ?? 0),
    );
    // On the caller's connection: a costing reads this inside its transaction, and a second
    // connection asked for there leaves costings made at once waiting for each other.
    const names = await this.userNames.namesOf(
      [...new Set(steps.flatMap((step) => (step.userId === null ? [] : [step.userId])))],
      executor,
    );
    return steps.map((step) => ({
      version: step.version,
      at: step.at,
      byName: step.userId === null ? null : (names.get(step.userId) ?? null),
      payable: step.payable,
    }));
  }

  async get(id: number, executor: Db | Tx = this.db): Promise<ReceiptDetail> {
    const [header] = await executor.select().from(goodsReceipts).where(eq(goodsReceipts.id, id));
    if (!header) throw notFound('goods receipt', id);
    const [supplier] = await this.suppliers.getMany([header.supplierId], executor);
    const rows = (await this.linesOf(executor, id)).map(withoutMissingAmount);
    const lines = await this.describeLines(
      executor,
      rows,
      header.origin === 'ORDER' && header.status === 'DRAFT',
    );
    // A costed receipt shows its latest costing; a draft or a pending one its typed prices, its
    // discounts spread over the lines priced so far (none while one exceeds them).
    const latest = header.costingVersion > 0 ? await this.posting.costingOf(id, executor) : null;
    const rates = await this.lineVatRates(executor, rows, header.vatRatePct);
    const stored = await this.discountsOf(executor, id);
    const typed = latest ? null : trySharesOf(lineAmounts(rows), stored);
    const priced = lines.map((line) => {
      const valuation = latest?.get(line.id);
      const docAmount = valuation ? (valuation.docAmount ?? valuation.amount) : line.docAmount;
      const freeGoods = valuation ? valuation.freeGoods : line.freeGoods;
      const docUnitPrice = valuation
        ? line.enteredQty.isZero()
          ? null
          : (docAmount?.dividedBy(line.enteredQty).toDecimalPlaces(2) ?? null)
        : line.docUnitPrice;
      const discountAmount =
        docAmount === null || freeGoods
          ? null
          : valuation
            ? (valuation.discountAmount ?? new Decimal(0))
            : (typed?.shares.get(line.id) ?? new Decimal(0));
      const netAmount = docAmount === null ? null : docAmount.minus(discountAmount ?? 0);
      const vatAmount =
        netAmount === null ? null : receiptLineVat(netAmount, rates.get(line.id) ?? 0);
      return {
        ...line,
        docUnitPrice,
        docAmount,
        freeGoods,
        discountAmount,
        netAmount,
        vatAmount,
        // The cost is the price before the discount (ADR-0236); a costed line shows its own.
        costAmount: valuation
          ? valuation.amount
          : docAmount === null
            ? null
            : receiptLineCost(docAmount, rates.get(line.id) ?? 0),
      };
    });
    const zero = new Decimal(0);
    const sum = (pick: (line: (typeof priced)[number]) => Decimal | null) =>
      priced.reduce((total, line) => total.plus(pick(line) ?? 0), zero);
    const docTotal = sum((line) => line.docAmount);
    const discountTotal = sum((line) => line.discountAmount);
    const views = discountViews(
      stored,
      priced.map((line) => ({ id: line.id, amount: line.freeGoods ? null : line.docAmount })),
    );
    const warehouses = [
      ...new Map(lines.map((line) => [line.warehouseId, line.warehouseName])).entries(),
    ]
      .map(([warehouseId, name]) => ({ id: warehouseId, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const accountName =
      header.moneyAccountId === null
        ? null
        : ((await this.paymentAccounts()).find((account) => account.id === header.moneyAccountId)
            ?.name ?? null);
    const counters = await this.counterAccounts(executor);
    const counter = header.counterAccountCode
      ? counters.find((row) => row.code === header.counterAccountCode)
      : counters.find((row) => row.isDefault);
    const people = await this.userNames.namesOf(
      [header.createdBy, header.costedBy].flatMap((id) => (id === null ? [] : [id])),
      executor,
    );
    return {
      id: header.id,
      number: header.number,
      warehouses,
      supplierId: header.supplierId,
      supplierCode: supplier?.code ?? '',
      supplierName: supplier?.name ?? '',
      supplierDocNo: header.supplierDocNo,
      supplierDocDate: header.supplierDocDate,
      status: header.status,
      costingStatus: header.costingStatus,
      costingVersion: header.costingVersion,
      recostUntil: header.effectiveDate ? costingDeadline(header.effectiveDate) : null,
      expectedOn: header.expectedOn,
      note: header.note,
      paymentMethod: header.paymentMethod,
      moneyAccountId: header.moneyAccountId,
      moneyAccountName: accountName,
      counterAccountCode: header.counterAccountCode,
      counterAccountName: counter?.name ?? null,
      supplierVatPayer: supplier?.vatPayer ?? false,
      vatRatePct: header.vatRatePct,
      discounts: views,
      noteTotalQty: header.noteTotalQty,
      noteTotalAmount: header.noteTotalAmount,
      hasNotePhoto: header.notePhotoFileId !== null,
      origin: header.origin,
      originRef: header.originRef,
      confirmations: await this.confirmationViews(executor, id),
      costedBy: header.costedBy === null ? null : (people.get(header.costedBy) ?? null),
      costedAt: header.costedAt,
      effectiveDate: header.effectiveDate,
      postedAt: header.postedAt,
      createdAt: header.createdAt,
      createdByName: header.createdBy === null ? null : (people.get(header.createdBy) ?? null),
      updatedAt: header.updatedAt,
      lines: priced,
      totals: {
        docTotal,
        discountTotal,
        discountTooLarge: stored.length > 0 && !latest && typed === null,
        netTotal: docTotal.minus(discountTotal),
        vatTotal: sum((line) => line.vatAmount),
        costTotal: sum((line) => line.costAmount),
        pricedLines: priced.filter((line) => line.freeGoods || line.docAmount !== null).length,
        weightKg: sum((line) => (line.weightKg ? line.weightKg.times(line.qtyBase) : null)),
        weightMissing: priced.filter((line) => line.weightKg === null).length,
        qtyBase: sum((line) => line.qtyBase),
        uncheckedLines: priced.filter((line) => line.checkedAt === null).length,
      },
      revisions: await this.revisionsOf(executor, id),
    };
  }

  /**
   * Each product's latest delivery-note price (ADR-0099 #3): its line on the newest posted receipt
   * that has a price, from any supplier — the latest costing's amount, else the typed one — per
   * entered unit and per base unit, before the note's discount, VAT included as printed. Cost data.
   */
  async lastPrices(
    productIds: readonly number[],
    options: { exceptReceiptId?: number; postedBefore?: Date | null } = {},
    executor: Db | Tx = this.db,
  ): Promise<LastReceiptPrice[]> {
    const ids = [...new Set(productIds)];
    if (ids.length === 0) return [];
    const except =
      options.exceptReceiptId === undefined ? sql`` : sql` AND r.id <> ${options.exceptReceiptId}`;
    const before = options.postedBefore
      ? sql` AND r.posted_at < ${options.postedBefore.toISOString()}::timestamptz`
      : sql``;
    const rows = await executor.execute<{
      line_id: string;
      receipt_id: string;
      number: string;
      product_id: string;
      product_unit_id: string;
      entered_qty: string;
      qty_base: string;
      doc_amount: string | null;
      day: string;
      supplier_id: string;
      costing_version: number;
    }>(sql`
      SELECT DISTINCT ON (l.product_id) l.id AS line_id, r.id AS receipt_id, r.number,
             l.product_id, l.product_unit_id, l.entered_qty, l.qty_base, l.doc_amount,
             coalesce(r.supplier_doc_date, r.effective_date)::text AS day, r.supplier_id,
             r.costing_version
        FROM goods_receipt_lines l
        JOIN goods_receipts r ON r.id = l.receipt_id
       WHERE l.product_id IN (${sql.join(
         ids.map((id) => sql`${id}`),
         sql`, `,
       )})
         AND r.status = 'POSTED' AND NOT l.free_goods AND l.qty_base > 0${except}${before}
         AND l.superseded_at IS NULL
         AND (l.doc_amount IS NOT NULL OR r.costing_status = 'COSTED')
       ORDER BY l.product_id, coalesce(r.supplier_doc_date, r.effective_date) DESC, r.id DESC,
                l.id DESC`);
    const costings = new Map<number, Awaited<ReturnType<StockPostingService['costingOf']>>>();
    for (const receiptId of new Set(
      rows.rows.filter((row) => row.costing_version > 0).map((row) => int(row.receipt_id)),
    )) {
      costings.set(receiptId, await this.posting.costingOf(receiptId, executor));
    }
    const units = await this.units.describe(
      rows.rows.map((row) => int(row.product_unit_id)),
      executor,
    );
    const suppliers = new Map(
      (
        await this.suppliers.getMany(
          [...new Set(rows.rows.map((row) => int(row.supplier_id)))],
          executor,
        )
      ).map((supplier) => [supplier.id, supplier.name]),
    );
    return rows.rows.flatMap((row) => {
      const valuation = costings.get(int(row.receipt_id))?.get(int(row.line_id));
      if (valuation?.freeGoods) return [];
      const amount = valuation
        ? (valuation.docAmount ?? valuation.amount)
        : row.doc_amount === null
          ? null
          : new Decimal(row.doc_amount);
      if (amount === null) return [];
      const enteredQty = new Decimal(row.entered_qty);
      const qtyBase = new Decimal(row.qty_base);
      return [
        {
          productId: int(row.product_id),
          receiptId: int(row.receipt_id),
          receiptNumber: row.number,
          date: row.day,
          supplierName: suppliers.get(int(row.supplier_id)) ?? '',
          unitName: units.get(int(row.product_unit_id))?.uomName ?? '',
          unitPrice: amount.dividedBy(enteredQty).toDecimalPlaces(2),
          basePrice: amount.dividedBy(qtyBase).toDecimalPlaces(2),
        },
      ];
    });
  }

  async list(query: ReceiptQuery): Promise<{ data: ReceiptSummary[]; nextCursor: string | null }> {
    const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
    const filters: SQL[] = [];
    // Spelled out: Drizzle leaves the columns of a single-table select unqualified.
    if (query.warehouseId) {
      filters.push(
        sql`EXISTS (SELECT 1 FROM goods_receipt_lines l WHERE l.receipt_id = goods_receipts.id AND l.superseded_at IS NULL AND coalesce(l.arrival_warehouse_id, l.warehouse_id) = ${query.warehouseId})`,
      );
    }
    if (query.productId) {
      filters.push(
        sql`EXISTS (SELECT 1 FROM goods_receipt_lines l WHERE l.receipt_id = goods_receipts.id AND l.superseded_at IS NULL AND l.product_id = ${query.productId})`,
      );
    }
    const day = sql`coalesce(goods_receipts.supplier_doc_date, goods_receipts.effective_date)`;
    if (query.from) filters.push(sql`${day} >= ${query.from}::date`);
    if (query.to) filters.push(sql`${day} <= ${query.to}::date`);
    if (query.status) filters.push(eq(goodsReceipts.status, query.status));
    if (query.costingPending) {
      filters.push(
        sql`${goodsReceipts.status} = 'POSTED' AND ${goodsReceipts.costingStatus} = 'PENDING'`,
      );
    }
    if (query.awaited) {
      filters.push(
        sql`${goodsReceipts.status} = 'POSTED' AND EXISTS (SELECT 1 FROM goods_receipt_lines l WHERE l.receipt_id = goods_receipts.id AND l.superseded_at IS NULL AND l.arrival_warehouse_id IS NOT NULL)`,
      );
    }
    if (query.supplierId) filters.push(eq(goodsReceipts.supplierId, query.supplierId));
    const q = query.q?.trim();
    if (q) {
      const pattern = `%${escapeLike(q)}%`;
      const match = or(
        ilike(goodsReceipts.number, pattern),
        ilike(goodsReceipts.supplierDocNo, pattern),
        ilike(goodsReceipts.note, pattern),
      );
      if (match) filters.push(match);
    }
    const after = decodeCursor(query.cursor);
    if (typeof after?.id === 'number') filters.push(lt(goodsReceipts.id, after.id));
    const rows = await this.db
      .select({
        id: goodsReceipts.id,
        number: goodsReceipts.number,
        supplierId: goodsReceipts.supplierId,
        counterAccountCode: goodsReceipts.counterAccountCode,
        supplierDocNo: goodsReceipts.supplierDocNo,
        note: goodsReceipts.note,
        supplierDocDate: goodsReceipts.supplierDocDate,
        status: goodsReceipts.status,
        costingStatus: goodsReceipts.costingStatus,
        costingVersion: goodsReceipts.costingVersion,
        paymentMethod: goodsReceipts.paymentMethod,
        origin: goodsReceipts.origin,
        originRef: goodsReceipts.originRef,
        effectiveDate: goodsReceipts.effectiveDate,
        createdAt: goodsReceipts.createdAt,
        createdBy: goodsReceipts.createdBy,
        // Spelled out: Drizzle leaves columns of a single-table select unqualified, and a bare "id"
        // inside the subquery would mean the line’s own id.
        lineCount: sql<string>`(SELECT count(*) FROM goods_receipt_lines l WHERE l.receipt_id = goods_receipts.id AND l.superseded_at IS NULL)`,
        typedTotal: sql<
          string | null
        >`(SELECT sum(l.doc_amount) FROM goods_receipt_lines l WHERE l.receipt_id = goods_receipts.id AND l.superseded_at IS NULL)`,
        awaitedLines: sql<string>`(SELECT count(*) FROM goods_receipt_lines l WHERE l.receipt_id = goods_receipts.id AND l.superseded_at IS NULL AND l.arrival_warehouse_id IS NOT NULL)`,
        // The draft's day; once posted, the earliest its goods are still awaited on (ADR-0421).
        expectedOn: sql<
          string | null
        >`CASE WHEN goods_receipts.status = 'DRAFT' THEN goods_receipts.expected_on ELSE (SELECT min(l.expected_on) FROM goods_receipt_lines l WHERE l.receipt_id = goods_receipts.id AND l.superseded_at IS NULL AND l.arrival_warehouse_id IS NOT NULL) END::text`,
      })
      .from(goodsReceipts)
      .where(and(...filters))
      .orderBy(desc(goodsReceipts.id))
      .limit(limit + 1);
    const page = toPage(rows, limit, (row) => ({ id: row.id }));
    const suppliers = new Map(
      (await this.suppliers.getMany([...new Set(page.data.map((row) => row.supplierId))])).map(
        (supplier) => [supplier.id, supplier],
      ),
    );
    const payables = await this.posting.receiptPayables(
      page.data.filter((row) => row.costingVersion > 0).map((row) => row.id),
    );
    const drafts = await this.typedPayables(
      page.data.filter((row) => row.costingVersion === 0).map((row) => row.id),
    );
    const weights = await this.receiptWeights(page.data.map((row) => row.id));
    const people = await this.userNames.namesOf([
      ...new Set(page.data.flatMap((row) => (row.createdBy === null ? [] : [row.createdBy]))),
    ]);
    return {
      data: page.data.map(({ costingVersion, typedTotal, createdBy, ...row }) => ({
        ...row,
        createdByName: createdBy === null ? null : (people.get(createdBy) ?? null),
        lineCount: Number.parseInt(row.lineCount, 10),
        awaitedLines: Number.parseInt(row.awaitedLines, 10),
        weightKg: weights.get(row.id)?.kg ?? new Decimal(0),
        weightMissing: weights.get(row.id)?.missing ?? 0,
        supplierName: suppliers.get(row.supplierId)?.name ?? '',
        netAmount:
          costingVersion > 0
            ? (payables.get(row.id) ?? new Decimal(0))
            : typedTotal === null
              ? null
              : (drafts.get(row.id) ?? new Decimal(typedTotal)),
      })),
      nextCursor: page.nextCursor,
    };
  }

  /**
   * The posted receipts whose delivery note (else posting) falls in a span of days, each with what
   * the supplier is owed (ADR-0168). A receipt still waiting for its price check counts at its
   * lines' typed amounts (ADR-0347: the note's typed total no longer counts).
   */
  async postedBetween(from: string, to: string, supplierId?: number): Promise<PostedReceiptFact[]> {
    const day = sql`coalesce(goods_receipts.supplier_doc_date, goods_receipts.effective_date)`;
    const rows = await this.db
      .select({
        id: goodsReceipts.id,
        number: goodsReceipts.number,
        supplierId: goodsReceipts.supplierId,
        supplierDocNo: goodsReceipts.supplierDocNo,
        day: sql<string>`${day}::text`,
        counterAccountCode: goodsReceipts.counterAccountCode,
        costingStatus: goodsReceipts.costingStatus,
        costingVersion: goodsReceipts.costingVersion,
        createdBy: goodsReceipts.createdBy,
        note: goodsReceipts.note,
        typedTotal: sql<
          string | null
        >`(SELECT sum(l.doc_amount) FROM goods_receipt_lines l WHERE l.receipt_id = goods_receipts.id AND l.superseded_at IS NULL)`,
        lineCount: sql<string>`(SELECT count(*) FROM goods_receipt_lines l WHERE l.receipt_id = goods_receipts.id AND l.superseded_at IS NULL)`,
        warehouses: sql<
          string | null
        >`(SELECT string_agg(DISTINCT w.name, ', ') FROM goods_receipt_lines l JOIN warehouses w ON w.id = coalesce(l.arrival_warehouse_id, l.warehouse_id) WHERE l.receipt_id = goods_receipts.id AND l.superseded_at IS NULL)`,
      })
      .from(goodsReceipts)
      .where(
        and(
          eq(goodsReceipts.status, 'POSTED'),
          sql`${day} >= ${from}::date`,
          sql`${day} <= ${to}::date`,
          supplierId === undefined ? undefined : eq(goodsReceipts.supplierId, supplierId),
        ),
      )
      .orderBy(sql`${day}`, goodsReceipts.id);
    const costed = await this.posting.receiptPayables(
      rows.filter((row) => row.costingVersion > 0).map((row) => row.id),
    );
    const typed = await this.typedPayables(
      rows.filter((row) => row.costingVersion === 0).map((row) => row.id),
    );
    return rows.map(({ costingVersion, lineCount, warehouses, typedTotal, ...row }) => {
      let netAmount: Decimal | null;
      if (costingVersion > 0) netAmount = costed.get(row.id) ?? new Decimal(0);
      // Before the price check, the lines' amounts (ADR-0347: a typed note total no longer counts).
      else netAmount = typedTotal === null ? null : (typed.get(row.id) ?? new Decimal(typedTotal));
      return {
        ...row,
        lineCount: Number.parseInt(lineCount, 10),
        warehouses: warehouses ?? '',
        netAmount,
      };
    });
  }

  // -------------------------------------------------------------------------------------------

  /** CREDIT names no account; CASH / BANK may name one of their kind (required at posting). */
  private async checkCounter(tx: Tx, code: string | null | undefined): Promise<string | null> {
    if (code === null || code === undefined) return null;
    if (!this.counterAccountsHook) {
      throw invalid('counterAccountCode', 'unavailable', 'counter accounts are not available');
    }
    const account = await this.counterAccountsHook.assertUsable(tx, code);
    // The payable's own account is what no choice means, and books by the key AP.
    return account.isDefault ? null : code;
  }

  private async checkPayment(
    tx: Tx,
    method: ReceiptPaymentMethod,
    accountId: number | null | undefined,
  ): Promise<number | null> {
    if (method === 'CREDIT') {
      if (accountId) {
        throw invalid('moneyAccountId', 'credit', 'a receipt on credit names no money account');
      }
      return null;
    }
    if (accountId === null || accountId === undefined) return null;
    if (!this.moneyAccounts) {
      throw invalid('moneyAccountId', 'unavailable', 'money accounts are not available');
    }
    await this.moneyAccounts.assertUsable(tx, accountId, method);
    return accountId;
  }

  /**
   * VAT inside the delivery note (ADR-0078 #1): the company's rate when the company and the
   * supplier both pay VAT, on the note's date (today without one); else 0.
   */
  private vatRateOf(
    executor: Db | Tx,
    supplierId: number,
    onDate: string | null,
  ): Promise<Decimal> {
    return this.purchases.supplierRate(executor, supplierId, onDate);
  }

  /** Each line's VAT rate: the receipt's for a product that carries VAT, 0 for an exempt one. */
  private lineVatRates(
    executor: Db | Tx,
    lines: readonly LineRow[],
    receiptRate: Decimal,
  ): Promise<Map<number, Decimal>> {
    return this.purchases.lineRates(executor, lines, receiptRate);
  }

  /** Who created each document, by id (the ledger reports' «Үүсгэсэн», owner 2026-12-17). */
  async creatorsOf(ids: readonly number[]): Promise<Map<number, number>> {
    if (ids.length === 0) return new Map();
    const rows = await this.db
      .select({ id: goodsReceipts.id, createdBy: goodsReceipts.createdBy })
      .from(goodsReceipts)
      .where(inArray(goodsReceipts.id, [...new Set(ids)]));
    return new Map(
      rows.flatMap((row) => (row.createdBy === null ? [] : [[row.id, row.createdBy] as const])),
    );
  }

  /** Each receipt's «Гүйлгээний утга» (its note), by id; absent when it has none. */
  async notesOf(ids: readonly number[]): Promise<Map<number, string>> {
    if (ids.length === 0) return new Map();
    const rows = await this.db
      .select({ id: goodsReceipts.id, note: goodsReceipts.note })
      .from(goodsReceipts)
      .where(inArray(goodsReceipts.id, [...new Set(ids)]));
    const result = new Map<number, string>();
    for (const row of rows) {
      const note = row.note?.trim();
      if (note) result.set(row.id, note);
    }
    return result;
  }

  /** What each costed receipt's discounts take off now; receipts without a discount are absent. */
  async discountTotalsOf(ids: readonly number[]): Promise<Map<number, Decimal>> {
    const amounts = await this.posting.receiptAmounts([...new Set(ids)]);
    return new Map(
      [...amounts].flatMap(([id, amount]) =>
        amount.discount.isZero() ? [] : [[id, amount.discount] as const],
      ),
    );
  }

  /** Who last confirmed each receipt's prices («Баталсан нягтлан»), by full name; absent when nobody. */
  async costedByOf(ids: readonly number[]): Promise<Map<number, string>> {
    if (ids.length === 0) return new Map();
    const rows = await this.db
      .select({ id: goodsReceipts.id, costedBy: goodsReceipts.costedBy })
      .from(goodsReceipts)
      .where(inArray(goodsReceipts.id, [...new Set(ids)]));
    const names = await this.userNames.namesOf(
      rows.flatMap((row) => (row.costedBy === null ? [] : [row.costedBy])),
    );
    const result = new Map<number, string>();
    for (const row of rows) {
      const name = row.costedBy === null ? undefined : names.get(row.costedBy);
      if (name !== undefined) result.set(row.id, name);
    }
    return result;
  }

  /** The posted, costed receipts, oldest first (the development re-post of their bills, F3). */
  async postedCostedIds(): Promise<number[]> {
    const rows = await this.db
      .select({ id: goodsReceipts.id })
      .from(goodsReceipts)
      .where(and(eq(goodsReceipts.status, 'POSTED'), eq(goodsReceipts.costingStatus, 'COSTED')))
      .orderBy(goodsReceipts.id);
    return rows.map((row) => row.id);
  }

  async priorBillIds(tx: Tx, supplierId: number, start: string, end: string, lock: boolean) {
    const date = sql`coalesce(${goodsReceipts.supplierDocDate}, ${goodsReceipts.effectiveDate})`;
    const query = tx
      .select({ id: goodsReceipts.id })
      .from(goodsReceipts)
      .where(
        and(
          eq(goodsReceipts.supplierId, supplierId),
          eq(goodsReceipts.status, 'POSTED'),
          sql`${goodsReceipts.costingVersion} > 0`,
          sql`${date} >= ${start}::date`,
          end ? sql`${date} <= ${end}::date` : undefined,
          sql`${goodsReceipts.counterAccountCode} is distinct from '313011'`,
        ),
      )
      .orderBy(goodsReceipts.id);
    // Same header locks as edits and re-costings, always acquired in id order.
    return (await (lock ? query.for('update') : query)).map((row) => row.id);
  }

  /**
   * A posted, costed receipt's figures for the books at its latest costing version (F3, ADR-0091):
   * the payable Σ delivery-note amounts less the discounts, the stock Σ ex-VAT costs, the VAT inside
   * the payable and its base. A line costed since ADR-0236 keeps its discount out of its cost, so
   * the stock and the VAT exceed the payable by the discount's income; a line costed before it has
   * the VAT as the payable less the stock. `previous`: the replaced version's totals.
   */
  async bookFacts(
    id: number,
    executor: Db | Tx = this.db,
    previous: ReceiptBookTotals | null = null,
  ): Promise<ReceiptBookFacts> {
    const [header] = await executor.select().from(goodsReceipts).where(eq(goodsReceipts.id, id));
    if (!header) throw notFound('goods receipt', id);
    if (header.status !== 'POSTED' || header.costingVersion === 0 || header.number === null) {
      throw new Error(`receipt ${id} is not posted and costed`);
    }
    const rows = await this.linesOf(executor, id);
    const latest = await this.posting.costingOf(id, executor);
    const rates = await this.lineVatRates(executor, rows, header.vatRatePct);
    const zero = new Decimal(0);
    const totals = { payable: zero, vat: zero, vatBase: zero, stock: zero };
    const purchaseLines: ReceiptBookFacts['purchaseLines'] = [];
    let manualDiscount = (await this.discountsOf(executor, id)).length > 0;
    for (const row of rows) {
      const valuation = latest.get(row.id);
      if (!valuation || valuation.freeGoods) continue;
      const stock = valuation.amount;
      const payable = (valuation.docAmount ?? valuation.amount).minus(
        valuation.discountAmount ?? zero,
      );
      if (valuation.discountAmount?.gt(0)) manualDiscount = true;
      purchaseLines.push({
        lineId: row.id,
        productId: row.productId,
        gross: payable,
        vatRate: rates.get(row.id) ?? zero,
      });
      totals.payable = totals.payable.plus(payable);
      totals.stock = totals.stock.plus(stock);
      // A line that keeps its discount out of its cost (ADR-0236): the VAT is the payable's, and
      // the stock exceeds the payable's base by the discount, which the bill books as income.
      const outside = receiptDiscountOutsideCost(valuation, header.vatRatePct);
      if (outside) {
        const vat = receiptLineVat(payable, outside.vatRatePct);
        totals.vat = totals.vat.plus(vat);
        if (!outside.vatRatePct.isZero()) totals.vatBase = totals.vatBase.plus(payable.minus(vat));
        continue;
      }
      totals.vat = totals.vat.plus(payable.minus(stock));
      if (!(rates.get(row.id) ?? zero).isZero()) totals.vatBase = totals.vatBase.plus(stock);
    }
    return {
      receiptId: id,
      number: header.number,
      supplierId: header.supplierId,
      date: header.supplierDocDate ?? header.effectiveDate ?? businessDate(),
      bookDate: header.effectiveDate ?? businessDate(),
      version: header.costingVersion,
      purchaseLines,
      manualDiscount,
      totals,
      previous,
      counterAccountCode: header.counterAccountCode,
      warehouseIds: [...new Set(rows.map(placeOf))],
    };
  }

  /** A receipt's discounts with the lines of each (ADR-0103), in the order they were added. */
  private async discountsOf(
    executor: Db | Tx,
    receiptId: number,
  ): Promise<(ReceiptDiscountRequest & { id: number })[]> {
    return (await this.discountsOfMany(executor, [receiptId])).get(receiptId) ?? [];
  }

  /** `discountsOf` for several receipts in two statements, by receipt. */
  private async discountsOfMany(
    executor: Db | Tx,
    receiptIds: readonly number[],
  ): Promise<Map<number, (ReceiptDiscountRequest & { id: number })[]>> {
    const byReceipt = new Map<number, (ReceiptDiscountRequest & { id: number })[]>();
    if (receiptIds.length === 0) return byReceipt;
    const rows = await executor
      .select()
      .from(goodsReceiptDiscounts)
      .where(inArray(goodsReceiptDiscounts.receiptId, [...receiptIds]))
      .orderBy(goodsReceiptDiscounts.id);
    if (rows.length === 0) return byReceipt;
    const links = await executor
      .select()
      .from(goodsReceiptDiscountLines)
      .where(
        inArray(
          goodsReceiptDiscountLines.discountId,
          rows.map((row) => row.id),
        ),
      )
      .orderBy(goodsReceiptDiscountLines.lineId);
    for (const row of rows) {
      const list = byReceipt.get(row.receiptId) ?? [];
      list.push({
        id: row.id,
        kind: row.kind,
        pct: row.pct,
        amount: row.amount,
        lineIds: links.filter((link) => link.discountId === row.id).map((link) => link.lineId),
        onGross: row.onGross,
      });
      byReceipt.set(row.receiptId, list);
    }
    return byReceipt;
  }

  /** Replaces a receipt's discounts after checking them against `lines` (those that may take one). */
  private async writeDiscounts(
    tx: Tx,
    receiptId: number,
    lines: readonly LineRow[],
    discounts: readonly ReceiptDiscountRequest[],
  ): Promise<void> {
    const allowed = new Set(lines.filter((line) => !line.freeGoods).map((line) => line.id));
    if (discounts.filter((discount) => discount.kind === 'NOTE').length > 1) {
      throw invalid('discounts', 'oneNote', 'at most one discount on the whole note');
    }
    discounts.forEach((discount, index) => {
      assertDiscountValue(discount, index);
      if (discount.kind === 'LINES' && discount.onGross) {
        throw invalid(`discounts[${index}].onGross`, 'note', 'only a discount on the whole note');
      }
      if (discount.kind === 'LINES') {
        if (discount.lineIds.length === 0) {
          throw invalid(`discounts[${index}].lineIds`, 'required', 'choose the lines');
        }
        if (discount.lineIds.some((lineId) => !allowed.has(lineId))) {
          throw invalid(`discounts[${index}].lineIds`, 'line', 'priced lines of this receipt');
        }
      }
    });
    await tx.delete(goodsReceiptDiscounts).where(eq(goodsReceiptDiscounts.receiptId, receiptId));
    for (const discount of discounts) {
      const [row] = await tx
        .insert(goodsReceiptDiscounts)
        .values({
          receiptId,
          kind: discount.kind,
          pct: discount.pct,
          amount: discount.amount,
          onGross: discount.kind === 'NOTE' && discount.onGross,
        })
        .returning({ id: goodsReceiptDiscounts.id });
      if (!row) throw new Error('discount insert returned no row');
      const lineIds = discount.kind === 'LINES' ? [...new Set(discount.lineIds)] : [];
      if (lineIds.length > 0) {
        await tx
          .insert(goodsReceiptDiscountLines)
          .values(lineIds.map((lineId) => ({ discountId: row.id, lineId })));
      }
    }
  }

  /**
   * Each receipt's total weight, as its print sums it: Σ base quantity × the product's weight (kg),
   * and how many lines have a product without a weight.
   */
  private async receiptWeights(
    receiptIds: readonly number[],
  ): Promise<Map<number, { kg: Decimal; missing: number }>> {
    const weights = new Map<number, { kg: Decimal; missing: number }>();
    if (receiptIds.length === 0) return weights;
    const rows = await this.db
      .select({
        receiptId: goodsReceiptLines.receiptId,
        productId: goodsReceiptLines.productId,
        qtyBase: goodsReceiptLines.qtyBase,
      })
      .from(goodsReceiptLines)
      .where(
        and(
          inArray(goodsReceiptLines.receiptId, [...receiptIds]),
          isNull(goodsReceiptLines.supersededAt),
        ),
      );
    const products = new Map(
      (await this.catalog.getMany([...new Set(rows.map((row) => row.productId))])).map(
        (product) => [product.id, product.weightKg],
      ),
    );
    for (const row of rows) {
      const entry = weights.get(row.receiptId) ?? { kg: new Decimal(0), missing: 0 };
      const weight = products.get(row.productId) ?? null;
      if (weight === null) entry.missing += 1;
      else entry.kg = entry.kg.plus(weight.times(row.qtyBase));
      weights.set(row.receiptId, entry);
    }
    return weights;
  }

  /** The payable of drafts and pending receipts: the typed amounts less their discounts. */
  private async typedPayables(receiptIds: readonly number[]): Promise<Map<number, Decimal>> {
    const payables = new Map<number, Decimal>();
    if (receiptIds.length === 0) return payables;
    const rows = await this.db
      .select()
      .from(goodsReceiptLines)
      .where(
        and(
          inArray(goodsReceiptLines.receiptId, [...receiptIds]),
          isNull(goodsReceiptLines.supersededAt),
        ),
      )
      .orderBy(goodsReceiptLines.id);
    const discounts = await this.discountsOfMany(this.db, receiptIds);
    for (const receiptId of receiptIds) {
      const lines = rows.filter((line) => line.receiptId === receiptId).map(withoutMissingAmount);
      const typed = lines.reduce((sum, line) => sum.plus(line.docAmount ?? 0), new Decimal(0));
      const shares = trySharesOf(lineAmounts(lines), discounts.get(receiptId) ?? []);
      const discount = shares
        ? [...shares.shares.values()].reduce((sum, share) => sum.plus(share), new Decimal(0))
        : new Decimal(0);
      payables.set(receiptId, typed.minus(discount));
    }
    return payables;
  }

  /**
   * Links the receipt's supplier to each of its products not linked to it yet (ADR-0103, owner
   * 2026-10-23), in the posting's transaction; a product's first link becomes its main supplier.
   */
  private async linkSupplierInTx(
    tx: Tx,
    actor: Actor,
    supplierId: number,
    lines: readonly LineRow[],
  ): Promise<void> {
    const linked = new Set(
      await this.links.productIdsWhere({ field: 'supplier', op: 'IN', ids: [supplierId] }, tx),
    );
    const missing = [...new Set(lines.map((line) => line.productId))]
      .filter((productId) => !linked.has(productId))
      .sort((a, b) => a - b);
    // linkManyInTx locks the links and skips pairs another posting linked meanwhile.
    if (missing.length > 0) {
      await this.links.linkManyInTx(
        tx,
        actor,
        missing.map((productId) => ({ productId, supplierId })),
      );
    }
  }

  private async cancelLocked(tx: Tx, actor: Actor, header: ReceiptRow): Promise<void> {
    await tx
      .update(goodsReceipts)
      .set({ status: 'CANCELLED', updatedAt: sql`now()` })
      .where(eq(goodsReceipts.id, header.id));
    await this.audit.record(tx, actor, {
      action: 'CANCEL',
      entity: 'goods_receipts',
      entityId: header.id,
      before: header,
    });
  }

  /**
   * A line goes to the warehouse or hall it names, else to its product's home (ADR-0099 #1,
   * ADR-0412). Naming another place leaves the home as it is; only a product without one takes the
   * named place as its home (PRODUCT_NO_HOME when none is named).
   */
  private async insertLine(
    tx: Tx,
    actor: Actor,
    header: ReceiptRow,
    line: ReceiptLineInput,
    /** A store receiving's STORE warehouse (ADR-0272): the line goes there, not to a home. */
    storeWarehouseId?: number,
    /** An edit of the posted receipt (ADR-0336): its warehouses are confirmed, the line still goes in. */
    options: { posted?: boolean } = {},
  ): Promise<number> {
    // A line the order expects starts empty and waits for the keeper's count (ADR-0115).
    const expectedQty = line.expectedQty ?? null;
    if (expectedQty !== null) await this.units.toBase(line.productUnitId, expectedQty, tx);
    const enteredQty = expectedQty === null ? line.enteredQty : new Decimal(0);
    const converted = await this.convert(line.productUnitId, enteredQty, tx);
    const productId = converted.productId;
    // A line entered by hand brings goods, so never for an INACTIVE product (owner 2026-11-30,
    // ADR-0258 #5). The order's expected line starts empty; the posting refuses it once counted.
    if (expectedQty === null) await this.assertActiveProducts(tx, [productId]);
    let warehouseId =
      storeWarehouseId ?? (await this.locations.homeOf([productId], tx)).get(productId);
    if (warehouseId === undefined) {
      if (line.warehouseId === undefined || line.warehouseId === null) {
        throw new AppError('PRODUCT_NO_HOME', `product ${productId} has no home warehouse`, {
          productId,
        });
      }
      await this.locations.setHomeInTx(tx, actor, productId, line.warehouseId);
      warehouseId = line.warehouseId;
    } else if (
      storeWarehouseId === undefined &&
      line.warehouseId != null &&
      line.warehouseId !== warehouseId
    ) {
      await this.assertReceivesGoods(tx, line.warehouseId);
      warehouseId = line.warehouseId;
    }
    if (!options.posted) await this.assertNotConfirmed(tx, header.id, warehouseId);
    const binId = await this.draftBinOf(tx, warehouseId, productId);
    const reference = referenceOf(line, converted.factorSnapshot, converted.qtyBase);
    const salePrice = line.salePrice ?? null;
    if (salePrice !== null) assertSalePrice(salePrice);
    const [inserted] = await tx
      .insert(goodsReceiptLines)
      .values({
        receiptId: header.id,
        productId,
        productUnitId: converted.unitId,
        enteredQty,
        factorSnapshot: converted.factorSnapshot,
        qtyBase: converted.qtyBase,
        warehouseId,
        binId,
        ...priceOf(line, enteredQty),
        printedUnitPrice: reference.amount,
        printedPriceFactor: reference.qtyBase,
        salePrice,
        expectedQty,
        checkedAt: expectedQty === null ? sql`now()` : null,
      })
      .returning({ id: goodsReceiptLines.id });
    if (!inserted) throw new Error('receipt line not inserted');
    return inserted.id;
  }

  /** Goods are received into an active warehouse or store hall, never TRANSIT or a vehicle. */
  private async assertReceivesGoods(tx: Tx, warehouseId: number): Promise<void> {
    const target = await this.org.getWarehouse(warehouseId, tx);
    if (!['WHOLESALE', 'STORE'].includes(target.kind) || target.status !== 'ACTIVE') {
      throw new AppError(
        'WAREHOUSE_KIND_NOT_ALLOWED',
        'goods are received into a warehouse or a store',
        { kind: target.kind },
      );
    }
  }

  /**
   * A draft line's shelf: the product's fixed one there while it can take goods (not archived, a
   * shelf), else the receiving area (the posting moves such a line to the sellable «Тавиургүй»
   * shelf, ADR-0115).
   */
  private async draftBinOf(tx: Tx, warehouseId: number, productId: number): Promise<number> {
    const fixedId = (await this.locations.defaultBinOf(warehouseId, [productId], tx)).get(
      productId,
    );
    const fixed = fixedId === undefined ? undefined : await this.bins.get(fixedId, tx);
    return fixed && !fixed.archivedAt && SHELF_TYPES.includes(fixed.type)
      ? fixed.id
      : (await this.bins.systemBin(warehouseId, 'RECEIVING', tx)).id;
  }

  /**
   * Refuses goods for an INACTIVE product (owner 2026-11-30, ADR-0258 #5): 409
   * `RECEIPT_PRODUCT_INACTIVE` naming the first such product by id. `locked` (the posting) reads
   * the status under the catalog's FOR SHARE, held to the commit.
   */
  private async assertActiveProducts(
    tx: Tx,
    productIds: readonly number[],
    locked = false,
  ): Promise<void> {
    const ids = [...new Set(productIds)].sort((a, b) => a - b);
    const rows = locked
      ? await this.catalog.lockStatusesInTx(tx, ids)
      : await this.catalog.getMany(ids, tx);
    const inactive = rows
      .filter((product) => product.status === 'INACTIVE')
      .sort((a, b) => a.id - b.id)[0];
    if (inactive) {
      throw new AppError('RECEIPT_PRODUCT_INACTIVE', `product ${inactive.id} is inactive`, {
        productId: inactive.id,
        sku: inactive.sku,
        name: inactive.name,
      });
    }
  }

  /** An entered quantity in base units; a zero (an expected line not arrived) checks only the unit. */
  private async convert(
    unitId: number,
    enteredQty: Decimal,
    executor: Db | Tx,
  ): Promise<{ productId: number; unitId: number; factorSnapshot: Decimal; qtyBase: Decimal }> {
    if (!enteredQty.isZero()) return this.units.toBase(unitId, enteredQty, executor);
    const unit = (await this.units.describe([unitId], executor)).get(unitId);
    if (!unit) throw notFound('product unit', unitId);
    if (!unit.current) {
      throw new AppError('UNIT_SUPERSEDED', `unit ${unitId} is no longer current`, { id: unitId });
    }
    return {
      productId: unit.productId,
      unitId,
      factorSnapshot: unit.factorToBase,
      qtyBase: new Decimal(0),
    };
  }

  private confirmationsOf(
    executor: Db | Tx,
    receiptId: number,
  ): Promise<(typeof goodsReceiptConfirmations.$inferSelect)[]> {
    return executor
      .select()
      .from(goodsReceiptConfirmations)
      .where(eq(goodsReceiptConfirmations.receiptId, receiptId))
      .orderBy(goodsReceiptConfirmations.warehouseId);
  }

  private async confirmationViews(
    executor: Db | Tx,
    receiptId: number,
  ): Promise<ReceiptConfirmation[]> {
    const rows = await this.confirmationsOf(executor, receiptId);
    // Through the executor: inside a transaction a pooled read would need a second connection.
    const names = await this.userNames.namesOf(
      rows.flatMap((row) => (row.confirmedBy === null ? [] : [row.confirmedBy])),
      executor,
    );
    return rows.map((row) => ({
      warehouseId: row.warehouseId,
      confirmedBy: row.confirmedBy === null ? null : (names.get(row.confirmedBy) ?? null),
      confirmedAt: row.confirmedAt,
    }));
  }

  /** A confirmed warehouse's lines are frozen (ADR-0115) until its keeper withdraws. */
  private async assertNotConfirmed(tx: Tx, receiptId: number, warehouseId: number): Promise<void> {
    const [row] = await tx
      .select({ warehouseId: goodsReceiptConfirmations.warehouseId })
      .from(goodsReceiptConfirmations)
      .where(
        and(
          eq(goodsReceiptConfirmations.receiptId, receiptId),
          eq(goodsReceiptConfirmations.warehouseId, warehouseId),
        ),
      );
    if (row) {
      throw new AppError(
        'RECEIPT_WAREHOUSE_CONFIRMED',
        `receipt ${receiptId} is confirmed in warehouse ${warehouseId}`,
        { receiptId, warehouseId },
      );
    }
  }

  private async linesOf(executor: Db | Tx, receiptId: number): Promise<LineRow[]> {
    return executor
      .select()
      .from(goodsReceiptLines)
      .where(
        and(eq(goodsReceiptLines.receiptId, receiptId), isNull(goodsReceiptLines.supersededAt)),
      )
      .orderBy(goodsReceiptLines.id);
  }

  private async describeLines(
    executor: Db | Tx,
    lines: readonly LineRow[],
    orderDraft = false,
  ): Promise<ReceiptLine[]> {
    const products = new Map(
      (await this.catalog.getMany([...new Set(lines.map((line) => line.productId))], executor)).map(
        (product) => [product.id, product],
      ),
    );
    const units = await this.units.describe(
      [...new Set(lines.map((line) => line.productUnitId))],
      executor,
    );
    // A box can also contain kg. Resolve all eligible units together, without changing the order.
    const pieceUnits = new Map<number, number>();
    if (orderDraft) {
      const boxes = [...units.values()].filter((unit) => unit.uomCode === 'BOX' && !unit.isBase);
      const bases = await this.units.baseUnits(
        boxes.map((unit) => unit.productId),
        executor,
      );
      for (const box of boxes) {
        const base = bases.get(box.productId);
        if (base?.uomCode === 'PCS') pieceUnits.set(box.unitId, base.unitId);
      }
    }
    // Each product's box and base unit, to show a line in boxes (owner 2026-12-17).
    const boxOf = new Map<number, { factor: Decimal; baseUnitName: string }>();
    const unitsOf = await this.units.currentUnits([...products.keys()], executor);
    for (const [productId, current] of unitsOf) {
      const base = current.find((unit) => unit.isBase);
      const box = current.find((unit) => unit.uomCode === 'BOX' && !unit.isBase);
      if (base && box)
        boxOf.set(productId, { factor: box.factorToBase, baseUnitName: base.uomName });
    }
    const barcodeOf = new Map<number, string>();
    for (const code of await this.barcodes.ofUnits(
      [...new Set(lines.map((line) => line.productUnitId))],
      executor,
    )) {
      if (code.isPrimary || !barcodeOf.has(code.productUnitId)) {
        barcodeOf.set(code.productUnitId, code.code);
      }
    }
    const homes = await this.locations.homeOf([...products.keys()], executor);
    const warehouseNames = new Map<number, string>();
    for (const warehouseId of new Set([...lines.map(placeOf), ...homes.values()])) {
      warehouseNames.set(warehouseId, (await this.org.getWarehouse(warehouseId, executor)).name);
    }
    const binCodes = new Map(
      lines.length === 0
        ? []
        : (
            await executor
              .select({ id: bins.id, code: bins.code })
              .from(bins)
              .where(inArray(bins.id, [...new Set(lines.map((line) => line.binId))]))
          ).map((bin) => [bin.id, bin.code]),
    );
    return lines.map((line) => ({
      id: line.id,
      productId: line.productId,
      productSku: products.get(line.productId)?.sku ?? '',
      productName: products.get(line.productId)?.name ?? '',
      productUnitId: line.productUnitId,
      unitName: units.get(line.productUnitId)?.uomName ?? '',
      ...(line.expectedQty !== null && pieceUnits.has(line.productUnitId)
        ? { pieceUnitId: pieceUnits.get(line.productUnitId)! }
        : {}),
      box: boxOf.get(line.productId) ?? null,
      units: (unitsOf.get(line.productId) ?? []).map((unit) => ({
        id: unit.unitId,
        name: unit.uomName,
        factor: unit.factorToBase,
      })),
      barcode: barcodeOf.get(line.productUnitId) ?? null,
      enteredQty: line.enteredQty,
      factorSnapshot: line.factorSnapshot,
      qtyBase: line.qtyBase,
      warehouseId: placeOf(line),
      warehouseName: warehouseNames.get(placeOf(line)) ?? '',
      homeWarehouseName:
        (homes.get(line.productId) ?? placeOf(line)) === placeOf(line)
          ? null
          : (warehouseNames.get(homes.get(line.productId) ?? 0) ?? null),
      binId: line.binId,
      binCode: isAwaited(line) ? '' : (binCodes.get(line.binId) ?? ''),
      lotId: line.lotId,
      weightKg: products.get(line.productId)?.weightKg ?? null,
      salePrice: line.salePrice,
      docUnitPrice: line.docUnitPrice,
      printedUnitPrice: line.printedUnitPrice,
      printedPriceFactor: line.printedPriceFactor,
      docAmount: line.docAmount,
      freeGoods: line.freeGoods,
      discountAmount: null,
      netAmount: null,
      vatAmount: null,
      costAmount: null,
      expectedQty: line.expectedQty,
      checkedAt: line.checkedAt,
      note: line.note,
      awaited: isAwaited(line),
      expectedOn: line.expectedOn,
      arrivedAt: line.arrivedAt,
    }));
  }

  private async lockHeader(tx: Tx, id: number): Promise<ReceiptRow> {
    const [row] = await tx
      .select()
      .from(goodsReceipts)
      .where(eq(goodsReceipts.id, id))
      .for('update');
    if (!row) throw notFound('goods receipt', id);
    return row;
  }

  /** Any holder of the receipt right writes a draft, whatever their warehouse scope (ADR-0099 #2). */
  private async lockDraft(tx: Tx, id: number): Promise<ReceiptRow> {
    const header = await this.lockHeader(tx, id);
    assertDraft(header);
    return header;
  }

  /** The line's receipt header is locked before the line is read again (ADR-0034 #1). */
  private async lockLine(tx: Tx, lineId: number): Promise<{ header: ReceiptRow; line: LineRow }> {
    const [peek] = await tx
      .select({ receiptId: goodsReceiptLines.receiptId })
      .from(goodsReceiptLines)
      .where(eq(goodsReceiptLines.id, lineId));
    if (!peek) throw notFound('receipt line', lineId);
    const header = await this.lockDraft(tx, peek.receiptId);
    const [line] = await tx
      .select()
      .from(goodsReceiptLines)
      .where(eq(goodsReceiptLines.id, lineId));
    if (!line) throw notFound('receipt line', lineId);
    return { header, line };
  }

  private async touch(tx: Tx, id: number): Promise<void> {
    await tx
      .update(goodsReceipts)
      .set({ updatedAt: sql`now()` })
      .where(eq(goodsReceipts.id, id));
  }
}

/** A bigint column read as text by a raw query. */
const int = (value: string) => Number.parseInt(value, 10);

/** What the order's history needs of a receipt line (ADR-0118 #6). */
function lineFacts(line: LineRow) {
  return {
    lineId: line.id,
    productId: line.productId,
    productUnitId: line.productUnitId,
    enteredQty: line.enteredQty,
    qtyBase: line.qtyBase,
    expectedQty: line.expectedQty,
    checkedAt: line.checkedAt,
    note: line.note,
    warehouseId: line.warehouseId,
  };
}

/** The file kind of a delivery note's photo (ADR-0115). */
const NOTE_PHOTO = 'inventory.receipt_note';

/** A day goods are awaited on: a real day, not one already gone. */
function assertComing(field: string, day: string): void {
  if (!isIsoDate(day)) throw invalid(field, 'date', 'a calendar day');
  if (day < businessDate()) throw invalid(field, 'past', 'today or later');
}

/** Only a receipt typed here waits for its goods: an order's or a store's receiving counts them. */
function assertAwaitable(origin: ReceiptOrigin, expectedOn: string): void {
  if (origin === 'ORDER' || origin === 'STORE') {
    throw invalid('expectedOn', 'origin', 'its goods are counted as they arrive');
  }
  assertComing('expectedOn', expectedOn);
}

/** A history row without anything but its kind. */
function emptyChange(kind: IssueRevisionChange['kind']): IssueRevisionChange {
  return {
    kind,
    productSku: '',
    productName: '',
    unitName: '',
    warehouseName: '',
    warehouseNameBefore: null,
    qtyBefore: null,
    qtyAfter: null,
    priceBefore: null,
    priceAfter: null,
  };
}

/** The delivery note's total pieces: null clears, else at least zero with three decimals. */
function noteQtyOf(value: Decimal | null | undefined): Decimal | null {
  if (value === undefined || value === null) return null;
  if (value.isNegative() || value.decimalPlaces() > 3) {
    throw invalid('noteTotalQty', 'qty', 'a quantity of at least zero');
  }
  return value;
}

/** The delivery note's total amount: null clears, else money of at least zero. */
function noteAmountOf(value: Decimal | null | undefined): Decimal | null {
  if (value === undefined || value === null) return null;
  assertMoney('noteTotalAmount', value);
  return value;
}

function assertDraft(header: ReceiptRow): void {
  if (header.status === 'POSTED') {
    throw new AppError('DOC_ALREADY_POSTED', `receipt ${header.id} is posted`, {
      status: header.status,
    });
  }
  if (header.status !== 'DRAFT') {
    throw new AppError('DOC_STATE_INVALID', `receipt ${header.id} is ${header.status}`, {
      status: header.status,
    });
  }
}

/** Prices are cost data (ADR-0033 #8): only a cost holder types them. */
function assertCosts(ctx: AuthContext): void {
  if (!ctx.permissions.has(COSTS)) {
    throw new AppError('FORBIDDEN', 'prices are set by cost holders', { permission: COSTS });
  }
}

/** A new sale price is a price change (ADR-0099 #5): only a price holder types it. */
function assertPrices(ctx: AuthContext): void {
  if (!ctx.permissions.has(PRICES)) {
    throw new AppError('FORBIDDEN', 'sale prices are set by price holders', {
      permission: PRICES,
    });
  }
}

function hasSalePrice(line: ReceiptLineInput): boolean {
  return line.salePrice !== undefined && line.salePrice !== null;
}

/** A warehouse price per base unit: whole tugriks above zero (as `product_prices`). */
function assertSalePrice(value: Decimal): void {
  if (!value.gt(0) || !value.isInteger()) {
    throw invalid('salePrice', 'wholeMnt', 'a whole number of tugriks above zero');
  }
}

/** A discount's value: a percentage in (0, 100] with two decimals, or an amount above zero. */
function assertDiscountValue(discount: ReceiptDiscountRequest, index: number): void {
  const { pct, amount } = discount;
  if ((pct === null) === (amount === null)) {
    throw invalid(`discounts[${index}].amount`, 'oneOf', 'a percentage or an amount');
  }
  if (pct !== null && (!pct.gt(0) || pct.gt(100) || pct.decimalPlaces() > 2)) {
    throw invalid(`discounts[${index}].pct`, 'percent', 'a percentage above 0 and at most 100');
  }
  if (amount !== null && (!amount.gt(0) || amount.decimalPlaces() > 2)) {
    throw invalid(`discounts[${index}].amount`, 'money', 'an amount above zero');
  }
}

/** What the purchase order expected of a line, in a unit of another factor (ADR-0419). */
function expectedIn(line: LineRow, factorSnapshot: Decimal): Decimal | null {
  if (line.expectedQty === null || line.factorSnapshot.eq(factorSnapshot)) return line.expectedQty;
  const expected = line.expectedQty
    .times(line.factorSnapshot)
    .dividedBy(factorSnapshot)
    .toDecimalPlaces(3);
  return expected.gt(0) ? expected : line.expectedQty;
}

/** A confirmed zero contributes nothing to discounts or payables. Keep the original amount in
 * storage so correcting an accidental zero can recover it without granting the keeper cost rights. */
function withoutMissingAmount(line: LineRow): LineRow {
  return line.expectedQty !== null && line.checkedAt !== null && line.qtyBase.isZero()
    ? { ...line, docAmount: null }
    : line;
}

/** The lines' amounts as the allocation takes them: free goods and unpriced lines take none. */
function lineAmounts(lines: readonly LineRow[]): { id: number; amount: Decimal | null }[] {
  return lines.map((line) => ({ id: line.id, amount: line.freeGoods ? null : line.docAmount }));
}

/**
 * Each line's share of the receipt's discounts and each discount in tugriks (ADR-0103);
 * RECEIPT_DISCOUNT_TOO_LARGE when one exceeds its lines.
 */
function sharesOf(
  lines: readonly { id: number; amount: Decimal | null }[],
  discounts: readonly ReceiptDiscountRequest[],
): { shares: Map<number, Decimal>; totals: Decimal[] } {
  try {
    return allocateReceiptDiscounts(lines, discounts);
  } catch (error) {
    if (!(error instanceof ReceiptDiscountError)) throw error;
    throw new AppError('RECEIPT_DISCOUNT_TOO_LARGE', error.message, {
      discount: error.discount.toFixed(2),
      total: error.base.toFixed(2),
      index: error.index,
    });
  }
}

/** `sharesOf` for a draft's view: null while a discount exceeds its lines. */
function trySharesOf(
  lines: readonly { id: number; amount: Decimal | null }[],
  discounts: readonly ReceiptDiscountRequest[],
): { shares: Map<number, Decimal>; totals: Decimal[] } | null {
  try {
    return sharesOf(lines, discounts);
  } catch (error) {
    if (error instanceof AppError) return null;
    throw error;
  }
}

/** The discounts with their tugriks on these amounts (null throughout while one exceeds its lines). */
function discountViews(
  discounts: readonly (ReceiptDiscountRequest & { id: number })[],
  lines: readonly { id: number; amount: Decimal | null }[],
): ReceiptDiscountView[] {
  const totals = trySharesOf(lines, discounts)?.totals ?? null;
  return discounts.map((discount, index) => ({ ...discount, total: totals?.[index] ?? null }));
}

/**
 * The sale prices a posting puts in force, one per product (ADR-0099 #5): two lines of one product
 * (a box and a piece) must not name different prices.
 */
function salePricesOf(lines: readonly LineRow[]): { productId: number; warehousePrice: Decimal }[] {
  const prices = new Map<number, Decimal>();
  for (const line of lines) {
    if (line.salePrice === null) continue;
    const before = prices.get(line.productId);
    if (before && !before.equals(line.salePrice)) {
      throw invalid('salePrice', 'conflict', 'one sale price per product');
    }
    prices.set(line.productId, line.salePrice);
  }
  return [...prices].map(([productId, warehousePrice]) => ({ productId, warehousePrice }));
}

function hasPrice(line: ReceiptLineInput): boolean {
  return (
    (line.printedUnitPrice !== undefined && line.printedUnitPrice !== null) ||
    (line.docUnitPrice !== undefined && line.docUnitPrice !== null) ||
    (line.docAmount !== undefined && line.docAmount !== null) ||
    line.freeGoods === true
  );
}

/**
 * A draft line's price columns from what was typed (ADR-0078 #2): free goods carry no price; a
 * price per unit makes the amount (and follows the quantity later); an amount stays as typed.
 */
function priceOf(
  input: {
    docUnitPrice?: Decimal | null;
    /** Printed reference per entered unit; never changes free-goods accounting. */
    printedUnitPrice?: Decimal | null;
    docAmount?: Decimal | null;
    freeGoods?: boolean;
  },
  enteredQty: Decimal,
): { docUnitPrice: Decimal | null; docAmount: Decimal | null; freeGoods: boolean } {
  if (input.freeGoods) return { docUnitPrice: null, docAmount: null, freeGoods: true };
  if (input.docUnitPrice !== undefined && input.docUnitPrice !== null) {
    assertMoney('docUnitPrice', input.docUnitPrice);
    return {
      docUnitPrice: input.docUnitPrice,
      docAmount: lineAmountOf(input.docUnitPrice, enteredQty),
      freeGoods: false,
    };
  }
  if (input.docAmount !== undefined && input.docAmount !== null) {
    assertMoney('docAmount', input.docAmount);
    return { docUnitPrice: null, docAmount: input.docAmount, freeGoods: false };
  }
  return { docUnitPrice: null, docAmount: null, freeGoods: false };
}

function assertMoney(field: string, value: Decimal): void {
  if (value.isNegative() || value.decimalPlaces() > 2) {
    throw invalid(field, 'money', 'a non-negative amount with at most two decimals');
  }
}

/** Every line at its approved note amount; goods that came at no price are free goods. */
function matchedCosts(lines: readonly LineRow[]): CostLineInput[] {
  return lines.map((line) => {
    const amount = line.docAmount ?? new Decimal(0);
    return amount.isZero() ? { lineId: line.id, freeGoods: true } : { lineId: line.id, amount };
  });
}

/** A costed line's amount as typed: bonus lines are free, a unit price × the entered quantity. */
function lineAmount(cost: CostLineInput, enteredQty: Decimal): Decimal {
  if (cost.freeGoods) return new Decimal(0);
  if (cost.amount) return cost.amount;
  if (cost.unitPrice) return lineAmountOf(cost.unitPrice, enteredQty);
  throw invalid('lines', 'amount', 'an amount or a unit price for every line that is not a bonus');
}

/** A preserved printed numerator/denominator is never rounded into a unit cost. */
interface PrintedBasis {
  amount: Decimal | null;
  qtyBase: Decimal | null;
}
function referenceOf(
  input: {
    printedUnitPrice?: Decimal | null;
    docUnitPrice?: Decimal | null;
    docAmount?: Decimal | null;
  },
  factorSnapshot: Decimal,
  qtyBase: Decimal,
): PrintedBasis {
  const unit = input.printedUnitPrice ?? input.docUnitPrice;
  if (unit !== undefined && unit !== null) {
    assertPrintedPrice(unit);
    return { amount: unit, qtyBase: factorSnapshot };
  }
  if (input.docAmount !== undefined && input.docAmount !== null && qtyBase.gt(0)) {
    assertPrintedPrice(input.docAmount);
    return { amount: input.docAmount, qtyBase };
  }
  return { amount: null, qtyBase: null };
}
function printedBasisOf(
  line: Pick<
    LineRow,
    | 'printedUnitPrice'
    | 'printedPriceFactor'
    | 'docUnitPrice'
    | 'docAmount'
    | 'freeGoods'
    | 'factorSnapshot'
    | 'qtyBase'
  >,
): PrintedBasis {
  if (line.printedUnitPrice !== null && line.printedPriceFactor !== null)
    return { amount: line.printedUnitPrice, qtyBase: line.printedPriceFactor };
  // Legacy free rows did not preserve a printed reference: accounting zero proves no price.
  return line.freeGoods
    ? { amount: null, qtyBase: null }
    : referenceOf(line, line.factorSnapshot, line.qtyBase);
}
function sameMoney(one: Decimal | null, two: Decimal | null): boolean {
  return one === null ? two === null : two !== null && one.eq(two);
}

/** Only a changed invoice field replaces the basis, never a full DTO echoed by a later edit. */
function draftPrintedBasis(
  line: LineRow,
  patch: ReceiptLinePatch,
  qtyBase: Decimal,
  factor: Decimal,
): PrintedBasis {
  const prior = printedBasisOf(line);
  const sameUnit = factor.eq(line.factorSnapshot);
  // A corrected quantity under an unchanged amount is another price per unit (ADR-0384 #4): a
  // reference made of the amount follows it. A count of what arrived keeps the invoice's ratio.
  if (
    patch.enteredQty !== undefined &&
    patch.printedUnitPrice === undefined &&
    (patch.docUnitPrice === undefined || patch.docUnitPrice === null) &&
    (patch.docAmount === undefined || sameMoney(patch.docAmount, line.docAmount)) &&
    patch.freeGoods !== true &&
    !line.freeGoods &&
    line.docUnitPrice === null &&
    line.docAmount !== null &&
    qtyBase.gt(0) &&
    !qtyBase.eq(line.qtyBase) &&
    sameMoney(prior.amount, line.docAmount) &&
    sameMoney(prior.qtyBase, line.qtyBase)
  ) {
    return referenceOf({ docAmount: line.docAmount }, factor, qtyBase);
  }
  if (
    patch.printedUnitPrice !== undefined &&
    (!sameUnit || !sameMoney(patch.printedUnitPrice, line.printedUnitPrice))
  ) {
    return referenceOf({ printedUnitPrice: patch.printedUnitPrice }, factor, qtyBase);
  }
  // Unit price is the effective source when both draft monetary fields are supplied (priceOf).
  if (patch.docUnitPrice !== undefined && patch.docUnitPrice !== null) {
    return sameUnit && sameMoney(patch.docUnitPrice, line.docUnitPrice)
      ? prior
      : referenceOf({ docUnitPrice: patch.docUnitPrice }, factor, qtyBase);
  }
  if (patch.docAmount !== undefined && patch.docAmount !== null) {
    // The same amount typed over a price per unit, for a corrected quantity, is another price per
    // unit too (ADR-0384 #4): 500 kg at 2,000 corrected to 20 bags for the same money.
    const overUnitPrice =
      patch.enteredQty !== undefined &&
      line.docUnitPrice !== null &&
      qtyBase.gt(0) &&
      !qtyBase.eq(line.qtyBase);
    return sameMoney(patch.docAmount, line.docAmount) && !overUnitPrice
      ? prior
      : referenceOf({ docAmount: patch.docAmount }, factor, qtyBase);
  }
  // Explicitly clearing a paid price clears its source; null free-goods fields are ordinary echoes.
  if (
    !line.freeGoods &&
    patch.freeGoods !== true &&
    (patch.docUnitPrice !== undefined || patch.docAmount !== undefined) &&
    (line.docUnitPrice !== null || line.docAmount !== null)
  ) {
    return { amount: null, qtyBase: null };
  }
  return prior;
}

function firstPrintedBasis(line: LineRow, cost: CostLineInput): PrintedBasis {
  const prior = printedBasisOf(line);
  // A known bonus reference is independent from (and cannot be changed by) its zero book cost.
  if ((line.freeGoods && prior.amount !== null) || cost.freeGoods) {
    return prior.amount !== null
      ? prior
      : referenceOf({ printedUnitPrice: cost.printedUnitPrice }, line.factorSnapshot, line.qtyBase);
  }
  // The accountant may correct a paid invoice on the first price check. An unchanged rounded
  // unit/amount from the form preserves the original exact ratio instead of becoming a new one.
  // Amount takes precedence when both are supplied, matching lineAmount's actual book amount.
  if (cost.amount !== undefined) {
    return sameMoney(cost.amount, line.docAmount)
      ? prior
      : referenceOf({ docAmount: cost.amount }, line.factorSnapshot, line.qtyBase);
  }
  if (cost.unitPrice !== undefined) {
    const displayedUnit =
      line.docUnitPrice ??
      (line.docAmount !== null && line.enteredQty.gt(0)
        ? line.docAmount.div(line.enteredQty).toDecimalPlaces(2)
        : null);
    return sameMoney(cost.unitPrice, displayedUnit)
      ? prior
      : referenceOf({ docUnitPrice: cost.unitPrice }, line.factorSnapshot, line.qtyBase);
  }
  return prior.amount !== null
    ? prior
    : referenceOf({ printedUnitPrice: cost.printedUnitPrice }, line.factorSnapshot, line.qtyBase);
}
function ratioFacts(basis: PrintedBasis) {
  return {
    printedUnitPriceBase:
      basis.amount !== null && basis.qtyBase !== null ? basis.amount.div(basis.qtyBase) : null,
    printedPriceAmount: basis.amount,
    printedPriceQtyBase: basis.qtyBase,
  };
}

function assertPrintedPrice(value: Decimal): void {
  if (
    !value.isFinite() ||
    value.isNegative() ||
    value.decimalPlaces() > 2 ||
    value.gt('999999999999.99')
  ) {
    throw invalid(
      'printedUnitPrice',
      'money',
      'a finite non-negative printed price with at most two decimals',
    );
  }
}
