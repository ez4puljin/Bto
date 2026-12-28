import { PRICE_BASES } from '@tugeel/shared/pricing';
import {
  AUTO_ORDER_REASONS,
  BOARD_LIMITS,
  CARD_SORTS,
  CUSTOMER_STOCK_DISPLAYS,
  DOCUMENT_TEMPLATE_KINDS,
  DOCUMENT_TEMPLATE_LIMITS,
  type DocumentLayout,
  EBARIMT_BUYERS,
  FINISHED_STATUSES,
  FULFILMENTS,
  ORDER_CHANNELS,
  ORDER_LIMITS,
  ORDER_STATUSES,
  PAYMENT_METHODS,
  PICK_STATUSES,
  PIPELINE_KINDS,
  PIPELINE_RIGHTS,
  PIPELINE_VISIBILITIES,
  STAGE_ACTIONS,
  STAGE_RIGHTS,
  STOCK_APPS,
  TRANSFER_CHECK_STATUSES,
  VISIT_RESULTS,
} from '@tugeel/shared/sales';
import { type SQL, sql } from 'drizzle-orm';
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
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { coordinate, factor, jsonValue, money, qty } from '../../common/db/types';
import { productUnits, products } from '../catalog/schema';
import { branches, customerUsers, roles, users, warehouses } from '../identity/schema';
import { bins, transfers } from '../inventory/schema';
import { customerAddresses, customers } from '../partners/schema';

// The tables owned by the sales module (docs/modules/sales.md, ADR-0055, ADR-0056, ADR-0057).
// Migration 0023_sales_orders adds by hand the REVOKEs that keep orders, their lines, parts and
// events from being deleted: an order is cancelled, never removed, and its history stays.
// 0024_sales_boards adds the boards and keeps stage moves from being changed; 0025_sales_pipelines
// puts the pipelines between the boards and the stages and adds the number format.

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

/**
 * A customer order (architecture §5.6). It is numbered when created, in the company format
 * (ADR-0057 #3); a draft has no prices; the office's submit confirms it in one transaction
 * (ADR-0055): prices frozen on the lines, stock reserved per line. The address is copied from the
 * customer's address at the time.
 */
export const salesOrders = pgTable(
  'sales_orders',
  {
    id: id(),
    number: text('number'),
    channel: text('channel', { enum: ORDER_CHANNELS }).notNull().default('ADMIN'),
    status: text('status', { enum: ORDER_STATUSES }).notNull().default('DRAFT'),
    customerId: ref('customer_id')
      .notNull()
      .references(() => customers.id),
    fulfilment: text('fulfilment', { enum: FULFILMENTS }).notNull(),
    /** The Ulaanbaatar day the customer expects the goods. */
    deliveryDate: date('delivery_date', { mode: 'string' }).notNull(),
    /** Prepared before the others (ADR-0409). */
    urgent: boolean('urgent').notNull().default(false),
    /** A hall movement of an app too old to ask: neither urgent nor the main load was chosen (ADR-0418). */
    loadUnchosen: boolean('load_unchosen').notNull().default(false),
    /** When the customer was promised the goods (ADR-0409); null: no hour was given. */
    promisedAt: timestamp('promised_at', { withTimezone: true }),
    addressId: ref('address_id').references(() => customerAddresses.id),
    addressText: text('address_text'),
    addressLat: coordinate('address_lat'),
    addressLng: coordinate('address_lng'),
    contactName: text('contact_name'),
    /** E.164 (+976…). */
    contactPhone: text('contact_phone'),
    paymentMethod: text('payment_method', { enum: PAYMENT_METHODS }).notNull(),
    note: text('note'),
    /** Where the card sits (ADR-0057 #4); null when no pipeline was configured. */
    pipelineId: ref('pipeline_id').references(() => salesPipelines.id),
    /** A stage of that pipeline (the composite key below). */
    stageId: ref('stage_id'),
    stageEnteredAt: timestamp('stage_entered_at', { withTimezone: true }),
    /** A finished order taken off the board (ADR-0057 #5); it stays in the list. */
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    archivedBy: userRef('archived_by'),
    /** The picked counts confirmed (PACKED). */
    pickedAt: timestamp('picked_at', { withTimezone: true }),
    pickedBy: userRef('picked_by'),
    /** The main sale: stock issued out of STAGING (DELIVERED). */
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    deliveredBy: userRef('delivered_by'),
    /** The day the prices were taken (submit). */
    priceDate: date('price_date', { mode: 'string' }),
    subtotal: money('subtotal'),
    discountTotal: money('discount_total'),
    total: money('total'),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    submittedBy: userRef('submitted_by'),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    cancelledBy: userRef('cancelled_by'),
    cancelReason: text('cancel_reason'),
    createdBy: userRef('created_by'),
    /** The store's customer app account that sent a CUSTOMER_APP order (ADR-0079 #5). */
    customerUserId: ref('customer_user_id').references(() => customerUsers.id),
    /** «Ачилтаар бэлдэх» (ADR-0280): the batch the order is prepared and moved with; null alone. */
    batchId: ref('batch_id').references((): AnyPgColumn => salesPickBatches.id),
    /**
     * ADR-0330: an order the system made by itself; HALL_MIN = a supermarket hall's products at or
     * below their minimum, ordered from the warehouse on the hall's transfer pipeline. Null: a person
     * (or the customer app) made it.
     */
    autoReason: text('auto_reason', { enum: AUTO_ORDER_REASONS }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('sales_orders_number').on(t.number),
    index('sales_orders_auto_idx')
      .on(t.pipelineId, t.id)
      .where(sql`${t.autoReason} IS NOT NULL AND ${t.cancelledAt} IS NULL`),
    check('sales_orders_auto_reason', inList(t.autoReason, AUTO_ORDER_REASONS)),
    index('sales_orders_batch_idx')
      .on(t.batchId, t.id)
      .where(sql`${t.batchId} IS NOT NULL`),
    index('sales_orders_customer_idx').on(t.customerId, t.id),
    index('sales_orders_status_idx').on(t.status, t.id),
    index('sales_orders_stage_live_idx')
      .on(t.stageId, t.id)
      .where(sql`${t.archivedAt} IS NULL`),
    index('sales_orders_pipeline_idx').on(t.pipelineId, t.id),
    check('sales_orders_status', inList(t.status, ORDER_STATUSES)),
    check('sales_orders_channel', inList(t.channel, ORDER_CHANNELS)),
    check(
      'sales_orders_customer_app',
      sql`(${t.channel} = 'CUSTOMER_APP') = (${t.customerUserId} IS NOT NULL)`,
    ),
    check('sales_orders_fulfilment', inList(t.fulfilment, FULFILMENTS)),
    check('sales_orders_payment_method', inList(t.paymentMethod, PAYMENT_METHODS)),
    check(
      'sales_orders_submitted',
      sql`(${t.submittedAt} IS NULL OR ${t.number} IS NOT NULL) AND (${t.submittedAt} IS NULL) = (${t.priceDate} IS NULL) AND (${t.submittedAt} IS NULL) = (${t.total} IS NULL)`,
    ),
    check(
      'sales_orders_draft',
      sql`(${t.status} = 'DRAFT') = (${t.submittedAt} IS NULL AND ${t.cancelledAt} IS NULL)`,
    ),
    check(
      'sales_orders_cancelled',
      sql`(${t.status} = 'CANCELLED') = (${t.cancelledAt} IS NOT NULL)`,
    ),
    check(
      'sales_orders_place',
      sql`(${t.pipelineId} IS NULL) = (${t.stageId} IS NULL) AND (${t.stageId} IS NULL) = (${t.stageEnteredAt} IS NULL)`,
    ),
    foreignKey({
      name: 'sales_orders_stage_fk',
      columns: [t.pipelineId, t.stageId],
      foreignColumns: [salesStages.pipelineId, salesStages.id],
    }),
    check(
      'sales_orders_archived',
      sql`(${t.archivedBy} IS NULL OR ${t.archivedAt} IS NOT NULL) AND (${t.archivedAt} IS NULL OR ${inList(t.status, FINISHED_STATUSES)})`,
    ),
    check(
      'sales_orders_picked',
      sql`(${t.pickedAt} IS NULL) = (${t.pickedBy} IS NULL) AND (${t.deliveredAt} IS NULL OR ${t.pickedAt} IS NOT NULL)`,
    ),
    check(
      'sales_orders_address',
      sql`${t.submittedAt} IS NULL OR ${t.fulfilment} = 'PICKUP' OR ${t.addressId} IS NOT NULL`,
    ),
    check(
      'sales_orders_note',
      sql`${t.note} IS NULL OR length(${t.note}) <= ${sql.raw(String(ORDER_LIMITS.maxNote))}`,
    ),
    check(
      'sales_orders_contact',
      sql`(${t.contactName} IS NULL OR length(${t.contactName}) <= ${sql.raw(String(ORDER_LIMITS.maxContactName))}) AND (${t.contactPhone} IS NULL OR ${t.contactPhone} ~ '^\\+976[0-9]{8}$')`,
    ),
    check(
      'sales_orders_cancel_reason',
      sql`${t.cancelReason} IS NULL OR length(${t.cancelReason}) <= ${sql.raw(String(ORDER_LIMITS.maxCancelReason))}`,
    ),
    check(
      'sales_orders_totals',
      sql`${t.total} IS NULL OR (${t.subtotal} >= 0 AND ${t.discountTotal} >= 0 AND ${t.total} = ${t.subtotal} - ${t.discountTotal})`,
    ),
  ],
);

/**
 * An order line: a product in one of its units, from the product's home warehouse (ADR-0055 #3).
 * Prices and the reserved / backordered split are written at submit.
 */
export const salesOrderLines = pgTable(
  'sales_order_lines',
  {
    id: id(),
    expiryBarcode: text('expiry_barcode'),
    orderId: ref('order_id')
      .notNull()
      .references(() => salesOrders.id),
    lineNo: smallint('line_no').notNull(),
    productId: ref('product_id')
      .notNull()
      .references(() => products.id),
    productUnitId: ref('product_unit_id')
      .notNull()
      .references(() => productUnits.id),
    /** In the line's unit. */
    qty: qty('qty').notNull(),
    /**
     * The quantity first ordered, in the line's unit (ADR-0178): the draft's quantity, kept through
     * every edit after the order left its draft; null on a line added after that.
     */
    originalQty: qty('original_qty'),
    factorSnapshot: factor('factor_snapshot').notNull(),
    qtyBase: qty('qty_base').notNull(),
    warehouseId: ref('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    /** Base units reserved at confirmation. */
    qtyApproved: qty('qty_approved')
      .notNull()
      .default(sql`0`),
    /** Base units wanted beyond the available stock (SPEC §6.4 #4). */
    qtyBackordered: qty('qty_backordered')
      .notNull()
      .default(sql`0`),
    /** Base units the picker confirmed, moved to STAGING (ADR-0056 #5); null until picked. */
    qtyPicked: qty('qty_picked'),
    /**
     * The count confirmed before the part was opened again (owner 2026-12-10: a reopened part
     * shows the counts it was confirmed with, the system never changes them); null when never
     * confirmed. Only the pick screens' first figure: nothing is posted or billed from it.
     */
    qtyPickedBefore: qty('qty_picked_before'),
    pickBinId: ref('pick_bin_id').references(() => bins.id),
    /** Base units issued by the main sale; null until sold. */
    qtyDelivered: qty('qty_delivered'),
    subtotal: money('subtotal'),
    discountAmount: money('discount_amount'),
    total: money('total'),
    /**
     * Of `qty_base`, the base units an N+M gave free when the prices were frozen (ADR-0159 #3,
     * ADR-0217): shown to the picker as «үндсэн + бонус», never priced or moved apart; null when
     * no N+M gave any, and on lines frozen before ADR-0217.
     */
    freeQtyBase: qty('free_qty_base'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('sales_order_lines_no').on(t.orderId, t.lineNo),
    index('sales_order_lines_product_idx').on(t.productId),
    check(
      'sales_order_lines_qty',
      sql`${t.qty} > 0 AND ${t.qtyBase} > 0 AND ${t.factorSnapshot} > 0`,
    ),
    check('sales_order_lines_original', sql`${t.originalQty} IS NULL OR ${t.originalQty} > 0`),
    check(
      'sales_order_lines_free',
      sql`${t.freeQtyBase} IS NULL OR (${t.freeQtyBase} > 0 AND ${t.freeQtyBase} <= ${t.qtyBase})`,
    ),
    check(
      'sales_order_lines_split',
      sql`${t.qtyApproved} >= 0 AND ${t.qtyBackordered} >= 0 AND ${t.qtyApproved} + ${t.qtyBackordered} <= ${t.qtyBase}`,
    ),
    // More may be picked than ordered (owner 2026-12-07, migration 0162).
    // More may be delivered than picked: a transfer correction raises it (ADR-0314, migration 0177).
    check(
      'sales_order_lines_picked',
      sql`(${t.qtyPicked} IS NULL OR ${t.qtyPicked} >= 0) AND (${t.qtyDelivered} IS NULL OR (${t.qtyPicked} IS NOT NULL AND ${t.qtyDelivered} >= 0))`,
    ),
    check(
      'sales_order_lines_totals',
      sql`${t.total} IS NULL OR ${t.total} = ${t.subtotal} - ${t.discountAmount}`,
    ),
  ],
);

/** A line's price parts frozen at submit (ADR-0048 #4): whole packs and loose pieces each. */
export const salesOrderLineParts = pgTable(
  'sales_order_line_parts',
  {
    id: id(),
    lineId: ref('line_id')
      .notNull()
      .references(() => salesOrderLines.id),
    partNo: smallint('part_no').notNull(),
    productUnitId: ref('product_unit_id')
      .notNull()
      .references(() => productUnits.id),
    uomName: text('uom_name').notNull(),
    basis: text('basis', { enum: PRICE_BASES }).notNull(),
    qty: qty('qty').notNull(),
    factorSnapshot: factor('factor_snapshot').notNull(),
    qtyBase: qty('qty_base').notNull(),
    listPrice: money('list_price').notNull(),
    unitPrice: money('unit_price').notNull(),
    subtotal: money('subtotal').notNull(),
    discountAmount: money('discount_amount').notNull(),
    total: money('total').notNull(),
    /** The programs applied, as the quote named them. */
    applied: jsonValue('applied').notNull(),
  },
  (t) => [
    unique('sales_order_line_parts_no').on(t.lineId, t.partNo),
    check('sales_order_line_parts_basis', inList(t.basis, PRICE_BASES)),
    check('sales_order_line_parts_qty', sql`${t.qty} > 0 AND ${t.qtyBase} > 0`),
    check(
      'sales_order_line_parts_money',
      sql`${t.listPrice} >= 0 AND ${t.unitPrice} >= 0 AND ${t.discountAmount} >= 0 AND ${t.total} = ${t.subtotal} - ${t.discountAmount}`,
    ),
  ],
);

/**
 * A line a keeper or the office took off an order (ADR-0175 #2): out of `sales_order_lines`, so
 * nothing reserves, picks, sells or invoices it, kept here to show in red and to put back with its
 * frozen prices. A restore stamps the row and writes the line again; the row stays as history.
 */
export const salesOrderExcludedLines = pgTable(
  'sales_order_excluded_lines',
  {
    id: id(),
    expiryBarcode: text('expiry_barcode'),
    orderId: ref('order_id')
      .notNull()
      .references(() => salesOrders.id),
    productId: ref('product_id')
      .notNull()
      .references(() => products.id),
    productUnitId: ref('product_unit_id')
      .notNull()
      .references(() => productUnits.id),
    qty: qty('qty').notNull(),
    /** The line's first ordered quantity (ADR-0178), carried off and back with it. */
    originalQty: qty('original_qty'),
    factorSnapshot: factor('factor_snapshot').notNull(),
    qtyBase: qty('qty_base').notNull(),
    warehouseId: ref('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    subtotal: money('subtotal'),
    discountAmount: money('discount_amount'),
    total: money('total'),
    /** The line's free base units as they were frozen (ADR-0217), written back on a restore. */
    freeQtyBase: qty('free_qty_base'),
    /** The line's price parts as they were frozen, written back on a restore. */
    parts: jsonValue('parts').notNull(),
    excludedBy: userRef('excluded_by'),
    excludedAt: timestamp('excluded_at', { withTimezone: true }).notNull().defaultNow(),
    restoredBy: userRef('restored_by'),
    restoredAt: timestamp('restored_at', { withTimezone: true }),
  },
  (t) => [
    index('sales_order_excluded_lines_order_idx').on(t.orderId),
    check(
      'sales_order_excluded_lines_qty',
      sql`${t.qty} > 0 AND ${t.qtyBase} > 0 AND ${t.factorSnapshot} > 0`,
    ),
    check(
      'sales_order_excluded_lines_original',
      sql`${t.originalQty} IS NULL OR ${t.originalQty} > 0`,
    ),
    check(
      'sales_order_excluded_lines_restored',
      sql`${t.restoredAt} IS NULL OR ${t.restoredBy} IS NOT NULL`,
    ),
  ],
);

/**
 * One saved edit of an order (ADR-0147): its version, what changed and the total before and after.
 * Append-only: the order's history. The names are copied, so it still reads after a product is renamed.
 */
export const salesOrderChanges = pgTable(
  'sales_order_changes',
  {
    id: id(),
    orderId: ref('order_id')
      .notNull()
      .references(() => salesOrders.id),
    version: integer('version').notNull(),
    status: text('status', { enum: ORDER_STATUSES }).notNull(),
    fields: jsonValue('fields').notNull(),
    lines: jsonValue('lines').notNull(),
    totalBefore: money('total_before'),
    totalAfter: money('total_after'),
    actorId: userRef('actor_id'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('sales_order_changes_version').on(t.orderId, t.version),
    check('sales_order_changes_version_positive', sql`${t.version} > 0`),
  ],
);

/** Every state change of an order: who, when, from what to what, why. */
export const orderStatusEvents = pgTable(
  'order_status_events',
  {
    id: id(),
    orderId: ref('order_id')
      .notNull()
      .references(() => salesOrders.id),
    fromStatus: text('from_status', { enum: ORDER_STATUSES }),
    toStatus: text('to_status', { enum: ORDER_STATUSES }).notNull(),
    reason: text('reason'),
    actorId: userRef('actor_id'),
    actorLabel: text('actor_label'),
    createdAt: createdAt(),
  },
  (t) => [
    index('order_status_events_order_idx').on(t.orderId, t.id),
    check('order_status_events_to', inList(t.toStatus, ORDER_STATUSES)),
    check(
      'order_status_events_from',
      sql`${t.fromStatus} IS NULL OR ${inList(t.fromStatus, ORDER_STATUSES)}`,
    ),
  ],
);

/**
 * A board (ADR-0057 #1): a group of pipelines, such as a place or a branch. Archived, never
 * deleted; it has no roles of its own and shows when one of its pipelines does.
 */
export const salesBoards = pgTable(
  'sales_boards',
  {
    id: id(),
    name: text('name').notNull(),
    branchId: ref('branch_id').references(() => branches.id),
    position: smallint('position').notNull(),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      'sales_boards_name',
      sql`length(${t.name}) BETWEEN 1 AND ${sql.raw(String(BOARD_LIMITS.maxName))}`,
    ),
    check('sales_boards_position', sql`${t.position} >= 0`),
  ],
);

/**
 * A pipeline (ADR-0057 #1): a row of stages inside a board group, with who sees it and whether
 * its users see only their own orders; since ADR-0125 also the store warehouse its TRANSFER stage
 * fills. Archived, never deleted.
 */
export const salesPipelines = pgTable(
  'sales_pipelines',
  {
    id: id(),
    boardId: ref('board_id')
      .notNull()
      .references(() => salesBoards.id),
    name: text('name').notNull(),
    position: smallint('position').notNull(),
    visibility: text('visibility', { enum: PIPELINE_VISIBILITIES }).notNull().default('PUBLIC'),
    ownOrdersOnly: boolean('own_orders_only').notNull().default(false),
    /** SALES or TRANSFER (ADR-0126 #1): which stage actions it offers. */
    kind: text('kind', { enum: PIPELINE_KINDS }).notNull().default('SALES'),
    /** The STORE warehouse a TRANSFER stage moves the picked goods into (ADR-0125); null = none. */
    transferWarehouseId: ref('transfer_warehouse_id').references(() => warehouses.id),
    /** ADR-0143: the document templates its orders print with; null: the default of the kind. */
    pickListTemplateId: ref('pick_list_template_id').references(() => salesDocumentTemplates.id),
    deliveryNoteTemplateId: ref('delivery_note_template_id').references(
      () => salesDocumentTemplates.id,
    ),
    /**
     * ADR-0179 #3: the stage a sold order's card moves into when a driver loads it («Ачигдсан»);
     * null: the card stays where it is.
     */
    loadedStageId: ref('loaded_stage_id'),
    /**
     * ADR-0399: the stages a card moves forward into by itself: its pick list printed, its first
     * warehouse begun, its last warehouse done; null: that step moves nothing.
     */
    printedStageId: ref('printed_stage_id'),
    pickingStageId: ref('picking_stage_id'),
    preparedStageId: ref('prepared_stage_id'),
    /** ADR-0387: the keepers of this warehouse see every stage, the ones hidden from them too. */
    keeperWarehouseId: ref('keeper_warehouse_id').references(() => warehouses.id),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('sales_pipelines_board_idx').on(t.boardId, t.position),
    check(
      'sales_pipelines_name',
      sql`length(${t.name}) BETWEEN 1 AND ${sql.raw(String(BOARD_LIMITS.maxName))}`,
    ),
    check('sales_pipelines_position', sql`${t.position} >= 0`),
    check('sales_pipelines_visibility', inList(t.visibility, PIPELINE_VISIBILITIES)),
    check('sales_pipelines_kind', inList(t.kind, PIPELINE_KINDS)),
    check(
      'sales_pipelines_transfer_store',
      sql`(${t.kind} = 'TRANSFER') = (${t.transferWarehouseId} IS NOT NULL)`,
    ),
    foreignKey({
      name: 'sales_pipelines_loaded_stage_fk',
      columns: [t.id, t.loadedStageId],
      foreignColumns: [salesStages.pipelineId, salesStages.id],
    }),
    foreignKey({
      name: 'sales_pipelines_printed_stage_fk',
      columns: [t.id, t.printedStageId],
      foreignColumns: [salesStages.pipelineId, salesStages.id],
    }),
    foreignKey({
      name: 'sales_pipelines_picking_stage_fk',
      columns: [t.id, t.pickingStageId],
      foreignColumns: [salesStages.pipelineId, salesStages.id],
    }),
    foreignKey({
      name: 'sales_pipelines_prepared_stage_fk',
      columns: [t.id, t.preparedStageId],
      foreignColumns: [salesStages.pipelineId, salesStages.id],
    }),
  ],
);

/**
 * A printed document's template (ADR-0143): a pick list's or a delivery note's layout from blocks.
 * The layout in force is the published one; the admin's edits wait in `draft`; each publish keeps
 * its layout in `sales_document_template_versions`. One template of each kind is the default.
 */
export const salesDocumentTemplates = pgTable(
  'sales_document_templates',
  {
    id: id(),
    kind: text('kind', { enum: DOCUMENT_TEMPLATE_KINDS }).notNull(),
    name: text('name').notNull(),
    layout: jsonValue('layout').$type<DocumentLayout>().notNull(),
    draft: jsonValue('draft').$type<DocumentLayout | null>(),
    version: integer('version').notNull().default(1),
    isDefault: boolean('is_default').notNull().default(false),
    publishedBy: userRef('published_by'),
    publishedAt: timestamp('published_at', { withTimezone: true }).notNull().defaultNow(),
    updatedBy: userRef('updated_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('sales_document_templates_one_default')
      .on(t.kind)
      .where(sql`${t.isDefault}`),
    check('sales_document_templates_kind', inList(t.kind, DOCUMENT_TEMPLATE_KINDS)),
    check(
      'sales_document_templates_name',
      sql`length(${t.name}) BETWEEN 1 AND ${sql.raw(String(DOCUMENT_TEMPLATE_LIMITS.maxName))}`,
    ),
    check('sales_document_templates_version', sql`${t.version} >= 1`),
  ],
);

/** Every published layout of a document template (ADR-0143). Append-only. */
export const salesDocumentTemplateVersions = pgTable(
  'sales_document_template_versions',
  {
    templateId: ref('template_id')
      .notNull()
      .references(() => salesDocumentTemplates.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    layout: jsonValue('layout').$type<DocumentLayout>().notNull(),
    publishedBy: userRef('published_by'),
    publishedAt: timestamp('published_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.templateId, t.version] })],
);

/** Roles that may see a private pipeline, manage it, or see all of its orders; dropped with the role. */
export const salesPipelineRoles = pgTable(
  'sales_pipeline_roles',
  {
    pipelineId: ref('pipeline_id')
      .notNull()
      .references(() => salesPipelines.id),
    roleId: ref('role_id')
      .notNull()
      .references(() => roles.id, { onDelete: 'cascade' }),
    right: text('right', { enum: PIPELINE_RIGHTS }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.pipelineId, t.roleId, t.right] }),
    check('sales_pipeline_roles_right', inList(t.right, PIPELINE_RIGHTS)),
  ],
);

/**
 * The sales settings, one row (ADR-0057 #3): the company's order number format. No row means the
 * shared defaults (`ORDER_NUMBER_DEFAULTS`).
 */
export const salesSettings = pgTable(
  'sales_settings',
  {
    id: smallint('id').primaryKey(),
    numberPattern: text('number_pattern').notNull(),
    numberDigits: smallint('number_digits').notNull(),
    updatedBy: userRef('updated_by'),
    updatedAt: updatedAt(),
  },
  (t) => [
    check('sales_settings_single', sql`${t.id} = 1`),
    check(
      'sales_settings_pattern',
      sql`length(${t.numberPattern}) BETWEEN 1 AND 24 AND ${t.numberPattern} !~ '[0-9}]$'`,
    ),
    check('sales_settings_digits', sql`${t.numberDigits} BETWEEN 1 AND 8`),
  ],
);

/**
 * The apps' settings, one row (ADR-0127): the product segment both apps sell from
 * (`assortment_segment_id`, no foreign key — segments is a leaf nobody imports; re-checked on every
 * read, null = every sale-ready product), the fixed home sections switched on or off, the customer
 * app's minimum order amount (null = none), the name and colour the apps may show (null = their
 * built-in ones). No row means the defaults.
 */
export const appSettings = pgTable(
  'app_settings',
  {
    id: smallint('id').primaryKey(),
    assortmentSegmentId: ref('assortment_segment_id'),
    homePromotions: boolean('home_promotions').notNull().default(true),
    homeDiscounts: boolean('home_discounts').notNull().default(true),
    homeNew: boolean('home_new').notNull().default(true),
    minOrderAmount: money('min_order_amount'),
    appName: text('app_name'),
    appColor: text('app_color'),
    /** How «Bto300» shows stock: the three words or the number (ADR-0173 #2). */
    customerStockDisplay: text('customer_stock_display').notNull().default('WORDS'),
    updatedBy: userRef('updated_by'),
    updatedAt: updatedAt(),
  },
  (t) => [
    check('app_settings_single', sql`${t.id} = 1`),
    check('app_settings_min_order', sql`${t.minOrderAmount} IS NULL OR ${t.minOrderAmount} >= 0`),
    check('app_settings_name', sql`${t.appName} IS NULL OR length(${t.appName}) BETWEEN 1 AND 40`),
    check('app_settings_color', sql`${t.appColor} IS NULL OR ${t.appColor} ~ '^#[0-9a-fA-F]{6}$'`),
    check('app_settings_stock_display', inList(t.customerStockDisplay, CUSTOMER_STOCK_DISPLAYS)),
  ],
);

/**
 * The warehouses whose stock an app counts (ADR-0173 #1): an app shows a product's home-warehouse
 * stock only when that warehouse is listed for it; no row for an app = every warehouse counts. No
 * foreign key (re-checked through the org directory on read, an archived warehouse drops out); the
 * list is replaced as a whole, so its rows are deleted, never truncated.
 */
export const appStockWarehouses = pgTable(
  'app_stock_warehouses',
  {
    app: text('app').notNull(),
    warehouseId: ref('warehouse_id').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.app, t.warehouseId] }),
    check('app_stock_warehouses_app', inList(t.app, STOCK_APPS)),
  ],
);

/**
 * A setting of which products the staff app shows whom (ADR-0164): a title with any number of product
 * segments and staff. A staff member sees what all their settings hold, everything when none names
 * them. Taken away softly, so the audit rows keep naming something.
 */
export const staffAppAssortments = pgTable(
  'staff_app_assortments',
  {
    id: id(),
    title: text('title').notNull(),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
    updatedBy: userRef('updated_by'),
    updatedAt: updatedAt(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [check('staff_app_assortments_title', sql`length(${t.title}) BETWEEN 1 AND 120`)],
);

/** The product segments a setting names; no foreign key, re-checked on read (ADR-0127 #1). */
export const staffAppAssortmentSegments = pgTable(
  'staff_app_assortment_segments',
  {
    assortmentId: ref('assortment_id')
      .notNull()
      .references(() => staffAppAssortments.id),
    segmentId: ref('segment_id').notNull(),
  },
  (t) => [primaryKey({ columns: [t.assortmentId, t.segmentId] })],
);

/** The staff a setting is for. */
export const staffAppAssortmentUsers = pgTable(
  'staff_app_assortment_users',
  {
    assortmentId: ref('assortment_id')
      .notNull()
      .references(() => staffAppAssortments.id),
    userId: userRef('user_id').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.assortmentId, t.userId] }),
    index('staff_app_assortment_users_user_idx').on(t.userId),
  ],
);

/** A stage of a pipeline: a column of cards, with what arriving there does (ADR-0056 #1, #3). */
export const salesStages = pgTable(
  'sales_stages',
  {
    id: id(),
    pipelineId: ref('pipeline_id')
      .notNull()
      // Typed: the pipeline names its loaded stage back (ADR-0179), a cycle TypeScript cannot infer.
      .references((): AnyPgColumn => salesPipelines.id),
    name: text('name').notNull(),
    position: smallint('position').notNull(),
    action: text('action', { enum: STAGE_ACTIONS }).notNull().default('NONE'),
    cardSort: text('card_sort', { enum: CARD_SORTS }).notNull().default('NEWEST'),
    printPickList: boolean('print_pick_list').notNull().default(false),
    printDeliveryNote: boolean('print_delivery_note').notNull().default(false),
    /** ADR-0185: a sale on this SALE stage prepares the invoice's e-Barimt receipt; the owner ticks it. */
    ebarimt: boolean('ebarimt').notNull().default(false),
    /** ADR-0302: whose receipt the stage issues — the customer's, a citizen's or an organisation's. */
    ebarimtBuyer: text('ebarimt_buyer', { enum: EBARIMT_BUYERS }).notNull().default('CUSTOMER'),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('sales_stages_pipeline_idx').on(t.pipelineId, t.position),
    unique('sales_stages_pipeline_stage').on(t.pipelineId, t.id),
    check(
      'sales_stages_name',
      sql`length(${t.name}) BETWEEN 1 AND ${sql.raw(String(BOARD_LIMITS.maxName))}`,
    ),
    check('sales_stages_position', sql`${t.position} >= 0`),
    check('sales_stages_action', inList(t.action, STAGE_ACTIONS)),
    check('sales_stages_ebarimt', sql`NOT ${t.ebarimt} OR ${t.action} = 'SALE'`),
    check('sales_stages_ebarimt_buyer', inList(t.ebarimtBuyer, EBARIMT_BUYERS)),
    check('sales_stages_card_sort', inList(t.cardSort, CARD_SORTS)),
  ],
);

/** Roles that may see a stage, edit the orders in it or move cards into it; dropped with the role. */
export const salesStageRoles = pgTable(
  'sales_stage_roles',
  {
    stageId: ref('stage_id')
      .notNull()
      .references(() => salesStages.id),
    roleId: ref('role_id')
      .notNull()
      .references(() => roles.id, { onDelete: 'cascade' }),
    right: text('right', { enum: STAGE_RIGHTS }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.stageId, t.roleId, t.right] }),
    check('sales_stage_roles_right', inList(t.right, STAGE_RIGHTS)),
  ],
);

/** Where a new order of a channel lands (ADR-0056 #2, ADR-0057 #4). */
export const salesChannelDefaults = pgTable(
  'sales_channel_defaults',
  {
    channel: text('channel', { enum: ORDER_CHANNELS }).primaryKey(),
    pipelineId: ref('pipeline_id')
      .notNull()
      .references(() => salesPipelines.id),
    stageId: ref('stage_id').notNull(),
    updatedBy: userRef('updated_by'),
    updatedAt: updatedAt(),
  },
  (t) => [
    check('sales_channel_defaults_channel', inList(t.channel, ORDER_CHANNELS)),
    foreignKey({
      name: 'sales_channel_defaults_stage_fk',
      columns: [t.pipelineId, t.stageId],
      foreignColumns: [salesStages.pipelineId, salesStages.id],
    }),
  ],
);

/** Every move of a card: from which stage to which, by whom, when. */
/**
 * A warehouse's part of an order (ADR-0126 #2), one per warehouse its lines ship from: OPEN until a
 * picker takes it, PICKING by that picker, DONE once its lines are in the warehouse's STAGING. The
 * order is PACKED when every part is DONE.
 */
export const salesOrderPicks = pgTable(
  'sales_order_picks',
  {
    orderId: ref('order_id')
      .notNull()
      .references(() => salesOrders.id),
    warehouseId: ref('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    status: text('status', { enum: PICK_STATUSES }).notNull().default('OPEN'),
    pickerId: userRef('picker_id'),
    startedAt: timestamp('started_at', { withTimezone: true }),
    doneAt: timestamp('done_at', { withTimezone: true }),
    /**
     * ADR-0376: a transfer order's part pushed into the hall on its own when it was done; the
     * order's TRANSFER stage pushes only the parts without one.
     */
    transferId: ref('transfer_id').references(() => transfers.id),
    transferredAt: timestamp('transferred_at', { withTimezone: true }),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.orderId, t.warehouseId] }),
    index('sales_order_picks_warehouse_idx').on(t.warehouseId, t.status),
    check('sales_order_picks_status', inList(t.status, PICK_STATUSES)),
    check('sales_order_picks_picker', sql`(${t.status} = 'OPEN') = (${t.pickerId} IS NULL)`),
    check('sales_order_picks_done', sql`(${t.status} = 'DONE') = (${t.doneAt} IS NOT NULL)`),
    check(
      'sales_order_picks_transferred',
      sql`(${t.transferId} IS NULL) = (${t.transferredAt} IS NULL) AND (${t.transferId} IS NULL OR ${t.status} = 'DONE')`,
    ),
  ],
);

/**
 * «Ачилтаар бэлдэх» (ADR-0280): several orders of one pipeline's stage prepared together — each
 * warehouse picks its goods of all of them at once, on one A4 sheet — and moved over the stages as
 * one card. The orders stay whole (`sales_orders.batch_id`); a stage's action runs per order. A
 * batch is never deleted: it is dissolved (its orders leave it) or ends with its orders.
 */
export const salesPickBatches = pgTable(
  'sales_pick_batches',
  {
    id: id(),
    pipelineId: ref('pipeline_id')
      .notNull()
      .references(() => salesPipelines.id),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
    dissolvedAt: timestamp('dissolved_at', { withTimezone: true }),
    dissolvedBy: userRef('dissolved_by'),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('sales_pick_batches_pipeline_idx').on(t.pipelineId, t.id),
    check(
      'sales_pick_batches_dissolved',
      sql`(${t.dissolvedAt} IS NULL) = (${t.dissolvedBy} IS NULL)`,
    ),
  ],
);

/**
 * A driver's loading of an order onto their truck (ADR-0179): who, when, and the card's move into
 * the pipeline's loaded stage when it made one. At most one live loading per order; a loading
 * taken back keeps its row with who undid it and when. Never deleted (migration 0096 revokes it).
 */
export const salesOrderLoads = pgTable(
  'sales_order_loads',
  {
    id: id(),
    orderId: ref('order_id')
      .notNull()
      .references(() => salesOrders.id),
    driverId: userRef('driver_id').notNull(),
    loadedAt: timestamp('loaded_at', { withTimezone: true }).notNull().defaultNow(),
    /** The card's stage before the loading moved it; both null when the card stayed. */
    fromStageId: ref('from_stage_id').references(() => salesStages.id),
    toStageId: ref('to_stage_id').references(() => salesStages.id),
    undoneAt: timestamp('undone_at', { withTimezone: true }),
    undoneBy: userRef('undone_by'),
  },
  (t) => [
    uniqueIndex('sales_order_loads_live')
      .on(t.orderId)
      .where(sql`${t.undoneAt} IS NULL`),
    index('sales_order_loads_driver_idx').on(t.driverId, t.loadedAt),
    check('sales_order_loads_undone', sql`(${t.undoneAt} IS NULL) = (${t.undoneBy} IS NULL)`),
    check('sales_order_loads_moved', sql`(${t.toStageId} IS NULL OR ${t.fromStageId} IS NOT NULL)`),
  ],
);

export const salesStageMoves = pgTable(
  'sales_stage_moves',
  {
    id: id(),
    orderId: ref('order_id')
      .notNull()
      .references(() => salesOrders.id),
    fromStageId: ref('from_stage_id').references(() => salesStages.id),
    toStageId: ref('to_stage_id')
      .notNull()
      .references(() => salesStages.id),
    actorId: userRef('actor_id'),
    /** ADR-0399: the card moved by itself, by what the actor did (a print, a start, a count). */
    auto: boolean('auto').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [index('sales_stage_moves_order_idx').on(t.orderId, t.id)],
);

/**
 * A rep's weekly round (ADR-0183): the stores of each weekday, 1 = Monday. Replaced as a whole per
 * rep and weekday; the rows' order is the visiting order.
 */
export const repVisitPlans = pgTable(
  'rep_visit_plans',
  {
    id: id(),
    userId: userRef('user_id').notNull(),
    weekday: smallint('weekday').notNull(),
    customerId: ref('customer_id')
      .notNull()
      .references(() => customers.id),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('rep_visit_plans_key').on(t.userId, t.weekday, t.customerId),
    index('rep_visit_plans_customer_idx').on(t.customerId),
    check('rep_visit_plans_weekday', sql`${t.weekday} BETWEEN 1 AND 7`),
  ],
);

/** A rep's visit to a store (ADR-0183): written once, never changed or removed. */
export const repVisits = pgTable(
  'rep_visits',
  {
    id: id(),
    userId: userRef('user_id').notNull(),
    customerId: ref('customer_id')
      .notNull()
      .references(() => customers.id),
    /** The Ulaanbaatar business date of the visit. */
    visitedOn: date('visited_on', { mode: 'string' }).notNull(),
    visitedAt: timestamp('visited_at', { withTimezone: true }).notNull().defaultNow(),
    result: text('result', { enum: VISIT_RESULTS }).notNull(),
    note: text('note'),
  },
  (t) => [
    index('rep_visits_user_idx').on(t.userId, t.visitedOn),
    index('rep_visits_customer_idx').on(t.customerId, t.visitedOn),
    // PAYMENT is no longer written (ADR-0389); the check keeps it until the table is next migrated.
    check('rep_visits_result', inList(t.result, [...VISIT_RESULTS, 'PAYMENT'])),
    check('rep_visits_note', sql`${t.note} IS NULL OR char_length(${t.note}) BETWEEN 1 AND 500`),
  ],
);

/**
 * A correction of a transfer order's moved quantities (ADR-0314): the order's push from one source
 * warehouse (`transfer_id`) is never changed; what was moved too much goes back in a push of its
 * own (`return_transfer_id`, the store to the source) and what was moved too little follows in
 * another (`extra_transfer_id`). Written once, never changed or removed.
 */
export const salesTransferCorrections = pgTable(
  'sales_transfer_corrections',
  {
    id: id(),
    orderId: ref('order_id')
      .notNull()
      .references(() => salesOrders.id),
    transferId: ref('transfer_id')
      .notNull()
      .references(() => transfers.id),
    returnTransferId: ref('return_transfer_id').references(() => transfers.id),
    extraTransferId: ref('extra_transfer_id').references(() => transfers.id),
    note: text('note').notNull(),
    createdBy: userRef('created_by').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index('sales_transfer_corrections_order_idx').on(t.orderId, t.id),
    index('sales_transfer_corrections_transfer_idx').on(t.transferId),
    check('sales_transfer_corrections_note', sql`char_length(${t.note}) BETWEEN 1 AND 300`),
    check(
      'sales_transfer_corrections_moves',
      sql`${t.returnTransferId} IS NOT NULL OR ${t.extraTransferId} IS NOT NULL`,
    ),
  ],
);

/** A product of a correction, in base units: what the transfer held before and holds after. */
export const salesTransferCorrectionLines = pgTable(
  'sales_transfer_correction_lines',
  {
    id: id(),
    correctionId: ref('correction_id')
      .notNull()
      .references(() => salesTransferCorrections.id),
    productId: ref('product_id')
      .notNull()
      .references(() => products.id),
    qtyBefore: qty('qty_before').notNull(),
    qtyAfter: qty('qty_after').notNull(),
  },
  (t) => [
    unique('sales_transfer_correction_lines_key').on(t.correctionId, t.productId),
    index('sales_transfer_correction_lines_product_idx').on(t.productId),
    check(
      'sales_transfer_correction_lines_qty',
      sql`${t.qtyBefore} >= 0 AND ${t.qtyAfter} >= 0 AND ${t.qtyBefore} <> ${t.qtyAfter}`,
    ),
  ],
);

/**
 * «Хөдөлгөөн тулгах» (ADR-0375): a transfer order's part from one source warehouse, checked by
 * the hall after the TRANSFER stage moved it. One row per order and warehouse, made by the first
 * count; a part without a row has not been touched. Never deleted.
 */
export const salesTransferChecks = pgTable(
  'sales_transfer_checks',
  {
    id: id(),
    orderId: ref('order_id')
      .notNull()
      .references(() => salesOrders.id),
    /** The source warehouse: whose keeper confirms a difference. */
    warehouseId: ref('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    status: text('status', { enum: TRANSFER_CHECK_STATUSES }).notNull(),
    countedBy: userRef('counted_by'),
    countedAt: timestamp('counted_at', { withTimezone: true }),
    confirmedBy: userRef('confirmed_by'),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    /** The keeper's reason when the count was sent back; cleared by the next count's confirm. */
    returnReason: text('return_reason'),
    returnedBy: userRef('returned_by'),
    returnedAt: timestamp('returned_at', { withTimezone: true }),
    /** The ADR-0314 corrections the keeper's confirm posted. */
    correctionIds: jsonValue('correction_ids').$type<number[]>(),
    createdBy: userRef('created_by').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('sales_transfer_checks_key').on(t.orderId, t.warehouseId),
    index('sales_transfer_checks_status_idx').on(t.status),
    check('sales_transfer_checks_status', inList(t.status, TRANSFER_CHECK_STATUSES)),
    check(
      'sales_transfer_checks_reason',
      sql`${t.returnReason} IS NULL OR char_length(${t.returnReason}) BETWEEN 1 AND 300`,
    ),
  ],
);

/**
 * A product of a check: what the warehouse sent (the order's push for that warehouse as it holds
 * now; 0 for a product the order asked for that was not sent, or one not on the order at all) and
 * what the hall counted (null: not scanned yet; the seller's confirm turns it into 0, «ирээгүй»).
 */
export const salesTransferCheckLines = pgTable(
  'sales_transfer_check_lines',
  {
    id: id(),
    checkId: ref('check_id')
      .notNull()
      .references(() => salesTransferChecks.id),
    productId: ref('product_id')
      .notNull()
      .references(() => products.id),
    sentQty: qty('sent_qty').notNull(),
    arrivedQty: qty('arrived_qty'),
    countedBy: userRef('counted_by'),
    countedAt: timestamp('counted_at', { withTimezone: true }),
  },
  (t) => [
    unique('sales_transfer_check_lines_key').on(t.checkId, t.productId),
    check(
      'sales_transfer_check_lines_qty',
      sql`${t.sentQty} >= 0 AND (${t.arrivedQty} IS NULL OR ${t.arrivedQty} >= 0)`,
    ),
  ],
);
