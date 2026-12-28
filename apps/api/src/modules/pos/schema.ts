import {
  EBARIMT_STATUSES,
  POS_EVENT_KINDS,
  POS_LIMITS,
  POS_STATUSES,
  RECEIPT_TYPES,
  SALE_KINDS,
  SHIFT_STATUSES,
  CARD_TERMINALS,
  PAYMENT_TYPE_KINDS,
  QPAY_INVOICE_STATUSES,
  TENDER_KINDS,
  VOID_REASONS,
  SALE_REVIEW_DAILY,
  SALE_REVIEW_HIGH_FROM,
  SALE_REVIEW_MAX_DAILY,
  VOID_REVIEW_NOTE_MAX,
  VOID_REVIEW_OUTCOMES,
  VOUCHER_BATCH_STATUSES,
  VOUCHER_EFFECTS,
  VOUCHER_ISSUES,
  VOUCHER_KINDS,
  VOUCHER_LIMITS,
  VOUCHER_STATUSES,
  GENDERS,
  LOYALTY_ENTRY_KINDS,
  LOYALTY_ISSUES,
  LOYALTY_LIMITS,
  LOYALTY_MEMBER_STATUSES,
  RECEIPT_TEMPLATE_KINDS,
  RECEIPT_TEMPLATE_LIMITS,
  type PaymentHandover,
  type ReceiptLayout,
  CONVERSION_LIMITS,
  CONVERSION_STATUSES,
  OFFICE_RETURN_LIMITS,
  OFFICE_RETURN_MODES,
  OFFICE_RETURN_RECEIPT_STATES,
  OFFICE_RETURN_SIDES,
  STOCK_DECISION_KINDS,
} from '@tugeel/shared/pos';
import { REG_NO_MAX_LENGTH } from '@tugeel/shared/taxpayer';
import { PRICE_BASES } from '@tugeel/shared/pricing';
import { type SQL, sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { cost, factor, jsonValue, money, percent, qty } from '../../common/db/types';
import { categories, productUnits, products, VAT_TYPES } from '../catalog/schema';
import { creditNotes, invoices } from '../finance/schema';
import { users, warehouses } from '../identity/schema';
import { adjustments } from '../inventory/schema';
import { customers } from '../partners/schema';
import { salesOrders, salesPipelines, salesStages } from '../sales/schema';

// The tables of the supermarket POS on the centre (docs/modules/pos.md, ADR-0063, ADR-0064). The
// store's edge replays its documents here with the uuids the tills gave them; the centre is the
// system of record for stock and money. Migration 0027_pos adds by hand: the REVOKEs, the
// append-only guard of the tenders, the finance and inventory CHECKs that grew, and the
// assistant's movement view with the POS numbers.

const id = () => bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity();
const ref = (name: string) => bigint(name, { mode: 'number' });
const userRef = (name: string) => ref(name).references(() => users.id);
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp('updated_at', { withTimezone: true }).notNull().defaultNow();
const inList = (column: AnyPgColumn, values: readonly string[]): SQL =>
  sql`${column} IN (${sql.join(
    values.map((value) => sql.raw(`'${value}'`)),
    sql`, `,
  )})`;
/** A limit from the shared package, inlined: a bound parameter would not do in a CHECK. */
const lim = (value: number): SQL => sql.raw(String(value));
const textLength = (column: AnyPgColumn, max: number): SQL =>
  sql`${column} IS NULL OR length(${column}) BETWEEN 1 AND ${lim(max)}`;

/**
 * The store's settings (ADR-0063 #2): one row; absent until the admin saves it. Every till inherits
 * them unless it overrides a value on its own row (ADR-0289).
 */
export const posSettings = pgTable(
  'pos_settings',
  {
    id: smallint('id').primaryKey(),
    /** The STORE warehouse whose SALESFLOOR the tills sell from. */
    storeWarehouseId: ref('store_warehouse_id').references(() => warehouses.id),
    /** The cash box the accountant books a shift's cash into by default (`fin.money_accounts`). */
    handoverMoneyAccountId: ref('handover_money_account_id'),
    /**
     * ADR-0300: the customer whose party the till's cash and card takings stand on when the chart
     * puts POS_CASH / CARD_CLEARING on a receivable account (the owner's 120104 / 120105); null =
     * no party (the accounts are plain ones).
     */
    tillPartyCustomerId: ref('till_party_customer_id').references(() => customers.id),
    /**
     * ADR-0339: the account a till's handed-in cash is received against (the hand-over voucher's
     * other side, `fin.accounts`); null = the POS_CASH role's account.
     */
    handinGlAccountId: ref('handin_gl_account_id'),
    returnWindowDays: smallint('return_window_days')
      .notNull()
      .default(POS_LIMITS.defaultReturnWindowDays),
    snapshotIntervalSec: integer('snapshot_interval_sec')
      .notNull()
      .default(POS_LIMITS.defaultSnapshotIntervalSec),
    supervisorRequired: boolean('supervisor_required').notNull().default(true),
    /** ADR-0065: the printed receipt's heading (the store's name) and closing line. */
    receiptTitle: text('receipt_title'),
    receiptFooter: text('receipt_footer'),
    /** ADR-0065: the store's district (сум) code and default classification code for e-Barimt. */
    ebarimtDistrictCode: text('ebarimt_district_code'),
    ebarimtClassificationCode: text('ebarimt_classification_code'),
    /**
     * ADR-0343 (owner 2026-12-14): «Касс камер хяналт»'s daily quota, set by the admin: a receipt
     * from `sale_review_high_from` is high-amount; how many high- and low-amount receipts are to
     * be checked each day.
     */
    saleReviewHighFrom: money('sale_review_high_from')
      .notNull()
      .default(sql`${sql.raw(SALE_REVIEW_HIGH_FROM)}`),
    saleReviewHighDaily: smallint('sale_review_high_daily')
      .notNull()
      .default(SALE_REVIEW_DAILY.HIGH),
    saleReviewLowDaily: smallint('sale_review_low_daily').notNull().default(SALE_REVIEW_DAILY.LOW),
    updatedBy: userRef('updated_by'),
    updatedAt: updatedAt(),
  },
  (t) => [
    check('pos_settings_single', sql`${t.id} = 1`),
    check(
      'pos_settings_sale_review',
      sql`${t.saleReviewHighFrom} > 0 AND ${t.saleReviewHighFrom} = trunc(${t.saleReviewHighFrom}) AND ${t.saleReviewHighDaily} BETWEEN 0 AND ${lim(SALE_REVIEW_MAX_DAILY)} AND ${t.saleReviewLowDaily} BETWEEN 0 AND ${lim(SALE_REVIEW_MAX_DAILY)}`,
    ),
    check(
      'pos_settings_return_window',
      sql`${t.returnWindowDays} BETWEEN 0 AND ${lim(POS_LIMITS.maxReturnWindowDays)}`,
    ),
    check('pos_settings_receipt_title', textLength(t.receiptTitle, POS_LIMITS.maxReceiptText)),
    check('pos_settings_receipt_footer', textLength(t.receiptFooter, POS_LIMITS.maxReceiptText)),
    check(
      'pos_settings_district_code',
      sql`${t.ebarimtDistrictCode} IS NULL OR ${t.ebarimtDistrictCode} ~ '^[0-9]{4}$'`,
    ),
    check(
      'pos_settings_classification_code',
      sql`${t.ebarimtClassificationCode} IS NULL OR ${t.ebarimtClassificationCode} ~ '^[0-9]{7}$'`,
    ),
    check(
      'pos_settings_snapshot_interval',
      sql`${t.snapshotIntervalSec} BETWEEN ${lim(POS_LIMITS.minSnapshotIntervalSec)} AND ${lim(POS_LIMITS.maxSnapshotIntervalSec)}`,
    ),
  ],
);

/**
 * A store's edge server (ADR-0063 #1): the process on the store's LAN the tills talk to. It
 * authenticates to the centre with a token whose sha-256 is kept here (ADR-0063 #6).
 */
export const posEdgeNodes = pgTable(
  'pos_edge_nodes',
  {
    id: id(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    tokenHash: text('token_hash'),
    tokenPrefix: text('token_prefix'),
    tokenIssuedAt: timestamp('token_issued_at', { withTimezone: true }),
    appVersion: text('app_version'),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
    lastPullAt: timestamp('last_pull_at', { withTimezone: true }),
    lastPushAt: timestamp('last_push_at', { withTimezone: true }),
    /** Documents the edge still has to replay, as it last reported. */
    backlog: integer('backlog').notNull().default(0),
    /** The edge's clock minus the centre's, in milliseconds, as it last reported. */
    clockSkewMs: integer('clock_skew_ms'),
    snapshotVersion: text('snapshot_version'),
    /** ADR-0065: the store PosAPI as the edge last read it (`GET /rest/info`, heartbeat). */
    posapiVersion: text('posapi_version'),
    /** PosAPI's `lastSentDate` verbatim: when it last sent its receipts to the tax office. */
    posapiLastSent: text('posapi_last_sent'),
    posapiLeftLotteries: integer('posapi_left_lotteries'),
    posapiCheckedAt: timestamp('posapi_checked_at', { withTimezone: true }),
    posapiError: text('posapi_error'),
    /** ADR-0136: sha-256 of the one-time code a new edge links with, until it expires. */
    linkCodeHash: text('link_code_hash'),
    linkExpiresAt: timestamp('link_expires_at', { withTimezone: true }),
    /** Wrong codes tried against the code in force; the fifth voids it. */
    linkAttempts: integer('link_attempts').notNull().default(0),
    status: text('status', { enum: POS_STATUSES }).notNull().default('ACTIVE'),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('pos_edge_nodes_code').on(t.code),
    check(
      'pos_edge_nodes_link',
      sql`(${t.linkCodeHash} IS NULL) = (${t.linkExpiresAt} IS NULL) AND ${t.linkAttempts} >= 0`,
    ),
    check('pos_edge_nodes_code_shape', sql`${t.code} ~ '^[A-Z0-9][A-Z0-9_-]{0,15}$'`),
    check('pos_edge_nodes_name', sql`length(${t.name}) BETWEEN 1 AND ${lim(POS_LIMITS.maxName)}`),
    check('pos_edge_nodes_status', inList(t.status, POS_STATUSES)),
    check('pos_edge_nodes_token', sql`(${t.tokenHash} IS NULL) = (${t.tokenPrefix} IS NULL)`),
    check('pos_edge_nodes_backlog', sql`${t.backlog} >= 0`),
  ],
);

/** A till (касс): a code printed on its receipts, its printer and drawer (owner 2026-10-16). */
export const posTills = pgTable(
  'pos_tills',
  {
    id: id(),
    edgeNodeId: ref('edge_node_id')
      .notNull()
      .references(() => posEdgeNodes.id),
    /**
     * The STORE warehouse this till sells from and takes returns onto (ADR-0123): the edge's by
     * default, another of the same branch when a second sales floor keeps its own stock.
     */
    warehouseId: ref('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    code: text('code').notNull(),
    name: text('name').notNull(),
    printerHost: text('printer_host'),
    printerPort: integer('printer_port').notNull().default(9100),
    drawerKick: boolean('drawer_kick').notNull().default(true),
    /**
     * ADR-0111: the till PC's receipt printer as the admin noted it (information only: Chrome
     * prints to the PC's Windows default printer with --kiosk-printing).
     */
    printerName: text('printer_name'),
    /** ADR-0141: the receipt templates this POS prints with; null: the default of the kind. */
    saleTemplateId: ref('sale_template_id').references(() => posReceiptTemplates.id),
    returnTemplateId: ref('return_template_id').references(() => posReceiptTemplates.id),
    /**
     * ADR-0289: the till's own settings; null inherits the store's (`pos_settings`). The cash box
     * is a `fin.money_accounts` id without a foreign key (another schema, as on `pos_settings`):
     * the service checks it is an active cash box.
     */
    handoverMoneyAccountId: ref('handover_money_account_id'),
    /**
     * ADR-0310: the bank account (a `fin.money_accounts` id, no foreign key) this till's transfers
     * arrive in; «Шилжүүлэг» of the hand-in opens its statement of the day. Set on «Кассын тайлан».
     */
    transferMoneyAccountId: ref('transfer_money_account_id'),
    returnWindowDays: smallint('return_window_days'),
    supervisorRequired: boolean('supervisor_required'),
    receiptTitle: text('receipt_title'),
    receiptFooter: text('receipt_footer'),
    ebarimtDistrictCode: text('ebarimt_district_code'),
    ebarimtClassificationCode: text('ebarimt_classification_code'),
    /** sha-256 of the one-time code a manager types to bind a browser to this till (S2). */
    pairingCodeHash: text('pairing_code_hash'),
    pairingExpiresAt: timestamp('pairing_expires_at', { withTimezone: true }),
    status: text('status', { enum: POS_STATUSES }).notNull().default('ACTIVE'),
    lastSaleAt: timestamp('last_sale_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('pos_tills_node_code').on(t.edgeNodeId, t.code),
    index('pos_tills_warehouse_idx').on(t.warehouseId),
    check(
      'pos_tills_code_shape',
      sql`length(${t.code}) BETWEEN 1 AND ${lim(POS_LIMITS.maxTillCode)} AND ${t.code} !~ '[[:space:]]'`,
    ),
    check('pos_tills_name', sql`length(${t.name}) BETWEEN 1 AND ${lim(POS_LIMITS.maxName)}`),
    check('pos_tills_printer', sql`${textLength(t.printerHost, 253)}`),
    check('pos_tills_port', sql`${t.printerPort} BETWEEN 1 AND 65535`),
    check('pos_tills_status', inList(t.status, POS_STATUSES)),
    check(
      'pos_tills_pairing',
      sql`(${t.pairingCodeHash} IS NULL) = (${t.pairingExpiresAt} IS NULL)`,
    ),
    check(
      'pos_tills_return_window',
      sql`${t.returnWindowDays} IS NULL OR ${t.returnWindowDays} BETWEEN 0 AND ${lim(POS_LIMITS.maxReturnWindowDays)}`,
    ),
    check('pos_tills_receipt_title', textLength(t.receiptTitle, POS_LIMITS.maxReceiptText)),
    check('pos_tills_receipt_footer', textLength(t.receiptFooter, POS_LIMITS.maxReceiptText)),
    check(
      'pos_tills_district_code',
      sql`${t.ebarimtDistrictCode} IS NULL OR ${t.ebarimtDistrictCode} ~ '^[0-9]{4}$'`,
    ),
    check(
      'pos_tills_classification_code',
      sql`${t.ebarimtClassificationCode} IS NULL OR ${t.ebarimtClassificationCode} ~ '^[0-9]{7}$'`,
    ),
  ],
);

export const POS_TILL_ROLES = ['CASHIER', 'SUPERVISOR'] as const;
export type PosTillRole = (typeof POS_TILL_ROLES)[number];

/**
 * Who works a till (ADR-0124): the cashiers who may sign in at it and the supervisors who may
 * approve at it. A till with no rows of a role admits everyone the store admits for that role.
 */
export const posTillUsers = pgTable(
  'pos_till_users',
  {
    tillId: ref('till_id')
      .notNull()
      .references(() => posTills.id),
    userId: ref('user_id')
      .notNull()
      .references(() => users.id),
    role: text('role', { enum: POS_TILL_ROLES }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.tillId, t.userId, t.role] }),
    index('pos_till_users_user_idx').on(t.userId),
    check('pos_till_users_role', inList(t.role, POS_TILL_ROLES)),
  ],
);

/**
 * What a till sells (ADR-0124): the categories (with everything under them) its products come
 * from. A till with no rows sells the whole snapshot.
 */
export const posTillCategories = pgTable(
  'pos_till_categories',
  {
    tillId: ref('till_id')
      .notNull()
      .references(() => posTills.id),
    categoryId: ref('category_id')
      .notNull()
      .references(() => categories.id),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.tillId, t.categoryId] })],
);

/**
 * The ways to pay a till offers (ADR-0289), chosen from the store's payment types. A till with no
 * rows offers every active type; a list always holds the active cash type (returns pay back cash).
 */
export const posTillPaymentTypes = pgTable(
  'pos_till_payment_types',
  {
    tillId: ref('till_id')
      .notNull()
      .references(() => posTills.id),
    paymentTypeId: ref('payment_type_id')
      .notNull()
      .references((): AnyPgColumn => posPaymentTypes.id),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.tillId, t.paymentTypeId] }),
    index('pos_till_payment_types_type_idx').on(t.paymentTypeId),
  ],
);

/** A browser the edge bound to a till (S2); listed so the admin sees which screens are tills. */
export const posTillDevices = pgTable(
  'pos_till_devices',
  {
    id: id(),
    tillId: ref('till_id')
      .notNull()
      .references(() => posTills.id),
    deviceTokenHash: text('device_token_hash').notNull(),
    userAgent: text('user_agent'),
    boundBy: userRef('bound_by'),
    boundAt: timestamp('bound_at', { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('pos_till_devices_token').on(t.deviceTokenHash),
    index('pos_till_devices_till_idx').on(t.tillId),
    check('pos_till_devices_agent', sql`${textLength(t.userAgent, 300)}`),
  ],
);

/** A staff member who may work a till, with the PIN they log in with (ADR-0063 #6). */
export const posCashiers = pgTable(
  'pos_cashiers',
  {
    userId: ref('user_id')
      .primaryKey()
      .references(() => users.id),
    /** argon2id of the PIN, keyed with POS_PIN_PEPPER; never the PIN. */
    pinHash: text('pin_hash').notNull(),
    pinSetAt: timestamp('pin_set_at', { withTimezone: true }).notNull().defaultNow(),
    pinSetBy: userRef('pin_set_by'),
    status: text('status', { enum: POS_STATUSES }).notNull().default('ACTIVE'),
    failedCount: integer('failed_count').notNull().default(0),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
    updatedAt: updatedAt(),
  },
  (t) => [
    check('pos_cashiers_status', inList(t.status, POS_STATUSES)),
    check('pos_cashiers_failed', sql`${t.failedCount} >= 0`),
  ],
);

/**
 * The tills a cashier works (owner 2026-11-17, chosen when the cashier is added): a cashier with
 * no rows works every till. It narrows the till's own list (ADR-0124); both must admit the cashier.
 */
export const posCashierTills = pgTable(
  'pos_cashier_tills',
  {
    userId: ref('user_id')
      .notNull()
      .references(() => posCashiers.userId),
    tillId: ref('till_id')
      .notNull()
      .references(() => posTills.id),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.tillId] }),
    index('pos_cashier_tills_till_idx').on(t.tillId),
  ],
);

/**
 * A cashier's shift at a till (ADR-0064 #1): opened with a float, closed with a count; its money
 * is booked at the close and handed to the accountant afterwards.
 */
export const posShifts = pgTable(
  'pos_shifts',
  {
    id: id(),
    clientId: uuid('client_id').notNull(),
    edgeNodeId: ref('edge_node_id')
      .notNull()
      .references(() => posEdgeNodes.id),
    tillId: ref('till_id')
      .notNull()
      .references(() => posTills.id),
    cashierUserId: ref('cashier_user_id')
      .notNull()
      .references(() => users.id),
    number: text('number').notNull(),
    status: text('status', { enum: SHIFT_STATUSES }).notNull().default('OPEN'),
    openedAt: timestamp('opened_at', { withTimezone: true }).notNull(),
    openingFloat: money('opening_float').notNull(),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    countedCash: money('counted_cash'),
    floatKept: money('float_kept'),
    expectedCash: money('expected_cash'),
    /** counted − expected: positive = over, negative = short. */
    variance: money('variance'),
    note: text('note'),
    /**
     * ADR-0346: closed by the till server at the end of its day, nobody counting the drawer: the
     * count above is the expected cash (no variance) and the cashiers' cash is confirmed one by one.
     */
    autoClosed: boolean('auto_closed').notNull().default(false),
    /**
     * ADR-0346 #6 (owner 2026-12-12): whose cash a counted shift's count is, set by the floor
     * organiser where a cashier closed a shift opened by another to hand in their own drawer (before
     * one shift a day); null = the shift's cashier.
     */
    cashOwnerUserId: ref('cash_owner_user_id').references(() => users.id),
    salesCount: integer('sales_count').notNull().default(0),
    returnsCount: integer('returns_count').notNull().default(0),
    cashSales: money('cash_sales')
      .notNull()
      .default(sql`0`),
    cashRefunds: money('cash_refunds')
      .notNull()
      .default(sql`0`),
    cardSales: money('card_sales')
      .notNull()
      .default(sql`0`),
    cardRefunds: money('card_refunds')
      .notNull()
      .default(sql`0`),
    salesTotal: money('sales_total')
      .notNull()
      .default(sql`0`),
    returnsTotal: money('returns_total')
      .notNull()
      .default(sql`0`),
    salesVat: money('sales_vat')
      .notNull()
      .default(sql`0`),
    returnsVat: money('returns_vat')
      .notNull()
      .default(sql`0`),
    /** ADR-0109: sold on credit, and taken back off customers' debts (the CREDIT tenders). */
    creditSales: money('credit_sales')
      .notNull()
      .default(sql`0`),
    creditRefunds: money('credit_refunds')
      .notNull()
      .default(sql`0`),
    /** ADR-0110: paid by partner vouchers (the VOUCHER tenders of its sales). */
    voucherSales: money('voucher_sales')
      .notNull()
      .default(sql`0`),
    /** ADR-0111: bank transfers taken (and given back) at the till. */
    transferSales: money('transfer_sales')
      .notNull()
      .default(sql`0`),
    transferRefunds: money('transfer_refunds')
      .notNull()
      .default(sql`0`),
    /**
     * ADR-0112: paid with bonus points and given back as points (the POINTS tenders), and the
     * points its sales earned and its returns took back.
     */
    pointsSales: money('points_sales')
      .notNull()
      .default(sql`0`),
    pointsRefunds: money('points_refunds')
      .notNull()
      .default(sql`0`),
    pointsEarned: money('points_earned')
      .notNull()
      .default(sql`0`),
    pointsClawback: money('points_clawback')
      .notNull()
      .default(sql`0`),
    /** The core's journal entry (`fin.journal_entries`, ADR-0089): a plain id. */
    journalEntryId: ref('journal_entry_id'),
    journalNumber: text('journal_number'),
    /** The hand-over voucher: a Finance Core document id (ADR-0090), no FK leaves `fin`. */
    handoverPaymentId: ref('handover_payment_id'),
    handoverNumber: text('handover_number'),
    /** ADR-0310: the cash the hand-over voucher took; null on the shifts handed over before it. */
    handoverAmount: money('handover_amount'),
    handedOverAt: timestamp('handed_over_at', { withTimezone: true }),
    handedOverBy: userRef('handed_over_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('pos_shifts_client').on(t.edgeNodeId, t.clientId),
    uniqueIndex('pos_shifts_number').on(t.edgeNodeId, t.number),
    uniqueIndex('pos_shifts_open_till')
      .on(t.tillId)
      .where(sql`${t.status} = 'OPEN'`),
    index('pos_shifts_opened_idx').on(t.openedAt, t.id),
    index('pos_shifts_cashier_idx').on(t.cashierUserId, t.id),
    check('pos_shifts_status', inList(t.status, SHIFT_STATUSES)),
    check('pos_shifts_number', sql`length(${t.number}) BETWEEN 1 AND 40`),
    check('pos_shifts_float', sql`${t.openingFloat} >= 0`),
    check(
      'pos_shifts_closed',
      sql`(${t.status} = 'OPEN') = (${t.closedAt} IS NULL) AND (${t.closedAt} IS NULL) = (${t.countedCash} IS NULL) AND (${t.closedAt} IS NULL) = (${t.expectedCash} IS NULL) AND (${t.closedAt} IS NULL) = (${t.variance} IS NULL) AND (${t.closedAt} IS NULL) = (${t.floatKept} IS NULL)`,
    ),
    check(
      'pos_shifts_handed_over',
      sql`(${t.status} = 'HANDED_OVER') = (${t.handedOverAt} IS NOT NULL) AND (${t.handedOverAt} IS NULL) = (${t.handoverPaymentId} IS NULL)`,
    ),
    check(
      'pos_shifts_money',
      sql`${t.cashSales} >= 0 AND ${t.cashRefunds} >= 0 AND ${t.creditSales} >= 0 AND ${t.creditRefunds} >= 0 AND ${t.voucherSales} >= 0 AND ${t.transferSales} >= 0 AND ${t.transferRefunds} >= 0 AND ${t.pointsSales} >= 0 AND ${t.pointsRefunds} >= 0 AND ${t.pointsEarned} >= 0 AND ${t.pointsClawback} >= 0 AND ${t.cardSales} >= 0 AND ${t.cardRefunds} >= 0 AND ${t.salesTotal} >= 0 AND ${t.returnsTotal} >= 0 AND ${t.salesCount} >= 0 AND ${t.returnsCount} >= 0 AND (${t.countedCash} IS NULL OR ${t.countedCash} >= 0) AND (${t.floatKept} IS NULL OR ${t.floatKept} >= 0)`,
    ),
    check('pos_shifts_note', sql`${textLength(t.note, POS_LIMITS.maxNote)}`),
  ],
);

/**
 * A sale or a return at a till (ADR-0063 #3): the edge's uuid and number, the cashier, the money
 * and the e-Barimt facts the edge reports (never the lottery or the QR). Immutable but for the
 * receipt facts; a mistake is corrected by a RETURN.
 */
export const posSales = pgTable(
  'pos_sales',
  {
    id: id(),
    clientId: uuid('client_id').notNull(),
    edgeNodeId: ref('edge_node_id')
      .notNull()
      .references(() => posEdgeNodes.id),
    tillId: ref('till_id')
      .notNull()
      .references(() => posTills.id),
    shiftId: ref('shift_id')
      .notNull()
      .references(() => posShifts.id),
    cashierUserId: ref('cashier_user_id')
      .notNull()
      .references(() => users.id),
    /** The senior cashier who approved a return (ADR-0063 #7). */
    approvedBy: userRef('approved_by'),
    number: text('number').notNull(),
    kind: text('kind', { enum: SALE_KINDS }).notNull(),
    refundsSaleId: ref('refunds_sale_id').references((): AnyPgColumn => posSales.id),
    soldAt: timestamp('sold_at', { withTimezone: true }).notNull(),
    /** The Ulaanbaatar day of `sold_at`, as the edge printed it. */
    soldDay: text('sold_day').notNull(),
    subtotal: money('subtotal').notNull(),
    discountTotal: money('discount_total').notNull(),
    total: money('total').notNull(),
    vatTotal: money('vat_total').notNull(),
    receiptType: text('receipt_type', { enum: RECEIPT_TYPES }).notNull().default('B2C'),
    customerTin: text('customer_tin'),
    customerName: text('customer_name'),
    consumerNo: text('consumer_no'),
    ebarimtStatus: text('ebarimt_status', { enum: EBARIMT_STATUSES }).notNull().default('NONE'),
    ddtd: text('ddtd'),
    posapiDate: text('posapi_date'),
    billIdSuffix: text('bill_id_suffix'),
    inactiveId: text('inactive_id'),
    snapshotVersion: text('snapshot_version'),
    note: text('note'),
    /**
     * ADR-0109: the customer a CREDIT tender charged (a sale) or whose debt a return reduced, the
     * part on credit, the invoice of the sale or the credit note of the return, and what the
     * customer's limit was passed by when the centre accepted it (an offline sale is never
     * refused), with the office's «Шалгасан».
     */
    customerId: ref('customer_id').references(() => customers.id),
    creditTotal: money('credit_total')
      .notNull()
      .default(sql`0`),
    invoiceId: ref('invoice_id').references(() => invoices.id),
    creditNoteId: ref('credit_note_id').references(() => creditNotes.id),
    /** The invoice's or the credit note's number, as finance allocated it. */
    creditDocNumber: text('credit_doc_number'),
    creditExcess: money('credit_excess'),
    creditReviewedAt: timestamp('credit_reviewed_at', { withTimezone: true }),
    creditReviewedBy: userRef('credit_reviewed_by'),
    creditReviewNote: text('credit_review_note'),
    /** ADR-0110: what its partner vouchers paid (the VOUCHER tenders); never with credit. */
    voucherTotal: money('voucher_total')
      .notNull()
      .default(sql`0`),
    /** When the centre accepted it; `sold_at` is when the till sold it. */
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('pos_sales_client').on(t.edgeNodeId, t.clientId),
    uniqueIndex('pos_sales_number').on(t.edgeNodeId, t.number),
    index('pos_sales_shift_idx').on(t.shiftId, t.id),
    index('pos_sales_sold_idx').on(t.soldAt, t.id),
    index('pos_sales_till_idx').on(t.tillId, t.soldAt),
    index('pos_sales_refunds_idx').on(t.refundsSaleId),
    index('pos_sales_customer_idx').on(t.customerId, t.id),
    uniqueIndex('pos_sales_invoice').on(t.invoiceId),
    uniqueIndex('pos_sales_credit_note').on(t.creditNoteId),
    index('pos_sales_credit_excess_idx')
      .on(t.id)
      .where(sql`${t.creditExcess} IS NOT NULL AND ${t.creditReviewedAt} IS NULL`),
    check('pos_sales_kind', inList(t.kind, SALE_KINDS)),
    check('pos_sales_number_shape', sql`length(${t.number}) BETWEEN 1 AND 40`),
    check('pos_sales_day', sql`${t.soldDay} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'`),
    check('pos_sales_refund', sql`(${t.kind} = 'RETURN') = (${t.refundsSaleId} IS NOT NULL)`),
    check(
      'pos_sales_totals',
      sql`${t.total} = ${t.subtotal} - ${t.discountTotal} AND ${t.subtotal} >= 0 AND ${t.discountTotal} >= 0 AND ${t.total} >= 0 AND ${t.vatTotal} >= 0`,
    ),
    check('pos_sales_receipt_type', inList(t.receiptType, RECEIPT_TYPES)),
    check(
      'pos_sales_b2b',
      sql`${t.receiptType} = 'B2C' OR (${t.customerTin} IS NOT NULL AND ${t.customerTin} ~ '^[0-9]{11,14}$')`,
    ),
    check('pos_sales_customer_name', sql`${textLength(t.customerName, POS_LIMITS.maxName)}`),
    check(
      'pos_sales_consumer_no',
      sql`${t.consumerNo} IS NULL OR ${t.consumerNo} ~ '^([0-9]{8}|11\\*{6})$'`,
    ),
    check('pos_sales_ebarimt_status', inList(t.ebarimtStatus, EBARIMT_STATUSES)),
    check(
      'pos_sales_credit',
      sql`${t.creditTotal} >= 0 AND ${t.creditTotal} <= ${t.total} AND (${t.creditTotal} = 0 OR (${t.customerId} IS NOT NULL AND ${t.receiptType} = 'B2C' AND ${t.ebarimtStatus} = 'NONE'))`,
    ),
    check(
      'pos_sales_credit_docs',
      sql`(${t.invoiceId} IS NULL OR (${t.kind} = 'SALE' AND ${t.creditTotal} > 0)) AND (${t.creditNoteId} IS NULL OR (${t.kind} = 'RETURN' AND ${t.creditTotal} > 0))`,
    ),
    check(
      'pos_sales_credit_review',
      sql`(${t.creditExcess} IS NULL OR ${t.creditExcess} > 0) AND (${t.creditReviewedAt} IS NULL) = (${t.creditReviewedBy} IS NULL) AND (${t.creditReviewedAt} IS NULL OR ${t.creditExcess} IS NOT NULL) AND (${textLength(t.creditReviewNote, POS_LIMITS.maxNote)})`,
    ),
    check(
      'pos_sales_vouchers',
      sql`${t.voucherTotal} >= 0 AND ${t.voucherTotal} <= ${t.total} AND (${t.voucherTotal} = 0 OR (${t.kind} = 'SALE' AND ${t.creditTotal} = 0))`,
    ),
    check('pos_sales_note', sql`${textLength(t.note, POS_LIMITS.maxNote)}`),
  ],
);

/** A line as the till priced it (ADR-0063 #4): snapshots, the RETAIL basis, the VAT inside. */
export const posSaleLines = pgTable(
  'pos_sale_lines',
  {
    id: id(),
    saleId: ref('sale_id')
      .notNull()
      .references(() => posSales.id),
    lineNo: smallint('line_no').notNull(),
    productId: ref('product_id')
      .notNull()
      .references(() => products.id),
    productUnitId: ref('product_unit_id')
      .notNull()
      .references(() => productUnits.id),
    productSku: text('product_sku').notNull(),
    productName: text('product_name').notNull(),
    uomName: text('uom_name').notNull(),
    qty: qty('qty').notNull(),
    factorSnapshot: factor('factor_snapshot').notNull(),
    qtyBase: qty('qty_base').notNull(),
    basis: text('basis', { enum: PRICE_BASES }).notNull(),
    listPrice: money('list_price').notNull(),
    unitPrice: money('unit_price').notNull(),
    discountAmount: money('discount_amount').notNull(),
    subtotal: money('subtotal').notNull(),
    total: money('total').notNull(),
    vatType: text('vat_type', { enum: VAT_TYPES }).notNull(),
    vatRatePct: percent('vat_rate_pct').notNull(),
    vatAmount: money('vat_amount').notNull(),
    /** The discount programs the till applied, as it reported them. */
    applied: jsonValue('applied')
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** On a RETURN line: the sold line it takes back. */
    refundsLineId: ref('refunds_line_id').references((): AnyPgColumn => posSaleLines.id),
    expiryBarcode: text('expiry_barcode'),
    /** A completed offline sale accepted without proven source capacity; operator must resolve it. */
    expiryException: text('expiry_exception'),
    /** A returned item that goes to DAMAGED instead of back onto the shelf. */
    damaged: boolean('damaged').notNull().default(false),
    /** On a sold line: base units taken back by returns so far. */
    returnedBase: qty('returned_base')
      .notNull()
      .default(sql`0`),
  },
  (t) => [
    uniqueIndex('pos_sale_lines_sale_line').on(t.saleId, t.lineNo),
    index('pos_sale_lines_product_idx').on(t.productId),
    index('pos_sale_lines_refunds_idx').on(t.refundsLineId),
    check('pos_sale_lines_basis', inList(t.basis, PRICE_BASES)),
    check('pos_sale_lines_vat_type', inList(t.vatType, VAT_TYPES)),
    check(
      'pos_sale_lines_qty',
      sql`${t.qty} > 0 AND ${t.factorSnapshot} > 0 AND ${t.qtyBase} > 0 AND ${t.returnedBase} >= 0 AND ${t.returnedBase} <= ${t.qtyBase}`,
    ),
    check(
      'pos_sale_lines_money',
      sql`${t.total} = ${t.subtotal} - ${t.discountAmount} AND ${t.unitPrice} >= 0 AND ${t.listPrice} >= 0 AND ${t.discountAmount} >= 0 AND ${t.total} >= 0 AND ${t.vatAmount} >= 0`,
    ),
  ],
);

/** How a sale was paid (SPEC §6.6 #4): cash with the change, or a card with the slip's facts. */
export const posTenders = pgTable(
  'pos_tenders',
  {
    id: id(),
    saleId: ref('sale_id')
      .notNull()
      .references(() => posSales.id),
    tenderNo: smallint('tender_no').notNull(),
    kind: text('kind', { enum: TENDER_KINDS }).notNull(),
    /** ADR-0111: the admin's payment type the cashier chose and its name then; null before it. */
    paymentTypeId: ref('payment_type_id').references((): AnyPgColumn => posPaymentTypes.id),
    paymentTypeName: text('payment_type_name'),
    /** What this tender settles of the sale (a refund: what was given back). */
    amount: money('amount').notNull(),
    /** Cash handed over, at least `amount`; the difference is the change. */
    tendered: money('tendered'),
    terminalId: text('terminal_id'),
    rrn: text('rrn'),
    maskedPan: text('masked_pan'),
    /** A VOUCHER tender's code (ADR-0110). */
    voucherId: ref('voucher_id').references((): AnyPgColumn => posVouchers.id),
  },
  (t) => [
    uniqueIndex('pos_tenders_sale_no').on(t.saleId, t.tenderNo),
    check('pos_tenders_voucher', sql`(${t.kind} = 'VOUCHER') = (${t.voucherId} IS NOT NULL)`),
    check(
      'pos_tenders_payment_type_name',
      sql`(${t.paymentTypeId} IS NULL) = (${t.paymentTypeName} IS NULL) AND (${textLength(t.paymentTypeName, POS_LIMITS.maxPaymentTypeName)})`,
    ),
    check('pos_tenders_kind', inList(t.kind, TENDER_KINDS)),
    check('pos_tenders_amount', sql`${t.amount} > 0`),
    check('pos_tenders_points', sql`${t.kind} <> 'POINTS' OR ${t.amount} = trunc(${t.amount})`),
    check(
      'pos_tenders_cash',
      sql`(${t.kind} = 'CASH' AND (${t.tendered} IS NULL OR ${t.tendered} >= ${t.amount})) OR (${t.kind} <> 'CASH' AND ${t.tendered} IS NULL)`,
    ),
    check(
      'pos_tenders_card',
      sql`${textLength(t.terminalId, POS_LIMITS.maxCardField)} AND ${textLength(t.rrn, POS_LIMITS.maxCardField)} AND ${textLength(t.maskedPan, POS_LIMITS.maxCardField)}`,
    ),
  ],
);

/**
 * What the shelf lacked when a till sold it (ADR-0063 #5): the automatic adjustment that filled
 * the gap, for the storekeeper to check and explain.
 */
export const posShortfalls = pgTable(
  'pos_shortfalls',
  {
    id: id(),
    saleId: ref('sale_id')
      .notNull()
      .references(() => posSales.id),
    saleLineId: ref('sale_line_id')
      .notNull()
      .references(() => posSaleLines.id),
    productId: ref('product_id')
      .notNull()
      .references(() => products.id),
    warehouseId: ref('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    qtyBase: qty('qty_base').notNull(),
    /** The POS_SHORTFALL adjustment that filled it; null since ADR-0341 (the shelf went negative). */
    adjustmentId: ref('adjustment_id').references(() => adjustments.id),
    adjustmentNumber: text('adjustment_number'),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    resolvedBy: userRef('resolved_by'),
    note: text('note'),
    createdAt: createdAt(),
  },
  (t) => [
    index('pos_shortfalls_open_idx')
      .on(t.productId, t.id)
      .where(sql`${t.resolvedAt} IS NULL`),
    index('pos_shortfalls_sale_idx').on(t.saleId),
    check('pos_shortfalls_qty', sql`${t.qtyBase} > 0`),
    check('pos_shortfalls_resolved', sql`(${t.resolvedAt} IS NULL) = (${t.resolvedBy} IS NULL)`),
    check('pos_shortfalls_note', sql`${textLength(t.note, POS_LIMITS.maxNote)}`),
  ],
);

/** A replayed document the centre refused for good (ADR-0063 #4): kept for the admin to fix. */
export const posSyncRejections = pgTable(
  'pos_sync_rejections',
  {
    id: id(),
    edgeNodeId: ref('edge_node_id')
      .notNull()
      .references(() => posEdgeNodes.id),
    clientId: uuid('client_id').notNull(),
    kind: text('kind', { enum: POS_EVENT_KINDS }).notNull(),
    payload: jsonValue('payload').notNull(),
    code: text('code').notNull(),
    params: jsonValue('params'),
    createdAt: createdAt(),
    replayedAt: timestamp('replayed_at', { withTimezone: true }),
    replayedBy: userRef('replayed_by'),
  },
  (t) => [
    index('pos_sync_rejections_node_idx').on(t.edgeNodeId, t.id),
    check('pos_sync_rejections_kind', inList(t.kind, POS_EVENT_KINDS)),
    check('pos_sync_rejections_code', sql`length(${t.code}) BETWEEN 1 AND 60`),
  ],
);

// ---------------------------------------------------------------- ADR-0104 (migration 0043)

/**
 * The till's F7 panel (ADR-0104): groups of product units the admin chose, the same on every till.
 * The admin saves the whole set at once, so groups and buttons are replaced, not edited in place.
 */
export const posQuickGroups = pgTable(
  'pos_quick_groups',
  {
    id: id(),
    name: text('name').notNull(),
    sort: smallint('sort').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('pos_quick_groups_sort').on(t.sort),
    check(
      'pos_quick_groups_name',
      sql`length(${t.name}) BETWEEN 1 AND ${lim(POS_LIMITS.maxQuickLabel)}`,
    ),
    check('pos_quick_groups_sort_range', sql`${t.sort} >= 0`),
  ],
);

export const posQuickButtons = pgTable(
  'pos_quick_buttons',
  {
    id: id(),
    groupId: ref('group_id')
      .notNull()
      .references(() => posQuickGroups.id, { onDelete: 'cascade' }),
    productUnitId: ref('product_unit_id')
      .notNull()
      .references(() => productUnits.id),
    /** Shown instead of the product's name when set («Талх»). */
    label: text('label'),
    sort: smallint('sort').notNull(),
  },
  (t) => [
    uniqueIndex('pos_quick_buttons_group_sort').on(t.groupId, t.sort),
    uniqueIndex('pos_quick_buttons_group_unit').on(t.groupId, t.productUnitId),
    check('pos_quick_buttons_label', sql`${textLength(t.label, POS_LIMITS.maxQuickLabel)}`),
    check('pos_quick_buttons_sort_range', sql`${t.sort} >= 0`),
  ],
);

/**
 * Goods taken off a till's cart before payment (ADR-0104): a removed line, a lowered quantity, a
 * cancelled cart or parked basket, with the supervisor whose PIN approved it. Append-only.
 */
export const posVoids = pgTable(
  'pos_voids',
  {
    id: id(),
    clientId: uuid('client_id').notNull(),
    edgeNodeId: ref('edge_node_id')
      .notNull()
      .references(() => posEdgeNodes.id),
    tillId: ref('till_id')
      .notNull()
      .references(() => posTills.id),
    /** The till's open shift at the time; null between shifts. */
    shiftId: ref('shift_id').references(() => posShifts.id),
    cashierUserId: userRef('cashier_user_id').notNull(),
    approvedBy: userRef('approved_by'),
    reason: text('reason', { enum: VOID_REASONS }).notNull(),
    voidedAt: timestamp('voided_at', { withTimezone: true }).notNull(),
    total: money('total').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('pos_voids_client').on(t.edgeNodeId, t.clientId),
    index('pos_voids_voided_idx').on(t.voidedAt, t.id),
    index('pos_voids_shift_idx').on(t.shiftId),
    check('pos_voids_reason', inList(t.reason, VOID_REASONS)),
    check('pos_voids_total', sql`${t.total} >= 0`),
  ],
);

/**
 * ADR-0270: a camera operator's check of a void against the cameras — one per void, kept beside
 * the append-only void log, never changed.
 */
export const posVoidReviews = pgTable(
  'pos_void_reviews',
  {
    voidId: ref('void_id')
      .primaryKey()
      .references(() => posVoids.id),
    reviewedBy: userRef('reviewed_by').notNull(),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }).notNull().defaultNow(),
    /**
     * ADR-0304 (owner 2026-12-08): what the camera operator found — an issue or none — and their
     * few words on what happened; null only on the checks made before it.
     */
    outcome: text('outcome', { enum: VOID_REVIEW_OUTCOMES }),
    note: text('note'),
  },
  (t) => [
    check(
      'pos_void_reviews_outcome',
      sql`${t.outcome} IS NULL OR ${inList(t.outcome, VOID_REVIEW_OUTCOMES)}`,
    ),
    check('pos_void_reviews_note', sql`(${t.outcome} IS NULL) = (${t.note} IS NULL)`),
  ],
);

/**
 * ADR-0343 (owner 2026-12-12): «Касс камер хяналт» — a camera operator's check of a till's sale
 * against the cameras: what they found and a few words on it. One per sale, never changed.
 */
export const posSaleReviews = pgTable(
  'pos_sale_reviews',
  {
    saleId: ref('sale_id')
      .primaryKey()
      .references(() => posSales.id),
    reviewedBy: userRef('reviewed_by').notNull(),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }).notNull().defaultNow(),
    outcome: text('outcome', { enum: VOID_REVIEW_OUTCOMES }).notNull(),
    note: text('note').notNull(),
  },
  (t) => [
    index('pos_sale_reviews_reviewed_idx').on(t.reviewedAt),
    check('pos_sale_reviews_outcome', inList(t.outcome, VOID_REVIEW_OUTCOMES)),
    check(
      'pos_sale_reviews_note',
      sql`length(btrim(${t.note})) BETWEEN 1 AND ${sql.raw(String(VOID_REVIEW_NOTE_MAX))}`,
    ),
  ],
);

/**
 * ADR-0270: the one-minute codes a till's void is approved with. A head cashier or a floor
 * organizer is shown their code in force (one at a time); the edge hands a typed code here, it is
 * taken once and its owner is the void's approver, and the next one is issued at once.
 */
export const posApprovalCodes = pgTable(
  'pos_approval_codes',
  {
    id: id(),
    userId: userRef('user_id').notNull(),
    code: text('code').notNull(),
    issuedAt: timestamp('issued_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    usedEdgeNodeId: ref('used_edge_node_id').references(() => posEdgeNodes.id),
    usedTillCode: text('used_till_code'),
    usedFor: text('used_for'),
  },
  (t) => [
    index('pos_approval_codes_user_idx').on(t.userId, t.id),
    index('pos_approval_codes_open_idx')
      .on(t.code)
      .where(sql`${t.usedAt} IS NULL`),
    check('pos_approval_codes_code', sql`${t.code} ~ '^[0-9]{6}$'`),
    check('pos_approval_codes_expiry', sql`${t.expiresAt} > ${t.issuedAt}`),
    check('pos_approval_codes_used', sql`(${t.usedAt} IS NULL) = (${t.usedEdgeNodeId} IS NULL)`),
  ],
);

export const posVoidLines = pgTable(
  'pos_void_lines',
  {
    id: id(),
    voidId: ref('void_id')
      .notNull()
      .references(() => posVoids.id),
    lineNo: smallint('line_no').notNull(),
    productId: ref('product_id')
      .notNull()
      .references(() => products.id),
    productUnitId: ref('product_unit_id')
      .notNull()
      .references(() => productUnits.id),
    productSku: text('product_sku').notNull(),
    productName: text('product_name').notNull(),
    uomName: text('uom_name').notNull(),
    qty: qty('qty').notNull(),
    unitPrice: money('unit_price').notNull(),
    total: money('total').notNull(),
  },
  (t) => [
    uniqueIndex('pos_void_lines_void_line').on(t.voidId, t.lineNo),
    index('pos_void_lines_product_idx').on(t.productId),
    check('pos_void_lines_qty', sql`${t.qty} > 0`),
    check('pos_void_lines_money', sql`${t.unitPrice} >= 0 AND ${t.total} >= 0`),
  ],
);

/**
 * The ways to pay the admin offers at the till (ADR-0111), in the till's order: cash, a bank's card
 * terminal, a bank transfer, credit. Never deleted (tenders name them): a type taken off the till
 * is INACTIVE. At most one active CASH, one active CREDIT and one active QPAY type (ADR-0290).
 */
export const posPaymentTypes = pgTable(
  'pos_payment_types',
  {
    id: id(),
    name: text('name').notNull(),
    kind: text('kind', { enum: PAYMENT_TYPE_KINDS }).notNull(),
    sort: smallint('sort').notNull(),
    status: text('status', { enum: POS_STATUSES }).notNull().default('ACTIVE'),
    /** ADR-0208: the bank card terminal the till drives for this CARD type; null: keyed by hand. */
    terminal: text('terminal', { enum: CARD_TERMINALS }),
    /** A TRANSFER type: where the cashier hands its money on (owner 2026-12-04); null: not set. */
    handover: jsonValue('handover').$type<PaymentHandover | null>(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      'pos_payment_types_terminal',
      sql`${t.terminal} IS NULL OR (${t.kind} = 'CARD' AND ${inList(t.terminal, CARD_TERMINALS)})`,
    ),
    check(
      'pos_payment_types_handover',
      sql`${t.handover} IS NULL OR (${t.kind} = 'TRANSFER' AND jsonb_typeof(${t.handover}) = 'object')`,
    ),
    uniqueIndex('pos_payment_types_name').on(t.name),
    uniqueIndex('pos_payment_types_one_cash')
      .on(t.kind)
      .where(sql`${t.status} = 'ACTIVE' AND ${t.kind} IN ('CASH', 'CREDIT', 'QPAY')`),
    check('pos_payment_types_kind', inList(t.kind, PAYMENT_TYPE_KINDS)),
    check('pos_payment_types_status', inList(t.status, POS_STATUSES)),
    check(
      'pos_payment_types_name_length',
      sql`length(${t.name}) BETWEEN 1 AND ${lim(POS_LIMITS.maxPaymentTypeName)}`,
    ),
    check('pos_payment_types_sort_range', sql`${t.sort} >= 0`),
  ],
);

/**
 * A receipt template (ADR-0141): a sale's or a return's receipt laid out from blocks. The layout
 * in force is the published one; the admin's unpublished edits wait in `draft`. Each publish
 * keeps its layout in `pos_receipt_template_versions`. One template of each kind is the default.
 */
export const posReceiptTemplates = pgTable(
  'pos_receipt_templates',
  {
    id: id(),
    kind: text('kind', { enum: RECEIPT_TEMPLATE_KINDS }).notNull(),
    name: text('name').notNull(),
    layout: jsonValue('layout').$type<ReceiptLayout>().notNull(),
    draft: jsonValue('draft').$type<ReceiptLayout | null>(),
    version: integer('version').notNull().default(1),
    isDefault: boolean('is_default').notNull().default(false),
    publishedBy: userRef('published_by'),
    publishedAt: timestamp('published_at', { withTimezone: true }).notNull().defaultNow(),
    updatedBy: userRef('updated_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('pos_receipt_templates_one_default')
      .on(t.kind)
      .where(sql`${t.isDefault}`),
    check('pos_receipt_templates_kind', inList(t.kind, RECEIPT_TEMPLATE_KINDS)),
    check(
      'pos_receipt_templates_name',
      sql`length(${t.name}) BETWEEN 1 AND ${lim(RECEIPT_TEMPLATE_LIMITS.maxName)}`,
    ),
    check('pos_receipt_templates_version', sql`${t.version} >= 1`),
  ],
);

/** Every published layout of a template (ADR-0141), to look back at or start a draft from. Append-only. */
export const posReceiptTemplateVersions = pgTable(
  'pos_receipt_template_versions',
  {
    templateId: ref('template_id')
      .notNull()
      .references(() => posReceiptTemplates.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    layout: jsonValue('layout').$type<ReceiptLayout>().notNull(),
    publishedBy: userRef('published_by'),
    publishedAt: timestamp('published_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.templateId, t.version] })],
);

/**
 * A till's banknote count for its day summary (ADR-0111, owner 2026-10-27): kept as counted, never
 * posted; a recount is a new row, the latest of a till and day is the one shown. Append-only.
 */
export const posDayCounts = pgTable(
  'pos_day_counts',
  {
    id: id(),
    clientId: uuid('client_id').notNull(),
    edgeNodeId: ref('edge_node_id')
      .notNull()
      .references(() => posEdgeNodes.id),
    tillId: ref('till_id')
      .notNull()
      .references(() => posTills.id),
    day: text('day').notNull(),
    cashierUserId: ref('cashier_user_id')
      .notNull()
      .references(() => users.id),
    /** [{ note, count }] for the notes counted, largest first. */
    counts: jsonValue('counts').notNull(),
    total: money('total').notNull(),
    countedAt: timestamp('counted_at', { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('pos_day_counts_client').on(t.edgeNodeId, t.clientId),
    index('pos_day_counts_till_day_idx').on(t.tillId, t.day, t.id),
    check('pos_day_counts_day', sql`${t.day} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'`),
    check('pos_day_counts_total', sql`${t.total} >= 0`),
  ],
);

/**
 * What a till handed in on a day besides its cash (ADR-0310, owner 2026-12-09): the card terminal's
 * settlement and the credit sales, each typed and confirmed by the floor organiser; they post
 * nothing. The cash is the shifts' hand-over (`pos_shifts.handover_*`), the transfers the bank
 * statement's lines marked with the till. One row per till and Ulaanbaatar day; a correction
 * overwrites it (audited).
 */
export const posTillHandins = pgTable(
  'pos_till_handins',
  {
    id: id(),
    tillId: ref('till_id')
      .notNull()
      .references(() => posTills.id),
    day: date('day', { mode: 'string' }).notNull(),
    cardAmount: money('card_amount'),
    cardConfirmedBy: userRef('card_confirmed_by'),
    cardConfirmedAt: timestamp('card_confirmed_at', { withTimezone: true }),
    creditAmount: money('credit_amount'),
    creditConfirmedBy: userRef('credit_confirmed_by'),
    creditConfirmedAt: timestamp('credit_confirmed_at', { withTimezone: true }),
    /**
     * The transfers the floor organiser typed before the bank statement came (0178, owner
     * 2026-12-09): a provisional amount; the statement's lines marked with the till win over it.
     */
    transferAmount: money('transfer_amount'),
    transferConfirmedBy: userRef('transfer_confirmed_by'),
    transferConfirmedAt: timestamp('transfer_confirmed_at', { withTimezone: true }),
    note: text('note'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('pos_till_handins_till_day').on(t.tillId, t.day),
    index('pos_till_handins_day_idx').on(t.day),
    check(
      'pos_till_handins_card',
      sql`(${t.cardAmount} IS NULL) = (${t.cardConfirmedAt} IS NULL) AND (${t.cardAmount} IS NULL OR ${t.cardAmount} >= 0)`,
    ),
    check(
      'pos_till_handins_credit',
      sql`(${t.creditAmount} IS NULL) = (${t.creditConfirmedAt} IS NULL) AND (${t.creditAmount} IS NULL OR ${t.creditAmount} >= 0)`,
    ),
    check(
      'pos_till_handins_transfer',
      sql`(${t.transferAmount} IS NULL) = (${t.transferConfirmedAt} IS NULL) AND (${t.transferAmount} IS NULL OR ${t.transferAmount} >= 0)`,
    ),
    check('pos_till_handins_note', sql`${textLength(t.note, POS_LIMITS.maxNote)}`),
  ],
);

/**
 * A cashier's cash handed in for a till and day, typed by hand (ADR-0339, owner 2026-12-11): where no
 * shift of theirs closed that day with a count (a shift left open over several days). Saving it
 * posts its cash receipt voucher at once; a changed amount re-posts it and keeps the newest.
 */
export const posCashHandins = pgTable(
  'pos_cash_handins',
  {
    id: id(),
    tillId: ref('till_id')
      .notNull()
      .references(() => posTills.id),
    day: date('day', { mode: 'string' }).notNull(),
    cashierUserId: ref('cashier_user_id')
      .notNull()
      .references(() => users.id),
    amount: money('amount').notNull(),
    /** The cash receipt voucher (`fin` document id and number) it posted. */
    paymentId: ref('payment_id'),
    paymentNumber: text('payment_number'),
    note: text('note'),
    enteredBy: userRef('entered_by').notNull(),
    enteredAt: timestamp('entered_at', { withTimezone: true }).notNull().defaultNow(),
    updatedBy: userRef('updated_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('pos_cash_handins_till_day_cashier').on(t.tillId, t.day, t.cashierUserId),
    index('pos_cash_handins_day_idx').on(t.day),
    check('pos_cash_handins_amount', sql`${t.amount} > 0`),
    check('pos_cash_handins_note', sql`${textLength(t.note, POS_LIMITS.maxNote)}`),
  ],
);

/**
 * ADR-0354 (owner 2026-12-14 «ЗБ баталсан дүнг засах боломжтой болго ... Түүх үргэлж үлддэг
 * байна»): every change of a confirmed cash hand-in, a shift's hand-over or a cashier's typed cash:
 * from what amount and voucher to what (null: taken back), by whom and when. Never deleted.
 */
export const posHandinChanges = pgTable(
  'pos_handin_changes',
  {
    id: id(),
    tillId: ref('till_id')
      .notNull()
      .references(() => posTills.id),
    day: date('day', { mode: 'string' }).notNull(),
    shiftId: ref('shift_id').references(() => posShifts.id),
    cashierUserId: ref('cashier_user_id')
      .notNull()
      .references(() => users.id),
    oldAmount: money('old_amount').notNull(),
    oldPaymentNumber: text('old_payment_number'),
    /** null: the hand-in was taken back. */
    newAmount: money('new_amount'),
    newPaymentNumber: text('new_payment_number'),
    reason: text('reason'),
    changedBy: userRef('changed_by').notNull(),
    changedAt: timestamp('changed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('pos_handin_changes_day_idx').on(t.day, t.tillId),
    check('pos_handin_changes_reason', sql`${textLength(t.reason, POS_LIMITS.maxNote)}`),
  ],
);

/**
 * A cashier's transfer, card or credit handed in for a till and day, typed by the floor organiser
 * (ADR-0339 #5, owner 2026-12-11: «кассчин бүрээр»): the cashier's own confirmation; posts nothing.
 * The till-day's own row (`pos_till_handins`) stays for a till worked by one cashier and for the
 * bank statement's transfers.
 */
export const posCashierHandins = pgTable(
  'pos_cashier_handins',
  {
    id: id(),
    tillId: ref('till_id')
      .notNull()
      .references(() => posTills.id),
    day: date('day', { mode: 'string' }).notNull(),
    cashierUserId: ref('cashier_user_id')
      .notNull()
      .references(() => users.id),
    kind: text('kind', { enum: ['TRANSFER', 'CARD', 'CREDIT'] }).notNull(),
    amount: money('amount').notNull(),
    confirmedBy: userRef('confirmed_by').notNull(),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('pos_cashier_handins_key').on(t.tillId, t.day, t.cashierUserId, t.kind),
    index('pos_cashier_handins_day_idx').on(t.day),
    check('pos_cashier_handins_kind', sql`${t.kind} IN ('TRANSFER','CARD','CREDIT')`),
    check('pos_cashier_handins_amount', sql`${t.amount} >= 0`),
  ],
);

/**
 * A batch of the till's codes the admin created (ADR-0110): discount coupons (a percentage or
 * tugriks off the basket) or a partner's vouchers (a face value the partner is billed in full),
 * valid between two Ulaanbaatar days. Stopped, never deleted.
 */
export const posVoucherBatches = pgTable(
  'pos_voucher_batches',
  {
    id: id(),
    kind: text('kind', { enum: VOUCHER_KINDS }).notNull(),
    name: text('name').notNull(),
    effect: text('effect', { enum: VOUCHER_EFFECTS }).notNull(),
    /** A percentage (0–100] or whole tugriks; a partner voucher's face value. */
    value: money('value').notNull(),
    /** The partner billed for its vouchers (PARTNER only). */
    customerId: ref('customer_id').references(() => customers.id),
    validFrom: date('valid_from').notNull(),
    validTo: date('valid_to').notNull(),
    qty: integer('qty').notNull(),
    status: text('status', { enum: VOUCHER_BATCH_STATUSES }).notNull().default('ACTIVE'),
    note: text('note'),
    createdBy: userRef('created_by').notNull(),
    createdAt: createdAt(),
    stoppedAt: timestamp('stopped_at', { withTimezone: true }),
    stoppedBy: userRef('stopped_by'),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('pos_voucher_batches_created_idx').on(t.createdAt, t.id),
    index('pos_voucher_batches_customer_idx').on(t.customerId),
    check('pos_voucher_batches_kind', inList(t.kind, VOUCHER_KINDS)),
    check('pos_voucher_batches_effect', inList(t.effect, VOUCHER_EFFECTS)),
    check('pos_voucher_batches_status', inList(t.status, VOUCHER_BATCH_STATUSES)),
    check(
      'pos_voucher_batches_shape',
      sql`(${t.kind} = 'PARTNER') = (${t.customerId} IS NOT NULL) AND (${t.kind} = 'COUPON' OR ${t.effect} = 'AMOUNT')`,
    ),
    check(
      'pos_voucher_batches_value',
      sql`(${t.effect} = 'PERCENT' AND ${t.value} > 0 AND ${t.value} <= 100) OR (${t.effect} = 'AMOUNT' AND ${t.value} > 0 AND ${t.value} = round(${t.value}) AND ${t.value} <= ${lim(VOUCHER_LIMITS.maxAmount)})`,
    ),
    check('pos_voucher_batches_dates', sql`${t.validTo} >= ${t.validFrom}`),
    check(
      'pos_voucher_batches_qty',
      sql`${t.qty} BETWEEN 1 AND ${lim(VOUCHER_LIMITS.maxBatchQty)}`,
    ),
    check(
      'pos_voucher_batches_name',
      sql`length(${t.name}) BETWEEN 1 AND ${lim(VOUCHER_LIMITS.maxName)}`,
    ),
    check('pos_voucher_batches_note', sql`${textLength(t.note, POS_LIMITS.maxNote)}`),
    check(
      'pos_voucher_batches_stopped',
      sql`(${t.status} = 'STOPPED') = (${t.stoppedAt} IS NOT NULL) AND (${t.stoppedAt} IS NULL) = (${t.stoppedBy} IS NULL)`,
    ),
  ],
);

/** One printed code of a batch: ISSUED until a till's sale takes it, then REDEEMED. */
export const posVouchers = pgTable(
  'pos_vouchers',
  {
    id: id(),
    batchId: ref('batch_id')
      .notNull()
      .references(() => posVoucherBatches.id),
    seq: integer('seq').notNull(),
    code: text('code').notNull(),
    status: text('status', { enum: VOUCHER_STATUSES }).notNull().default('ISSUED'),
    /** The sale that took it first, when, and what it took off or paid. */
    saleId: ref('sale_id').references((): AnyPgColumn => posSales.id),
    redeemedAt: timestamp('redeemed_at', { withTimezone: true }),
    amount: money('amount'),
  },
  (t) => [
    uniqueIndex('pos_vouchers_code').on(t.code),
    uniqueIndex('pos_vouchers_batch_seq').on(t.batchId, t.seq),
    index('pos_vouchers_sale_idx').on(t.saleId),
    check('pos_vouchers_code_shape', sql`${t.code} ~ '^99[12][0-9]{13}$'`),
    check('pos_vouchers_status', inList(t.status, VOUCHER_STATUSES)),
    check(
      'pos_vouchers_redeemed',
      sql`(${t.status} = 'REDEEMED') = (${t.saleId} IS NOT NULL) AND (${t.saleId} IS NULL) = (${t.redeemedAt} IS NULL) AND (${t.saleId} IS NULL) = (${t.amount} IS NULL) AND (${t.amount} IS NULL OR ${t.amount} >= 0)`,
    ),
    check('pos_vouchers_seq', sql`${t.seq} >= 1`),
  ],
);

/**
 * A code a till's sale took (ADR-0110): what it took off or paid, the face value, and what the
 * centre found wrong with it (a code used twice, stopped or past its dates: the sale is kept and
 * the use listed for «Шалгасан»). A partner voucher names the partner's invoice.
 */
export const posSaleVouchers = pgTable(
  'pos_sale_vouchers',
  {
    id: id(),
    saleId: ref('sale_id')
      .notNull()
      .references(() => posSales.id),
    voucherId: ref('voucher_id')
      .notNull()
      .references(() => posVouchers.id),
    kind: text('kind', { enum: VOUCHER_KINDS }).notNull(),
    code: text('code').notNull(),
    face: money('face').notNull(),
    amount: money('amount').notNull(),
    issue: text('issue', { enum: VOUCHER_ISSUES }),
    invoiceId: ref('invoice_id').references(() => invoices.id),
    invoiceNumber: text('invoice_number'),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    reviewedBy: userRef('reviewed_by'),
    reviewNote: text('review_note'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('pos_sale_vouchers_sale_voucher').on(t.saleId, t.voucherId),
    index('pos_sale_vouchers_voucher_idx').on(t.voucherId),
    index('pos_sale_vouchers_invoice_idx').on(t.invoiceId),
    index('pos_sale_vouchers_issue_idx')
      .on(t.id)
      .where(sql`${t.issue} IS NOT NULL AND ${t.reviewedAt} IS NULL`),
    check('pos_sale_vouchers_kind', inList(t.kind, VOUCHER_KINDS)),
    check('pos_sale_vouchers_issue', sql`${t.issue} IS NULL OR ${inList(t.issue, VOUCHER_ISSUES)}`),
    check('pos_sale_vouchers_money', sql`${t.face} > 0 AND ${t.amount} >= 0`),
    check(
      'pos_sale_vouchers_invoice',
      sql`(${t.invoiceId} IS NULL) = (${t.invoiceNumber} IS NULL) AND (${t.invoiceId} IS NULL OR ${t.kind} = 'PARTNER')`,
    ),
    check(
      'pos_sale_vouchers_review',
      sql`(${t.reviewedAt} IS NULL) = (${t.reviewedBy} IS NULL) AND (${t.reviewedAt} IS NULL OR ${t.issue} IS NOT NULL) AND (${textLength(t.reviewNote, POS_LIMITS.maxNote)})`,
    ),
  ],
);

/**
 * The bonus card's tiers (ADR-0112): from a lifetime spend, a percentage of what a member pays
 * comes back as points. The admin replaces the list as a whole; a tier is retired, never deleted.
 * No tiers means nobody earns.
 */
export const posLoyaltyTiers = pgTable(
  'pos_loyalty_tiers',
  {
    id: id(),
    name: text('name').notNull(),
    fromAmount: money('from_amount').notNull(),
    percent: percent('percent').notNull(),
    sort: smallint('sort').notNull(),
    status: text('status', { enum: POS_STATUSES }).notNull().default('ACTIVE'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('pos_loyalty_tiers_from')
      .on(t.fromAmount)
      .where(sql`${t.status} = 'ACTIVE'`),
    check('pos_loyalty_tiers_status', inList(t.status, POS_STATUSES)),
    check(
      'pos_loyalty_tiers_name',
      sql`length(${t.name}) BETWEEN 1 AND ${lim(LOYALTY_LIMITS.maxTierName)}`,
    ),
    check(
      'pos_loyalty_tiers_terms',
      sql`${t.fromAmount} >= 0 AND ${t.fromAmount} = trunc(${t.fromAmount}) AND ${t.fromAmount} <= ${lim(LOYALTY_LIMITS.maxTierFrom)} AND ${t.percent} > 0 AND ${t.percent} <= 100`,
    ),
  ],
);

/**
 * A bonus card member (ADR-0112): a person registered at the office, found at the till by the phone
 * and spending with a four-digit PIN (its argon2 hash, keyed like a cashier's). `balance` and
 * `lifetime_spend` are caches of the entries, written under the row's lock. Blocked, never deleted.
 */
export const posLoyaltyMembers = pgTable(
  'pos_loyalty_members',
  {
    id: id(),
    name: text('name').notNull(),
    /** E.164, one member per phone. */
    phone: text('phone').notNull(),
    pinHash: text('pin_hash').notNull(),
    /** Grows with every new PIN: the till's lock of the old one no longer applies. */
    pinVersion: integer('pin_version').notNull().default(1),
    pinSetAt: timestamp('pin_set_at', { withTimezone: true }).notNull().defaultNow(),
    regNo: text('reg_no'),
    birthDate: date('birth_date', { mode: 'string' }),
    gender: text('gender', { enum: GENDERS }),
    note: text('note'),
    status: text('status', { enum: LOYALTY_MEMBER_STATUSES }).notNull().default('ACTIVE'),
    balance: money('balance')
      .notNull()
      .default(sql`0`),
    lifetimeSpend: money('lifetime_spend')
      .notNull()
      .default(sql`0`),
    createdBy: userRef('created_by').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('pos_loyalty_members_phone').on(t.phone),
    index('pos_loyalty_members_name_idx').on(t.name, t.id),
    check('pos_loyalty_members_status', inList(t.status, LOYALTY_MEMBER_STATUSES)),
    check('pos_loyalty_members_gender', sql`${t.gender} IS NULL OR ${inList(t.gender, GENDERS)}`),
    check('pos_loyalty_members_phone', sql`${t.phone} ~ '^[+]976[0-9]{8}$'`),
    check(
      'pos_loyalty_members_text',
      sql`length(${t.name}) BETWEEN 1 AND ${lim(LOYALTY_LIMITS.maxName)} AND (${textLength(t.note, LOYALTY_LIMITS.maxNote)}) AND (${textLength(t.regNo, REG_NO_MAX_LENGTH)})`,
    ),
    check('pos_loyalty_members_pin', sql`length(${t.pinHash}) > 0 AND ${t.pinVersion} >= 1`),
    check(
      'pos_loyalty_members_money',
      sql`${t.balance} = trunc(${t.balance}) AND ${t.lifetimeSpend} >= 0`,
    ),
  ],
);

/**
 * A member's points history (ADR-0112), append-only: a sale's earn (with the spend it adds to the
 * lifetime) and spend, a return's points taken back and given back, an admin's adjustment with its
 * reason and journal entry. Σ points = the member's balance; Σ spend_delta = the lifetime spend.
 */
export const posLoyaltyEntries = pgTable(
  'pos_loyalty_entries',
  {
    id: id(),
    memberId: ref('member_id')
      .notNull()
      .references(() => posLoyaltyMembers.id),
    kind: text('kind', { enum: LOYALTY_ENTRY_KINDS }).notNull(),
    /** Signed whole points: + earned or given back or added, − spent or taken back or removed. */
    points: money('points').notNull(),
    spendDelta: money('spend_delta')
      .notNull()
      .default(sql`0`),
    saleId: ref('sale_id').references(() => posSales.id),
    /** The tier's percent an EARN applied. */
    percent: percent('percent'),
    reason: text('reason'),
    /** An ADJUST's journal entry (`fin.journal_entries`): a plain id, no FK leaves `fin`. */
    journalEntryId: ref('journal_entry_id'),
    journalNumber: text('journal_number'),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
  },
  (t) => [
    index('pos_loyalty_entries_member_idx').on(t.memberId, t.id),
    index('pos_loyalty_entries_sale_idx').on(t.saleId),
    check('pos_loyalty_entries_kind', inList(t.kind, LOYALTY_ENTRY_KINDS)),
    check('pos_loyalty_entries_whole', sql`${t.points} = trunc(${t.points})`),
    check(
      'pos_loyalty_entries_sign',
      sql`(${t.kind} = 'EARN' AND ${t.points} >= 0 AND ${t.spendDelta} >= 0) OR (${t.kind} = 'SPEND' AND ${t.points} < 0 AND ${t.spendDelta} = 0) OR (${t.kind} = 'RETURN_EARN' AND ${t.points} <= 0 AND ${t.spendDelta} <= 0) OR (${t.kind} = 'RETURN_SPEND' AND ${t.points} > 0 AND ${t.spendDelta} = 0) OR (${t.kind} = 'ADJUST' AND ${t.points} <> 0 AND ${t.spendDelta} = 0)`,
    ),
    check(
      'pos_loyalty_entries_source',
      sql`(${t.kind} = 'ADJUST') = (${t.saleId} IS NULL) AND (${t.kind} = 'ADJUST') = (${t.reason} IS NOT NULL) AND (${t.kind} = 'ADJUST') = (${t.createdBy} IS NOT NULL) AND (${t.kind} = 'EARN') = (${t.percent} IS NOT NULL) AND (${t.journalEntryId} IS NULL) = (${t.journalNumber} IS NULL) AND (${t.journalEntryId} IS NULL OR ${t.kind} = 'ADJUST') AND (${textLength(t.reason, LOYALTY_LIMITS.maxReason)})`,
    ),
  ],
);

/**
 * A member's part of a till sale or return (ADR-0112), as the edge sent it: the money base, the
 * tier's percent, the points earned, spent, given back and taken back; and what the centre found
 * wrong (the card blocked, more spent than the balance it knows): the sale is kept and listed for
 * «Шалгасан».
 */
export const posSaleLoyalty = pgTable(
  'pos_sale_loyalty',
  {
    id: id(),
    saleId: ref('sale_id')
      .notNull()
      .references(() => posSales.id),
    memberId: ref('member_id')
      .notNull()
      .references(() => posLoyaltyMembers.id),
    kind: text('kind', { enum: SALE_KINDS }).notNull(),
    earnBase: money('earn_base').notNull(),
    percent: percent('percent').notNull(),
    earned: money('earned').notNull(),
    spent: money('spent').notNull(),
    givenBack: money('given_back').notNull(),
    clawback: money('clawback').notNull(),
    spendDelta: money('spend_delta').notNull(),
    /** The member's balance after this document, as the centre counted it. */
    balanceAfter: money('balance_after').notNull(),
    issue: text('issue', { enum: LOYALTY_ISSUES }),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    reviewedBy: userRef('reviewed_by'),
    reviewNote: text('review_note'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('pos_sale_loyalty_sale').on(t.saleId),
    index('pos_sale_loyalty_member_idx').on(t.memberId, t.id),
    index('pos_sale_loyalty_issue_idx')
      .on(t.id)
      .where(sql`${t.issue} IS NOT NULL AND ${t.reviewedAt} IS NULL`),
    check('pos_sale_loyalty_kind', inList(t.kind, SALE_KINDS)),
    check('pos_sale_loyalty_issue', sql`${t.issue} IS NULL OR ${inList(t.issue, LOYALTY_ISSUES)}`),
    check(
      'pos_sale_loyalty_money',
      sql`${t.earnBase} >= 0 AND ${t.percent} >= 0 AND ${t.earned} >= 0 AND ${t.spent} >= 0 AND ${t.givenBack} >= 0 AND ${t.clawback} >= 0 AND ${t.earned} = trunc(${t.earned}) AND ${t.spent} = trunc(${t.spent}) AND ${t.givenBack} = trunc(${t.givenBack}) AND ${t.clawback} = trunc(${t.clawback}) AND ${t.balanceAfter} = trunc(${t.balanceAfter})`,
    ),
    check(
      'pos_sale_loyalty_shape',
      sql`(${t.kind} = 'SALE' AND ${t.givenBack} = 0 AND ${t.clawback} = 0 AND ${t.spendDelta} = ${t.earnBase}) OR (${t.kind} = 'RETURN' AND ${t.earned} = 0 AND ${t.spent} = 0 AND ${t.spendDelta} <= 0)`,
    ),
    check(
      'pos_sale_loyalty_review',
      sql`(${t.reviewedAt} IS NULL) = (${t.reviewedBy} IS NULL) AND (${t.reviewedAt} IS NULL OR ${t.issue} IS NOT NULL) AND (${textLength(t.reviewNote, POS_LIMITS.maxNote)})`,
    ),
  ],
);

// ---------------------------------------------------------------- ADR-0290 (migration 0159)

/**
 * A QPay invoice the centre made for a till (ADR-0290). The edge has no QPay credentials: the
 * kiosk asks through its edge, the centre asks QPay between transactions and keeps the answer
 * here. PAID only from QPay's payment check (after its callback or on the cashier's button),
 * never from the callback itself; `callback_token` is the secret part of the callback URL. A sale
 * names the invoice it was paid with once (`used_by_sale_client_id`). Never deleted.
 */
export const posQpayInvoices = pgTable(
  'pos_qpay_invoices',
  {
    id: id(),
    /** The kiosk's id of this payment attempt: a repeated request answers the same invoice. */
    clientId: uuid('client_id').notNull(),
    edgeNodeId: ref('edge_node_id')
      .notNull()
      .references(() => posEdgeNodes.id),
    tillId: ref('till_id')
      .notNull()
      .references(() => posTills.id),
    tillCode: text('till_code').notNull(),
    paymentTypeId: ref('payment_type_id')
      .notNull()
      .references((): AnyPgColumn => posPaymentTypes.id),
    cashierUserId: userRef('cashier_user_id').notNull(),
    amount: money('amount').notNull(),
    status: text('status', { enum: QPAY_INVOICE_STATUSES }).notNull().default('PENDING'),
    /** QPay's id of the invoice; null until QPay made it. */
    qpayInvoiceId: text('qpay_invoice_id'),
    senderInvoiceNo: text('sender_invoice_no').notNull(),
    callbackToken: text('callback_token').notNull(),
    /** QPay's QR text, drawn by the till (QPay's, not e-Barimt's: the column avoids «qr»). */
    qpayText: text('qpay_text'),
    shortUrl: text('short_url'),
    urls: jsonValue('urls')
      .$type<{ name: string; link: string; logo: string | null }[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** What QPay's payment check showed paid (Σ of its PAID rows). */
    paidAmount: money('paid_amount'),
    qpayPaymentIds: jsonValue('qpay_payment_ids')
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** Why QPay did not make the invoice (FAILED), a stable code. */
    errorCode: text('error_code'),
    /**
     * Since when one request is asking QPay to make the invoice: a repeat of the create while
     * this is fresh answers the row as it stands, so QPay is asked once per row.
     */
    makingAt: timestamp('making_at', { withTimezone: true }),
    /** The last payment check; one at most every few seconds per invoice. */
    checkedAt: timestamp('checked_at', { withTimezone: true }),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    usedBySaleClientId: uuid('used_by_sale_client_id'),
    usedBySaleId: ref('used_by_sale_id').references((): AnyPgColumn => posSales.id),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('pos_qpay_invoices_client_id').on(t.clientId),
    uniqueIndex('pos_qpay_invoices_qpay_id').on(t.qpayInvoiceId),
    uniqueIndex('pos_qpay_invoices_sender_no').on(t.senderInvoiceNo),
    uniqueIndex('pos_qpay_invoices_callback_token').on(t.callbackToken),
    uniqueIndex('pos_qpay_invoices_used_by_sale_client').on(t.usedBySaleClientId),
    uniqueIndex('pos_qpay_invoices_used_by_sale').on(t.usedBySaleId),
    index('pos_qpay_invoices_till_idx').on(t.edgeNodeId, t.tillId, t.status),
    check('pos_qpay_invoices_status', inList(t.status, QPAY_INVOICE_STATUSES)),
    check('pos_qpay_invoices_amount', sql`${t.amount} > 0`),
    check(
      'pos_qpay_invoices_paid',
      sql`${t.status} <> 'PAID' OR (${t.paidAmount} >= ${t.amount} AND ${t.paidAt} IS NOT NULL)`,
    ),
    check(
      'pos_qpay_invoices_used',
      sql`(${t.usedBySaleClientId} IS NULL OR ${t.status} = 'PAID') AND (${t.usedBySaleClientId} IS NULL) = (${t.usedAt} IS NULL)`,
    ),
    check('pos_qpay_invoices_made', sql`${t.status} <> 'PAID' OR ${t.qpayInvoiceId} IS NOT NULL`),
  ],
);

// ---------------------------------------------------------------- ADR-0309 (migration 0171)

// The supermarket's conversions (ADR-0309, migration 0171): the hall orders goods from the
// warehouse through a transfer pipeline of the sales boards, and once they are in the hall turns
// them into other products (a box into pieces, loose goods into a pack, several goods into one
// gift). The goods leave the hall's floor and the products they became arrive there, at the cost
// the goods left at (stock document CV).

/**
 * Where a hall's conversion order goes (one row per STORE warehouse that converts): the transfer
 * pipeline that brings the goods into this warehouse, the stage an order lands on, and the
 * customer the board's card names. Set by the supermarket's admin.
 */
export const posConversionLocations = pgTable(
  'pos_conversion_locations',
  {
    warehouseId: ref('warehouse_id')
      .primaryKey()
      .references(() => warehouses.id),
    pipelineId: ref('pipeline_id')
      .notNull()
      .references(() => salesPipelines.id),
    stageId: ref('stage_id')
      .notNull()
      .references(() => salesStages.id),
    customerId: ref('customer_id')
      .notNull()
      .references(() => customers.id),
    /**
     * ADR-0330: the hall orders by itself — its products at or below their minimum here are put on
     * one automatic order on this pipeline and stage, never twice. On by default (owner 2026-12-11:
     * a product with a minimum is ordered, one without is not); the admin may switch a hall off.
     */
    autoMin: boolean('auto_min').notNull().default(true),
    /**
     * ADR-0361: the hall also orders what ran out by itself — a product without a minimum here that
     * the hall's tills sold within the last `stock_out_days` days and that has nothing available
     * here now goes on one automatic order (HALL_STOCK_OUT). Off by default: the admin switches it on.
     */
    autoStockOut: boolean('auto_stock_out').notNull().default(false),
    /** ADR-0361: how far back a till sale makes a product «sold here» (1–365 days). */
    stockOutDays: smallint('stock_out_days').notNull().default(30),
    updatedBy: userRef('updated_by'),
    updatedAt: updatedAt(),
  },
  (t) => [
    check('pos_conversion_locations_stock_out_days', sql`${t.stockOutDays} BETWEEN 1 AND 365`),
  ],
);

/** One peak window of a hall (ADR-0337): ISO weekdays (1 = Monday) and a start and end time. */
export interface StockOutPeakWindow {
  days: number[];
  /** «HH:MM», Ulaanbaatar time; the end is not included. */
  from: string;
  to: string;
}

/**
 * A hall's rules for «Тасарсан бараа» (ADR-0337, owner 2026-12-11): its peak hours and the hours a
 * product may stay out before it is late. An outage that began in a peak window, or lasted past
 * `restock_hours`, may be charged to staff (`pos_stock_out_charges`). Set by the admin.
 */
export const posStockOutRules = pgTable(
  'pos_stock_out_rules',
  {
    warehouseId: ref('warehouse_id')
      .primaryKey()
      .references(() => warehouses.id),
    peakWindows: jsonValue('peak_windows').$type<StockOutPeakWindow[]>().notNull().default([]),
    /** Hours a product may stay out; null: never late. */
    restockHours: integer('restock_hours'),
    updatedBy: userRef('updated_by'),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      'pos_stock_out_rules_restock',
      sql`${t.restockHours} IS NULL OR ${t.restockHours} BETWEEN 1 AND 720`,
    ),
    check('pos_stock_out_rules_windows', sql`jsonb_typeof(${t.peakWindows}) = 'array'`),
  ],
);

/**
 * A hall's outage charged to a person (ADR-0337, owner 2026-12-11: «Заалны зохион байгуулагч +
 * эрхтэй хүмүүс гараар ажилтан сонгож хариуцлага тооцдог»): the outage is the hall, the product and
 * the moment it reached zero (the ledger's time, ADR-0334); why it was held against them is fixed
 * when charged. Taken back by cancelling, never deleted. No longer written since ADR-0395
 * (`pos_stock_decisions` with its amounts); never used on the live system.
 */
export const posStockOutCharges = pgTable(
  'pos_stock_out_charges',
  {
    id: id(),
    warehouseId: ref('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    productId: ref('product_id')
      .notNull()
      .references(() => products.id),
    outAt: timestamp('out_at', { withTimezone: true }).notNull(),
    /** The outage began in a peak window. */
    peak: boolean('peak').notNull(),
    /** The outage lasted past the hall's `restock_hours`. */
    late: boolean('late').notNull(),
    userId: ref('user_id')
      .notNull()
      .references(() => users.id),
    note: text('note'),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    cancelledBy: userRef('cancelled_by'),
  },
  (t) => [
    uniqueIndex('pos_stock_out_charges_active_key')
      .on(t.warehouseId, t.productId, t.outAt, t.userId)
      .where(sql`${t.cancelledAt} IS NULL`),
    index('pos_stock_out_charges_user_idx').on(t.userId, t.outAt),
    index('pos_stock_out_charges_out_idx').on(t.warehouseId, t.productId, t.outAt),
    check('pos_stock_out_charges_reason', sql`${t.peak} OR ${t.late}`),
    check(
      'pos_stock_out_charges_note',
      sql`${t.note} IS NULL OR length(${t.note}) BETWEEN 1 AND 500`,
    ),
    check(
      'pos_stock_out_charges_cancel',
      sql`(${t.cancelledAt} IS NULL) = (${t.cancelledBy} IS NULL)`,
    ),
  ],
);

/** What was seen when the decision was made: kept, because the stock moves on. */
export interface StockDecisionFacts {
  /** OUTAGE: when the goods came back; null while still out. */
  backAt?: string | null;
  /** OVERSTOCK: the stock, what a day sells and the amount of what is over, at the selling price. */
  onHand?: string;
  soldPerDay?: string;
  excess?: string;
  amount?: string;
}

/**
 * The floor organiser's decision on one outage or one overstocked product of a hall (ADR-0395):
 * with charges it takes their amounts off those people's KPI, without any nobody is liable. An
 * outage is the hall, the product and the moment it reached zero (ADR-0334). An overstocked
 * product stays decided until goods come in again: `arrival_id` is the hall's last incoming
 * movement then (0: none, only opening stock). A wrong decision is cancelled, never deleted.
 */
export const posStockDecisions = pgTable(
  'pos_stock_decisions',
  {
    id: id(),
    kind: text('kind', { enum: STOCK_DECISION_KINDS }).notNull(),
    warehouseId: ref('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    productId: ref('product_id')
      .notNull()
      .references(() => products.id),
    outAt: timestamp('out_at', { withTimezone: true }),
    arrivalId: ref('arrival_id'),
    facts: jsonValue('facts').$type<StockDecisionFacts>().notNull(),
    note: text('note'),
    decidedBy: userRef('decided_by').notNull(),
    decidedAt: timestamp('decided_at', { withTimezone: true }).notNull().defaultNow(),
    cancelledBy: userRef('cancelled_by'),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('pos_stock_decisions_outage_key')
      .on(t.warehouseId, t.productId, t.outAt)
      .where(sql`${t.kind} = 'OUTAGE' AND ${t.cancelledAt} IS NULL`),
    uniqueIndex('pos_stock_decisions_overstock_key')
      .on(t.warehouseId, t.productId, t.arrivalId)
      .where(sql`${t.kind} = 'OVERSTOCK' AND ${t.cancelledAt} IS NULL`),
    index('pos_stock_decisions_decided_idx').on(t.decidedAt),
    check('pos_stock_decisions_kind', sql`${t.kind} IN ('OUTAGE', 'OVERSTOCK')`),
    check(
      'pos_stock_decisions_what',
      sql`(${t.kind} = 'OUTAGE') = (${t.outAt} IS NOT NULL) AND (${t.kind} = 'OVERSTOCK') = (${t.arrivalId} IS NOT NULL)`,
    ),
    check(
      'pos_stock_decisions_note',
      sql`${t.note} IS NULL OR length(btrim(${t.note})) BETWEEN 1 AND 300`,
    ),
    check(
      'pos_stock_decisions_cancelled',
      sql`(${t.cancelledAt} IS NULL) = (${t.cancelledBy} IS NULL)`,
    ),
  ],
);

/** What a decision takes off a person's KPI, typed by hand. */
export const posStockCharges = pgTable(
  'pos_stock_charges',
  {
    decisionId: ref('decision_id')
      .notNull()
      .references(() => posStockDecisions.id),
    userId: userRef('user_id').notNull(),
    amount: money('amount').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.decisionId, t.userId] }),
    index('pos_stock_charges_user_idx').on(t.userId),
    check('pos_stock_charges_amount', sql`${t.amount} > 0`),
  ],
);

/**
 * What «Заалд гараагүй» leaves out (ADR-0390): a product a person said no hall sells («Заалд
 * гаргахгүй»), or a whole home warehouse whose goods already lie at the hall. One of the two.
 */
export const posHallSkips = pgTable(
  'pos_hall_skips',
  {
    id: id(),
    productId: ref('product_id').references(() => products.id),
    warehouseId: ref('warehouse_id').references(() => warehouses.id),
    /** Null: set by the migration. */
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('pos_hall_skips_product_key').on(t.productId),
    unique('pos_hall_skips_warehouse_key').on(t.warehouseId),
    check('pos_hall_skips_one', sql`num_nonnulls(${t.productId}, ${t.warehouseId}) = 1`),
  ],
);

/**
 * One conversion order: the sales order it made on the board and the hall it converts in. OPEN
 * while its conversions are entered; POSTED once the goods were converted (the CV stock document,
 * numbered then); CANCELLED without stock. Never deleted.
 */
export const posConversions = pgTable(
  'pos_conversions',
  {
    id: id(),
    /** CV-YYYY-NNNNNN, drawn when posted. */
    number: text('number'),
    warehouseId: ref('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    salesOrderId: ref('sales_order_id')
      .notNull()
      .references(() => salesOrders.id),
    status: text('status', { enum: CONVERSION_STATUSES }).notNull().default('OPEN'),
    note: text('note'),
    createdBy: userRef('created_by').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    postedBy: userRef('posted_by'),
    postedAt: timestamp('posted_at', { withTimezone: true }),
    cancelledBy: userRef('cancelled_by'),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('pos_conversions_sales_order').on(t.salesOrderId),
    uniqueIndex('pos_conversions_number').on(t.number),
    index('pos_conversions_list_idx').on(t.status, t.id),
    check('pos_conversions_status', inList(t.status, CONVERSION_STATUSES)),
    check(
      'pos_conversions_posted',
      sql`(${t.status} = 'POSTED') = (${t.postedAt} IS NOT NULL AND ${t.number} IS NOT NULL)`,
    ),
    check(
      'pos_conversions_cancelled',
      sql`(${t.status} = 'CANCELLED') = (${t.cancelledAt} IS NOT NULL)`,
    ),
    check(
      'pos_conversions_note',
      sql`${t.note} IS NULL OR length(${t.note}) BETWEEN 1 AND ${lim(CONVERSION_LIMITS.maxNote)}`,
    ),
  ],
);

/**
 * One conversion of an order: the ordered goods it uses (`pos_conversion_inputs`) become its
 * products (`pos_conversion_outputs`). An ordered good is in at most one group; one left out of
 * every group stays as it came.
 */
export const posConversionGroups = pgTable(
  'pos_conversion_groups',
  {
    id: id(),
    conversionId: ref('conversion_id')
      .notNull()
      .references(() => posConversions.id),
    position: smallint('position').notNull(),
  },
  (t) => [uniqueIndex('pos_conversion_groups_position').on(t.conversionId, t.position)],
);

/**
 * An ordered good a group uses, by product: the whole quantity the order brought into the hall.
 * `qty_base` and `unit_cost` are what the posting took (null while OPEN).
 */
export const posConversionInputs = pgTable(
  'pos_conversion_inputs',
  {
    id: id(),
    conversionId: ref('conversion_id')
      .notNull()
      .references(() => posConversions.id),
    groupId: ref('group_id')
      .notNull()
      .references(() => posConversionGroups.id),
    productId: ref('product_id')
      .notNull()
      .references(() => products.id),
    qtyBase: qty('qty_base'),
    unitCost: cost('unit_cost'),
  },
  (t) => [
    uniqueIndex('pos_conversion_inputs_product').on(t.conversionId, t.productId),
    index('pos_conversion_inputs_group_idx').on(t.groupId),
    check('pos_conversion_inputs_qty', sql`${t.qtyBase} IS NULL OR ${t.qtyBase} > 0`),
  ],
);

/** A product a group makes, in its base unit; `unit_cost` is the cost it arrived at (posted). */
export const posConversionOutputs = pgTable(
  'pos_conversion_outputs',
  {
    id: id(),
    conversionId: ref('conversion_id')
      .notNull()
      .references(() => posConversions.id),
    groupId: ref('group_id')
      .notNull()
      .references(() => posConversionGroups.id),
    productId: ref('product_id')
      .notNull()
      .references(() => products.id),
    qtyBase: qty('qty_base').notNull(),
    unitCost: cost('unit_cost'),
  },
  (t) => [
    uniqueIndex('pos_conversion_outputs_product').on(t.groupId, t.productId),
    index('pos_conversion_outputs_conversion_idx').on(t.conversionId),
    check('pos_conversion_outputs_qty', sql`${t.qtyBase} > 0`),
  ],
);

/**
 * «Супермаркетын буцаалт» (ADR-0350): where the office's returns pay from and how old a sale may
 * be. One row; absent until an admin saves it (the migration writes it with the owner's box).
 */
export const posOfficeReturnSettings = pgTable(
  'pos_office_return_settings',
  {
    id: smallint('id').primaryKey(),
    /** The cash box a return is paid from and an exchange's difference goes through (`fin.money_accounts`). */
    moneyAccountId: ref('money_account_id'),
    windowDays: smallint('window_days').notNull().default(OFFICE_RETURN_LIMITS.defaultWindowDays),
    updatedBy: userRef('updated_by'),
    updatedAt: updatedAt(),
  },
  (t) => [
    check('pos_office_return_settings_single', sql`${t.id} = 1`),
    check(
      'pos_office_return_settings_window',
      sql`${t.windowDays} BETWEEN 0 AND ${lim(OFFICE_RETURN_LIMITS.maxWindowDays)}`,
    ),
  ],
);

/**
 * A till's sale taken back at the office by the floor organiser (ADR-0350): posted at once (the
 * stock document PR), never changed and never deleted. CASH pays `returned_total` back from the
 * cash box; EXCHANGE hands other goods over and moves only the difference (`returned_total` less
 * `given_total`: positive paid to the customer, negative taken from them). CREDIT (ADR-0364) takes
 * `returned_total` off the debt of the customer the sale was sold to on credit: a credit note, no
 * money and no goods given.
 */
export const posOfficeReturns = pgTable(
  'pos_office_returns',
  {
    id: id(),
    /** PR-YYYY-NNNNNN. */
    number: text('number').notNull(),
    saleId: ref('sale_id')
      .notNull()
      .references(() => posSales.id),
    /** The hall the sale sold from: the goods come back onto it and the goods given leave it. */
    warehouseId: ref('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    mode: text('mode', { enum: OFFICE_RETURN_MODES }).notNull(),
    /** The Ulaanbaatar day it was made. */
    returnedDay: text('returned_day').notNull(),
    returnedTotal: money('returned_total').notNull(),
    returnedVat: money('returned_vat').notNull(),
    givenTotal: money('given_total')
      .notNull()
      .default(sql`0`),
    givenVat: money('given_vat')
      .notNull()
      .default(sql`0`),
    /** The cash box the money moved through; null when no money moved (an even exchange). */
    moneyAccountId: ref('money_account_id'),
    /** The cash voucher (`payments.id`) and its number; null when no money moved. */
    paymentId: ref('payment_id'),
    paymentNumber: text('payment_number'),
    journalEntryId: ref('journal_entry_id'),
    journalNumber: text('journal_number'),
    /** The credit note (`credit_notes.id`) of a CREDIT return and its number (ADR-0364). */
    creditNoteId: ref('credit_note_id'),
    creditNoteNumber: text('credit_note_number'),
    /**
     * ADR-0417: how a CASH return was settled beside money: off the debt of a sale partly on credit
     * (its credit note holds the whole return), and as points back onto the bonus card. The money is
     * `returned_total` less the two.
     */
    creditTotal: money('credit_total')
      .notNull()
      .default(sql`0`),
    pointsTotal: money('points_total')
      .notNull()
      .default(sql`0`),
    /** The earned points taken back from the card, and the lifetime spend taken off it. */
    pointsClawback: money('points_clawback')
      .notNull()
      .default(sql`0`),
    spendBack: money('spend_back')
      .notNull()
      .default(sql`0`),
    receiptState: text('receipt_state', { enum: OFFICE_RETURN_RECEIPT_STATES })
      .notNull()
      .default('NONE'),
    /** The receipt that corrects or takes back the sale's (`ebarimt_receipts.id`, ADR-0417). */
    receiptId: ref('receipt_id'),
    note: text('note'),
    createdBy: userRef('created_by').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('pos_office_returns_number').on(t.number),
    index('pos_office_returns_sale_idx').on(t.saleId),
    index('pos_office_returns_day_idx').on(t.returnedDay, t.id),
    check('pos_office_returns_mode', inList(t.mode, OFFICE_RETURN_MODES)),
    check('pos_office_returns_receipt_state', inList(t.receiptState, OFFICE_RETURN_RECEIPT_STATES)),
    check('pos_office_returns_day', sql`${t.returnedDay} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'`),
    check(
      'pos_office_returns_money',
      sql`${t.returnedTotal} > 0 AND ${t.returnedVat} >= 0 AND ${t.returnedVat} <= ${t.returnedTotal} AND ${t.givenTotal} >= 0 AND ${t.givenVat} >= 0 AND ${t.givenVat} <= ${t.givenTotal}`,
    ),
    check(
      'pos_office_returns_given',
      sql`${t.mode} = 'EXCHANGE' OR (${t.givenTotal} = 0 AND ${t.givenVat} = 0)`,
    ),
    check(
      'pos_office_returns_payment',
      sql`(${t.paymentId} IS NULL) = (${t.paymentNumber} IS NULL) AND (${t.paymentId} IS NULL OR ${t.moneyAccountId} IS NOT NULL)`,
    ),
    check(
      'pos_office_returns_credit',
      sql`(${t.creditNoteId} IS NULL) = (${t.creditNoteNumber} IS NULL) AND (${t.creditNoteId} IS NULL OR ${t.mode} = 'CREDIT' OR (${t.mode} = 'CASH' AND ${t.creditTotal} > 0)) AND (${t.mode} <> 'CREDIT' OR (${t.moneyAccountId} IS NULL AND ${t.paymentId} IS NULL AND ${t.journalEntryId} IS NULL))`,
    ),
    check(
      'pos_office_returns_split',
      sql`${t.creditTotal} >= 0 AND ${t.pointsTotal} >= 0 AND ${t.pointsClawback} >= 0 AND ${t.spendBack} >= 0 AND ${t.creditTotal} + ${t.pointsTotal} <= ${t.returnedTotal} AND ${t.pointsTotal} = trunc(${t.pointsTotal}) AND ${t.pointsClawback} = trunc(${t.pointsClawback}) AND (${t.mode} = 'CASH' OR (${t.creditTotal} = 0 AND ${t.pointsTotal} = 0 AND ${t.pointsClawback} = 0 AND ${t.spendBack} = 0))`,
    ),
    index('pos_office_returns_receipt_idx')
      .on(t.id)
      .where(sql`${t.receiptState} IN ('QUEUED', 'REQUESTED')`),
    check(
      'pos_office_returns_note',
      sql`${t.note} IS NULL OR length(${t.note}) BETWEEN 1 AND ${lim(OFFICE_RETURN_LIMITS.maxNote)}`,
    ),
  ],
);

/**
 * A line of an office return: RETURNED names the sold line it takes back (its money is that
 * line's share); GIVEN is a product handed over in an exchange at today's retail price.
 */
export const posOfficeReturnLines = pgTable(
  'pos_office_return_lines',
  {
    id: id(),
    returnId: ref('return_id')
      .notNull()
      .references(() => posOfficeReturns.id),
    lineNo: smallint('line_no').notNull(),
    side: text('side', { enum: OFFICE_RETURN_SIDES }).notNull(),
    saleLineId: ref('sale_line_id').references(() => posSaleLines.id),
    productId: ref('product_id')
      .notNull()
      .references(() => products.id),
    productUnitId: ref('product_unit_id')
      .notNull()
      .references(() => productUnits.id),
    productSku: text('product_sku').notNull(),
    productName: text('product_name').notNull(),
    uomName: text('uom_name').notNull(),
    qty: qty('qty').notNull(),
    factorSnapshot: factor('factor_snapshot').notNull(),
    qtyBase: qty('qty_base').notNull(),
    unitPrice: money('unit_price').notNull(),
    total: money('total').notNull(),
    vatRatePct: percent('vat_rate_pct').notNull(),
    vatAmount: money('vat_amount').notNull(),
    /** A returned item that goes to DAMAGED instead of back onto the shelf. */
    damaged: boolean('damaged').notNull().default(false),
    /** The cost the goods came back or left at (the posting's). */
    unitCost: cost('unit_cost'),
  },
  (t) => [
    uniqueIndex('pos_office_return_lines_line').on(t.returnId, t.lineNo),
    index('pos_office_return_lines_sale_line_idx').on(t.saleLineId),
    check('pos_office_return_lines_side', inList(t.side, OFFICE_RETURN_SIDES)),
    check(
      'pos_office_return_lines_sold',
      sql`(${t.side} = 'RETURNED') = (${t.saleLineId} IS NOT NULL) AND (${t.side} = 'RETURNED' OR NOT ${t.damaged})`,
    ),
    check(
      'pos_office_return_lines_qty',
      sql`${t.qty} > 0 AND ${t.factorSnapshot} > 0 AND ${t.qtyBase} > 0`,
    ),
    check(
      'pos_office_return_lines_money',
      sql`${t.unitPrice} >= 0 AND ${t.total} >= 0 AND ${t.vatAmount} >= 0 AND ${t.vatAmount} <= ${t.total}`,
    ),
  ],
);

/**
 * ADR-0367 (owner 2026-12-15): a till's sale deleted at the office («Кассын баримт устгах») has left
 * every table and ledger for «Архив»; what stays here is only its key, so that the edge, which still
 * holds the sale, can never bring it back by sending it again, and a later answer of the tax office
 * about its receipt is cancelled there too. Written once, never changed.
 */
export const posSaleTombstones = pgTable(
  'pos_sale_tombstones',
  {
    edgeNodeId: ref('edge_node_id')
      .notNull()
      .references(() => posEdgeNodes.id),
    clientId: uuid('client_id').notNull(),
    /** The deleted sale's id and number: plain values, the row is gone. */
    saleId: ref('sale_id').notNull(),
    number: text('number').notNull(),
    /** Its receipt's facts, to cancel a receipt the edge reports confirmed after the deletion. */
    receiptType: text('receipt_type', { enum: RECEIPT_TYPES }).notNull(),
    customerTin: text('customer_tin'),
    consumerNo: text('consumer_no'),
    total: money('total').notNull(),
    vatTotal: money('vat_total').notNull(),
    deletedBy: userRef('deleted_by').notNull(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.edgeNodeId, t.clientId] }),
    uniqueIndex('pos_sale_tombstones_sale').on(t.saleId),
  ],
);
