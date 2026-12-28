import { type SQL, sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  check,
  customType,
  index,
  integer,
  pgTable,
  smallint,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';
import { products } from '../catalog/schema';
import { money } from '../../common/db/types';
import { users, warehouses } from '../identity/schema';
import { posTills } from '../pos/schema';
import { salesOrders, salesPickBatches } from '../sales/schema';
import {
  PRINT_JOB_KINDS,
  PRINT_JOB_STATUSES,
  PRINT_LIMITS,
  PRINT_STATION_KINDS,
  PRINT_STATION_STATUSES,
  PRINT_WIDTHS,
  PRINTER_STATES,
  TRANSFER_PAPER_KINDS,
  TRANSFER_PAPER_MISSES,
  TRANSFER_PAPER_TARGETS,
} from './printing.rules';

// The tables owned by the printing module (docs/modules/printing.md, ADR-0226). Migration
// 0115_printing adds by hand: the REVOKEs (stations and jobs are never deleted).

const id = () => bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity();
const ref = (name: string) => bigint(name, { mode: 'number' });
const userRef = (name: string) => ref(name).references(() => users.id);
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp('updated_at', { withTimezone: true }).notNull().defaultNow();
const inList = (column: AnyPgColumn, values: readonly (string | number)[]): SQL =>
  sql`${column} IN (${sql.join(
    values.map((value) => sql.raw(typeof value === 'number' ? String(value) : `'${value}'`)),
    sql`, `,
  )})`;
const lim = (value: number): SQL => sql.raw(String(value));

/** The ESC/POS bytes of a job, as PostgreSQL's bytea (node-postgres reads it as a Buffer). */
const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => 'bytea',
});

/**
 * A printer the staff print price labels on (ADR-0226 #4): `NETWORK` is an 80 mm printer on the
 * LAN that the api writes to at `host:port` itself; `BRIDGE` is a printer on a Windows PC whose
 * bridge (`tools/print-bridge`) asks for its jobs with a key, kept here as a sha-256 of the whole
 * key. `printer_name` is the Windows printer the bridge last said it writes to; `last_seen_at`
 * the bridge's last call or the api's last successful send; `printer_state` how the bridge last found
 * the Windows printer (null: it does not say, ADR-0410). `DISABLED` takes no jobs.
 */
export const printStations = pgTable(
  'print_stations',
  {
    id: id(),
    name: text('name').notNull(),
    kind: text('kind', { enum: PRINT_STATION_KINDS }).notNull(),
    host: text('host'),
    port: integer('port'),
    keyHash: text('key_hash'),
    printerName: text('printer_name'),
    printerState: text('printer_state', { enum: PRINTER_STATES }),
    widthDots: smallint('width_dots').notNull().default(576),
    status: text('status', { enum: PRINT_STATION_STATUSES }).notNull().default('ACTIVE'),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
    createdBy: userRef('created_by').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      'print_stations_name',
      sql`char_length(${t.name}) BETWEEN 1 AND ${lim(PRINT_LIMITS.nameMax)}`,
    ),
    check('print_stations_kind', inList(t.kind, PRINT_STATION_KINDS)),
    check('print_stations_status', inList(t.status, PRINT_STATION_STATUSES)),
    check('print_stations_width', inList(t.widthDots, PRINT_WIDTHS)),
    check(
      'print_stations_network',
      sql`${t.kind} <> 'NETWORK' OR (${t.host} IS NOT NULL AND char_length(${t.host}) BETWEEN 1 AND 253 AND ${t.port} BETWEEN 1 AND 65535)`,
    ),
    check('print_stations_bridge', sql`${t.kind} <> 'BRIDGE' OR ${t.keyHash} IS NOT NULL`),
    check(
      'print_stations_printer_name',
      sql`${t.printerName} IS NULL OR char_length(${t.printerName}) BETWEEN 1 AND 200`,
    ),
    check(
      'print_stations_printer_state',
      sql`${t.printerState} IS NULL OR ${inList(t.printerState, PRINTER_STATES)}`,
    ),
  ],
);

/**
 * Whose picking slips a printer prints (ADR-0410): a warehouse has at most one printer, a printer
 * may serve several warehouses. Rows are replaced as the office sets them.
 */
export const printStationWarehouses = pgTable(
  'print_station_warehouses',
  {
    warehouseId: ref('warehouse_id')
      .primaryKey()
      .references(() => warehouses.id),
    stationId: ref('station_id')
      .notNull()
      .references(() => printStations.id),
    createdBy: userRef('created_by').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('print_station_warehouses_station_idx').on(t.stationId)],
);

/**
 * One print of labels (ADR-0226 #5): the ESC/POS bytes made by the api, sent to a station.
 * QUEUED → PRINTING (the bridge took it, or the api is sending it) → DONE or FAILED with an
 * `error` code; a job not taken in two minutes fails `PRINTER_OFFLINE`. The bytes are cleared
 * when it ends. `till_id` is the till whose prices the labels carry (null: the office's test label).
 * A PICK_LIST job (ADR-0410) carries one warehouse's picking slips, `labels` of them.
 */
export const printJobs = pgTable(
  'print_jobs',
  {
    id: id(),
    stationId: ref('station_id')
      .notNull()
      .references(() => printStations.id),
    tillId: ref('till_id').references(() => posTills.id),
    kind: text('kind', { enum: PRINT_JOB_KINDS }).notNull().default('LABEL'),
    /** PICK_LIST: the warehouse whose slips these are. */
    warehouseId: ref('warehouse_id').references(() => warehouses.id),
    payload: bytea('payload'),
    labels: integer('labels').notNull(),
    status: text('status', { enum: PRINT_JOB_STATUSES }).notNull().default('QUEUED'),
    error: text('error'),
    createdBy: userRef('created_by').notNull(),
    createdAt: createdAt(),
    pickedAt: timestamp('picked_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [
    check('print_jobs_status', inList(t.status, PRINT_JOB_STATUSES)),
    check('print_jobs_kind', inList(t.kind, PRINT_JOB_KINDS)),
    check('print_jobs_warehouse', sql`(${t.kind} = 'PICK_LIST') = (${t.warehouseId} IS NOT NULL)`),
    check('print_jobs_labels', sql`${t.labels} BETWEEN 1 AND ${lim(PRINT_LIMITS.maxLabels)}`),
    check(
      'print_jobs_error',
      sql`(${t.status} = 'FAILED') = (${t.error} IS NOT NULL) AND (${t.error} IS NULL OR char_length(${t.error}) BETWEEN 1 AND 500)`,
    ),
    check(
      'print_jobs_finished',
      sql`(${t.status} IN ('DONE', 'FAILED')) = (${t.finishedAt} IS NOT NULL)`,
    ),
    index('print_jobs_queued_idx')
      .on(t.stationId, t.id)
      .where(sql`${t.status} = 'QUEUED'`),
    index('print_jobs_warehouse_idx')
      .on(t.warehouseId, t.createdAt)
      .where(sql`${t.warehouseId} IS NOT NULL`),
  ],
);

/**
 * One product's label handed to a printer (ADR-0288): who printed it, at which till's price and
 * when. Written with the bytes for a phone's Bluetooth printer (`job_id` null: the phone prints
 * them itself) and with a station's job; a station's print counts once its job is DONE. The
 * price-change list reads «printed» from here: a print of the product after the change's moment.
 * Append-only: migration 0157 revokes UPDATE, DELETE and TRUNCATE from app.
 */
export const priceLabelPrints = pgTable(
  'price_label_prints',
  {
    id: id(),
    productId: ref('product_id')
      .notNull()
      .references(() => products.id),
    tillId: ref('till_id')
      .notNull()
      .references(() => posTills.id),
    jobId: ref('job_id').references(() => printJobs.id),
    /** One base unit at the till when printed, whole MNT: what the label says. */
    price: money('price').notNull(),
    copies: integer('copies').notNull(),
    printedBy: userRef('printed_by').notNull(),
    printedAt: timestamp('printed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check(
      'price_label_prints_copies',
      sql`${t.copies} BETWEEN 1 AND ${lim(PRINT_LIMITS.maxCopies)}`,
    ),
    check('price_label_prints_price', sql`${t.price} >= 0 AND ${t.price} < 'Infinity'::numeric`),
    index('price_label_prints_product_idx').on(t.productId, t.printedAt),
  ],
);

/**
 * A paper of a hall movement that prints by itself (ADR-0411), one row per order (or batch, ADR-0413)
 * and warehouse each time it is called for: written with the change that calls for it. A WAREHOUSE one is claimed once by
 * the worker (`claimed_at`) and either has its `job_id` or says in `miss` why no printer took it; a
 * LEAD one, and a WAREHOUSE one whose printer failed, waits for the warehouse lead's PC, which takes
 * it once (`taken_at`) and prints it in the browser. Never deleted: migration 0258 revokes DELETE.
 */
export const transferPapers = pgTable(
  'transfer_papers',
  {
    id: id(),
    orderId: ref('order_id')
      .notNull()
      .references(() => salesOrders.id),
    /** ADR-0413: the paper is the whole batch's; `order_id` is one of its orders. Null: the order's. */
    batchId: ref('batch_id').references(() => salesPickBatches.id),
    warehouseId: ref('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    kind: text('kind', { enum: TRANSFER_PAPER_KINDS }).notNull(),
    target: text('target', { enum: TRANSFER_PAPER_TARGETS }).notNull(),
    createdBy: userRef('created_by').notNull(),
    createdAt: createdAt(),
    claimedAt: timestamp('claimed_at', { withTimezone: true }),
    jobId: ref('job_id').references(() => printJobs.id),
    miss: text('miss', { enum: TRANSFER_PAPER_MISSES }),
    takenAt: timestamp('taken_at', { withTimezone: true }),
    takenBy: ref('taken_by').references(() => users.id),
  },
  (t) => [
    check('transfer_papers_kind', inList(t.kind, TRANSFER_PAPER_KINDS)),
    check('transfer_papers_target', inList(t.target, TRANSFER_PAPER_TARGETS)),
    check(
      'transfer_papers_miss',
      sql`${t.miss} IS NULL OR (${inList(t.miss, TRANSFER_PAPER_MISSES)} AND ${t.jobId} IS NULL)`,
    ),
    check('transfer_papers_taken', sql`(${t.takenAt} IS NULL) = (${t.takenBy} IS NULL)`),
    index('transfer_papers_order_idx').on(t.orderId),
    index('transfer_papers_batch_idx')
      .on(t.batchId)
      .where(sql`${t.batchId} IS NOT NULL`),
    index('transfer_papers_created_idx').on(t.createdAt),
  ],
);
