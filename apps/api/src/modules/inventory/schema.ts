import {
  ADJUSTMENT_REASON_CODES,
  COUNT_PARTICIPANT_RATINGS,
  RECEIPT_ORIGINS,
  STORE_RECEIVING_STATUSES,
  STORE_RECEIVING_BATCH_STATUSES,
  STORE_RECEIVING_CORRECTION_KINDS,
  STORE_RECEIVING_DELETE_REASONS,
  RECEIPT_PAYMENT_METHODS,
  BIN_TYPES,
  SELLABLE_BIN_TYPES,
  STOCK_DOC_TYPES,
  TRANSFER_ORIGINS,
  TRANSFER_STATUSES,
  USER_BIN_TYPES,
  ISSUE_RECIPIENT_KINDS,
  ISSUE_STATUSES,
} from '@tugeel/shared/inventory';
import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { cost, factor, jsonValue, money, percent, qty } from '../../common/db/types';
import { productUnits, products } from '../catalog/schema';
import { files, roles, users, warehouses } from '../identity/schema';
import { customers, suppliers } from '../partners/schema';

// Tables owned by the inventory module (docs/architecture.md §4, §5.1, §5.3; docs/modules/inventory.md;
// ADR-0007, ADR-0019, ADR-0033, ADR-0034). The ledger, the valuation history and the partitioned
// snapshots have hand-written DDL (migration 0006_inventory_ledger) and live in ./ledger.schema.ts,
// which the schema aggregator does not export (ESLint G2). Migration 0005_inventory adds by hand the
// bin guard trigger, NULLS NOT DISTINCT on the active-reservation key, fillfactor and REVOKEs.

const id = () => bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity();
const ref = (name: string) => bigint(name, { mode: 'number' });
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp('updated_at', { withTimezone: true }).notNull().defaultNow();
const userRef = (name: string) => ref(name).references(() => users.id);
const zero = sql`0`;

/** `column IN ('A', 'B')` for an enum list, written into CHECK constraints. */
const inList = (column: AnyPgColumn, values: readonly string[]) =>
  sql`${column} IN (${sql.raw(values.map((value) => `'${value}'`).join(', '))})`;

export const BIN_STATUSES = ['ACTIVE', 'COUNTING'] as const;
export const RECEIPT_STATUSES = ['DRAFT', 'POSTED', 'CANCELLED'] as const;
export const COSTING_STATUSES = ['PENDING', 'COSTED'] as const;
export const BIN_MOVE_STATUSES = ['DRAFT', 'POSTED'] as const;
export const ADJUSTMENT_STATUSES = ['DRAFT', 'SUBMITTED', 'POSTED', 'CANCELLED'] as const;
export { ISSUE_STATUSES };
export const STOCKTAKE_STATUSES = ['DRAFT', 'COUNTING', 'REVIEW', 'APPROVED', 'CANCELLED'] as const;
/** A shelf count (ADR-0038) or a product count by the staff's phones (ADR-0176). */
export const STOCKTAKE_KINDS = ['SHELF', 'PRODUCT'] as const;
/** How a product count's list was called up (ADR-0176 #1). */
export const COUNT_SCOPE_MODES = ['ALL', 'SCANNED', 'SEGMENT', 'SUPPLIER', 'CATEGORY'] as const;
/** What approval does with a listed product nobody counted (ADR-0176 #6). */
export const COUNT_UNCOUNTED_MODES = ['ZERO', 'LEAVE'] as const;
/** Who a count difference is booked against (the goods issues' kinds, ADR-0117). */
export const COUNT_PARTY_KINDS = ['USER', 'CUSTOMER', 'SUPPLIER', 'OTHER'] as const;
export const RESERVATION_STATUSES = ['ACTIVE', 'CONSUMED', 'RELEASED'] as const;
export const RECONCILIATION_STATUSES = ['OK', 'DRIFT'] as const;

/**
 * Bins (§5.1). The code is the text of the shelf label (normalised, unique per warehouse); system
 * bins exist once per warehouse and type; `sellable` follows the type. A stocktake sets the bins it
 * counts to COUNTING and names itself in `locked_by_stocktake_id`. A trigger keeps warehouse, code,
 * type and the system flag fixed; a bin that was never used may be deleted, a used one is archived.
 */
export const bins = pgTable(
  'bins',
  {
    id: id(),
    warehouseId: ref('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    code: text('code').notNull(),
    name: text('name'),
    type: text('type', { enum: BIN_TYPES }).notNull(),
    sellable: boolean('sellable')
      .notNull()
      .generatedAlwaysAs(
        sql.raw(`"type" IN (${SELLABLE_BIN_TYPES.map((t) => `'${t}'`).join(', ')})`),
      ),
    status: text('status', { enum: BIN_STATUSES }).notNull().default('ACTIVE'),
    lockedByStocktakeId: ref('locked_by_stocktake_id').references((): AnyPgColumn => stocktakes.id),
    isSystem: boolean('is_system').notNull().default(false),
    pickSequence: integer('pick_sequence'),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('bins_warehouse_code_key').on(t.warehouseId, t.code),
    // The target of composite foreign keys: a bin is always used together with its warehouse.
    unique('bins_warehouse_id_key').on(t.warehouseId, t.id),
    uniqueIndex('bins_one_system_type')
      .on(t.warehouseId, t.type)
      .where(sql`${t.isSystem}`),
    check(
      'bins_code',
      sql`length(${t.code}) BETWEEN 1 AND 32 AND ${t.code} ~ '^[A-Z0-9][A-Z0-9._/-]*$'`,
    ),
    check('bins_type', inList(t.type, BIN_TYPES)),
    // People create shelves; every other type is a system bin.
    check('bins_system_type', sql`${t.isSystem} = NOT (${inList(t.type, USER_BIN_TYPES)})`),
    check('bins_status', inList(t.status, BIN_STATUSES)),
    check(
      'bins_counting_lock',
      sql`(${t.status} = 'COUNTING') = (${t.lockedByStocktakeId} IS NOT NULL)`,
    ),
    check(
      'bins_archived_idle',
      sql`NOT (${t.archivedAt} IS NOT NULL AND ${t.status} = 'COUNTING')`,
    ),
    check('bins_name', sql`${t.name} IS NULL OR length(${t.name}) BETWEEN 1 AND 100`),
  ],
);

/**
 * Where a product lives in a warehouse (owner, 2026-10-11): one home warehouse per product (the
 * only wholesale warehouse it may be received into, ADR-0033), its fixed shelf there and the
 * low-stock levels. The fixed bin must belong to the same warehouse (composite key).
 */
export const productLocations = pgTable(
  'product_locations',
  {
    id: id(),
    warehouseId: ref('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    productId: ref('product_id')
      .notNull()
      .references(() => products.id),
    isHome: boolean('is_home').notNull().default(false),
    defaultBinId: ref('default_bin_id'),
    minQty: qty('min_qty'),
    maxQty: qty('max_qty'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('product_locations_key').on(t.warehouseId, t.productId),
    uniqueIndex('product_locations_one_home')
      .on(t.productId)
      .where(sql`${t.isHome}`),
    index('product_locations_product_idx').on(t.productId),
    foreignKey({
      name: 'product_locations_default_bin_fk',
      columns: [t.warehouseId, t.defaultBinId],
      foreignColumns: [bins.warehouseId, bins.id],
    }),
    check(
      'product_locations_levels',
      sql`(${t.minQty} IS NULL OR ${t.minQty} >= 0) AND (${t.maxQty} IS NULL OR ${t.maxQty} >= 0)
        AND (${t.minQty} IS NULL OR ${t.maxQty} IS NULL OR ${t.minQty} <= ${t.maxQty})`,
    ),
  ],
);

/** Lots (ADR-0019): empty until a product tracks lots; `lot_id` is already on every stock table. */
export const lots = pgTable(
  'lots',
  {
    id: id(),
    productId: ref('product_id')
      .notNull()
      .references(() => products.id),
    lotNo: text('lot_no').notNull(),
    expiryDate: date('expiry_date', { mode: 'string' }),
    supplierRef: text('supplier_ref'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('lots_product_lot_key').on(t.productId, t.lotNo),
    check('lots_lot_no', sql`length(${t.lotNo}) BETWEEN 1 AND 50`),
  ],
);

/**
 * Warehouse balances (§5.3, D2): on hand, the sellable part, reserved and the moving average.
 * `reserved` may exceed `sellable_on_hand` after a shortage posting, so no CHECK ties them.
 * Written only by StockPostingService (and ReservationService for `reserved`, delivery 2).
 */
export const warehouseStock = pgTable(
  'warehouse_stock',
  {
    id: id(),
    warehouseId: ref('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    productId: ref('product_id')
      .notNull()
      .references(() => products.id),
    lotId: ref('lot_id').references(() => lots.id),
    onHand: qty('on_hand').notNull().default(zero),
    sellableOnHand: qty('sellable_on_hand').notNull().default(zero),
    reserved: qty('reserved').notNull().default(zero),
    avgCost: cost('avg_cost').notNull().default(zero),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('warehouse_stock_key').on(t.warehouseId, t.productId, t.lotId).nullsNotDistinct(),
    index('warehouse_stock_product_idx').on(t.productId),
    // ADR-0341: a balance may go below zero (owner 2026-12-11); a reservation never does.
    check('warehouse_stock_reserved_nonneg', sql`${t.reserved} >= 0`),
    check('warehouse_stock_avg_cost', sql`${t.avgCost} >= 0`),
  ],
);

/** Bin balances (§5.3), written only by StockPostingService. */
export const binStock = pgTable(
  'bin_stock',
  {
    id: id(),
    warehouseId: ref('warehouse_id').notNull(),
    binId: ref('bin_id').notNull(),
    productId: ref('product_id')
      .notNull()
      .references(() => products.id),
    lotId: ref('lot_id').references(() => lots.id),
    onHand: qty('on_hand').notNull().default(zero),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('bin_stock_key').on(t.warehouseId, t.binId, t.productId, t.lotId).nullsNotDistinct(),
    index('bin_stock_product_idx').on(t.productId),
    foreignKey({
      name: 'bin_stock_bin_fk',
      columns: [t.warehouseId, t.binId],
      foreignColumns: [bins.warehouseId, bins.id],
    }),
    // ADR-0341: no CHECK on `on_hand`: a shelf may go below zero.
  ],
);

/**
 * Warehouse-level reservations of order lines (§5.3; ReservationService arrives in delivery 2).
 * Migration 0005 makes the active key NULLS NOT DISTINCT by hand (ADR-0019).
 */
export const stockReservations = pgTable(
  'stock_reservations',
  {
    id: id(),
    warehouseId: ref('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    productId: ref('product_id')
      .notNull()
      .references(() => products.id),
    lotId: ref('lot_id').references(() => lots.id),
    docType: text('doc_type', { enum: STOCK_DOC_TYPES }).notNull(),
    docId: ref('doc_id').notNull(),
    docLineId: ref('doc_line_id').notNull(),
    qtyBase: qty('qty_base').notNull(),
    status: text('status', { enum: RESERVATION_STATUSES }).notNull().default('ACTIVE'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('stock_reservations_active_key')
      .on(t.docType, t.docLineId, t.lotId)
      .where(sql`${t.status} = 'ACTIVE'`),
    index('stock_reservations_stock_idx')
      .on(t.warehouseId, t.productId)
      .where(sql`${t.status} = 'ACTIVE'`),
    check('stock_reservations_qty', sql`${t.qtyBase} > 0`),
    check('stock_reservations_doc_type', inList(t.docType, STOCK_DOC_TYPES)),
    check('stock_reservations_status', inList(t.status, RESERVATION_STATUSES)),
  ],
);

/** Columns every stock document header shares (ADR-0034): a number and dates only once posted. */
const postingColumns = () => ({
  number: text('number'),
  effectiveDate: date('effective_date', { mode: 'string' }),
  postedAt: timestamp('posted_at', { withTimezone: true }),
  postedBy: userRef('posted_by'),
  createdBy: userRef('created_by'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** Line columns of a quantity entered in a product unit (ADR-0008 #2). */
const lineQtyColumns = () => ({
  productId: ref('product_id')
    .notNull()
    .references(() => products.id),
  productUnitId: ref('product_unit_id')
    .notNull()
    .references(() => productUnits.id),
  enteredQty: qty('entered_qty').notNull(),
  factorSnapshot: factor('factor_snapshot').notNull(),
  qtyBase: qty('qty_base').notNull(),
  lotId: ref('lot_id').references(() => lots.id),
});

/**
 * Goods receipts (GR-, ADR-0033, ADR-0078, ADR-0099): one supplier delivery note, counted and posted
 * at once into each line's bin; the lines may lie in several wholesale warehouses (each its product's
 * home). The delivery note's prices may be typed on the draft lines; the keepers confirm the
 * counted quantities per warehouse (the last confirmation posts) and the accountant then confirms
 * the prices, which costs the receipt (ADR-0115). The cost history lives in
 * stock_valuation_adjustments; the payment method and account are facts for the books.
 */
export const goodsReceipts = pgTable(
  'goods_receipts',
  {
    id: id(),
    supplierId: ref('supplier_id')
      .notNull()
      .references(() => suppliers.id),
    /** The supplier's delivery note (падаан) number and date. */
    supplierDocNo: text('supplier_doc_no'),
    supplierDocDate: date('supplier_doc_date', { mode: 'string' }),
    status: text('status', { enum: RECEIPT_STATUSES }).notNull().default('DRAFT'),
    costingStatus: text('costing_status', { enum: COSTING_STATUSES }),
    costingVersion: integer('costing_version').notNull().default(0),
    costedAt: timestamp('costed_at', { withTimezone: true }),
    costedBy: userRef('costed_by'),
    note: text('note'),
    /** How the delivery is paid (ADR-0078); the payable or the voucher is the books' business. */
    paymentMethod: text('payment_method', { enum: RECEIPT_PAYMENT_METHODS })
      .notNull()
      .default('CREDIT'),
    /** The finance module's cash box or bank account for CASH / BANK (no FK: inventory cannot
     * depend on finance; checked through the RECEIPT_MONEY_ACCOUNTS hook). */
    moneyAccountId: integer('money_account_id'),
    /** The account the bill credits, its code in the chart; null: the payable's own (ADR-0154). */
    counterAccountCode: text('counter_account_code'),
    /** VAT inside the delivery-note prices: the company rate when both sides pay VAT, else 0. */
    vatRatePct: percent('vat_rate_pct').notNull().default(zero),
    /** The delivery note's total pieces (Σ base quantity), checked at the last confirmation. */
    noteTotalQty: qty('note_total_qty'),
    /** The delivery note's total amount, checked within 1₮ at the accountant's price check. */
    noteTotalAmount: money('note_total_amount'),
    /** An optional photo of the delivery note (file kind `inventory.receipt_note`). */
    notePhotoFileId: ref('note_photo_file_id').references(() => files.id),
    /** MANUAL (the window), IMPORT (a sheet) or ORDER (a purchase order's arrival, ADR-0115). */
    origin: text('origin', { enum: RECEIPT_ORIGINS }).notNull().default('MANUAL'),
    /** The purchase order's number of an ORDER receipt (procurement owns the link). */
    originRef: text('origin_ref'),
    /**
     * The day the goods are expected when they come later than the receipt (ADR-0421); NULL: they
     * are here. Its posting puts the lines in TRANSIT until their arrival is confirmed.
     */
    expectedOn: date('expected_on', { mode: 'string' }),
    ...postingColumns(),
  },
  (t) => [
    unique('goods_receipts_number_key').on(t.number),
    index('goods_receipts_status_idx').on(t.status, t.id),
    index('goods_receipts_supplier_idx').on(t.supplierId, t.id),
    index('goods_receipts_costing_idx')
      .on(t.id)
      .where(sql`${t.status} = 'POSTED' AND ${t.costingStatus} = 'PENDING'`),
    check('goods_receipts_status', inList(t.status, RECEIPT_STATUSES)),
    check(
      'goods_receipts_posted',
      // A receipt has its number from the first save (ADR-0153): a draft may carry one, a posted
      // receipt must.
      sql`(${t.status} = 'POSTED') = (${t.postedAt} IS NOT NULL
        AND ${t.effectiveDate} IS NOT NULL AND ${t.costingStatus} IS NOT NULL)
        AND (${t.status} <> 'POSTED' OR ${t.number} IS NOT NULL)`,
    ),
    check(
      'goods_receipts_costing',
      sql`(${t.costingStatus} IS NULL OR ${inList(t.costingStatus, COSTING_STATUSES)})
        AND ${t.costingVersion} >= 0
        AND (${t.costingVersion} = 0) = (${t.costedAt} IS NULL)
        AND (${t.costingStatus} = 'COSTED') = (${t.costingVersion} > 0)`,
    ),
    check('goods_receipts_payment_method', inList(t.paymentMethod, RECEIPT_PAYMENT_METHODS)),
    check(
      'goods_receipts_money_account',
      sql`${t.paymentMethod} <> 'CREDIT' OR ${t.moneyAccountId} IS NULL`,
    ),
    check('goods_receipts_vat_rate', sql`${t.vatRatePct} >= 0 AND ${t.vatRatePct} < 100`),
    check('goods_receipts_origin', inList(t.origin, RECEIPT_ORIGINS)),
    check(
      'goods_receipts_note_totals',
      sql`(${t.noteTotalQty} IS NULL OR ${t.noteTotalQty} >= 0)
        AND (${t.noteTotalAmount} IS NULL OR ${t.noteTotalAmount} >= 0)
        AND (${t.originRef} IS NULL OR length(${t.originRef}) BETWEEN 1 AND 50)`,
    ),
    check(
      'goods_receipts_texts',
      sql`(${t.supplierDocNo} IS NULL OR length(${t.supplierDocNo}) BETWEEN 1 AND 50)
        AND (${t.note} IS NULL OR length(${t.note}) BETWEEN 1 AND 500)`,
    ),
  ],
);

export const goodsReceiptLines = pgTable(
  'goods_receipt_lines',
  {
    id: id(),
    receiptId: ref('receipt_id')
      .notNull()
      .references(() => goodsReceipts.id),
    ...lineQtyColumns(),
    /**
     * Where the line's goods lie: its product's home or the place chosen on it (ADR-0099 #1,
     * ADR-0412); TRANSIT while they are awaited (ADR-0421, `arrivalWarehouseId`).
     */
    warehouseId: ref('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    /** Destination bin in the line's warehouse (checked by the service and at posting). */
    binId: ref('bin_id')
      .notNull()
      .references(() => bins.id),
    /** The delivery note's price per entered unit, when that is what was typed (ADR-0078). */
    docUnitPrice: money('doc_unit_price'),
    /** Printed reference for supplier sale pricing, including free goods (ADR-0246). */
    printedUnitPrice: money('printed_unit_price'),
    /** Exact base-quantity denominator of the printed reference, preserved across unit changes. */
    printedPriceFactor: factor('printed_price_factor'),
    /** The delivery note's line amount, VAT included as printed; NULL until a price is typed. */
    docAmount: money('doc_amount'),
    /** Free goods (бонус): costed at zero. */
    freeGoods: boolean('free_goods').notNull().default(false),
    /** A new warehouse price per base unit (whole MNT, VAT included), put in force by the posting
     * from its business date (ADR-0099 #5); typed by price holders only. */
    salePrice: money('sale_price'),
    /** What the purchase order expected, in the entered unit; NULL on a line not on the order. */
    expectedQty: qty('expected_qty'),
    /** When the keeper checked the arrived quantity (ADR-0115); NULL while it waits for a check. */
    checkedAt: timestamp('checked_at', { withTimezone: true }),
    /** The keeper's note on a difference between the expected and the arrived quantity (ADR-0118 #5). */
    note: text('note'),
    /** Set when an edit of the posted receipt replaced this line (ADR-0336): kept as history only. */
    supersededAt: timestamp('superseded_at', { withTimezone: true }),
    supersededBy: userRef('superseded_by'),
    /** The day the goods are awaited on, or were until they arrived (ADR-0421); NULL: never awaited. */
    expectedOn: date('expected_on', { mode: 'string' }),
    /** Where awaited goods go when they arrive; set exactly while the line lies in TRANSIT. */
    arrivalWarehouseId: ref('arrival_warehouse_id').references(() => warehouses.id),
    /** When awaited goods were confirmed here, and by whom. */
    arrivedAt: timestamp('arrived_at', { withTimezone: true }),
    arrivedBy: userRef('arrived_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('goods_receipt_lines_receipt_idx').on(t.receiptId, t.id),
    index('goods_receipt_lines_awaited_idx')
      .on(t.expectedOn, t.receiptId)
      .where(sql`${t.arrivalWarehouseId} IS NOT NULL AND ${t.supersededAt} IS NULL`),
    check(
      'goods_receipt_lines_awaited',
      sql`(${t.arrivalWarehouseId} IS NULL OR (${t.expectedOn} IS NOT NULL AND ${t.arrivedAt} IS NULL))
        AND (${t.arrivedAt} IS NULL OR ${t.expectedOn} IS NOT NULL)`,
    ),
    check(
      'goods_receipt_lines_note',
      sql`${t.note} IS NULL OR length(${t.note}) BETWEEN 1 AND 500`,
    ),
    index('goods_receipt_lines_warehouse_idx').on(t.warehouseId, t.receiptId),
    index('goods_receipt_lines_product_idx').on(t.productId, t.id),
    check(
      'goods_receipt_lines_sale_price',
      sql`${t.salePrice} IS NULL OR (${t.salePrice} > 0 AND ${t.salePrice} = trunc(${t.salePrice}))`,
    ),
    // Zero means «ирээгүй»: only a line the purchase order expected may arrive empty (ADR-0115).
    check(
      'goods_receipt_lines_qty',
      sql`${t.enteredQty} >= 0 AND ${t.qtyBase} >= 0 AND (${t.enteredQty} = 0) = (${t.qtyBase} = 0)
        AND (${t.enteredQty} > 0 OR ${t.expectedQty} IS NOT NULL)
        AND (${t.expectedQty} IS NULL OR ${t.expectedQty} > 0)`,
    ),
    check(
      'goods_receipt_lines_printed_price_basis',
      sql`(${t.printedUnitPrice} IS NULL) = (${t.printedPriceFactor} IS NULL)
        AND (${t.printedPriceFactor} IS NULL OR (${t.printedPriceFactor} > 0 AND ${t.printedPriceFactor} < 'Infinity'::numeric))`,
    ),
    check(
      'goods_receipt_lines_printed_price',
      sql`${t.printedUnitPrice} IS NULL OR (${t.printedUnitPrice} >= 0 AND ${t.printedUnitPrice} < 'Infinity'::numeric)`,
    ),
    check(
      'goods_receipt_lines_price',
      sql`(${t.docAmount} IS NULL OR ${t.docAmount} >= 0)
        AND (${t.docUnitPrice} IS NULL OR (${t.docUnitPrice} >= 0 AND ${t.docAmount} IS NOT NULL))
        AND NOT (${t.freeGoods} AND ${t.docAmount} IS NOT NULL)`,
    ),
  ],
);

/**
 * A keeper's confirmation of a receipt's lines in one warehouse (ADR-0115): the lines there are
 * frozen; the last warehouse's confirmation posts the receipt.
 */
export const goodsReceiptConfirmations = pgTable(
  'goods_receipt_confirmations',
  {
    receiptId: ref('receipt_id')
      .notNull()
      .references(() => goodsReceipts.id),
    warehouseId: ref('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    confirmedBy: userRef('confirmed_by'),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.receiptId, t.warehouseId] })],
);

/** What a receipt's discount applies to (ADR-0103). */
export const RECEIPT_DISCOUNT_KINDS = ['LINES', 'NOTE'] as const;

/**
 * A receipt's discounts (ADR-0103): on chosen lines, or on the whole note (at most one), a
 * percentage or an amount. Line discounts come first, the note's on what remains; the shares land
 * on each costing version (stock_valuation_adjustments.discount_amount).
 */
export const goodsReceiptDiscounts = pgTable(
  'goods_receipt_discounts',
  {
    id: id(),
    receiptId: ref('receipt_id')
      .notNull()
      .references(() => goodsReceipts.id),
    kind: text('kind', { enum: RECEIPT_DISCOUNT_KINDS }).notNull(),
    pct: percent('pct'),
    amount: money('amount'),
    /** A NOTE discount on the lines before their own discounts (ADR-0374); never on LINES. */
    onGross: boolean('on_gross').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    index('goods_receipt_discounts_receipt_idx').on(t.receiptId, t.id),
    uniqueIndex('goods_receipt_discounts_note_key')
      .on(t.receiptId)
      .where(sql`${t.kind} = 'NOTE'`),
    check('goods_receipt_discounts_kind', inList(t.kind, RECEIPT_DISCOUNT_KINDS)),
    check(
      'goods_receipt_discounts_value',
      sql`(${t.pct} IS NULL) <> (${t.amount} IS NULL)
        AND (${t.pct} IS NULL OR (${t.pct} > 0 AND ${t.pct} <= 100))
        AND (${t.amount} IS NULL OR ${t.amount} > 0)`,
    ),
    check('goods_receipt_discounts_on_gross', sql`${t.kind} = 'NOTE' OR NOT ${t.onGross}`),
  ],
);

/** The lines a LINES discount applies to; a deleted line leaves its discounts. */
export const goodsReceiptDiscountLines = pgTable(
  'goods_receipt_discount_lines',
  {
    discountId: ref('discount_id')
      .notNull()
      .references(() => goodsReceiptDiscounts.id, { onDelete: 'cascade' }),
    lineId: ref('line_id')
      .notNull()
      .references(() => goodsReceiptLines.id, { onDelete: 'cascade' }),
  },
  (t) => [
    primaryKey({ columns: [t.discountId, t.lineId] }),
    index('goods_receipt_discount_lines_line_idx').on(t.lineId),
  ],
);

export {
  STORE_RECEIVING_STATUSES,
  STORE_RECEIVING_BATCH_STATUSES,
  STORE_RECEIVING_CORRECTION_KINDS,
};

/**
 * A day's receiving at one supermarket place (ADR-0307): the floor organizer opens it with the day,
 * the STORE warehouse and a note; the sellers then enter each supplier's goods into it, one store
 * receiving per delivery note (`store_receivings.batch_id`; a supplier may bring several, ADR-0403),
 * and the organizer matches each supplier
 * against its delivery note («Тулгасан»), which posts that supplier's receipt.
 */
export const storeReceivingBatches = pgTable(
  'store_receiving_batches',
  {
    id: id(),
    warehouseId: ref('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    /** The business day of the deliveries (Asia/Ulaanbaatar). */
    businessDate: date('business_date', { mode: 'string' }).notNull(),
    note: text('note'),
    status: text('status', { enum: STORE_RECEIVING_BATCH_STATUSES }).notNull().default('OPEN'),
    createdBy: userRef('created_by'),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    closedBy: userRef('closed_by'),
    /** Out of the everyday list (ADR-0403): a finished day the organizer put into the archive. */
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    archivedBy: userRef('archived_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('store_receiving_batches_status_idx').on(t.status, t.id),
    index('store_receiving_batches_warehouse_idx').on(t.warehouseId, t.id),
    check('store_receiving_batches_status', inList(t.status, STORE_RECEIVING_BATCH_STATUSES)),
    check('store_receiving_batches_closed', sql`(${t.status} = 'OPEN') = (${t.closedAt} IS NULL)`),
    check(
      'store_receiving_batches_archived',
      sql`${t.archivedAt} IS NULL OR ${t.status} <> 'OPEN'`,
    ),
    check(
      'store_receiving_batches_note',
      sql`${t.note} IS NULL OR length(${t.note}) BETWEEN 1 AND 500`,
    ),
  ],
);

/**
 * Who receives goods at a supermarket place (ADR-0403): the positions the organizer named for it. A
 * place with no row is open to every seller who may receive; one with rows only to people holding
 * one of them. The organizers and the readers of costs and price alerts are never held back.
 */
export const storeReceivingHallRoles = pgTable(
  'store_receiving_hall_roles',
  {
    warehouseId: ref('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    roleId: ref('role_id')
      .notNull()
      .references(() => roles.id, { onDelete: 'cascade' }),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.warehouseId, t.roleId] }),
    index('store_receiving_hall_roles_role_idx').on(t.roleId),
  ],
);

/**
 * A supermarket seller's receiving of one supplier delivery note at the store (ADR-0272): the
 * supplier, the scanned products with the note's quantities and prices, and a photo of the note.
 * OPEN while the seller enters it, SUBMITTED for the floor organizer's review (who may return it to
 * OPEN with a reason), APPROVED once the organizer approves it, which creates and posts a goods
 * receipt into the store warehouse (`receipt_id`). Nothing here moves stock or money before that.
 */
export const storeReceivings = pgTable(
  'store_receivings',
  {
    id: id(),
    /** The STORE warehouse the goods arrive at. */
    warehouseId: ref('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    /**
     * Null only in a day's receiving (ADR-0307 as amended 2026-12-09): the goods scanned whose
     * product has no main supplier wait there until someone moves them to a supplier.
     */
    supplierId: ref('supplier_id').references(() => suppliers.id),
    status: text('status', { enum: STORE_RECEIVING_STATUSES }).notNull().default('OPEN'),
    /** The supplier's delivery note (падаан) number, when it has one. */
    supplierDocNo: text('supplier_doc_no'),
    note: text('note'),
    /** The photo of the delivery note (file kind `inventory.receipt_note`); required to submit. */
    notePhotoFileId: ref('note_photo_file_id').references(() => files.id),
    /** Why the organizer returned it to the seller; cleared at the next submit. */
    returnNote: text('return_note'),
    createdBy: userRef('created_by'),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    submittedBy: userRef('submitted_by'),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    approvedBy: userRef('approved_by'),
    /** The goods receipt the approval made. */
    receiptId: ref('receipt_id').references(() => goodsReceipts.id),
    /**
     * The day's receiving this supplier's goods belong to (ADR-0307); null: a seller's own delivery
     * note of the older flow (ADR-0272). A batch's supplier is matched straight from OPEN, without
     * a photo.
     */
    batchId: ref('batch_id').references(() => storeReceivingBatches.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('store_receivings_status_idx').on(t.status, t.id),
    index('store_receivings_batch_idx')
      .on(t.batchId, t.id)
      .where(sql`${t.batchId} IS NOT NULL`),
    uniqueIndex('store_receivings_batch_open_unassigned')
      .on(t.batchId)
      .where(sql`${t.batchId} IS NOT NULL AND ${t.status} = 'OPEN' AND ${t.supplierId} IS NULL`),
    check(
      'store_receivings_supplier',
      sql`${t.supplierId} IS NOT NULL OR (${t.batchId} IS NOT NULL AND ${t.status} IN ('OPEN', 'CANCELLED'))`,
    ),
    index('store_receivings_warehouse_idx').on(t.warehouseId, t.status, t.id),
    index('store_receivings_supplier_idx').on(t.supplierId, t.id),
    uniqueIndex('store_receivings_receipt_key')
      .on(t.receiptId)
      .where(sql`${t.receiptId} IS NOT NULL`),
    check('store_receivings_status', inList(t.status, STORE_RECEIVING_STATUSES)),
    check(
      'store_receivings_approved',
      sql`(${t.status} = 'APPROVED') = (${t.receiptId} IS NOT NULL AND ${t.approvedAt} IS NOT NULL)`,
    ),
    check(
      'store_receivings_submitted',
      sql`${t.status} NOT IN ('SUBMITTED', 'APPROVED')
        OR ${t.batchId} IS NOT NULL
        OR (${t.submittedAt} IS NOT NULL AND ${t.notePhotoFileId} IS NOT NULL)`,
    ),
    check(
      'store_receivings_texts',
      sql`(${t.supplierDocNo} IS NULL OR length(${t.supplierDocNo}) BETWEEN 1 AND 50)
        AND (${t.note} IS NULL OR length(${t.note}) BETWEEN 1 AND 500)
        AND (${t.returnNote} IS NULL OR length(${t.returnNote}) BETWEEN 1 AND 500)`,
    ),
  ],
);

/**
 * A product of a store receiving (ADR-0272): one line per product, in the unit it was scanned or
 * chosen in, with the delivery note's price per that unit (VAT included as printed).
 */
export const storeReceivingLines = pgTable(
  'store_receiving_lines',
  {
    id: id(),
    receivingId: ref('receiving_id')
      .notNull()
      .references(() => storeReceivings.id),
    productId: ref('product_id')
      .notNull()
      .references(() => products.id),
    productUnitId: ref('product_unit_id')
      .notNull()
      .references(() => productUnits.id),
    enteredQty: qty('entered_qty').notNull(),
    factorSnapshot: factor('factor_snapshot').notNull(),
    qtyBase: qty('qty_base').notNull(),
    /** The note's price per entered unit. */
    unitPrice: money('unit_price').notNull(),
    /** unitPrice × enteredQty, rounded to the tugrik's two decimals. */
    amount: money('amount').notNull(),
    /** Who entered the line first (ADR-0307): the seller credited when it is matched. */
    enteredBy: userRef('entered_by'),
    /** How many times the floor organizer changed it after someone else entered it (ADR-0307). */
    correctionCount: integer('correction_count').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('store_receiving_lines_product_key').on(t.receivingId, t.productId),
    check(
      'store_receiving_lines_values',
      sql`${t.enteredQty} > 0 AND ${t.qtyBase} > 0 AND ${t.factorSnapshot} > 0
        AND ${t.unitPrice} >= 0 AND ${t.amount} >= 0`,
    ),
    check('store_receiving_lines_corrections', sql`${t.correctionCount} >= 0`),
  ],
);

/**
 * The floor organizer's corrections of a seller's lines (ADR-0307), append-only: which line (no
 * foreign key: a deleted line keeps its corrections), whose entry it was, who corrected it, and the
 * quantity and price before and after (after is null for a deleted line).
 */
export const storeReceivingLineCorrections = pgTable(
  'store_receiving_line_corrections',
  {
    id: id(),
    receivingId: ref('receiving_id')
      .notNull()
      .references(() => storeReceivings.id),
    lineId: ref('line_id').notNull(),
    productId: ref('product_id')
      .notNull()
      .references(() => products.id),
    kind: text('kind', { enum: STORE_RECEIVING_CORRECTION_KINDS }).notNull(),
    /** Whose entry was corrected. */
    enteredBy: userRef('entered_by'),
    correctedBy: userRef('corrected_by'),
    beforeQty: qty('before_qty').notNull(),
    beforeUnitPrice: money('before_unit_price').notNull(),
    afterQty: qty('after_qty'),
    afterUnitPrice: money('after_unit_price'),
    /** Why the line was deleted (ADR-0392); null on a change and on deletions made before it. */
    deleteReason: text('delete_reason', { enum: STORE_RECEIVING_DELETE_REASONS }),
    createdAt: createdAt(),
  },
  (t) => [
    index('store_receiving_line_corrections_receiving_idx').on(t.receivingId, t.id),
    index('store_receiving_line_corrections_entered_idx').on(t.enteredBy, t.createdAt),
    check(
      'store_receiving_line_corrections_kind',
      inList(t.kind, STORE_RECEIVING_CORRECTION_KINDS),
    ),
    check(
      'store_receiving_line_corrections_after',
      sql`(${t.kind} = 'DELETE') = (${t.afterQty} IS NULL AND ${t.afterUnitPrice} IS NULL)`,
    ),
    check(
      'store_receiving_line_corrections_reason',
      sql`${t.deleteReason} IS NULL OR (${t.kind} = 'DELETE' AND ${inList(t.deleteReason, STORE_RECEIVING_DELETE_REASONS)})`,
    ),
  ],
);

/**
 * Each person's day of store receiving work (ADR-0307), kept for a later KPI system: added to when
 * the floor organizer matches a supplier. A seller is credited with the lines they entered (their
 * count, base quantity and amount) and with the lines the organizer had to correct; the organizer
 * with the suppliers they matched. The day is the Ulaanbaatar day of the matching.
 */
export const storeReceivingStaffDaily = pgTable(
  'store_receiving_staff_daily',
  {
    userId: ref('user_id')
      .notNull()
      .references(() => users.id),
    workDate: date('work_date', { mode: 'string' }).notNull(),
    linesMatched: integer('lines_matched').notNull().default(0),
    qtyMatched: qty('qty_matched').notNull().default(zero),
    amountMatched: money('amount_matched').notNull().default(zero),
    linesCorrected: integer('lines_corrected').notNull().default(0),
    corrections: integer('corrections').notNull().default(0),
    suppliersMatched: integer('suppliers_matched').notNull().default(0),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.workDate] }),
    index('store_receiving_staff_daily_date_idx').on(t.workDate),
    check(
      'store_receiving_staff_daily_values',
      sql`${t.linesMatched} >= 0 AND ${t.linesCorrected} >= 0 AND ${t.corrections} >= 0
        AND ${t.suppliersMatched} >= 0`,
    ),
  ],
);

/** Where a reading of a delivery note stands (ADR-0210). */
export const NOTE_READING_STATUSES = ['READING', 'READY', 'FAILED', 'SAVED', 'DISCARDED'] as const;

/**
 * A supplier's delivery note given to the model to read (ADR-0210): its pages, what the model read
 * and how the lines were matched to products (`result`), until a person checks it and saves it as a
 * draft receipt (`receipt_id`). Nothing here moves stock or money: it is a proposal.
 */
export const receiptNoteReadings = pgTable(
  'receipt_note_readings',
  {
    id: id(),
    status: text('status', { enum: NOTE_READING_STATUSES }).notNull().default('READING'),
    /** The supplier the person named, else the one recognised on the note; null: not known yet. */
    supplierId: ref('supplier_id').references(() => suppliers.id),
    /** What the person told the model about reading it (ADR-0420); null: nothing. */
    instructions: text('instructions'),
    /** The instructions are to be kept with the supplier once the reading is saved. */
    keepInstructions: boolean('keep_instructions').notNull().default(false),
    /** The proposal (services/receipt-note-ai.ts `NoteProposal`); null until READY. */
    result: jsonValue('result'),
    /** Why a reading FAILED: the provider's reason, status and code, never its words. */
    failure: jsonValue('failure'),
    /** The model that answered. */
    model: text('model'),
    /** The draft receipt made of it, once SAVED. */
    receiptId: ref('receipt_id').references(() => goodsReceipts.id),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [
    index('receipt_note_readings_open_idx')
      .on(t.id)
      .where(sql`${t.status} IN ('READING', 'READY', 'FAILED')`),
    uniqueIndex('receipt_note_readings_receipt_key')
      .on(t.receiptId)
      .where(sql`${t.receiptId} IS NOT NULL`),
    check('receipt_note_readings_status', inList(t.status, NOTE_READING_STATUSES)),
    check(
      'receipt_note_readings_instructions',
      sql`${t.instructions} IS NULL OR length(${t.instructions}) BETWEEN 1 AND 2000`,
    ),
    check(
      'receipt_note_readings_state',
      sql`(${t.status} = 'SAVED') = (${t.receiptId} IS NOT NULL)
        AND (${t.status} NOT IN ('READY', 'SAVED') OR ${t.result} IS NOT NULL)
        AND (${t.status} = 'READING') = (${t.finishedAt} IS NULL)
        AND (${t.model} IS NULL OR length(${t.model}) BETWEEN 1 AND 100)`,
    ),
  ],
);

/** The pages of a reading in the order they were given: photos, scanned sheets, PDF files. */
export const receiptNoteReadingPages = pgTable(
  'receipt_note_reading_pages',
  {
    readingId: ref('reading_id')
      .notNull()
      .references(() => receiptNoteReadings.id),
    position: integer('position').notNull(),
    fileId: ref('file_id')
      .notNull()
      .references(() => files.id),
  },
  (t) => [
    primaryKey({ columns: [t.readingId, t.position] }),
    unique('receipt_note_reading_pages_file_key').on(t.fileId),
    check('receipt_note_reading_pages_position', sql`${t.position} >= 0`),
  ],
);

/**
 * What the model noted about one supplier's delivery notes (ADR-0210): how they are laid out and
 * read, in its own words, given back to it with the next note of that supplier.
 */
export const receiptNoteTemplates = pgTable(
  'receipt_note_templates',
  {
    supplierId: ref('supplier_id')
      .primaryKey()
      .references(() => suppliers.id),
    /** The model's notes on the layout; null once a person had them forgotten. */
    notes: text('notes'),
    /** What people tell the model to do with every note of this supplier (ADR-0420), as typed. */
    instructions: text('instructions'),
    /** How many readings of this supplier were saved as receipts. */
    readings: integer('readings').notNull().default(0),
    updatedBy: userRef('updated_by'),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      'receipt_note_templates_values',
      sql`${t.readings} >= 0 AND (${t.notes} IS NULL OR length(${t.notes}) BETWEEN 1 AND 2000)`,
    ),
    check(
      'receipt_note_templates_instructions',
      sql`${t.instructions} IS NULL OR length(${t.instructions}) BETWEEN 1 AND 2000`,
    ),
  ],
);

/**
 * A line of a supplier's note as printed, and the product unit a person saved it as (ADR-0210): the
 * next note of that supplier with the same line is matched without asking the model.
 */
export const receiptNoteAliases = pgTable(
  'receipt_note_aliases',
  {
    id: id(),
    supplierId: ref('supplier_id')
      .notNull()
      .references(() => suppliers.id),
    /** The printed code, name and unit, normalised (`noteLineKey`). */
    key: text('key').notNull(),
    /** The line as printed, for people. */
    label: text('label').notNull(),
    productUnitId: ref('product_unit_id')
      .notNull()
      .references(() => productUnits.id),
    uses: integer('uses').notNull().default(1),
    updatedBy: userRef('updated_by'),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('receipt_note_aliases_key').on(t.supplierId, t.key),
    check(
      'receipt_note_aliases_values',
      sql`length(${t.key}) BETWEEN 1 AND 400 AND length(${t.label}) BETWEEN 1 AND 400
        AND ${t.uses} >= 1`,
    ),
  ],
);

/**
 * A scanner on the building's network the api may ask for a sheet (ADR-0210): its address is an
 * http(s) URL of a private address, checked by the service.
 */
export const noteScanners = pgTable(
  'note_scanners',
  {
    id: id(),
    name: text('name').notNull(),
    url: text('url').notNull(),
    active: boolean('active').notNull().default(true),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      'note_scanners_values',
      sql`length(${t.name}) BETWEEN 1 AND 60 AND length(${t.url}) BETWEEN 8 AND 200`,
    ),
  ],
);

/** Bin moves (BM-): put-away from RECEIVING and any shelf-to-shelf move, posted on creation. */
export const binMoves = pgTable(
  'bin_moves',
  {
    id: id(),
    warehouseId: ref('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    status: text('status', { enum: BIN_MOVE_STATUSES }).notNull().default('DRAFT'),
    note: text('note'),
    ...postingColumns(),
  },
  (t) => [
    unique('bin_moves_number_key').on(t.number),
    index('bin_moves_warehouse_idx').on(t.warehouseId, t.status, t.id),
    check('bin_moves_status', inList(t.status, BIN_MOVE_STATUSES)),
    check(
      'bin_moves_posted',
      sql`(${t.status} = 'POSTED') = (${t.number} IS NOT NULL AND ${t.postedAt} IS NOT NULL
        AND ${t.effectiveDate} IS NOT NULL)`,
    ),
    check('bin_moves_note', sql`${t.note} IS NULL OR length(${t.note}) BETWEEN 1 AND 500`),
  ],
);

export const binMoveLines = pgTable(
  'bin_move_lines',
  {
    id: id(),
    moveId: ref('move_id')
      .notNull()
      .references(() => binMoves.id),
    ...lineQtyColumns(),
    fromBinId: ref('from_bin_id')
      .notNull()
      .references(() => bins.id),
    toBinId: ref('to_bin_id')
      .notNull()
      .references(() => bins.id),
    createdAt: createdAt(),
  },
  (t) => [
    index('bin_move_lines_move_idx').on(t.moveId, t.id),
    check('bin_move_lines_qty', sql`${t.enteredQty} > 0 AND ${t.qtyBase} > 0`),
    check('bin_move_lines_bins', sql`${t.fromBinId} <> ${t.toBinId}`),
  ],
);

/**
 * Adjustments (ADJ-): the reason decides the direction (owner, 2026-10-11); warehouse staff submit,
 * an approver posts. Inbound lines may carry an explicit unit cost; otherwise the average applies.
 */
export const adjustments = pgTable(
  'adjustments',
  {
    id: id(),
    warehouseId: ref('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    reason: text('reason', { enum: ADJUSTMENT_REASON_CODES }).notNull(),
    status: text('status', { enum: ADJUSTMENT_STATUSES }).notNull().default('DRAFT'),
    note: text('note'),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    submittedBy: userRef('submitted_by'),
    /** An OPENING_REVERSAL names the adjustment it takes back, at most once (ADR-0036). */
    reversesAdjustmentId: ref('reverses_adjustment_id').references(
      (): AnyPgColumn => adjustments.id,
    ),
    ...postingColumns(),
  },
  (t) => [
    unique('adjustments_number_key').on(t.number),
    unique('adjustments_reverses_key').on(t.reversesAdjustmentId),
    index('adjustments_warehouse_idx').on(t.warehouseId, t.status, t.id),
    check('adjustments_reason', inList(t.reason, ADJUSTMENT_REASON_CODES)),
    check('adjustments_status', inList(t.status, ADJUSTMENT_STATUSES)),
    check(
      'adjustments_posted',
      sql`(${t.status} = 'POSTED') = (${t.number} IS NOT NULL AND ${t.postedAt} IS NOT NULL
        AND ${t.effectiveDate} IS NOT NULL)`,
    ),
    check('adjustments_note', sql`${t.note} IS NULL OR length(${t.note}) BETWEEN 1 AND 500`),
  ],
);

export const adjustmentLines = pgTable(
  'adjustment_lines',
  {
    id: id(),
    adjustmentId: ref('adjustment_id')
      .notNull()
      .references(() => adjustments.id),
    ...lineQtyColumns(),
    binId: ref('bin_id')
      .notNull()
      .references(() => bins.id),
    /** Inbound lines: the cost per base unit set by an approver; NULL = the average at posting. */
    unitCost: cost('unit_cost'),
    note: text('note'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('adjustment_lines_adjustment_idx').on(t.adjustmentId, t.id),
    check('adjustment_lines_qty', sql`${t.enteredQty} > 0 AND ${t.qtyBase} > 0`),
    check('adjustment_lines_cost', sql`${t.unitCost} IS NULL OR ${t.unitCost} >= 0`),
    check('adjustment_lines_note', sql`${t.note} IS NULL OR length(${t.note}) BETWEEN 1 AND 300`),
  ],
);

/**
 * Expense types of goods issues (ADR-0081): what an issue was for (internal use, a bonus, a
 * write-off, a return to a supplier…), kept by the admin; the books map them to accounts later.
 */
export const issueExpenseTypes = pgTable(
  'issue_expense_types',
  {
    id: id(),
    name: text('name').notNull(),
    nameKey: text('name_key').notNull(),
    /** A seeded type's stable code (DEFAULT_ISSUE_EXPENSE_TYPES); NULL for one the admin added. */
    code: text('code'),
    active: boolean('active').notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('issue_expense_types_name_key').on(t.nameKey),
    unique('issue_expense_types_code_key').on(t.code),
    check('issue_expense_types_name', sql`length(${t.name}) BETWEEN 1 AND 100`),
  ],
);

/**
 * Goods issues (GI-, ADR-0081, ADR-0117): goods leave a warehouse at its average cost for an expense
 * type and a party (a user, a customer, a supplier or a typed name). The accountant sends the
 * document (DRAFT → SENT); each warehouse's keeper confirms their own lines and that part leaves at
 * once; a keeper may send it back (RETURNED) with a note; POSTED once every warehouse confirmed. A
 * correction is a child document (`corrects_issue_id`) whose confirmation reverses the parent's part.
 */
export const goodsIssues = pgTable(
  'goods_issues',
  {
    id: id(),
    /** The default warehouse: a line whose product has no home leaves from here (ADR-0117 #1). */
    warehouseId: ref('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    /** The document's date as written on it; the ledger takes the posting day. */
    issuedOn: date('issued_on', { mode: 'string' }).notNull(),
    expenseTypeId: ref('expense_type_id')
      .notNull()
      .references(() => issueExpenseTypes.id),
    recipientKind: text('recipient_kind', { enum: ISSUE_RECIPIENT_KINDS }).notNull(),
    recipientUserId: userRef('recipient_user_id'),
    recipientCustomerId: ref('recipient_customer_id').references(() => customers.id),
    recipientSupplierId: ref('recipient_supplier_id').references(() => suppliers.id),
    /** The typed name of an OTHER recipient; a snapshot of the chosen one's name otherwise. */
    recipientName: text('recipient_name'),
    status: text('status', { enum: ISSUE_STATUSES }).notNull().default('DRAFT'),
    note: text('note'),
    /** The accountant's send (ADR-0117 #1); set again on every re-send after a return. */
    sentAt: timestamp('sent_at', { withTimezone: true }),
    sentBy: userRef('sent_by'),
    /** The keeper's note when the issue was sent back; cleared by the next send. */
    returnNote: text('return_note'),
    returnedAt: timestamp('returned_at', { withTimezone: true }),
    returnedBy: userRef('returned_by'),
    /** The posted issue this one corrects (ADR-0117 #5); null for an ordinary issue. */
    correctsIssueId: ref('corrects_issue_id').references((): AnyPgColumn => goodsIssues.id),
    /**
     * The account the issue's value is booked to, by the chart's code (ADR-0327); null: the
     * expense type's own account. A supplier return keeps its payable (ADR-0305).
     */
    accountCode: text('account_code'),
    ...postingColumns(),
  },
  (t) => [
    unique('goods_issues_number_key').on(t.number),
    index('goods_issues_warehouse_idx').on(t.warehouseId, t.status, t.id),
    index('goods_issues_expense_type_idx').on(t.expenseTypeId, t.id),
    index('goods_issues_corrects_idx').on(t.correctsIssueId),
    check('goods_issues_status', inList(t.status, ISSUE_STATUSES)),
    check('goods_issues_recipient_kind', inList(t.recipientKind, ISSUE_RECIPIENT_KINDS)),
    check(
      'goods_issues_account_code',
      sql`${t.accountCode} IS NULL OR length(${t.accountCode}) BETWEEN 1 AND 20`,
    ),
    check(
      'goods_issues_recipient',
      sql`(${t.recipientUserId} IS NOT NULL) = (${t.recipientKind} = 'USER')
        AND (${t.recipientCustomerId} IS NOT NULL) = (${t.recipientKind} = 'CUSTOMER')
        AND (${t.recipientSupplierId} IS NOT NULL) = (${t.recipientKind} = 'SUPPLIER')
        AND (${t.recipientKind} <> 'OTHER' OR ${t.recipientName} IS NOT NULL)`,
    ),
    check(
      'goods_issues_posted',
      sql`(${t.status} = 'POSTED') = (${t.number} IS NOT NULL AND ${t.postedAt} IS NOT NULL
        AND ${t.effectiveDate} IS NOT NULL)`,
    ),
    check(
      'goods_issues_texts',
      sql`(${t.recipientName} IS NULL OR length(${t.recipientName}) BETWEEN 1 AND 200)
        AND (${t.note} IS NULL OR length(${t.note}) BETWEEN 1 AND 500)
        AND (${t.returnNote} IS NULL OR length(${t.returnNote}) BETWEEN 1 AND 500)`,
    ),
    check(
      'goods_issues_returned',
      sql`(${t.status} <> 'RETURNED' OR ${t.returnNote} IS NOT NULL)
        AND (${t.returnNote} IS NULL) = (${t.returnedAt} IS NULL)`,
    ),
  ],
);

export const goodsIssueLines = pgTable(
  'goods_issue_lines',
  {
    id: id(),
    issueId: ref('issue_id')
      .notNull()
      .references(() => goodsIssues.id),
    /** The warehouse the line leaves: the product's home, else the issue's default (ADR-0117). */
    warehouseId: ref('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    ...lineQtyColumns(),
    /**
     * The shelf the goods leave from: null until the keeper's confirmation picks it (the fixed
     * shelf while it holds the product, else the fullest, ADR-0081 #4), or a scanned label.
     */
    binId: ref('bin_id').references(() => bins.id),
    /** The keeper's tick on the confirmation screen; cleared when the quantity changes. */
    checkedAt: timestamp('checked_at', { withTimezone: true }),
    /** The average cost per base unit the line left at, written by the posting; cost data. */
    unitCost: cost('unit_cost'),
    /** «Хүнд тооцох» (ADR-0117 #3): the sale price per base unit frozen at the send, whole MNT. */
    saleUnitPrice: money('sale_unit_price'),
    /** The line's charge: sale price × base quantity, whole MNT. */
    saleAmount: money('sale_amount'),
    /**
     * A supplier return (owner 2026-12-08): the price per entered unit the supplier credits, VAT
     * included as on its delivery notes; starts from the supplier's last receipt price, editable
     * until the line's warehouse confirms. NULL: the books credit the cost (the old way).
     */
    returnUnitPrice: money('return_unit_price'),
    /** The return price × the entered quantity, 2 decimals. */
    returnAmount: money('return_amount'),
    /**
     * Who entered the line (ADR-0328): a supplier return is filled by several people, each from
     * their own location; null for lines entered before.
     */
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    /**
     * A posted issue edited in place (ADR-0335): the line its edit replaced; its stock came back
     * and the new line left in the same posting. A superseded line is history only, never shown.
     */
    supersededAt: timestamp('superseded_at', { withTimezone: true }),
    supersededBy: userRef('superseded_by'),
  },
  (t) => [
    index('goods_issue_lines_issue_idx').on(t.issueId, t.id),
    index('goods_issue_lines_warehouse_idx').on(t.issueId, t.warehouseId),
    check('goods_issue_lines_qty', sql`${t.enteredQty} > 0 AND ${t.qtyBase} > 0`),
    check('goods_issue_lines_cost', sql`${t.unitCost} IS NULL OR ${t.unitCost} >= 0`),
    check(
      'goods_issue_lines_sale',
      sql`(${t.saleUnitPrice} IS NULL) = (${t.saleAmount} IS NULL)
        AND (${t.saleUnitPrice} IS NULL OR (${t.saleUnitPrice} >= 0 AND ${t.saleAmount} >= 0))`,
    ),
    check(
      'goods_issue_lines_return',
      sql`(${t.returnUnitPrice} IS NULL) = (${t.returnAmount} IS NULL)
        AND (${t.returnUnitPrice} IS NULL OR (${t.returnUnitPrice} >= 0 AND ${t.returnAmount} >= 0))`,
    ),
    /** A posted line (it has its cost) knows the shelf it left. */
    check('goods_issue_lines_posted_bin', sql`${t.unitCost} IS NULL OR ${t.binId} IS NOT NULL`),
  ],
);

/**
 * Each warehouse's confirmation of a goods issue (ADR-0117 #1–#2): the keeper confirmed the lines
 * of this warehouse and they left at once. `unchanged` marks a correction's warehouse whose lines
 * equal the parent's: nothing to confirm, nothing posted. Never withdrawn (the goods are gone).
 */
export const goodsIssueConfirmations = pgTable(
  'goods_issue_confirmations',
  {
    issueId: ref('issue_id')
      .notNull()
      .references(() => goodsIssues.id),
    warehouseId: ref('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    confirmedBy: userRef('confirmed_by'),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }).notNull().defaultNow(),
    unchanged: boolean('unchanged').notNull().default(false),
    /**
     * The revision of the part's book in the Finance Core (a supplier return's credit, ADR-0335):
     * an edit of the posted issue reverses this revision and books the next.
     */
    bookRevision: integer('book_revision').notNull().default(1),
  },
  (t) => [primaryKey({ columns: [t.issueId, t.warehouseId] })],
);

/**
 * The edits of a posted goods issue (ADR-0335, owner 2026-12-11 «тухайн баримт доторхи түүх
 * дотроо хэн яаж зассан нь харагддаг байна»): who changed what and when, with the names as they
 * were, one row per save.
 */
export const goodsIssueRevisions = pgTable(
  'goods_issue_revisions',
  {
    id: id(),
    issueId: ref('issue_id')
      .notNull()
      .references(() => goodsIssues.id),
    revision: integer('revision').notNull(),
    /** `IssueRevisionChange[]`: each line added, removed or changed, before and after. */
    changes: jsonValue('changes').notNull(),
    reason: text('reason'),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
  },
  (t) => [unique('goods_issue_revisions_key').on(t.issueId, t.revision)],
);

/**
 * The edits of a posted goods receipt (ADR-0336, owner 2026-12-11 «тухайн баримт доторхи түүх
 * дотроо хэн яаж зассан нь харагддаг байна»): who changed what and when, one row per save.
 */
export const goodsReceiptRevisions = pgTable(
  'goods_receipt_revisions',
  {
    id: id(),
    receiptId: ref('receipt_id')
      .notNull()
      .references(() => goodsReceipts.id),
    revision: integer('revision').notNull(),
    /** `ReceiptRevisionChange[]`: each line added, removed or changed, before and after. */
    changes: jsonValue('changes').notNull(),
    reason: text('reason'),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
  },
  (t) => [unique('goods_receipt_revisions_key').on(t.receiptId, t.revision)],
);

/**
 * «Архив» (ADR-0362): a document deleted from its ledgers waits here as a whole copy of the rows it
 * had (`payload`), until someone deletes it here for good. Written once, never changed.
 */
export const archivedDocuments = pgTable('archived_documents', {
  id: id(),
  /** Which kind of document: 'GOODS_RECEIPT' today. */
  kind: text('kind').notNull(),
  docId: ref('doc_id').notNull(),
  number: text('number'),
  docDate: date('doc_date', { mode: 'string' }),
  /** The other side's name as it was (the supplier of a receipt). */
  party: text('party'),
  amount: money('amount'),
  reason: text('reason').notNull(),
  payload: jsonValue('payload').notNull(),
  createdBy: userRef('created_by'),
  createdAt: createdAt(),
});

/**
 * «Нийлүүлэгчийн буцаалт» (ADR-0328): the location each person's supplier-return lines leave from,
 * set by the person in the menu's settings; one row per person.
 */
export const supplierReturnLocations = pgTable('supplier_return_locations', {
  userId: ref('user_id')
    .primaryKey()
    .references(() => users.id),
  warehouseId: ref('warehouse_id')
    .notNull()
    .references(() => warehouses.id),
  updatedAt: updatedAt(),
});

/**
 * A transfer request (ADR-0116): what one destination asked for at once, in groups — one `transfers`
 * row per source warehouse, each shipped, counted and confirmed on its own. The header carries no
 * number (the groups do) and its status is the lowest of its live groups.
 */
export const transferRequests = pgTable(
  'transfer_requests',
  {
    id: id(),
    destWarehouseId: ref('dest_warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    status: text('status', { enum: TRANSFER_STATUSES }).notNull().default('DRAFT'),
    note: text('note'),
    requestedAt: timestamp('requested_at', { withTimezone: true }),
    requestedBy: userRef('requested_by'),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('transfer_requests_dest_idx').on(t.destWarehouseId, t.status, t.id),
    check('transfer_requests_status', inList(t.status, TRANSFER_STATUSES)),
    check('transfer_requests_note', sql`${t.note} IS NULL OR length(${t.note}) BETWEEN 1 AND 500`),
  ],
);

/**
 * Transfers (TR-, ADR-0035): requested by the receiver (REQUEST) or sent on the sender's own
 * initiative (PUSH, e.g. supermarket returns); shipped into TRANSIT and received at the destination,
 * where a shortfall goes back to the sender and a surplus comes out of the sender's stock. A request
 * is counted by the destination (COUNTED) and confirmed by the source, which posts the receipt
 * (ADR-0116); a push is received by the destination in one step.
 */
export const transfers = pgTable(
  'transfers',
  {
    id: id(),
    number: text('number'),
    origin: text('origin', { enum: TRANSFER_ORIGINS }).notNull(),
    /** The request this group belongs to (ADR-0116); never changed once set. */
    requestId: ref('request_id').references(() => transferRequests.id),
    sourceWarehouseId: ref('source_warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    destWarehouseId: ref('dest_warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    status: text('status', { enum: TRANSFER_STATUSES }).notNull().default('DRAFT'),
    note: text('note'),
    requestedAt: timestamp('requested_at', { withTimezone: true }),
    requestedBy: userRef('requested_by'),
    shippedAt: timestamp('shipped_at', { withTimezone: true }),
    shippedBy: userRef('shipped_by'),
    shipDate: date('ship_date', { mode: 'string' }),
    /** The destination finished counting (ADR-0116); cleared when the source sends it back. */
    countedAt: timestamp('counted_at', { withTimezone: true }),
    countedBy: userRef('counted_by'),
    /** Why the source sent the count back to the destination; cleared by the next finish. */
    countReturnReason: text('count_return_reason'),
    receivedAt: timestamp('received_at', { withTimezone: true }),
    receivedBy: userRef('received_by'),
    receiveDate: date('receive_date', { mode: 'string' }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    cancelledBy: userRef('cancelled_by'),
    cancelReason: text('cancel_reason'),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('transfers_number_key').on(t.number),
    index('transfers_source_idx').on(t.sourceWarehouseId, t.status, t.id),
    index('transfers_dest_idx').on(t.destWarehouseId, t.status, t.id),
    index('transfers_request_idx').on(t.requestId),
    check('transfers_origin', inList(t.origin, TRANSFER_ORIGINS)),
    check('transfers_status', inList(t.status, TRANSFER_STATUSES)),
    check('transfers_warehouses', sql`${t.sourceWarehouseId} <> ${t.destWarehouseId}`),
    // Drafts have no number, except a request taken back for editing (ADR-0046); a sent request
    // and everything after it has one (SPEC §6.13).
    check(
      'transfers_number',
      sql`(${t.status} <> 'DRAFT' OR ${t.number} IS NULL OR ${t.origin} = 'REQUEST')
        AND (${t.status} NOT IN ('REQUESTED', 'SHIPPED', 'COUNTED', 'RECEIVED') OR ${t.number} IS NOT NULL)`,
    ),
    check(
      'transfers_requested',
      sql`(${t.status} <> 'REQUESTED' OR ${t.requestedAt} IS NOT NULL)
        AND (${t.origin} = 'REQUEST' OR ${t.requestedAt} IS NULL)`,
    ),
    check(
      'transfers_shipped',
      sql`(${t.status} IN ('SHIPPED', 'COUNTED', 'RECEIVED'))
        = (${t.shippedAt} IS NOT NULL AND ${t.shipDate} IS NOT NULL)`,
    ),
    // A count is finished exactly while COUNTED (and may stay stamped on a RECEIVED request); a
    // push is never counted, only received (ADR-0116).
    check(
      'transfers_counted',
      sql`(${t.status} <> 'COUNTED' OR ${t.countedAt} IS NOT NULL)
        AND (${t.status} NOT IN ('DRAFT', 'REQUESTED', 'SHIPPED') OR ${t.countedAt} IS NULL)
        AND (${t.origin} = 'REQUEST' OR (${t.countedAt} IS NULL AND ${t.countReturnReason} IS NULL))
        AND (${t.countReturnReason} IS NULL OR length(${t.countReturnReason}) BETWEEN 1 AND 300)`,
    ),
    check('transfers_request', sql`${t.requestId} IS NULL OR ${t.origin} = 'REQUEST'`),
    check(
      'transfers_received',
      sql`(${t.status} = 'RECEIVED') = (${t.receivedAt} IS NOT NULL AND ${t.receiveDate} IS NOT NULL)`,
    ),
    check('transfers_cancelled', sql`(${t.status} = 'CANCELLED') = (${t.cancelledAt} IS NOT NULL)`),
    check('transfers_note', sql`${t.note} IS NULL OR length(${t.note}) BETWEEN 1 AND 500`),
    check(
      'transfers_cancel_reason',
      sql`${t.cancelReason} IS NULL OR length(${t.cancelReason}) BETWEEN 1 AND 300`,
    ),
  ],
);

/**
 * One line per product (and lot) of a transfer: the unit and quantity asked for (planned, for a
 * push), and what was shipped and received, in base units (ADR-0035 #4).
 */
export const transferLines = pgTable(
  'transfer_lines',
  {
    id: id(),
    transferId: ref('transfer_id')
      .notNull()
      .references(() => transfers.id),
    productId: ref('product_id')
      .notNull()
      .references(() => products.id),
    requestUnitId: ref('request_unit_id')
      .notNull()
      .references(() => productUnits.id),
    requestFactor: factor('request_factor').notNull(),
    /** In the request unit. */
    requestedQty: qty('requested_qty').notNull(),
    /** Set when shipped; 0 for a line the sender did not ship. */
    shippedQtyBase: qty('shipped_qty_base'),
    fromBinId: ref('from_bin_id').references(() => bins.id),
    /** What the destination counted on a shipped request (ADR-0116); 0 = «ирээгүй». */
    countedQtyBase: qty('counted_qty_base'),
    countedAt: timestamp('counted_at', { withTimezone: true }),
    /** Set when received. */
    receivedQtyBase: qty('received_qty_base'),
    toBinId: ref('to_bin_id').references(() => bins.id),
    lotId: ref('lot_id').references(() => lots.id),
    /** A product the destination found that was not asked for: requested 0, shipped 0 (ADR-0116). */
    unrequested: boolean('unrequested').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('transfer_lines_product_key').on(t.transferId, t.productId, t.lotId).nullsNotDistinct(),
    index('transfer_lines_transfer_idx').on(t.transferId, t.id),
    check(
      'transfer_lines_qty',
      sql`${t.requestFactor} > 0
        AND (${t.requestedQty} > 0 OR ${t.unrequested})
        AND (NOT ${t.unrequested} OR (${t.requestedQty} = 0 AND ${t.shippedQtyBase} = 0))
        AND (${t.shippedQtyBase} IS NULL OR ${t.shippedQtyBase} >= 0)
        AND (${t.receivedQtyBase} IS NULL OR (${t.shippedQtyBase} IS NOT NULL AND ${t.receivedQtyBase} >= 0))
        AND (${t.countedQtyBase} IS NULL OR (${t.shippedQtyBase} IS NOT NULL AND ${t.countedQtyBase} >= 0))
        AND ((${t.countedQtyBase} IS NULL) = (${t.countedAt} IS NULL))`,
    ),
  ],
);

/**
 * Stocktakes (ST-, SPEC §6.8): starting one locks its bins (COUNTING) and freezes the expected
 * quantities; approval posts COUNT_CORRECTION = counted − frozen and frees the bins.
 */
export const stocktakes = pgTable(
  'stocktakes',
  {
    id: id(),
    warehouseId: ref('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    status: text('status', { enum: STOCKTAKE_STATUSES }).notNull().default('DRAFT'),
    note: text('note'),
    startedAt: timestamp('started_at', { withTimezone: true }),
    startedBy: userRef('started_by'),
    kind: text('kind', { enum: STOCKTAKE_KINDS }).notNull().default('SHELF'),
    /** A product count's list (ADR-0176 #1); NULL on a shelf count. */
    scopeMode: text('scope_mode', { enum: COUNT_SCOPE_MODES }),
    scopeIds: bigint('scope_ids', { mode: 'number' }).array(),
    scopeLabel: text('scope_label'),
    /** Whether the counters' phones see the stock and the mismatch (ADR-0176 #4). */
    showStock: boolean('show_stock').notNull().default(false),
    /** Every entry from a phone comes with a short clip of the product being counted (ADR-0282). */
    requireVideo: boolean('require_video').notNull().default(false),
    /**
     * The day whose closing balance the counted quantities are compared with (ADR-0405); NULL: each
     * product's stock when it was first counted. `balance_refresh_id` is the count's newest refresh
     * when the day was set: what refreshes took until then is no longer inside the expected
     * quantities.
     */
    balanceDate: date('balance_date', { mode: 'string' }),
    balanceRefreshId: ref('balance_refresh_id'),
    /** Where the surplus and the shortage go unless a line says otherwise (ADR-0176 #7). */
    surplusAccountCode: text('surplus_account_code'),
    surplusPartyKind: text('surplus_party_kind', { enum: COUNT_PARTY_KINDS }),
    surplusPartyId: ref('surplus_party_id'),
    surplusPartyName: text('surplus_party_name'),
    shortageAccountCode: text('shortage_account_code'),
    shortagePartyKind: text('shortage_party_kind', { enum: COUNT_PARTY_KINDS }),
    shortagePartyId: ref('shortage_party_id'),
    shortagePartyName: text('shortage_party_name'),
    /** The shortage is the party's debt at the selling price (ADR-0176 #8). */
    shortageCharged: boolean('shortage_charged').notNull().default(false),
    uncounted: text('uncounted', { enum: COUNT_UNCOUNTED_MODES }),
    /**
     * When every counter had sent (ADR-0281): from then the products nobody had counted go to every
     * counter of the count, and each of their entries must come with the product's scanned barcode.
     */
    recountAt: timestamp('recount_at', { withTimezone: true }),
    /**
     * Set at approval when employees bore the difference by percent (ADR-0369): the month whose pay
     * takes it, and the shortage and the surplus at the selling price; see `stock_count_shares`.
     */
    shareMonth: text('share_month'),
    shareShortage: money('share_shortage'),
    shareSurplus: money('share_surplus'),
    ...postingColumns(),
  },
  (t) => [
    unique('stocktakes_number_key').on(t.number),
    check(
      'stocktakes_share',
      sql`(${t.shareMonth} IS NULL) = (${t.shareShortage} IS NULL)
        AND (${t.shareMonth} IS NULL) = (${t.shareSurplus} IS NULL)
        AND (${t.shareMonth} IS NULL OR ${t.shareMonth} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$')
        AND (${t.shareShortage} IS NULL OR ${t.shareShortage} >= 0)
        AND (${t.shareSurplus} IS NULL OR ${t.shareSurplus} >= 0)`,
    ),
    check('stocktakes_kind', inList(t.kind, STOCKTAKE_KINDS)),
    check(
      'stocktakes_scope',
      sql`(${t.kind} = 'PRODUCT') = (${t.scopeMode} IS NOT NULL)
        AND (${t.scopeMode} IS NULL OR ${inList(t.scopeMode, COUNT_SCOPE_MODES)})
        AND (${t.uncounted} IS NULL OR ${inList(t.uncounted, COUNT_UNCOUNTED_MODES)})`,
    ),
    check(
      'stocktakes_parties',
      sql`(${t.surplusPartyKind} IS NULL OR ${inList(t.surplusPartyKind, COUNT_PARTY_KINDS)})
        AND (${t.shortagePartyKind} IS NULL OR ${inList(t.shortagePartyKind, COUNT_PARTY_KINDS)})
        AND (${t.surplusPartyKind} IS NULL) = (${t.surplusPartyName} IS NULL)
        AND (${t.shortagePartyKind} IS NULL) = (${t.shortagePartyName} IS NULL)
        AND (NOT ${t.shortageCharged} OR ${t.shortagePartyKind} IS NOT NULL)`,
    ),
    index('stocktakes_warehouse_idx').on(t.warehouseId, t.status, t.id),
    check('stocktakes_status', inList(t.status, STOCKTAKE_STATUSES)),
    check(
      'stocktakes_approved',
      sql`(${t.status} = 'APPROVED') = (${t.number} IS NOT NULL AND ${t.postedAt} IS NOT NULL
        AND ${t.effectiveDate} IS NOT NULL)`,
    ),
    check(
      'stocktakes_started',
      sql`(${t.status} <> 'DRAFT' OR ${t.startedAt} IS NULL)
        AND (${t.status} NOT IN ('COUNTING', 'REVIEW', 'APPROVED') OR ${t.startedAt} IS NOT NULL)`,
    ),
    check('stocktakes_note', sql`${t.note} IS NULL OR length(${t.note}) BETWEEN 1 AND 500`),
  ],
);

/**
 * The bins a stocktake counts. A counter finishes each bin (ADR-0038): its uncounted lines become 0
 * and the bin is marked, so an empty shelf is told apart from one nobody reached.
 */
export const stocktakeBins = pgTable(
  'stocktake_bins',
  {
    stocktakeId: ref('stocktake_id')
      .notNull()
      .references(() => stocktakes.id),
    binId: ref('bin_id')
      .notNull()
      .references(() => bins.id),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    finishedBy: userRef('finished_by'),
  },
  (t) => [
    unique('stocktake_bins_key').on(t.stocktakeId, t.binId),
    check('stocktake_bins_finished', sql`(${t.finishedAt} IS NULL) = (${t.finishedBy} IS NULL)`),
  ],
);

export const stocktakeLines = pgTable(
  'stocktake_lines',
  {
    id: id(),
    stocktakeId: ref('stocktake_id')
      .notNull()
      .references(() => stocktakes.id),
    binId: ref('bin_id')
      .notNull()
      .references(() => bins.id),
    productId: ref('product_id')
      .notNull()
      .references(() => products.id),
    lotId: ref('lot_id').references(() => lots.id),
    /** On hand when counting started; 0 for goods found during the count. */
    expectedQty: qty('expected_qty').notNull(),
    countedQty: qty('counted_qty'),
    /**
     * When a person last counted the line. Finishing a bin sets the lines nobody counted to 0 and
     * leaves this NULL: «not found», never shown to counters (ADR-0038).
     */
    countedAt: timestamp('counted_at', { withTimezone: true }),
    /** Cost per base unit of a surplus; NULL = the average at approval. */
    unitCost: cost('unit_cost'),
    /**
     * A product count's later correction (ADR-0372): the refresh whose difference these rows post;
     * NULL on the approval's own rows and on every shelf count.
     */
    refreshId: ref('refresh_id'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('stocktake_lines_key')
      .on(t.stocktakeId, t.binId, t.productId, t.lotId, t.refreshId)
      .nullsNotDistinct(),
    check(
      'stocktake_lines_qty',
      sql`${t.expectedQty} >= 0 AND (${t.countedQty} IS NULL OR ${t.countedQty} >= 0)
        AND (${t.unitCost} IS NULL OR ${t.unitCost} >= 0)`,
    ),
    check('stocktake_lines_counted', sql`${t.countedAt} IS NULL OR ${t.countedQty} IS NOT NULL`),
  ],
);

/**
 * A product count's lines (ADR-0176): one per product. `expected_qty` is the warehouse's on-hand
 * when the product was first counted, or the closing balance of the count's `balance_date`
 * (ADR-0405); below zero when the stock was (ADR-0341). `ledger_mark` is the newest ledger row in
 * it: what moved after it is the count's «later change». `counted_qty` sums the sent entries.
 */
export const stockCountLines = pgTable(
  'stock_count_lines',
  {
    id: id(),
    stocktakeId: ref('stocktake_id')
      .notNull()
      .references(() => stocktakes.id),
    productId: ref('product_id')
      .notNull()
      .references(() => products.id),
    /** In the list the count was created with; false = scanned in although outside it. */
    listed: boolean('listed').notNull().default(true),
    expectedQty: qty('expected_qty'),
    firstCountedAt: timestamp('first_counted_at', { withTimezone: true }),
    ledgerMark: ref('ledger_mark'),
    countedQty: qty('counted_qty'),
    /** The line's own account and party; otherwise the count's default by the difference's sign. */
    settleOwn: boolean('settle_own').notNull().default(false),
    accountCode: text('account_code'),
    partyKind: text('party_kind', { enum: COUNT_PARTY_KINDS }),
    partyId: ref('party_id'),
    partyName: text('party_name'),
    charged: boolean('charged').notNull().default(false),
    /** Why the product differs, written in the count window (ADR-0177). */
    reason: text('reason'),
    /** Frozen at approval: what was posted, at what cost, and the debt it made. */
    differenceQty: qty('difference_qty'),
    unitCost: cost('unit_cost'),
    chargeAmount: money('charge_amount'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('stock_count_lines_key').on(t.stocktakeId, t.productId),
    index('stock_count_lines_product_idx').on(t.productId, t.stocktakeId),
    check(
      'stock_count_lines_first',
      sql`(${t.expectedQty} IS NULL) = (${t.firstCountedAt} IS NULL)
        AND (${t.expectedQty} IS NULL) = (${t.ledgerMark} IS NULL)
        AND (${t.countedQty} IS NULL OR ${t.countedQty} >= 0)`,
    ),
    check(
      'stock_count_lines_party',
      sql`(${t.partyKind} IS NULL OR ${inList(t.partyKind, COUNT_PARTY_KINDS)})
        AND (${t.partyKind} IS NULL) = (${t.partyName} IS NULL)
        AND (NOT ${t.charged} OR ${t.partyKind} IS NOT NULL)`,
    ),
    check(
      'stock_count_lines_reason',
      sql`${t.reason} IS NULL OR char_length(${t.reason}) BETWEEN 1 AND 500`,
    ),
  ],
);

/**
 * An employee's part of an approved count's difference (ADR-0369): the percent typed at approval
 * and the whole tögrög it came to, taken from the pay of the count's `share_month`.
 */
export const stockCountShares = pgTable(
  'stock_count_shares',
  {
    id: id(),
    stocktakeId: ref('stocktake_id')
      .notNull()
      .references(() => stocktakes.id),
    userId: userRef('user_id').notNull(),
    userName: text('user_name').notNull(),
    percent: percent('percent').notNull(),
    /** What the employee bears now; a refresh after approval (ADR-0372) recomputes it. */
    amount: money('amount').notNull(),
    /**
     * What was sent to payroll so far when it differs from `amount` (ADR-0372): a refresh that
     * raised the share deducts the rise; one that lowered it leaves the excess for the accountant.
     * NULL = the same as `amount`.
     */
    deducted: money('deducted'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('stock_count_shares_key').on(t.stocktakeId, t.userId),
    check(
      'stock_count_shares_values',
      sql`${t.percent} > 0 AND ${t.percent} <= 100 AND ${t.amount} >= 0
        AND ${t.amount} = round(${t.amount}) AND length(${t.userName}) BETWEEN 1 AND 200`,
    ),
  ],
);

/**
 * Who was called to a product count (ADR-0393), chosen when it is made or later. Whoever runs the
 * counts marks each: came or not, and how they took part; their KPI «Тооллогын оролцоо» reads it.
 */
export const stockCountParticipants = pgTable(
  'stock_count_participants',
  {
    stocktakeId: ref('stocktake_id')
      .notNull()
      .references(() => stocktakes.id),
    userId: userRef('user_id').notNull(),
    /** NULL until marked. */
    came: boolean('came'),
    /** Only of someone who came. */
    rating: text('rating', { enum: COUNT_PARTICIPANT_RATINGS }),
    note: text('note'),
    markedAt: timestamp('marked_at', { withTimezone: true }),
    markedBy: userRef('marked_by'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.stocktakeId, t.userId] }),
    index('stock_count_participants_user_idx').on(t.userId),
    check(
      'stock_count_participants_mark',
      sql`(${t.came} IS NULL) = (${t.markedAt} IS NULL)
        AND (${t.markedAt} IS NULL) = (${t.markedBy} IS NULL)
        AND (${t.came} IS TRUE) = (${t.rating} IS NOT NULL)
        AND (${t.rating} IS NULL OR ${inList(t.rating, COUNT_PARTICIPANT_RATINGS)})
        AND (${t.markedBy} IS NULL OR ${t.markedBy} <> ${t.userId})`,
    ),
    check(
      'stock_count_participants_note',
      sql`(${t.note} IS NULL OR length(btrim(${t.note})) BETWEEN 1 AND 300)
        AND (${t.rating} IS NULL OR ${t.rating} = 'GOOD' OR ${t.note} IS NOT NULL)`,
    ),
  ],
);

/**
 * «Үлдэгдэл шинэчлэх» on a product count (ADR-0372): documents posted after a product was first
 * counted that belong before the count (a late receipt, a missed transfer) are taken into its
 * expected quantity. Before approval only the expected quantity moves; after it, each changed
 * product's correction is posted under the count's own number for the change alone.
 */
export const stockCountRefreshes = pgTable(
  'stock_count_refreshes',
  {
    id: id(),
    stocktakeId: ref('stocktake_id')
      .notNull()
      .references(() => stocktakes.id),
    /** The count was already approved: the change was posted. */
    afterApproval: boolean('after_approval').notNull(),
    products: integer('products').notNull(),
    /** The employees' share total before and after, when the count was split (ADR-0369). */
    sharesBefore: money('shares_before'),
    sharesAfter: money('shares_after'),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
  },
  (t) => [
    index('stock_count_refreshes_stocktake_idx').on(t.stocktakeId, t.id),
    check(
      'stock_count_refreshes_values',
      sql`${t.products} >= 0 AND (${t.sharesBefore} IS NULL) = (${t.sharesAfter} IS NULL)`,
    ),
  ],
);

/** One product a refresh changed: its expected quantity and its posted difference, before and after. */
export const stockCountRefreshLines = pgTable(
  'stock_count_refresh_lines',
  {
    id: id(),
    refreshId: ref('refresh_id')
      .notNull()
      .references(() => stockCountRefreshes.id),
    stocktakeId: ref('stocktake_id')
      .notNull()
      .references(() => stocktakes.id),
    productId: ref('product_id')
      .notNull()
      .references(() => products.id),
    countedQty: qty('counted_qty'),
    expectedBefore: qty('expected_before').notNull(),
    expectedAfter: qty('expected_after').notNull(),
    /** Only after approval: what the count had posted for the product, and what it posts now. */
    differenceBefore: qty('difference_before'),
    differenceAfter: qty('difference_after'),
  },
  (t) => [
    unique('stock_count_refresh_lines_key').on(t.refreshId, t.productId),
    index('stock_count_refresh_lines_stocktake_idx').on(t.stocktakeId, t.productId),
    check(
      'stock_count_refresh_lines_diff',
      sql`(${t.differenceBefore} IS NULL) = (${t.differenceAfter} IS NULL)`,
    ),
  ],
);

/**
 * A document a refresh took in, up to a ledger row: its rows up to `through_ledger_id` are inside
 * the expected quantity from then on and are never taken twice (ADR-0372).
 */
export const stockCountRefreshDocs = pgTable(
  'stock_count_refresh_docs',
  {
    id: id(),
    refreshId: ref('refresh_id')
      .notNull()
      .references(() => stockCountRefreshes.id),
    stocktakeId: ref('stocktake_id')
      .notNull()
      .references(() => stocktakes.id),
    docType: text('doc_type').notNull(),
    docId: ref('doc_id').notNull(),
    number: text('number'),
    throughLedgerId: ref('through_ledger_id').notNull(),
    qty: qty('qty').notNull(),
  },
  (t) => [
    unique('stock_count_refresh_docs_key').on(t.refreshId, t.docType, t.docId),
    index('stock_count_refresh_docs_stocktake_idx').on(t.stocktakeId, t.docType, t.docId),
  ],
);

/** A staff member's turn at a count: started on the phone, closed by «Илгээх» (ADR-0176 #5). */
export const stockCountSessions = pgTable(
  'stock_count_sessions',
  {
    id: id(),
    stocktakeId: ref('stocktake_id')
      .notNull()
      .references(() => stocktakes.id),
    userId: userRef('user_id').notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    sentBy: userRef('sent_by'),
  },
  (t) => [
    uniqueIndex('stock_count_sessions_open_key')
      .on(t.stocktakeId, t.userId)
      .where(sql`${t.sentAt} IS NULL`),
    index('stock_count_sessions_stocktake_idx').on(t.stocktakeId, t.id),
    check('stock_count_sessions_sent', sql`(${t.sentAt} IS NULL) = (${t.sentBy} IS NULL)`),
  ],
);

/** One typed quantity: 10 and then 2 are two rows, never summed away (ADR-0176 #3). */
export const stockCountEntries = pgTable(
  'stock_count_entries',
  {
    id: id(),
    sessionId: ref('session_id')
      .notNull()
      .references(() => stockCountSessions.id),
    stocktakeId: ref('stocktake_id')
      .notNull()
      .references(() => stocktakes.id),
    productId: ref('product_id')
      .notNull()
      .references(() => products.id),
    userId: userRef('user_id').notNull(),
    productUnitId: ref('product_unit_id')
      .notNull()
      .references(() => productUnits.id),
    enteredQty: qty('entered_qty').notNull(),
    factorSnapshot: factor('factor_snapshot').notNull(),
    qtyBase: qty('qty_base').notNull(),
    createdAt: createdAt(),
    voidedAt: timestamp('voided_at', { withTimezone: true }),
    /** Typed in the count window in place of the counters' entries (ADR-0181). */
    correction: boolean('correction').notNull().default(false),
    /** The counter's clip of the product being counted (ADR-0282). */
    videoFileId: ref('video_file_id').references(() => files.id),
  },
  (t) => [
    index('stock_count_entries_session_idx').on(t.sessionId, t.id),
    index('stock_count_entries_product_idx').on(t.stocktakeId, t.productId, t.id),
    check(
      'stock_count_entries_qty',
      sql`${t.enteredQty} >= 0 AND ${t.qtyBase} >= 0 AND ${t.factorSnapshot} > 0`,
    ),
  ],
);

/** One row per reconciliation run (§5.3 D10), OK or DRIFT, with the first differences. */
export const reconciliationRuns = pgTable(
  'reconciliation_runs',
  {
    id: id(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }).notNull().defaultNow(),
    status: text('status', { enum: RECONCILIATION_STATUSES }).notNull(),
    diffCount: integer('diff_count').notNull(),
    diffs: jsonValue('diffs').notNull(),
    triggeredBy: text('triggered_by').notNull(),
  },
  (t) => [
    index('reconciliation_runs_started_idx').on(t.startedAt),
    check('reconciliation_runs_status', inList(t.status, RECONCILIATION_STATUSES)),
    check(
      'reconciliation_runs_count',
      sql`${t.diffCount} >= 0 AND (${t.status} = 'OK') = (${t.diffCount} = 0)`,
    ),
  ],
);

export const LOCATION_MOVE_STATUSES = ['DRAFT', 'SENT', 'POSTED', 'CANCELLED'] as const;
export const LOCATION_MOVE_SIDES = ['SOURCE', 'DEST'] as const;

/**
 * «Хөдөлгөөн» (MV-, ADR-0371, owner 2026-12-16): goods already moved between locations in real
 * life, written down afterwards. Every line has its own source and destination; once sent, the
 * keeper of each location goods leave and the sellers of each location they reach confirm their
 * quantities, in any order; the stock moves (one received push per source → destination pair,
 * `transfers`) only when every location of both sides has confirmed and the two sides agree on
 * every line. No shelf anywhere.
 */
export const locationMoves = pgTable(
  'location_moves',
  {
    id: id(),
    /** Drawn when first sent; kept when taken back to a draft. */
    number: text('number'),
    status: text('status', { enum: LOCATION_MOVE_STATUSES }).notNull().default('DRAFT'),
    note: text('note'),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    sentBy: userRef('sent_by'),
    postedAt: timestamp('posted_at', { withTimezone: true }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    cancelledBy: userRef('cancelled_by'),
    cancelReason: text('cancel_reason'),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('location_moves_number_key').on(t.number),
    index('location_moves_status_idx').on(t.status, t.id),
    check('location_moves_status', inList(t.status, LOCATION_MOVE_STATUSES)),
    check(
      'location_moves_states',
      sql`(${t.status} = 'DRAFT' OR ${t.number} IS NOT NULL OR ${t.status} = 'CANCELLED')
        AND (${t.status} <> 'SENT' OR ${t.sentAt} IS NOT NULL)
        AND ((${t.status} = 'POSTED') = (${t.postedAt} IS NOT NULL))
        AND ((${t.status} = 'CANCELLED') = (${t.cancelledAt} IS NOT NULL))`,
    ),
    check('location_moves_note', sql`${t.note} IS NULL OR length(${t.note}) BETWEEN 1 AND 500`),
    check(
      'location_moves_cancel_reason',
      sql`${t.cancelReason} IS NULL OR length(${t.cancelReason}) BETWEEN 1 AND 300`,
    ),
  ],
);

/**
 * One product moved from one location to another, in the product's base unit: what the maker
 * wrote, what the source confirmed sending and what the destination confirmed receiving.
 */
export const locationMoveLines = pgTable(
  'location_move_lines',
  {
    id: id(),
    moveId: ref('move_id')
      .notNull()
      .references(() => locationMoves.id),
    productId: ref('product_id')
      .notNull()
      .references(() => products.id),
    sourceWarehouseId: ref('source_warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    destWarehouseId: ref('dest_warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    qtyBase: qty('qty_base').notNull(),
    /** Set by the source's confirmation; kept when it is withdrawn. */
    sentQtyBase: qty('sent_qty_base'),
    /** Set by the destination's confirmation; kept when it is withdrawn. */
    receivedQtyBase: qty('received_qty_base'),
    /** The received push that moved the stock, once posted. */
    transferId: ref('transfer_id').references(() => transfers.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('location_move_lines_key').on(
      t.moveId,
      t.productId,
      t.sourceWarehouseId,
      t.destWarehouseId,
    ),
    index('location_move_lines_move_idx').on(t.moveId, t.id),
    check(
      'location_move_lines_qty',
      sql`${t.sourceWarehouseId} <> ${t.destWarehouseId}
        AND ${t.qtyBase} > 0
        AND (${t.sentQtyBase} IS NULL OR ${t.sentQtyBase} >= 0)
        AND (${t.receivedQtyBase} IS NULL OR ${t.receivedQtyBase} >= 0)`,
    ),
  ],
);

/**
 * Who must confirm a sent move: one row per location and side, made when it is sent; confirmed
 * while `confirmed_at` is set. A confirmation is withdrawn by its own location, or by the other
 * side confirming a different quantity on a line they share (the owner's card, 2026-12-16).
 */
export const locationMoveSignoffs = pgTable(
  'location_move_signoffs',
  {
    id: id(),
    moveId: ref('move_id')
      .notNull()
      .references(() => locationMoves.id),
    warehouseId: ref('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    side: text('side', { enum: LOCATION_MOVE_SIDES }).notNull(),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    confirmedBy: userRef('confirmed_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('location_move_signoffs_key').on(t.moveId, t.warehouseId, t.side),
    index('location_move_signoffs_open_idx')
      .on(t.warehouseId, t.moveId)
      .where(sql`${t.confirmedAt} IS NULL`),
    check('location_move_signoffs_side', inList(t.side, LOCATION_MOVE_SIDES)),
    check(
      'location_move_signoffs_confirmed',
      sql`(${t.confirmedAt} IS NULL) = (${t.confirmedBy} IS NULL)`,
    ),
  ],
);

/**
 * A door lock on the building's network (ADR-0381): an ESP32 beside a warehouse's door asks the api
 * whether a scanned movement document opens it. It signs its calls with a token whose sha-256 is
 * kept here; the token itself is shown once, when made.
 */
export const doorDevices = pgTable(
  'door_devices',
  {
    id: id(),
    name: text('name').notNull(),
    warehouseId: ref('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    tokenHash: text('token_hash').notNull(),
    /** The token's first characters, shown on the list to tell tokens apart. */
    tokenHint: text('token_hint').notNull(),
    tokenIssuedAt: timestamp('token_issued_at', { withTimezone: true }).notNull().defaultNow(),
    /** How long after its confirmation a document still opens this door. */
    validHours: integer('valid_hours').notNull().default(24),
    /** How many seconds the lock stays open. */
    openSeconds: integer('open_seconds').notNull().default(5),
    active: boolean('active').notNull().default(true),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('door_devices_token_hash').on(t.tokenHash),
    check(
      'door_devices_values',
      sql`length(${t.name}) BETWEEN 1 AND 60
        AND ${t.validHours} BETWEEN 1 AND 720
        AND ${t.openSeconds} BETWEEN 1 AND 60
        AND length(${t.tokenHash}) = 64`,
    ),
  ],
);

export const DOOR_DOC_KINDS = ['TR', 'MV', 'ORDER'] as const;

/**
 * Every attempt to open a door (ADR-0381), let in or refused; append-only. A document opens a door
 * once: the let-in rows are unique by door and document.
 */
export const doorAccessLog = pgTable(
  'door_access_log',
  {
    id: id(),
    /** Null: the token named no door. */
    deviceId: ref('device_id').references(() => doorDevices.id),
    /** What the scanner read, trimmed and cut to 100 characters. */
    code: text('code').notNull(),
    /** The document the code named, when one was found. */
    docKind: text('doc_kind', { enum: DOOR_DOC_KINDS }),
    docNumber: text('doc_number'),
    ok: boolean('ok').notNull(),
    reason: text('reason'),
    ip: text('ip'),
    createdAt: createdAt(),
  },
  (t) => [
    index('door_access_log_device_idx').on(t.deviceId, t.id),
    uniqueIndex('door_access_log_once')
      .on(t.deviceId, t.docNumber)
      .where(sql`${t.ok}`),
    check(
      'door_access_log_values',
      sql`length(${t.code}) <= 100
        AND (${t.docKind} IS NULL OR ${inList(t.docKind, DOOR_DOC_KINDS)})
        AND (NOT ${t.ok} OR (${t.deviceId} IS NOT NULL AND ${t.docNumber} IS NOT NULL))
        AND (${t.reason} IS NULL OR length(${t.reason}) <= 200)
        AND (${t.ip} IS NULL OR length(${t.ip}) <= 64)`,
    ),
  ],
);
