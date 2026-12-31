import { Inject, Injectable, type OnModuleInit, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import {
  type CostLayer,
  formatDocNumber,
  layersValue,
  MOVEMENT_TYPES,
  type MovementType,
  receiptDiscountOutsideCost,
  type StockDocType,
  takeFifo,
  TRANSFER_EDIT_LEGS,
  unitCostOf,
  unitCostOfValue,
  valueOf,
} from '@tugeel/shared/inventory';
import { Decimal } from '@tugeel/shared/money';
import { businessDate, businessMonthStart, businessYear, isIsoDate } from '@tugeel/shared/time';
import { and, asc, desc, eq, gt, gte, inArray, isNull, lt, lte, type SQL, sql } from 'drizzle-orm';
import { idIn } from '../../../common/db/days';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { freeReceipt } from '../../../common/db/free-receipt';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid } from '../../../common/errors/app-error';
import { databaseErrorOf } from '../../../common/errors/problem-details';
import { DEFAULT_PAGE_LIMIT, decodeCursor, toPage } from '../../../common/pagination/page';
import { type Actor, actorUserId, NumberingService } from '../../identity';
import {
  STOCK_BOOKS,
  type StockBookKind,
  type StockBookLine,
  type StockBookParty,
  type StockBooks,
  type StockPostedFacts,
} from '../hooks';
import {
  stockCostLayers,
  stockFifoChangeover,
  stockLedger,
  stockValuationAdjustments,
} from '../ledger.schema';
import {
  adjustments,
  binMoves,
  goodsIssues,
  issueExpenseTypes,
  bins,
  goodsReceiptLines,
  goodsReceipts,
  reconciliationRuns,
  stockCountLines,
  stockReservations,
  stocktakeLines,
  stocktakes,
  transfers,
} from '../schema';
import { bookKindOf } from './stock-book-kind';
import { notifyStockChanged, notifyStockResync } from './stock-notify';
import { advisoryLock, LOCKS } from './support';

/** Inventory's own stock documents; other modules guard their documents themselves (ADR-0034 #5). */
export type PostedDocType = Extract<StockDocType, 'GR' | 'BM' | 'TR' | 'ADJ' | 'ST' | 'GI'>;

export interface PostingDoc {
  docType: PostedDocType;
  docId: number;
  expectedStatus: string;
  nextStatus: string;
  /**
   * Default true. A requested transfer already has its number, so its shipping and receiving post
   * without a new one (ADR-0035 #3, #7).
   */
  allocateNumber?: boolean;
  /**
   * A goods issue confirmed warehouse by warehouse (ADR-0117 #2): the posting writes this part's
   * rows, numbers the document on the first part only and keeps its status (`expectedStatus` =
   * `nextStatus`, SENT); the owner moves it to POSTED once every warehouse confirmed. Also the edit
   * of a posted document in place: a receipt's (ADR-0336), a received transfer's (ADR-0432).
   */
  partial?: boolean;
}

/**
 * A document another module owns (ADR-0056 #6, ADR-0034 #5): `post()` neither locks, finishes nor
 * numbers it — the owner holds its header row FOR UPDATE and guards its state in the same
 * transaction.
 */
export type ExternalDocType = Extract<StockDocType, 'SO' | 'PK' | 'CN' | 'POS' | 'CV' | 'PR'>;

export interface ExternalPostingDoc {
  docType: ExternalDocType;
  docId: number;
  external: true;
}

export type AnyPostingDoc = PostingDoc | ExternalPostingDoc;

const isInternal = (doc: AnyPostingDoc): doc is PostingDoc => !('external' in doc);

/**
 * The reservations a posting consumes (ADR-0056 #6): the ACTIVE rows of these document lines are
 * marked CONSUMED (a line with an outbound movement) or RELEASED (a line picked at zero), and
 * `warehouse_stock.reserved` drops by their quantity in the same UPDATE that moves the stock.
 */
export interface ReservationConsume {
  docType: StockDocType;
  docLineIds: readonly number[];
}

/** Filters of the movement history; dates are Ulaanbaatar business days, both inclusive. */
export interface MovementQuery {
  productId?: number;
  warehouseId?: number;
  binId?: number;
  docType?: StockDocType;
  from?: string;
  to?: string;
  cursor?: string;
  limit?: number;
}

/** A ledger row as the movement history shows it. */
export interface LedgerMovement {
  id: number;
  postedAt: Date;
  effectiveDate: string;
  warehouseId: number;
  binId: number;
  binCode: string;
  productId: number;
  lotId: number | null;
  /** Signed: negative left the bin. */
  qtyBase: Decimal;
  unitCost: Decimal;
  movementType: MovementType;
  freeGoods: boolean;
  docType: StockDocType;
  docId: number;
  /** null for documents of later modules until they get their numbers here. */
  docNumber: string | null;
  /** As entered on the document line, in `productUnitId`. */
  enteredQty: Decimal;
  productUnitId: number;
  /** The product's balance in this warehouse and this bin after the movement (product queries). */
  warehouseBalance: Decimal | null;
  binBalance: Decimal | null;
}

/** One posting writes at most this many movements (ADR-0035 #7); callers split larger documents. */
export const MAX_MOVEMENTS_PER_POST = 15_000;

export interface Movement {
  docType: StockDocType;
  docId: number;
  docLineId: number;
  movementType: MovementType;
  leg: number;
  warehouseId: number;
  binId: number;
  productId: number;
  lotId?: number | null;
  /** Signed base quantity: negative leaves the bin. */
  qtyBase: Decimal;
  /** Quantity as entered in its unit, positive. */
  enteredQty: Decimal;
  productUnitId: number;
  factorSnapshot: Decimal;
  /**
   * Inbound only: cost per base unit (positive adjustments and counts). Omitted: the cost of the
   * paired outbound leg of the same line, else the warehouse's current average.
   */
  unitCost?: Decimal;
}

export interface PostingResult {
  postedAt: Date;
  effectiveDate: string;
  /** Number given to each document, by document id. */
  numbers: Map<number, string>;
  /** Cost of each ledger row by `${docLineId}:${movementType}:${leg}`. */
  unitCosts: Map<string, Decimal>;
}

/** A document that moved a counted product after its count (ADR-0176 #9). */
export interface CountMovedDocument {
  docType: string;
  docId: number;
  number: string | null;
  /** Net base quantity in the count's warehouse. */
  qty: Decimal;
  postedAt: Date;
  effectiveDate: string;
  /** Posted after the count was approved. */
  afterApproval: boolean;
}

/** A document's not yet taken movement of one counted product (ADR-0372). */
export interface CountRefreshCandidate {
  docType: string;
  docId: number;
  productId: number;
  /** Net base quantity in the count's warehouse. */
  qty: Decimal;
  /** The newest ledger row of the document for the product. */
  throughId: number;
  postedAt: Date;
  effectiveDate: string;
  /** A receipt's delivery-note date; null for other documents. */
  docDate: string | null;
  /** The document's own day (ADR-0426), never after the day the count is compared with. */
  day: string;
  number: string | null;
}

export interface CostedLine {
  docLineId: number;
  warehouseId: number;
  productId: number;
  lotId?: number | null;
  qtyBase: Decimal;
  amount: Decimal;
  /** What was typed, VAT included (ADR-0078); null for a costing that typed only the cost. */
  docAmount?: Decimal | null;
  /**
   * The line's share of the delivery note's discount (ADR-0099 #4). `amount` is the cost before it
   * (ADR-0236: the discount is the books' income); a costing before that decision took it off.
   */
  discountAmount?: Decimal | null;
  freeGoods: boolean;
}

export interface Valuation {
  docLineId: number;
  qtyBase: Decimal;
  version: number;
  amount: Decimal;
  docAmount: Decimal | null;
  discountAmount: Decimal | null;
  freeGoods: boolean;
  valueBefore: Decimal;
  valueDelta: Decimal;
  absorbed: Decimal;
  variance: Decimal;
  avgBefore: Decimal;
  avgAfter: Decimal;
  postedAt: Date;
}

export interface ReconciliationDiff {
  /**
   * RESERVED: the cache's reserved quantity against the ACTIVE reservations (ADR-0055); LAYERS:
   * the open FIFO cost layers against the ledger's quantity (ADR-0268).
   */
  level: 'BIN' | 'WAREHOUSE' | 'SELLABLE' | 'RESERVED' | 'LAYERS';
  warehouseId: number;
  binId: number | null;
  productId: number;
  lotId: number | null;
  ledger: string;
  cache: string;
}

export interface ReconciliationRun {
  id: number;
  status: 'OK' | 'DRIFT';
  diffCount: number;
  diffs: ReconciliationDiff[];
  snapshotDate: string;
}

/** What the monthly partition maintenance did (D9, ADR-0040). */
export interface SnapshotPartitions {
  created: number;
  dropped: number;
}

/** A written monthly bin snapshot: its date and the rows written or rewritten. */
export interface BinSnapshot {
  snapshotDate: string;
  rows: number;
}

interface WarehouseRow {
  id: number;
  warehouseId: number;
  productId: number;
  lotId: number | null;
  onHand: Decimal;
  sellableOnHand: Decimal;
  avgCost: Decimal;
}

interface BinRow {
  id: number;
  warehouseId: number;
  binId: number;
  productId: number;
  lotId: number | null;
  onHand: Decimal;
}

interface DocStamp {
  /** Null when the document keeps the number it already has. */
  number: string | null;
  postedAt: Date;
  effectiveDate: string;
  postedBy: number | null;
}

interface BinState {
  id: number;
  warehouseId: number;
  code: string;
  status: string;
  archived: boolean;
  sellable: boolean;
}

const ZERO = new Decimal(0);
const wsKey = (warehouseId: number, productId: number, lotId: number | null | undefined) =>
  `${warehouseId}:${productId}:${lotId ?? ''}`;
const bsKey = (
  warehouseId: number,
  binId: number,
  productId: number,
  lotId: number | null | undefined,
) => `${warehouseId}:${binId}:${productId}:${lotId ?? ''}`;
const legKey = (docLineId: number, movementType: MovementType, leg: number) =>
  `${docLineId}:${movementType}:${leg}`;
/** Bigint columns of raw queries arrive as strings. */
const toInt = (value: string | null) => (value === null ? null : Number.parseInt(value, 10));
const toId = (value: string) => Number.parseInt(value, 10);
const DOC_ORDER: Record<PostedDocType | ExternalDocType, number> = {
  ADJ: 0,
  BM: 1,
  GR: 2,
  ST: 3,
  TR: 4,
  PK: 5,
  SO: 6,
  CN: 7,
  POS: 8,
  GI: 9,
  CV: 10,
  PR: 11,
};
const MAX_DIFFS = 100;

/**
 * A ledger row `g` of count `s` (aliases of the count queries) that no refresh of the count took
 * (ADR-0372): taken rows are inside the expected quantity, never a «later change» again.
 */
const notTakenByRefresh = sql`NOT EXISTS (
  SELECT 1 FROM stock_count_refresh_docs rd
   WHERE rd.stocktake_id = s.id AND rd.doc_type = g.doc_type AND rd.doc_id = g.doc_id
     AND rd.refresh_id > coalesce(s.balance_refresh_id, 0)
     AND g.id <= rd.through_ledger_id)`;

/**
 * A ledger row `g` that came after what line `l` of count `s` is compared with: after its first
 * count, or after the closing balance of the count's day (ADR-0405). The day alone tells there: a
 * count posted later than other documents may be dated before them (ADR-0407).
 */
const afterExpected = sql`CASE WHEN s.balance_date IS NULL THEN g.id > l.ledger_mark
  ELSE g.effective_date > s.balance_date END`;

/** The day line `l` of count `s` is compared with: the count's day, else its first count's. */
const comparedDay = sql`coalesce(s.balance_date,
  (l.first_counted_at AT TIME ZONE 'Asia/Ulaanbaatar')::date)`;

/**
 * The transfer `t` stands for (ADR-0426): one made to correct another («Хөдөлгөөний засвар»,
 * ADR-0314) or to take back a cancelled move's push (ADR-0425) belongs to that one's day.
 */
const correctedTransfer = sql`coalesce(
  (SELECT c.transfer_id FROM sales_transfer_corrections c
    WHERE t.id IN (c.return_transfer_id, c.extra_transfer_id) LIMIT 1),
  (SELECT o.id FROM location_moves mv
     JOIN location_move_lines ml ON ml.move_id = mv.id
     JOIN transfers o ON o.id = ml.transfer_id
    WHERE mv.status = 'CANCELLED' AND mv.number = split_part(t.note, ' · ', 1)
      AND o.source_warehouse_id = t.dest_warehouse_id
      AND o.dest_warehouse_id = t.source_warehouse_id
    ORDER BY o.id LIMIT 1),
  t.id)`;

/** The first day a document of the row's kind moved warehouse `m.warehouse_id`. */
const firstDayOf = (docId: SQL) => sql`(SELECT min(x.effective_date) FROM stock_ledger x
 WHERE x.doc_type = m.doc_type AND x.doc_id = ${docId} AND x.warehouse_id = m.warehouse_id)`;

/**
 * The own day of the document of a moved row `m` (ADR-0426): when what it says happened, not when
 * it was entered or corrected. The ledger dates every row by its posting (ADR-0372).
 */
const documentDay = sql`coalesce(CASE m.doc_type
    WHEN 'GR' THEN (SELECT least(d.supplier_doc_date, d.effective_date)
                      FROM goods_receipts d WHERE d.id = m.doc_id)
    WHEN 'GI' THEN (SELECT least(p.issued_on, p.effective_date) FROM goods_issues d
                      JOIN goods_issues p ON p.id = coalesce(d.corrects_issue_id, d.id)
                     WHERE d.id = m.doc_id)
    WHEN 'POS' THEN (SELECT d.sold_day::date FROM pos_sales d WHERE d.id = m.doc_id)
    WHEN 'TR' THEN (SELECT ${firstDayOf(correctedTransfer)} FROM transfers t
                     WHERE t.id = m.doc_id)
    WHEN 'ADJ' THEN (SELECT CASE WHEN d.reason IN ('OPENING', 'OPENING_REVERSAL')
        -- Opening stock put right later is what the warehouse held from its first day on.
        THEN (SELECT x.effective_date FROM stock_ledger x WHERE x.warehouse_id = m.warehouse_id
               ORDER BY x.id LIMIT 1)
        ELSE d.effective_date END
      FROM adjustments d WHERE d.id = m.doc_id)
    ELSE ${firstDayOf(sql`m.doc_id`)}
  END, m.effective_date)`;

/** The number of the document of a ledger row `g`, as `number`. */
const docNumberSql = sql`CASE g.doc_type
    WHEN 'GR' THEN (SELECT d.number FROM goods_receipts d WHERE d.id = g.doc_id)
    WHEN 'BM' THEN (SELECT d.number FROM bin_moves d WHERE d.id = g.doc_id)
    WHEN 'ADJ' THEN (SELECT d.number FROM adjustments d WHERE d.id = g.doc_id)
    WHEN 'ST' THEN (SELECT d.number FROM stocktakes d WHERE d.id = g.doc_id)
    WHEN 'TR' THEN (SELECT d.number FROM transfers d WHERE d.id = g.doc_id)
    WHEN 'SO' THEN (SELECT d.number FROM sales_orders d WHERE d.id = g.doc_id)
    WHEN 'CN' THEN (SELECT d.number FROM credit_notes d WHERE d.id = g.doc_id)
    WHEN 'POS' THEN (SELECT d.number FROM pos_sales d WHERE d.id = g.doc_id)
    WHEN 'GI' THEN (SELECT d.number FROM goods_issues d WHERE d.id = g.doc_id)
    WHEN 'CV' THEN (SELECT d.number FROM pos_conversions d WHERE d.id = g.doc_id)
    WHEN 'PR' THEN (SELECT d.number FROM pos_office_returns d WHERE d.id = g.doc_id)
  END AS number`;
/**
 * A ledger row `l` of a transfer that counts in what left its source: the shipment and an edit's
 * goods, those an edit brought back taken off (ADR-0432).
 */
const leftForStore = sql`(l.movement_type = 'TRANSFER_OUT'
  OR (l.movement_type = 'TRANSFER_IN' AND l.leg > ${sql.raw(String(TRANSFER_EDIT_LEGS.first))}))`;
/** Rows per multi-row statement: far below the 65,535 bind parameters of one statement. */
const CHUNK = 1_000;

/**
 * The only writer of the stock ledger, the balance caches and the costing history (ADR-0007,
 * ADR-0033, ADR-0034). Every document service builds its movements and calls `post` inside its own
 * transaction, after locking its header. Lock order: document headers → bins FOR SHARE → missing
 * cache rows (sorted inserts) → warehouse_stock → bin_stock → inserts → document numbers last.
 * Multi-row statements run in chunks of 1,000 rows taken in key order, so the lock order holds
 * across chunks. Ledger reads (reconciliation, rebuild) live here too: ESLint G2 keeps the ledger
 * in this file.
 */
@Injectable()
export class StockPostingService implements OnModuleInit {
  private books: StockBooks | null = null;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly numbering: NumberingService,
    // Absent in the CLI tools, which build the service by hand and post nothing.
    @Optional() private readonly moduleRef?: ModuleRef,
  ) {}

  onModuleInit(): void {
    try {
      this.books = this.moduleRef?.get<StockBooks>(STOCK_BOOKS, { strict: false }) ?? null;
    } catch {
      this.books = null;
    }
  }

  async post(
    tx: Tx,
    actor: Actor,
    input: {
      docs: readonly AnyPostingDoc[];
      movements: readonly Movement[];
      reservationConsume?: ReservationConsume;
      /**
       * The business day the movements, the document and the books carry when it is not today: a
       * count's day (ADR-0407). Quantities, cost layers and averages move as of now all the same.
       */
      effectiveDate?: string;
    },
  ): Promise<PostingResult> {
    const docs = [...input.docs].sort(
      (a, b) => DOC_ORDER[a.docType] - DOC_ORDER[b.docType] || a.docId - b.docId,
    );
    validateMovements(docs, input.movements);
    if (input.movements.length > MAX_MOVEMENTS_PER_POST) {
      throw invalid(
        'lines',
        'max',
        `at most ${MAX_MOVEMENTS_PER_POST} stock movements in one posting`,
      );
    }

    // 1. Document headers, re-checked under their row lock (callers already hold it). External
    //    documents are their owner's business (ADR-0056 #6).
    const internal = docs.filter(isInternal);
    for (const doc of internal) await this.lockDoc(tx, doc);

    const postedAt = await transactionTime(tx);
    const today = businessDate(postedAt);
    const effectiveDate = input.effectiveDate ?? today;
    if (effectiveDate > today) throw new Error(`a posting cannot be dated ahead: ${effectiveDate}`);
    const unitCosts = new Map<string, Decimal>();
    const movements = [...input.movements];
    // The ledger rows written, with their ids: the books value each document from them (F4).
    const written: { row: typeof stockLedger.$inferInsert; id: number }[] = [];
    // ADR-0341: per booked document, what filling negative balances moved the cost of sales by.
    const costChanges = new Map<string, Decimal>();
    // 1b. The reservations to consume, read without a lock: only the document's own writers touch
    //     them, and every one of them holds the document's header row (ADR-0056 #6).
    const consume = input.reservationConsume;
    const consumeKeys = consume ? await this.reservationKeys(tx, consume) : [];

    if (movements.length > 0 || consumeKeys.length > 0) {
      // 2. Bins: shared locks in id order; refuse counted and archived bins.
      const binStates = await this.lockBins(tx, movements);
      for (const movement of movements) {
        const bin = binStates.get(movement.binId);
        if (!bin || bin.warehouseId !== movement.warehouseId) {
          throw new Error(`bin ${movement.binId} is not in warehouse ${movement.warehouseId}`);
        }
        if (bin.status === 'COUNTING') {
          throw new AppError('BIN_LOCKED_FOR_COUNT', `bin ${bin.code} is being counted`, {
            code: bin.code,
          });
        }
        if (bin.archived) {
          throw new AppError('BIN_ARCHIVED', `bin ${bin.code} is archived`, { code: bin.code });
        }
      }

      // 3. Missing cache rows, in key order.
      await this.ensureCacheRows(tx, movements);

      // 4. Lock balances: warehouse rows, then bin rows, each in key order.
      const warehouseRows = await this.lockWarehouseKeys(tx, [
        ...movements.map((m) => ({
          warehouseId: m.warehouseId,
          productId: m.productId,
          lotId: m.lotId ?? null,
        })),
        ...consumeKeys,
      ]);
      const binRows = await this.lockBinRows(tx, movements);
      // 4b. The reservations consumed, summed per warehouse row (ADR-0056 #6).
      const consumed = consume
        ? await this.consumeReservations(tx, consume, movements, warehouseRows)
        : new Map<string, Decimal>();

      // 5. New quantities. A balance may go below zero (owner 2026-12-11, ADR-0341): a sale, a pick or
      //    a transfer of what the books do not hold posts in full and leaves the shelf negative;
      //    nothing is adjusted in to cover it. The stock that arrives later fills the hole first.
      const binDelta = new Map<string, Decimal>();
      for (const movement of movements) {
        const key = bsKey(movement.warehouseId, movement.binId, movement.productId, movement.lotId);
        binDelta.set(key, (binDelta.get(key) ?? ZERO).plus(movement.qtyBase));
      }

      // 6. Costs, movement by movement (outbound legs first within a line), first in first out
      //    (ADR-0268): an outbound movement takes the oldest cost layers of its warehouse and is
      //    costed at what it took; an inbound one lays down a layer — at the pieces its paired
      //    outbound leg took (a transfer keeps each piece's cost and age), else at its own cost.
      //    Bin moves inside a warehouse touch no layer and move at the warehouse's average, which
      //    is the open layers' value over the quantity on hand.
      const state = new Map<string, { onHand: Decimal; sellable: Decimal; avg: Decimal }>();
      for (const [key, row] of warehouseRows) {
        state.set(key, { onHand: row.onHand, sellable: row.sellableOnHand, avg: row.avgCost });
      }
      const ordered = movements
        .map((movement, index) => ({ movement, index }))
        .sort(
          (a, b) =>
            a.movement.docType.localeCompare(b.movement.docType) ||
            a.movement.docLineId - b.movement.docLineId ||
            a.movement.leg - b.movement.leg ||
            a.index - b.index,
        )
        .map(({ movement }) => movement);
      const outboundCost = new Map<string, Decimal>();
      const outboundPieces = new Map<string, Piece[]>();
      const transitCosts = await this.transitCosts(tx, movements);
      const layers = await this.openLayers(
        tx,
        movements.filter((movement) => !isBinMove(movement)),
      );
      const ledgerRows: (typeof stockLedger.$inferInsert)[] = [];
      let newSeq = NEW_LAYER_SEQ;
      for (const movement of ordered) {
        const key = wsKey(movement.warehouseId, movement.productId, movement.lotId);
        const balance = state.get(key);
        if (!balance) throw new Error(`no warehouse balance locked for ${key}`);
        const sellable = binStates.get(movement.binId)?.sellable ?? false;
        const lineKey = `${movement.docType}:${movement.docLineId}`;
        let unitCost: Decimal;
        if (isBinMove(movement)) {
          unitCost = movement.qtyBase.isNegative()
            ? balance.avg
            : (movement.unitCost ?? outboundCost.get(lineKey) ?? balance.avg);
          if (movement.qtyBase.isNegative()) outboundCost.set(lineKey, unitCost);
        } else {
          const own = layers.get(key) ?? [];
          layers.set(key, own);
          if (movement.qtyBase.isNegative()) {
            const qty = movement.qtyBase.negated();
            const out = takeFifo(
              own,
              qty,
              // A transfer's leg out of TRANSIT takes its own line's layers first (ADR-0035 #4), a
              // receipt line replaced by an edit its own (ADR-0336), awaited goods that arrive
              // theirs (ADR-0421).
              movement.docType === 'TR' ||
                movement.movementType === 'RECEIPT_REVERSAL' ||
                (movement.docType === 'GR' && movement.movementType === 'TRANSFER_OUT')
                ? { docType: movement.docType, docLineId: movement.docLineId }
                : undefined,
            );
            const pieces: Piece[] = [];
            for (const take of out.takes) {
              const layer = own[take.index];
              if (!layer) continue;
              layer.qtyLeft = layer.qtyLeft.minus(take.qty);
              layer.dirty = true;
              pieces.push({
                receivedAt: layer.receivedAt,
                seq: layer.seq,
                unitCost: layer.unitCost,
                qty: take.qty,
              });
            }
            // Stock no layer covers (only after a drift): at the average, as before ADR-0268.
            if (out.uncovered.gt(0)) {
              pieces.push({
                receivedAt: postedAt,
                seq: newSeq++,
                unitCost: balance.avg,
                qty: out.uncovered,
              });
            }
            const value = out.value.plus(out.uncovered.times(balance.avg));
            // ADR-0035 #4: a line leaves TRANSIT at the cost it entered at.
            const entered = isTransitExit(movement)
              ? transitCosts.get(movement.docLineId)
              : undefined;
            if (isTransitExit(movement) && !entered) {
              throw new Error(`transfer line ${movement.docLineId} never entered TRANSIT`);
            }
            unitCost = entered ?? unitCostOfValue(value, qty);
            outboundCost.set(lineKey, unitCost);
            outboundPieces.set(lineKey, [...(outboundPieces.get(lineKey) ?? []), ...pieces]);
          } else {
            unitCost = movement.unitCost ?? outboundCost.get(lineKey) ?? balance.avg;
            // The pieces the paired outbound leg took come in as they were; the rest at the cost.
            let need = movement.qtyBase;
            const pieces =
              movement.unitCost === undefined ? (outboundPieces.get(lineKey) ?? []) : [];
            // ADR-0341: a negative balance is a hole of goods already gone at the average; what
            // arrives fills it first and lays no layer for that part. The cost the hole left at and
            // the cost it is filled at differ: the difference goes against the cost of sales.
            if (balance.onHand.isNegative()) {
              const hole = Decimal.min(need, balance.onHand.negated());
              let left = hole;
              let filled = ZERO;
              while (left.gt(0) && pieces.length > 0) {
                const piece = pieces[0];
                if (!piece) break;
                const taken = Decimal.min(left, piece.qty);
                filled = filled.plus(taken.times(piece.unitCost));
                left = left.minus(taken);
                if (taken.equals(piece.qty)) pieces.shift();
                else piece.qty = piece.qty.minus(taken);
              }
              filled = filled.plus(left.times(unitCost));
              need = need.minus(hole);
              const docKey = bookDocKey(movement.docType, movement.docId, movement.movementType);
              const change = valueOf(hole, balance.avg).minus(filled.toDecimalPlaces(2));
              costChanges.set(docKey, (costChanges.get(docKey) ?? ZERO).plus(change));
            }
            while (need.gt(0) && pieces.length > 0) {
              const piece = pieces[0];
              if (!piece) break;
              const taken = Decimal.min(need, piece.qty);
              own.push(newLayer(movement, piece.receivedAt, piece.seq, piece.unitCost, taken));
              need = need.minus(taken);
              if (taken.equals(piece.qty)) pieces.shift();
              else piece.qty = piece.qty.minus(taken);
            }
            if (need.gt(0)) own.push(newLayer(movement, postedAt, newSeq++, unitCost, need));
          }
        }
        balance.onHand = balance.onHand.plus(movement.qtyBase);
        if (sellable) balance.sellable = balance.sellable.plus(movement.qtyBase);
        if (!isBinMove(movement) && balance.onHand.gt(0)) {
          balance.avg = unitCostOfValue(layersValue(layers.get(key) ?? []), balance.onHand);
        }
        unitCosts.set(legKey(movement.docLineId, movement.movementType, movement.leg), unitCost);
        ledgerRows.push({
          postedAt,
          effectiveDate,
          warehouseId: movement.warehouseId,
          binId: movement.binId,
          productId: movement.productId,
          lotId: movement.lotId ?? null,
          qtyBase: movement.qtyBase,
          unitCost,
          movementType: movement.movementType,
          docType: movement.docType,
          docId: movement.docId,
          docLineId: movement.docLineId,
          leg: movement.leg,
          enteredQty: movement.enteredQty,
          productUnitId: movement.productUnitId,
          factorSnapshot: movement.factorSnapshot,
          createdBy: actorUserId(actor),
        });
      }

      // 7. The ledger; a repeated (document line, movement, leg) is ALREADY_POSTED.
      try {
        for (const rows of chunks(ledgerRows)) {
          const ids = await tx.insert(stockLedger).values(rows).returning({ id: stockLedger.id });
          rows.forEach((row, index) => {
            const id = ids[index]?.id;
            if (id !== undefined) written.push({ row, id });
          });
        }
      } catch (error) {
        const database = databaseErrorOf(error);
        if (database?.code === '23505' && database.constraint === 'stock_ledger_idem') {
          throw new AppError('ALREADY_POSTED', 'these movements are already in the ledger');
        }
        throw error;
      }

      // 7b. The cost layers (ADR-0268): what the outbound legs took, what the inbound ones laid.
      await this.writeLayers(tx, layers, postedAt);

      // 8. Balances: the locked rows, a chunk per UPDATE.
      const warehouseUpdates = [...warehouseRows].flatMap(([key, row]) => {
        const balance = state.get(key);
        return balance ? [{ id: row.id, ...balance, consumed: consumed.get(key) ?? ZERO }] : [];
      });
      // One statement moves the stock and frees the reservation (D2); `reserved` below zero is
      // drift, caught by the table's CHECK.
      for (const rows of chunks(warehouseUpdates)) {
        await tx.execute(sql`
          UPDATE warehouse_stock ws
             SET on_hand = v.on_hand, sellable_on_hand = v.sellable, avg_cost = v.avg_cost,
                 reserved = ws.reserved - v.consumed, updated_at = ${postedAt}
            FROM (VALUES ${sql.join(
              rows.map(
                (row) =>
                  sql`(${row.id}::bigint, ${row.onHand.toFixed()}::numeric, ${row.sellable.toFixed()}::numeric, ${row.avg.toFixed()}::numeric, ${row.consumed.toFixed()}::numeric)`,
              ),
              sql`, `,
            )}) AS v (id, on_hand, sellable, avg_cost, consumed)
           WHERE ws.id = v.id`);
      }
      // The apps' live stock (ADR-0173 #4): every product whose balance or reservation moved,
      // announced at commit.
      await notifyStockChanged(
        tx,
        [...warehouseRows.values()].map((row) => row.productId),
      );
      const binUpdates = [...binDelta].flatMap(([key, delta]) => {
        const row = binRows.get(key);
        return row && !delta.isZero() ? [{ id: row.id, onHand: row.onHand.plus(delta) }] : [];
      });
      for (const rows of chunks(binUpdates)) {
        await tx.execute(sql`
          UPDATE bin_stock bs SET on_hand = v.on_hand, updated_at = ${postedAt}
            FROM (VALUES ${sql.join(
              rows.map((row) => sql`(${row.id}::bigint, ${row.onHand.toFixed()}::numeric)`),
              sql`, `,
            )}) AS v (id, on_hand)
           WHERE bs.id = v.id`);
      }
    }

    // 9. Documents: status, dates and their number, allocated last (inventory's own only). A
    //    partial posting keeps the number its first part took (ADR-0117 #2), a receipt the number
    //    its first save took (ADR-0153).
    const numbers = new Map<number, string>();
    for (const doc of internal) {
      let number: string | null = null;
      const existing =
        doc.partial || doc.docType === 'GR' ? await this.existingNumber(tx, doc) : null;
      if (existing !== null) {
        numbers.set(doc.docId, existing);
        if (!doc.partial) number = existing;
      } else if (doc.allocateNumber !== false) {
        const value = await this.numbering.next(tx, doc.docType, businessYear(postedAt));
        number = formatDocNumber(doc.docType, businessYear(postedAt), value);
        numbers.set(doc.docId, number);
      }
      await this.finishDoc(tx, doc, {
        number,
        postedAt,
        effectiveDate,
        postedBy: actorUserId(actor),
      });
    }
    // 10. The books (F4, ADR-0097): each document's stock value, in this transaction.
    if (this.books && written.length > 0) {
      for (const facts of await this.bookFacts(tx, written, numbers, effectiveDate, costChanges)) {
        await this.books.stockPostedInTx(tx, actor, facts);
      }
    }
    return { postedAt, effectiveDate, numbers, unitCosts };
  }

  /**
   * Books the FIFO changeover once (ADR-0268): the stock's value moved when migration 0138 laid
   * each balance's layers at its receipts' costs; the difference goes against the cost of sales.
   * Called at the api's start; one replica at a time (an advisory lock), the books' source key
   * (`FIFO:1:0`) is durable. False when nothing was waiting or nothing is bound to the books.
   */
  async bookFifoChangeover(actor: Actor): Promise<boolean> {
    const books = this.books;
    if (!books) return false;
    return inTransaction(this.db, async (tx) => {
      // One starting replica books every row in one entry; the others go on at once.
      const { rows: lock } = await tx.execute<{ held: boolean }>(
        sql`SELECT pg_try_advisory_xact_lock(hashtext('inventory.fifo_changeover')) AS held`,
      );
      if (!lock[0]?.held) return false;
      const rows = await tx
        .select()
        .from(stockFifoChangeover)
        .where(sql`${stockFifoChangeover.bookedAt} IS NULL`)
        .orderBy(stockFifoChangeover.warehouseId)
        .for('update');
      if (rows.length === 0) return false;
      const value = rows.reduce(
        (sum, row) =>
          sum.plus(new Decimal(row.valueAfter.toString()).minus(row.valueBefore.toString())),
        ZERO,
      );
      if (!value.isZero()) {
        await books.stockPostedInTx(tx, actor, {
          docType: 'FIFO',
          docId: 1,
          number: null,
          date: businessDate(),
          firstLedgerId: 0,
          lines: [{ kind: 'COST_CHANGE', value }],
          warehouseIds: rows.map((row) => row.warehouseId),
        });
      }
      await tx
        .update(stockFifoChangeover)
        .set({ bookedAt: sql`now()` })
        .where(
          inArray(
            stockFifoChangeover.warehouseId,
            rows.map((row) => row.warehouseId),
          ),
        );
      return true;
    });
  }

  /**
   * The books' view of the rows one posting wrote (F4, ADR-0097; TODO-VERIFY D8): per document,
   * the value of its rows (`valueOf(qty, unit cost)`, signed) by what they did — received, sold or
   * returned from a sale, lost or found (an adjustment's reason, a count's sign), the opening stock,
   * issued for an expense type. A goods issue to a supplier is the supplier's credit (F3), never
   * here; neither is a receipt, whose value the books take with its prices in the supplier's bill
   * (ADR-0233); value-neutral moves book only a non-zero remainder.
   */
  private async bookFacts(
    tx: Db | Tx,
    written: readonly { row: typeof stockLedger.$inferInsert; id: number }[],
    numbers: ReadonlyMap<number, string>,
    effectiveDate: string,
    costChanges: ReadonlyMap<string, Decimal> = new Map(),
  ): Promise<StockPostedFacts[]> {
    // A correction's reversal rows (ADR-0117 #5) are the corrected issue's type and party, booked
    // as a document of their own beside the new content.
    const byDoc = new Map<string, { row: typeof stockLedger.$inferInsert; id: number }[]>();
    for (const entry of written) {
      const key = bookDocKey(entry.row.docType, entry.row.docId, entry.row.movementType);
      byDoc.set(key, [...(byDoc.get(key) ?? []), entry]);
    }
    const facts: StockPostedFacts[] = [];
    for (const [docKey, entries] of byDoc) {
      const first = entries[0];
      if (!first) continue;
      const docType = first.row.docType;
      const docId = first.row.docId;
      let reason: string | null = null;
      let issue: {
        code: string | null;
        typeId: number | null;
        accountCode: string | null;
        supplier: boolean;
        party: StockBookParty | undefined;
      } | null = null;
      if (docType === 'ADJ') {
        const [row] = await tx
          .select({ reason: adjustments.reason })
          .from(adjustments)
          .where(eq(adjustments.id, docId));
        reason = row?.reason ?? null;
      }
      if (docType === 'GI') {
        issue = await this.issueFacts(tx, docId, first.row.movementType === 'GOODS_ISSUE_REVERSAL');
        // The supplier's AP credit takes the stock out (F3, ADR-0091).
        if (issue.supplier) continue;
      }
      // A product count's difference carries its line's account and party (ADR-0176 #7).
      const settled = docType === 'ST' ? await this.countSettlements(tx, docId) : null;
      const sums = new Map<string, StockBookLine>();
      let neutral = ZERO;
      for (const { row } of entries) {
        const value = valueOf(
          new Decimal(row.qtyBase.toString()),
          new Decimal(row.unitCost.toString()),
        );
        const kind = bookKindOf(row.movementType, reason, value);
        // A receipt's value reaches the books with its prices, in the supplier's bill (ADR-0233).
        if (kind === 'RECEIPT') continue;
        if (kind === null) {
          neutral = neutral.plus(value);
          continue;
        }
        const code = kind === 'ISSUE' ? (issue?.code ?? null) : null;
        const own = settled?.get(row.docLineId);
        const key = own
          ? [
              kind,
              own.accountCode ?? '',
              own.party?.kind ?? '',
              own.party?.id ?? '',
              own.party?.name ?? '',
              own.charged ? 1 : 0,
            ].join('\u0000')
          : `${kind}:${code ?? ''}:${kind === 'ISSUE' ? (issue?.accountCode ?? '') : ''}`;
        const line = sums.get(key);
        sums.set(key, {
          kind,
          ...(kind === 'ISSUE' ? { issueType: code, issueTypeId: issue?.typeId ?? null } : {}),
          ...(own?.accountCode ? { accountCode: own.accountCode } : {}),
          // The account chosen on a goods issue (ADR-0327).
          ...(kind === 'ISSUE' && issue?.accountCode ? { accountCode: issue.accountCode } : {}),
          ...(own?.party ? { party: own.party } : {}),
          ...(own?.charged && kind === 'LOSS' ? { charged: true } : {}),
          value: (line?.value ?? ZERO).plus(value),
        });
      }
      if (!neutral.isZero()) {
        const kind: StockBookKind = neutral.isNegative() ? 'LOSS' : 'GAIN';
        const line = sums.get(`${kind}:`);
        sums.set(`${kind}:`, { kind, value: (line?.value ?? ZERO).plus(neutral) });
      }
      const costChange = costChanges.get(docKey) ?? ZERO;
      if (!costChange.isZero())
        sums.set('COST_CHANGE:', { kind: 'COST_CHANGE', value: costChange });
      const lines = [...sums.values()].filter((line) => !line.value.isZero());
      if (lines.length === 0) continue;
      facts.push({
        docType,
        docId,
        number: numbers.get(docId) ?? null,
        date: effectiveDate,
        firstLedgerId: Math.min(...entries.map((entry) => entry.id)),
        lines,
        warehouseIds: [...new Set(entries.map((entry) => entry.row.warehouseId))],
        ...(issue?.party ? { party: issue.party } : {}),
      });
    }
    return facts;
  }

  /**
   * A product count's settlement by correction row (ADR-0176 #7): the account, the party and the
   * charge its count line was approved with; null for a shelf count (ADR-0038).
   */
  private async countSettlements(
    tx: Db | Tx,
    stocktakeId: number,
  ): Promise<Map<
    number,
    { accountCode: string | null; party: StockBookParty | undefined; charged: boolean }
  > | null> {
    const [header] = await tx
      .select({ kind: stocktakes.kind })
      .from(stocktakes)
      .where(eq(stocktakes.id, stocktakeId));
    if (header?.kind !== 'PRODUCT') return null;
    const rows = await tx
      .select({
        id: stocktakeLines.id,
        accountCode: stockCountLines.accountCode,
        partyKind: stockCountLines.partyKind,
        partyId: stockCountLines.partyId,
        partyName: stockCountLines.partyName,
        charged: stockCountLines.charged,
      })
      .from(stocktakeLines)
      .innerJoin(
        stockCountLines,
        and(
          eq(stockCountLines.stocktakeId, stocktakeLines.stocktakeId),
          eq(stockCountLines.productId, stocktakeLines.productId),
        ),
      )
      .where(eq(stocktakeLines.stocktakeId, stocktakeId));
    return new Map(
      rows.map((row) => [
        row.id,
        {
          accountCode: row.accountCode,
          party: row.partyKind
            ? { kind: row.partyKind, id: row.partyId, name: row.partyName ?? '' }
            : undefined,
          charged: row.charged,
        },
      ]),
    );
  }

  /**
   * The lines of a document that already have a movement of this type in the ledger: a line whose
   * pick was posted and then put back cannot be picked again under the same id (stock_ledger_idem).
   */
  async linesWithMovementInTx(
    tx: Tx,
    doc: { docType: StockDocType; docId: number },
    docLineIds: readonly number[],
    movementType: MovementType,
  ): Promise<Set<number>> {
    if (docLineIds.length === 0) return new Set();
    const rows = await tx
      .selectDistinct({ docLineId: stockLedger.docLineId })
      .from(stockLedger)
      .where(
        and(
          eq(stockLedger.docType, doc.docType),
          eq(stockLedger.docId, doc.docId),
          inArray(stockLedger.docLineId, [...docLineIds]),
          eq(stockLedger.movementType, movementType),
        ),
      );
    return new Set(rows.flatMap((row) => (row.docLineId === null ? [] : [row.docLineId])));
  }

  /** The newest ledger row: what a count line marks when its product is first counted. */
  async ledgerMark(tx: Tx): Promise<number> {
    const [row] = await tx
      .select({ id: sql<string>`coalesce(max(${stockLedger.id}), 0)::text` })
      .from(stockLedger);
    return Number.parseInt(row?.id ?? '0', 10);
  }

  /**
   * What a warehouse held of each product when a business day closed, by the ledger, and the newest
   * row inside it (ADR-0405). A row's day is the day it was posted, so a past day's balance changes
   * only when a count of that day or an earlier one is posted (ADR-0407, `carryIntoLaterCounts`).
   */
  async closingBalances(
    executor: Db | Tx,
    warehouseId: number,
    productIds: readonly number[],
    date: string,
  ): Promise<Map<number, { qty: Decimal; mark: number }>> {
    const result = new Map<number, { qty: Decimal; mark: number }>();
    for (const productId of productIds) result.set(productId, { qty: new Decimal(0), mark: 0 });
    for (let at = 0; at < productIds.length; at += CHUNK) {
      const rows = await executor
        .select({
          productId: stockLedger.productId,
          qty: sql<string>`sum(${stockLedger.qtyBase})::text`,
          mark: sql<string>`max(${stockLedger.id})::text`,
        })
        .from(stockLedger)
        .where(
          and(
            eq(stockLedger.warehouseId, warehouseId),
            inArray(stockLedger.productId, productIds.slice(at, at + CHUNK)),
            lte(stockLedger.effectiveDate, date),
          ),
        )
        .groupBy(stockLedger.productId);
      for (const row of rows) {
        result.set(row.productId, {
          qty: new Decimal(row.qty),
          mark: Number.parseInt(row.mark, 10),
        });
      }
    }
    return result;
  }

  /**
   * What moved a product count's products after each was first counted (ADR-0176 #9), other than
   * the count's own correction: the net quantity until the approval and after it, by product.
   */
  async countMovedSince(
    stocktakeId: number,
    executor: Db | Tx = this.db,
  ): Promise<Map<number, { during: Decimal; after: Decimal }>> {
    const result = await executor.execute<{
      product_id: string;
      during: string;
      after: string;
    }>(sql`
      SELECT l.product_id::text AS product_id,
        coalesce(sum(g.qty_base) FILTER (
          WHERE s.posted_at IS NULL OR g.posted_at < s.posted_at), 0)::text AS during,
        coalesce(sum(g.qty_base) FILTER (
          WHERE s.posted_at IS NOT NULL AND g.posted_at >= s.posted_at), 0)::text AS after
      FROM stock_count_lines l
      JOIN stocktakes s ON s.id = l.stocktake_id
      JOIN stock_ledger g ON g.product_id = l.product_id
        AND g.warehouse_id = s.warehouse_id AND ${afterExpected}
      WHERE l.stocktake_id = ${stocktakeId} AND l.ledger_mark IS NOT NULL
        AND NOT (g.doc_type = 'ST' AND g.doc_id = s.id)
        AND ${notTakenByRefresh}
      GROUP BY l.product_id`);
    const moved = new Map<number, { during: Decimal; after: Decimal }>();
    for (const row of result.rows) {
      const during = new Decimal(row.during);
      const after = new Decimal(row.after);
      if (during.isZero() && after.isZero()) continue;
      moved.set(Number.parseInt(row.product_id, 10), { during, after });
    }
    return moved;
  }

  /** The documents behind `countMovedSince` for one product, newest first (ADR-0176 #9). */
  async countMovedDocuments(
    stocktakeId: number,
    productId: number,
    executor: Db | Tx = this.db,
  ): Promise<CountMovedDocument[]> {
    const result = await executor.execute<{
      doc_type: string;
      doc_id: string;
      number: string | null;
      qty: string;
      posted_at: Date | string;
      effective_date: string;
      after_approval: boolean;
    }>(sql`
      SELECT g.doc_type, g.doc_id::text AS doc_id, sum(g.qty_base)::text AS qty,
        max(g.posted_at) AS posted_at, max(g.effective_date)::text AS effective_date,
        bool_or(s.posted_at IS NOT NULL AND g.posted_at >= s.posted_at) AS after_approval,
        CASE g.doc_type
          WHEN 'GR' THEN (SELECT d.number FROM goods_receipts d WHERE d.id = g.doc_id)
          WHEN 'BM' THEN (SELECT d.number FROM bin_moves d WHERE d.id = g.doc_id)
          WHEN 'ADJ' THEN (SELECT d.number FROM adjustments d WHERE d.id = g.doc_id)
          WHEN 'ST' THEN (SELECT d.number FROM stocktakes d WHERE d.id = g.doc_id)
          WHEN 'TR' THEN (SELECT d.number FROM transfers d WHERE d.id = g.doc_id)
          WHEN 'SO' THEN (SELECT d.number FROM sales_orders d WHERE d.id = g.doc_id)
          WHEN 'CN' THEN (SELECT d.number FROM credit_notes d WHERE d.id = g.doc_id)
          WHEN 'POS' THEN (SELECT d.number FROM pos_sales d WHERE d.id = g.doc_id)
          WHEN 'GI' THEN (SELECT d.number FROM goods_issues d WHERE d.id = g.doc_id)
          WHEN 'CV' THEN (SELECT d.number FROM pos_conversions d WHERE d.id = g.doc_id)
          WHEN 'PR' THEN (SELECT d.number FROM pos_office_returns d WHERE d.id = g.doc_id)
        END AS number
      FROM stock_count_lines l
      JOIN stocktakes s ON s.id = l.stocktake_id
      JOIN stock_ledger g ON g.product_id = l.product_id
        AND g.warehouse_id = s.warehouse_id AND ${afterExpected}
      WHERE l.stocktake_id = ${stocktakeId} AND l.product_id = ${productId}
        AND l.ledger_mark IS NOT NULL
        AND NOT (g.doc_type = 'ST' AND g.doc_id = s.id)
        AND ${notTakenByRefresh}
      GROUP BY g.doc_type, g.doc_id
      HAVING sum(g.qty_base) <> 0
      ORDER BY max(g.id) DESC
      LIMIT 200`);
    return result.rows.map((row) => ({
      docType: row.doc_type,
      docId: Number.parseInt(row.doc_id, 10),
      number: row.number,
      qty: new Decimal(row.qty),
      postedAt: new Date(row.posted_at),
      effectiveDate: row.effective_date,
      afterApproval: row.after_approval,
    }));
  }

  /**
   * «Үлдэгдэл шинэчлэх» (ADR-0372): the ledger rows that moved a product count's counted products
   * after each was first counted and that no refresh took yet, other than the count's own
   * corrections, by document and product. `throughId` is the newest of them: a refresh takes a
   * document up to it. Only documents whose own day is not after the compared one (ADR-0426): a
   * sale or a receipt of a later day is no part of that balance, a receipt of the day entered or
   * corrected later is.
   */
  async countRefreshCandidates(
    stocktakeId: number,
    executor: Db | Tx = this.db,
    upTo?: ReadonlyMap<string, number>,
  ): Promise<CountRefreshCandidate[]> {
    // Only these documents, each up to the row the window showed: what came later is not taken.
    const chosen =
      upTo === undefined
        ? sql`TRUE`
        : upTo.size === 0
          ? sql`FALSE`
          : sql`EXISTS (SELECT 1 FROM (VALUES ${sql.join(
              [...upTo].map(([key, through]) => {
                const [docType = '', docId = '0'] = key.split(':');
                return sql`(${docType}::text, ${docId}::bigint, ${through}::bigint)`;
              }),
              sql`, `,
            )}) AS w (doc_type, doc_id, through)
            WHERE w.doc_type = g.doc_type AND w.doc_id = g.doc_id AND g.id <= w.through)`;
    const result = await executor.execute<{
      doc_type: string;
      doc_id: string;
      product_id: string;
      qty: string;
      through_id: string;
      posted_at: Date | string;
      effective_date: string;
      doc_date: string | null;
      day: string;
      number: string | null;
    }>(sql`
      WITH moved AS (
        SELECT g.doc_type, g.doc_id, g.warehouse_id, g.product_id, sum(g.qty_base) AS qty,
          max(g.id) AS through_id, max(g.posted_at) AS posted_at,
          max(g.effective_date) AS effective_date, ${comparedDay} AS compared_day,
          ${docNumberSql}
        FROM stock_count_lines l
        JOIN stocktakes s ON s.id = l.stocktake_id
        JOIN stock_ledger g ON g.product_id = l.product_id
          AND g.warehouse_id = s.warehouse_id AND ${afterExpected}
        WHERE l.stocktake_id = ${stocktakeId} AND l.ledger_mark IS NOT NULL
          AND NOT (g.doc_type = 'ST' AND g.doc_id = s.id)
          -- Goods a receipt awaited came on the day they arrived, not on its note's (ADR-0421).
          AND (g.doc_type <> 'GR' OR g.movement_type <> 'TRANSFER_IN'
            OR g.effective_date <= ${comparedDay})
          AND ${notTakenByRefresh}
          AND ${chosen}
        GROUP BY g.doc_type, g.doc_id, g.warehouse_id, g.product_id, s.balance_date,
          l.first_counted_at
      ), days AS (
        SELECT m.doc_type, m.doc_id, ${documentDay} AS day
        FROM (SELECT doc_type, doc_id, warehouse_id, min(effective_date) AS effective_date
                FROM moved GROUP BY doc_type, doc_id, warehouse_id) m
      )
      SELECT v.doc_type, v.doc_id::text AS doc_id, v.product_id::text AS product_id,
        v.qty::text AS qty, v.through_id::text AS through_id, v.posted_at,
        v.effective_date::text AS effective_date, d.day::text AS day, v.number,
        CASE v.doc_type
          WHEN 'GR' THEN (SELECT r.supplier_doc_date::text FROM goods_receipts r WHERE r.id = v.doc_id)
        END AS doc_date
      FROM moved v
      JOIN days d ON d.doc_type = v.doc_type AND d.doc_id = v.doc_id
      WHERE d.day <= v.compared_day
      ORDER BY v.through_id, v.product_id`);
    return result.rows.map((row) => ({
      docType: row.doc_type,
      docId: Number.parseInt(row.doc_id, 10),
      productId: Number.parseInt(row.product_id, 10),
      qty: new Decimal(row.qty),
      throughId: Number.parseInt(row.through_id, 10),
      postedAt: new Date(row.posted_at),
      effectiveDate: row.effective_date,
      docDate: row.doc_date,
      day: row.day,
      number: row.number,
    }));
  }

  /**
   * A goods issue as the books see it: its expense type and its party (ADR-0117 #2). For a
   * correction's reversal rows, the corrected issue's (`corrects_issue_id`).
   */
  private async issueFacts(
    tx: Db | Tx,
    issueId: number,
    ofParent: boolean,
  ): Promise<{
    code: string | null;
    typeId: number | null;
    accountCode: string | null;
    supplier: boolean;
    party: StockBookParty | undefined;
  }> {
    const [own] = await tx
      .select({ parentId: goodsIssues.correctsIssueId })
      .from(goodsIssues)
      .where(eq(goodsIssues.id, issueId));
    const id = ofParent ? (own?.parentId ?? issueId) : issueId;
    const [row] = await tx
      .select({
        code: issueExpenseTypes.code,
        typeId: goodsIssues.expenseTypeId,
        accountCode: goodsIssues.accountCode,
        recipientKind: goodsIssues.recipientKind,
        recipientUserId: goodsIssues.recipientUserId,
        recipientCustomerId: goodsIssues.recipientCustomerId,
        recipientSupplierId: goodsIssues.recipientSupplierId,
        recipientName: goodsIssues.recipientName,
      })
      .from(goodsIssues)
      .innerJoin(issueExpenseTypes, eq(issueExpenseTypes.id, goodsIssues.expenseTypeId))
      .where(eq(goodsIssues.id, id));
    if (!row) {
      return { code: null, typeId: null, accountCode: null, supplier: false, party: undefined };
    }
    const partyId =
      row.recipientKind === 'USER'
        ? row.recipientUserId
        : row.recipientKind === 'CUSTOMER'
          ? row.recipientCustomerId
          : row.recipientKind === 'SUPPLIER'
            ? row.recipientSupplierId
            : null;
    return {
      code: row.code,
      typeId: row.typeId,
      accountCode: row.accountCode,
      supplier: row.recipientKind === 'SUPPLIER',
      party: { kind: row.recipientKind, id: partyId, name: row.recipientName ?? '' },
    };
  }

  /**
   * ADR-0033: costs the lines of a posted receipt (version = the receipt's new costing version).
   * The caller holds the receipt header lock. Per product, the coverage rule moves the average by
   * the share of the price difference still on hand; one history row per line is always written.
   */
  async revalue(
    tx: Tx,
    actor: Actor,
    input: { docId: number; version: number; lines: readonly CostedLine[] },
  ): Promise<Valuation[]> {
    const postedAt = await transactionTime(tx);
    const effectiveDate = businessDate(postedAt);
    const lineIds = input.lines.map((line) => line.docLineId);
    const before = await this.valuesBefore(tx, input.docId, lineIds);

    const byKey = new Map<string, CostedLine[]>();
    for (const line of input.lines) {
      const key = wsKey(line.warehouseId, line.productId, line.lotId);
      byKey.set(key, [...(byKey.get(key) ?? []), line]);
    }
    const warehouseRows = await this.lockWarehouseKeys(
      tx,
      input.lines.map((line) => ({
        warehouseId: line.warehouseId,
        productId: line.productId,
        lotId: line.lotId ?? null,
      })),
    );

    // ADR-0268: a line's new cost goes onto what is left of its own layers in its warehouse; the
    // difference on what already left (sold, issued, moved on) is the variance, the cost of goods.
    const layers = await this.openLayers(
      tx,
      input.lines.map((line) => ({
        warehouseId: line.warehouseId,
        productId: line.productId,
        lotId: line.lotId ?? null,
      })),
    );
    const results: Valuation[] = [];
    for (const [key, lines] of byKey) {
      const row = warehouseRows.get(key);
      if (!row) throw new Error(`no warehouse balance for ${key}`);
      const own = layers.get(key) ?? [];
      const absorbedOf = new Map<number, Decimal>();
      for (const line of lines) {
        const cost = line.qtyBase.gt(0) ? unitCostOf(line.amount, line.qtyBase) : ZERO;
        let absorbed = ZERO;
        for (const layer of own) {
          if (layer.sourceDocType !== 'GR' || layer.sourceDocLineId !== line.docLineId) continue;
          absorbed = absorbed.plus(layer.qtyLeft.times(cost.minus(layer.unitCost)));
          if (!layer.unitCost.equals(cost)) {
            layer.unitCost = cost;
            layer.dirty = true;
          }
        }
        absorbedOf.set(line.docLineId, absorbed.toDecimalPlaces(2));
      }
      const avgAfter = row.onHand.gt(0)
        ? unitCostOfValue(layersValue(own), row.onHand)
        : row.avgCost;
      for (const line of lines) {
        const valueBefore = before.get(line.docLineId) ?? ZERO;
        const lineDelta = line.amount.minus(valueBefore);
        const absorbed = absorbedOf.get(line.docLineId) ?? ZERO;
        results.push({
          docLineId: line.docLineId,
          qtyBase: line.qtyBase,
          version: input.version,
          amount: line.amount,
          docAmount: line.docAmount ?? null,
          discountAmount: line.discountAmount ?? null,
          freeGoods: line.freeGoods,
          valueBefore,
          valueDelta: lineDelta,
          absorbed,
          variance: lineDelta.minus(absorbed),
          avgBefore: row.avgCost,
          avgAfter,
          postedAt,
        });
      }
      if (!avgAfter.equals(row.avgCost)) {
        await tx.execute(sql`
          UPDATE warehouse_stock SET avg_cost = ${avgAfter.toFixed()}, updated_at = ${postedAt}
           WHERE id = ${row.id}`);
      }
    }
    await this.writeCosts(tx, layers, postedAt);

    const lineById = new Map(input.lines.map((line) => [line.docLineId, line]));
    await tx.insert(stockValuationAdjustments).values(
      results.map((result) => {
        const line = lineById.get(result.docLineId);
        if (!line) throw new Error(`line ${result.docLineId} vanished`);
        const balance = warehouseRows.get(wsKey(line.warehouseId, line.productId, line.lotId));
        return {
          postedAt,
          effectiveDate,
          warehouseId: line.warehouseId,
          productId: line.productId,
          lotId: line.lotId ?? null,
          docType: 'GR' as const,
          docId: input.docId,
          docLineId: line.docLineId,
          version: input.version,
          qtyBase: line.qtyBase,
          freeGoods: line.freeGoods,
          amount: result.amount,
          docAmount: result.docAmount,
          discountAmount: result.discountAmount,
          valueBefore: result.valueBefore,
          valueDelta: result.valueDelta,
          // A negative balance (ADR-0341) holds none of the line.
          onHandAt: Decimal.max(balance?.onHand ?? ZERO, ZERO),
          absorbed: result.absorbed,
          variance: result.variance,
          avgBefore: result.avgBefore,
          avgAfter: result.avgAfter,
          createdBy: actorUserId(actor),
        };
      }),
    );
    // The books take this costing in the supplier's bill (ADR-0233), from `costingVariance`.
    return results;
  }

  /**
   * The books' view of the whole ledger, one posting at a time (the development re-post of F4,
   * ADR-0097): the rows of one document written in one transaction share their posting time.
   */
  async historyFacts(): Promise<StockPostedFacts[]> {
    const rows = await this.db.select().from(stockLedger).orderBy(stockLedger.id);
    const groups = new Map<string, { row: typeof stockLedger.$inferInsert; id: number }[]>();
    for (const row of rows) {
      const key = `${row.docType}:${row.docId}:${row.postedAt.toISOString()}`;
      groups.set(key, [...(groups.get(key) ?? []), { row, id: row.id }]);
    }
    const facts: StockPostedFacts[] = [];
    for (const entries of groups.values()) {
      const date = entries[0]?.row.effectiveDate;
      if (typeof date !== 'string') continue;
      facts.push(...(await this.bookFacts(this.db, entries, new Map(), date)));
    }
    return facts;
  }

  /**
   * What a receipt's costings charged to goods that had already left (ADR-0233): Σ variance of one
   * costing version, or of every version when none is named. The supplier's bill books it on COGS
   * and the rest of the costed value on INVENTORY.
   */
  async costingVariance(
    docId: number,
    executor: Db | Tx = this.db,
    version?: number,
  ): Promise<Decimal> {
    const [row] = await executor
      .select({
        variance: sql<string>`coalesce(sum(${stockValuationAdjustments.variance}), 0)::text`,
      })
      .from(stockValuationAdjustments)
      .where(
        and(
          eq(stockValuationAdjustments.docType, 'GR'),
          eq(stockValuationAdjustments.docId, docId),
          ...(version === undefined ? [] : [eq(stockValuationAdjustments.version, version)]),
        ),
      );
    return new Decimal(row?.variance ?? 0);
  }

  /**
   * The discounts a receipt's costing keeps out of its cost (ADR-0236) at `version` (the receipt's
   * latest when none is named): the supplier's bill books them as income against the payable. A
   * costing writes every line the receipt then has, so a line an edit replaced or took out
   * (ADR-0336) counts at the versions before the edit alone. Zero for a receipt costed with its
   * discounts inside the cost (before that decision), for free goods and for a receipt without
   * discounts.
   */
  async costingDiscount(
    docId: number,
    executor: Db | Tx = this.db,
    version?: number,
  ): Promise<Decimal> {
    const [receipt] = await executor
      .select({
        vatRatePct: goodsReceipts.vatRatePct,
        costingVersion: goodsReceipts.costingVersion,
      })
      .from(goodsReceipts)
      .where(eq(goodsReceipts.id, docId));
    if (!receipt) return ZERO;
    const rows = await executor
      .select({
        amount: stockValuationAdjustments.amount,
        docAmount: stockValuationAdjustments.docAmount,
        discountAmount: stockValuationAdjustments.discountAmount,
        freeGoods: stockValuationAdjustments.freeGoods,
      })
      .from(stockValuationAdjustments)
      .where(
        and(
          eq(stockValuationAdjustments.docType, 'GR'),
          eq(stockValuationAdjustments.docId, docId),
          eq(stockValuationAdjustments.version, version ?? receipt.costingVersion),
        ),
      );
    let discount = ZERO;
    for (const row of rows) {
      if (row.freeGoods || !receiptDiscountOutsideCost(row, receipt.vatRatePct)) continue;
      discount = discount.plus(row.discountAmount ?? ZERO);
    }
    return discount;
  }

  /**
   * The value a receipt's stock went in at when it was confirmed (quantity × the product's average
   * that day, ADR-0033) and the first ledger row of that posting; null when it has no stock rows.
   * The books take this value with the receipt's prices, never at the confirmation (ADR-0233).
   */
  async receiptEntry(
    docId: number,
    executor: Db | Tx = this.db,
  ): Promise<{ firstLedgerId: number; value: Decimal } | null> {
    const rows = await executor
      .select({ id: stockLedger.id, qtyBase: stockLedger.qtyBase, unitCost: stockLedger.unitCost })
      .from(stockLedger)
      .where(
        and(
          eq(stockLedger.docType, 'GR'),
          eq(stockLedger.docId, docId),
          eq(stockLedger.movementType, 'RECEIPT'),
        ),
      );
    if (rows.length === 0) return null;
    return {
      firstLedgerId: Math.min(...rows.map((row) => row.id)),
      value: rows.reduce((sum, row) => sum.plus(valueOf(row.qtyBase, row.unitCost)), ZERO),
    };
  }

  /**
   * The value of the receipts that are confirmed and not yet priced, as their stock went in
   * (ADR-0233): the stock's value holds it, the books' INVENTORY account not before the pricing.
   * A line an edit replaced is not waiting (ADR-0336): the edit booked what its goods were worth.
   */
  async unpricedReceiptValue(executor: Db | Tx = this.db): Promise<Decimal> {
    const rows = await executor
      .select({ qtyBase: stockLedger.qtyBase, unitCost: stockLedger.unitCost })
      .from(stockLedger)
      .innerJoin(goodsReceipts, eq(goodsReceipts.id, stockLedger.docId))
      .innerJoin(goodsReceiptLines, eq(goodsReceiptLines.id, stockLedger.docLineId))
      .where(
        and(
          eq(stockLedger.docType, 'GR'),
          eq(stockLedger.movementType, 'RECEIPT'),
          eq(goodsReceipts.status, 'POSTED'),
          eq(goodsReceipts.costingVersion, 0),
          isNull(goodsReceiptLines.supersededAt),
        ),
      );
    return rows.reduce((sum, row) => sum.plus(valueOf(row.qtyBase, row.unitCost)), ZERO);
  }

  /**
   * The stock's value: Σ on hand × average per warehouse balance, rounded to the tugrik's cents
   * (F4, ADR-0097: the books' INVENTORY account follows it).
   */
  async stockValue(executor: Db | Tx = this.db): Promise<Decimal> {
    const [row] = await executor
      .execute<{ value: string }>(
        sql`SELECT coalesce(sum(round(on_hand * avg_cost, 2)), 0)::text AS value FROM warehouse_stock`,
      )
      .then((result) => result.rows);
    return new Decimal(row?.value ?? 0);
  }

  /**
   * Each product's outflow per warehouse between two business dates, both included (ADR-0115, a
   * purchase order's «last month»): wholesale deliveries less credit-note returns, plus transfers
   * shipped to a supermarket (a STORE warehouse), and at a store its till sales less the till's
   * returns (ADR-0116, a transfer request's «last month»), in base units. Product → warehouse →
   * quantity.
   */
  async outflow(
    productIds: readonly number[],
    from: string,
    to: string,
    executor: Db | Tx = this.db,
  ): Promise<Map<number, Map<number, Decimal>>> {
    const result = new Map<number, Map<number, Decimal>>();
    const ids = [...new Set(productIds)];
    if (ids.length === 0) return result;
    const rows = await executor.execute<{ product_id: string; warehouse_id: string; qty: string }>(
      sql`
      SELECT l.product_id::text AS product_id, l.warehouse_id::text AS warehouse_id,
             sum(-l.qty_base)::text AS qty
        FROM stock_ledger l
        LEFT JOIN transfers t ON l.doc_type = 'TR' AND t.id = l.doc_id
        LEFT JOIN warehouses d ON d.id = t.dest_warehouse_id
       WHERE l.product_id IN (${sql.join(
         ids.map((id) => sql`${id}`),
         sql`, `,
       )})
         AND l.effective_date BETWEEN ${from}::date AND ${to}::date
         AND (l.movement_type = 'DELIVERY_ISSUE'
              OR (l.movement_type = 'RETURN_IN' AND l.doc_type IN ('CN', 'POS'))
              OR l.movement_type = 'POS_SALE'
              OR (${leftForStore} AND l.warehouse_id = t.source_warehouse_id
                  AND d.kind = 'STORE'))
       GROUP BY l.product_id, l.warehouse_id`,
    );
    for (const row of rows.rows) {
      const productId = Number.parseInt(row.product_id, 10);
      const byWarehouse = result.get(productId) ?? new Map<number, Decimal>();
      byWarehouse.set(Number.parseInt(row.warehouse_id, 10), new Decimal(row.qty));
      result.set(productId, byWarehouse);
    }
    return result;
  }

  /**
   * The same outflow as `outflow` with, beside each warehouse's total, the part that was a
   * transfer shipped to a store, by that store (ADR-0257): a window over several locations takes
   * out the transfers whose source and destination are both in it, since the store's till sale
   * counts those goods. Product → warehouse → { total, toStores: store → quantity }.
   */
  async outflowWithTransfers(
    productIds: readonly number[],
    from: string,
    to: string,
    executor: Db | Tx = this.db,
  ): Promise<Map<number, Map<number, { total: Decimal; toStores: Map<number, Decimal> }>>> {
    const result = new Map<
      number,
      Map<number, { total: Decimal; toStores: Map<number, Decimal> }>
    >();
    const ids = [...new Set(productIds)];
    if (ids.length === 0) return result;
    const rows = await executor.execute<{
      product_id: string;
      warehouse_id: string;
      store_id: string | null;
      qty: string;
    }>(
      sql`
      SELECT l.product_id::text AS product_id, l.warehouse_id::text AS warehouse_id,
             (CASE WHEN ${leftForStore} THEN d.id END)::text AS store_id,
             sum(-l.qty_base)::text AS qty
        FROM stock_ledger l
        LEFT JOIN transfers t ON l.doc_type = 'TR' AND t.id = l.doc_id
        LEFT JOIN warehouses d ON d.id = t.dest_warehouse_id
       WHERE ${idIn(sql`l.product_id`, ids)}
         AND l.effective_date BETWEEN ${from}::date AND ${to}::date
         AND (l.movement_type = 'DELIVERY_ISSUE'
              OR (l.movement_type = 'RETURN_IN' AND l.doc_type IN ('CN', 'POS'))
              OR l.movement_type = 'POS_SALE'
              OR (${leftForStore} AND l.warehouse_id = t.source_warehouse_id
                  AND d.kind = 'STORE'))
       GROUP BY 1, 2, 3`,
    );
    for (const row of rows.rows) {
      const productId = Number.parseInt(row.product_id, 10);
      const warehouseId = Number.parseInt(row.warehouse_id, 10);
      const qty = new Decimal(row.qty);
      const byWarehouse =
        result.get(productId) ??
        new Map<number, { total: Decimal; toStores: Map<number, Decimal> }>();
      const cell = byWarehouse.get(warehouseId) ?? {
        total: new Decimal(0),
        toStores: new Map<number, Decimal>(),
      };
      cell.total = cell.total.plus(qty);
      if (row.store_id !== null) {
        const storeId = Number.parseInt(row.store_id, 10);
        cell.toStores.set(storeId, (cell.toStores.get(storeId) ?? new Decimal(0)).plus(qty));
      }
      byWarehouse.set(warehouseId, cell);
      result.set(productId, byWarehouse);
    }
    return result;
  }

  /**
   * The days each product could be sold over business dates `from` … `to` (ADR-0266): the days whose
   * closing stock over `warehouseIds` together was above zero, plus the days it sold although it
   * closed at zero or below. Days before its first stock count as out. `recentFrom` (≥ `from`) gives
   * the same count over `recentFrom` … `to`. The reorder window divides its sales by these days so
   * that days out of stock do not lower the average. Product → { days, recentDays }; a product
   * with no stock movement up to `to` is left out (none of its days count).
   */
  async stockedDays(
    productIds: readonly number[],
    warehouseIds: readonly number[],
    from: string,
    to: string,
    recentFrom: string,
    executor: Db | Tx = this.db,
  ): Promise<Map<number, { days: number; recentDays: number }>> {
    const result = new Map<number, { days: number; recentDays: number }>();
    const ids = [...new Set(productIds)];
    if (ids.length === 0 || warehouseIds.length === 0) return result;
    const rows = await executor.execute<{ product_id: string; days: string; recent_days: string }>(
      sql`
      WITH mv AS (
        SELECT l.product_id, l.effective_date AS d, sum(l.qty_base) AS net,
               bool_or(l.movement_type IN ('DELIVERY_ISSUE', 'POS_SALE')) AS sold
          FROM stock_ledger l
         WHERE ${idIn(sql`l.product_id`, ids)}
           AND ${idIn(sql`l.warehouse_id`, warehouseIds)}
           AND l.effective_date <= ${to}::date
         GROUP BY 1, 2),
      run AS (
        SELECT product_id, d, sold,
               sum(net) OVER (PARTITION BY product_id ORDER BY d) AS bal,
               coalesce(lead(d) OVER (PARTITION BY product_id ORDER BY d), ${to}::date + 1) AS nxt
          FROM mv)
      SELECT product_id::text AS product_id,
             (coalesce(sum(CASE WHEN bal > 0 AND nxt > greatest(d, ${from}::date)
                                THEN nxt - greatest(d, ${from}::date) ELSE 0 END), 0)
              + count(*) FILTER (WHERE bal <= 0 AND sold AND d >= ${from}::date))::text AS days,
             (coalesce(sum(CASE WHEN bal > 0 AND nxt > greatest(d, ${recentFrom}::date)
                                THEN nxt - greatest(d, ${recentFrom}::date) ELSE 0 END), 0)
              + count(*) FILTER (WHERE bal <= 0 AND sold AND d >= ${recentFrom}::date))::text
               AS recent_days
        FROM run
       GROUP BY product_id`,
    );
    for (const row of rows.rows) {
      result.set(Number.parseInt(row.product_id, 10), {
        days: Number.parseInt(row.days, 10),
        recentDays: Number.parseInt(row.recent_days, 10),
      });
    }
    return result;
  }

  /**
   * The same outflow split by calendar month (`YYYY-MM` of the business date): product →
   * warehouse → month → base quantity. The purchase order's sales averages (ADR-0118 #5).
   */
  async outflowByMonth(
    productIds: readonly number[],
    from: string,
    to: string,
    executor: Db | Tx = this.db,
  ): Promise<Map<number, Map<number, Map<string, Decimal>>>> {
    const result = new Map<number, Map<number, Map<string, Decimal>>>();
    const ids = [...new Set(productIds)];
    if (ids.length === 0) return result;
    const rows = await executor.execute<{
      product_id: string;
      warehouse_id: string;
      month: string;
      qty: string;
    }>(
      sql`
      SELECT l.product_id::text AS product_id, l.warehouse_id::text AS warehouse_id,
             to_char(l.effective_date, 'YYYY-MM') AS month, sum(-l.qty_base)::text AS qty
        FROM stock_ledger l
        LEFT JOIN transfers t ON l.doc_type = 'TR' AND t.id = l.doc_id
        LEFT JOIN warehouses d ON d.id = t.dest_warehouse_id
       WHERE l.product_id IN (${sql.join(
         ids.map((id) => sql`${id}`),
         sql`, `,
       )})
         AND l.effective_date BETWEEN ${from}::date AND ${to}::date
         AND (l.movement_type = 'DELIVERY_ISSUE'
              OR (l.movement_type = 'RETURN_IN' AND l.doc_type = 'CN')
              OR (${leftForStore} AND l.warehouse_id = t.source_warehouse_id
                  AND d.kind = 'STORE'))
       GROUP BY l.product_id, l.warehouse_id, to_char(l.effective_date, 'YYYY-MM')`,
    );
    for (const row of rows.rows) {
      const productId = Number.parseInt(row.product_id, 10);
      const warehouseId = Number.parseInt(row.warehouse_id, 10);
      const byWarehouse = result.get(productId) ?? new Map<number, Map<string, Decimal>>();
      const byMonth = byWarehouse.get(warehouseId) ?? new Map<string, Decimal>();
      byMonth.set(row.month, new Decimal(row.qty));
      byWarehouse.set(warehouseId, byMonth);
      result.set(productId, byWarehouse);
    }
    return result;
  }

  /**
   * The latest costing of each line of a receipt (none for a receipt not costed yet), or with
   * `pick` «first» the one that first priced the line.
   */
  async costingOf(
    docId: number,
    executor: Db | Tx = this.db,
    version?: number,
    pick: 'latest' | 'first' = 'latest',
  ): Promise<Map<number, Valuation>> {
    const rows = await executor
      .select()
      .from(stockValuationAdjustments)
      .where(
        and(
          eq(stockValuationAdjustments.docType, 'GR'),
          eq(stockValuationAdjustments.docId, docId),
          version === undefined ? undefined : eq(stockValuationAdjustments.version, version),
        ),
      )
      .orderBy(
        pick === 'first'
          ? asc(stockValuationAdjustments.version)
          : desc(stockValuationAdjustments.version),
      );
    const latest = new Map<number, Valuation>();
    for (const row of rows) {
      if (latest.has(row.docLineId)) continue;
      latest.set(row.docLineId, {
        docLineId: row.docLineId,
        qtyBase: row.qtyBase,
        version: row.version,
        amount: row.amount,
        docAmount: row.docAmount,
        discountAmount: row.discountAmount,
        freeGoods: row.freeGoods,
        valueBefore: row.valueBefore,
        valueDelta: row.valueDelta,
        absorbed: row.absorbed,
        variance: row.variance,
        avgBefore: row.avgBefore,
        avgAfter: row.avgAfter,
        postedAt: row.postedAt,
      });
    }
    return latest;
  }

  /** Batched V1 evidence and latest accounting snapshots for explicit source-line selectors. */
  async sourceCostings(
    docIds: readonly number[],
    executor: Db | Tx = this.db,
  ): Promise<Map<number, { first: Valuation | null; current: Valuation }>> {
    if (!docIds.length) return new Map();
    const rows = await executor
      .select()
      .from(stockValuationAdjustments)
      .where(
        and(
          eq(stockValuationAdjustments.docType, 'GR'),
          inArray(stockValuationAdjustments.docId, [...new Set(docIds)]),
        ),
      )
      .orderBy(desc(stockValuationAdjustments.version));
    const result = new Map<number, { first: Valuation | null; current: Valuation }>();
    for (const row of rows) {
      const entry = result.get(row.docLineId) ?? { first: null, current: row };
      if (row.version === 1) entry.first = row;
      result.set(row.docLineId, entry);
    }
    return result;
  }

  /**
   * Each costed receipt's payable at its latest version (ADR-0099 #4): Σ over its priced lines of the
   * delivery-note amount less the line's discount share. The receipt list's amount column. A line an
   * edit replaced or took out keeps its costings as history (ADR-0336) and counts no more.
   */
  async receiptPayables(
    docIds: readonly number[],
    executor: Db | Tx = this.db,
  ): Promise<Map<number, Decimal>> {
    const amounts = await this.receiptAmounts(docIds, executor);
    return new Map([...amounts].map(([id, amount]) => [id, amount.payable]));
  }

  /** `receiptPayables` with what the receipt's discounts take off, both at the latest version. */
  async receiptAmounts(
    docIds: readonly number[],
    executor: Db | Tx = this.db,
  ): Promise<Map<number, { payable: Decimal; discount: Decimal }>> {
    const amounts = new Map<number, { payable: Decimal; discount: Decimal }>();
    if (docIds.length === 0) return amounts;
    const rows = await executor
      .select({
        docId: stockValuationAdjustments.docId,
        docLineId: stockValuationAdjustments.docLineId,
        amount: stockValuationAdjustments.amount,
        docAmount: stockValuationAdjustments.docAmount,
        discountAmount: stockValuationAdjustments.discountAmount,
        freeGoods: stockValuationAdjustments.freeGoods,
      })
      .from(stockValuationAdjustments)
      .innerJoin(goodsReceiptLines, eq(goodsReceiptLines.id, stockValuationAdjustments.docLineId))
      .where(
        and(
          eq(stockValuationAdjustments.docType, 'GR'),
          inArray(stockValuationAdjustments.docId, [...docIds]),
          isNull(goodsReceiptLines.supersededAt),
        ),
      )
      .orderBy(desc(stockValuationAdjustments.version));
    const seen = new Set<number>();
    for (const row of rows) {
      if (seen.has(row.docLineId)) continue;
      seen.add(row.docLineId);
      const discount = row.freeGoods ? ZERO : (row.discountAmount ?? ZERO);
      const payable = row.freeGoods ? ZERO : (row.docAmount ?? row.amount).minus(discount);
      const sum = amounts.get(row.docId) ?? { payable: ZERO, discount: ZERO };
      amounts.set(row.docId, {
        payable: sum.payable.plus(payable),
        discount: sum.discount.plus(discount),
      });
    }
    return amounts;
  }

  /**
   * What a receipt came to at each of its costings, the first first: every costing writes all the
   * lines the receipt then has, so a version's rows are the whole receipt.
   */
  async payableHistory(
    docId: number,
    executor: Db | Tx = this.db,
  ): Promise<{ version: number; at: Date; userId: number | null; payable: Decimal }[]> {
    const rows = await executor
      .select({
        version: stockValuationAdjustments.version,
        postedAt: stockValuationAdjustments.postedAt,
        createdBy: stockValuationAdjustments.createdBy,
        amount: stockValuationAdjustments.amount,
        docAmount: stockValuationAdjustments.docAmount,
        discountAmount: stockValuationAdjustments.discountAmount,
        freeGoods: stockValuationAdjustments.freeGoods,
      })
      .from(stockValuationAdjustments)
      .where(
        and(
          eq(stockValuationAdjustments.docType, 'GR'),
          eq(stockValuationAdjustments.docId, docId),
        ),
      )
      .orderBy(asc(stockValuationAdjustments.version), asc(stockValuationAdjustments.id));
    const versions: { version: number; at: Date; userId: number | null; payable: Decimal }[] = [];
    for (const row of rows) {
      const payable = row.freeGoods
        ? ZERO
        : (row.docAmount ?? row.amount).minus(row.discountAmount ?? ZERO);
      const last = versions.at(-1);
      if (last?.version === row.version) last.payable = last.payable.plus(payable);
      else
        versions.push({
          version: row.version,
          at: row.postedAt,
          userId: row.createdBy,
          payable,
        });
    }
    return versions;
  }

  /** The provisional cost each line of a posted receipt went in at (its RECEIPT ledger row). */
  async receiptCosts(docId: number, executor: Db | Tx = this.db): Promise<Map<number, Decimal>> {
    const rows = await executor
      .select({ docLineId: stockLedger.docLineId, unitCost: stockLedger.unitCost })
      .from(stockLedger)
      .where(
        and(
          eq(stockLedger.docType, 'GR'),
          eq(stockLedger.docId, docId),
          eq(stockLedger.movementType, 'RECEIPT'),
        ),
      );
    return new Map(rows.map((row) => [row.docLineId, row.unitCost]));
  }

  /**
   * Movement history (SPEC §8.2 #1): ledger rows newest first with their shelf and document
   * number. With a product, each row also carries the product's balance in its warehouse and its
   * bin right after the movement, computed over the product's whole history.
   */
  async movements(
    query: MovementQuery,
  ): Promise<{ data: LedgerMovement[]; nextCursor: string | null }> {
    const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
    const filters: SQL[] = [];
    if (query.productId !== undefined) filters.push(eq(stockLedger.productId, query.productId));
    if (query.warehouseId !== undefined) {
      filters.push(eq(stockLedger.warehouseId, query.warehouseId));
    }
    if (query.binId !== undefined) filters.push(eq(stockLedger.binId, query.binId));
    if (query.docType !== undefined) filters.push(eq(stockLedger.docType, query.docType));
    if (query.from !== undefined) filters.push(gte(stockLedger.effectiveDate, query.from));
    if (query.to !== undefined) filters.push(lte(stockLedger.effectiveDate, query.to));
    const after = decodeCursor(query.cursor);
    if (typeof after?.id === 'number') filters.push(lt(stockLedger.id, after.id));
    const rows = await this.db
      .select({
        id: stockLedger.id,
        postedAt: stockLedger.postedAt,
        effectiveDate: stockLedger.effectiveDate,
        warehouseId: stockLedger.warehouseId,
        binId: stockLedger.binId,
        binCode: bins.code,
        productId: stockLedger.productId,
        lotId: stockLedger.lotId,
        qtyBase: stockLedger.qtyBase,
        unitCost: stockLedger.unitCost,
        movementType: stockLedger.movementType,
        freeGoods: freeReceipt('stock_ledger'),
        docType: stockLedger.docType,
        docId: stockLedger.docId,
        docNumber: sql<string | null>`CASE "stock_ledger"."doc_type"
          WHEN 'GR' THEN (SELECT d.number FROM goods_receipts d WHERE d.id = "stock_ledger"."doc_id")
          WHEN 'BM' THEN (SELECT d.number FROM bin_moves d WHERE d.id = "stock_ledger"."doc_id")
          WHEN 'ADJ' THEN (SELECT d.number FROM adjustments d WHERE d.id = "stock_ledger"."doc_id")
          WHEN 'ST' THEN (SELECT d.number FROM stocktakes d WHERE d.id = "stock_ledger"."doc_id")
          WHEN 'TR' THEN (SELECT d.number FROM transfers d WHERE d.id = "stock_ledger"."doc_id")
          WHEN 'SO' THEN (SELECT d.number FROM sales_orders d WHERE d.id = "stock_ledger"."doc_id")
          WHEN 'CN' THEN (SELECT d.number FROM credit_notes d WHERE d.id = "stock_ledger"."doc_id")
          WHEN 'POS' THEN (SELECT d.number FROM pos_sales d WHERE d.id = "stock_ledger"."doc_id")
          WHEN 'GI' THEN (SELECT d.number FROM goods_issues d WHERE d.id = "stock_ledger"."doc_id")
          WHEN 'CV' THEN (SELECT d.number FROM pos_conversions d WHERE d.id = "stock_ledger"."doc_id")
          WHEN 'PR' THEN (SELECT d.number FROM pos_office_returns d WHERE d.id = "stock_ledger"."doc_id")
        END`,
        enteredQty: stockLedger.enteredQty,
        productUnitId: stockLedger.productUnitId,
      })
      .from(stockLedger)
      .innerJoin(bins, eq(bins.id, stockLedger.binId))
      .where(and(...filters))
      .orderBy(desc(stockLedger.id))
      .limit(limit + 1);
    const page = toPage(rows, limit, (row) => ({ id: row.id }));
    const balances = new Map<number, { warehouse: Decimal; bin: Decimal }>();
    if (query.productId !== undefined && page.data.length > 0) {
      const ids = page.data.map((row) => row.id);
      const result = await this.db.execute<{ id: string; warehouse: string; bin: string }>(sql`
        SELECT h.id::text AS id, h.warehouse::text AS warehouse, h.bin::text AS bin FROM (
          SELECT id,
            sum(qty_base) OVER (PARTITION BY warehouse_id ORDER BY id) AS warehouse,
            sum(qty_base) OVER (PARTITION BY bin_id ORDER BY id) AS bin
          FROM stock_ledger WHERE product_id = ${query.productId}
        ) h
        WHERE h.id IN (${sql.join(
          ids.map((id) => sql`${id}`),
          sql`, `,
        )})`);
      for (const row of result.rows) {
        balances.set(Number.parseInt(row.id, 10), {
          warehouse: new Decimal(row.warehouse),
          bin: new Decimal(row.bin),
        });
      }
    }
    return {
      data: page.data.map((row) => ({
        ...row,
        warehouseBalance: balances.get(row.id)?.warehouse ?? null,
        binBalance: balances.get(row.id)?.bin ?? null,
      })),
      nextCursor: page.nextCursor,
    };
  }

  /**
   * Nightly check (D10), also run by `pnpm inventory:reconcile`: the ledger's sums against both caches,
   * in one REPEATABLE READ snapshot, plus the day's warehouse snapshot. Always records a run.
   */
  reconcile(triggeredBy: string): Promise<ReconciliationRun> {
    return inTransaction(
      this.db,
      async (tx) => {
        const startedAt = await transactionTime(tx);
        const snapshotDate = businessDate(startedAt);
        const diffs = await this.differences(tx);
        await tx.execute(sql`
          INSERT INTO stock_snapshot_daily
            (snapshot_date, warehouse_id, product_id, lot_id, on_hand, sellable_on_hand, reserved, avg_cost)
          SELECT ${snapshotDate}::date, warehouse_id, product_id, lot_id, on_hand, sellable_on_hand, reserved, avg_cost
            FROM warehouse_stock WHERE on_hand <> 0 OR reserved <> 0
          ON CONFLICT ON CONSTRAINT stock_snapshot_daily_key DO UPDATE
            SET on_hand = excluded.on_hand, sellable_on_hand = excluded.sellable_on_hand,
                reserved = excluded.reserved, avg_cost = excluded.avg_cost`);
        const status = diffs.length === 0 ? 'OK' : 'DRIFT';
        const [run] = await tx
          .insert(reconciliationRuns)
          .values({
            startedAt,
            status,
            diffCount: diffs.length,
            diffs: diffs.slice(0, MAX_DIFFS),
            triggeredBy,
          })
          .returning({ id: reconciliationRuns.id });
        if (!run) throw new Error('reconciliation run insert returned no row');
        return { id: run.id, status, diffCount: diffs.length, diffs, snapshotDate };
      },
      'repeatable read',
    );
  }

  /**
   * The snapshot tables' monthly partitions (D9, ADR-0040): this Ulaanbaatar month to 24 months
   * ahead exist afterwards, months more than 13 back are dropped. `app` cannot create tables, so a
   * migrator-owned SECURITY DEFINER function does the work; the lock keeps two callers apart.
   */
  maintainSnapshotPartitions(): Promise<SnapshotPartitions> {
    return inTransaction(this.db, async (tx) => {
      await advisoryLock(tx, LOCKS.snapshotPartitions);
      const { rows } = await tx.execute<{ created: number; dropped: number }>(
        sql`SELECT created, dropped FROM maintain_stock_snapshot_partitions()`,
      );
      const [result] = rows;
      if (!result) throw new Error('maintain_stock_snapshot_partitions returned no row');
      return { created: result.created, dropped: result.dropped };
    });
  }

  /**
   * The monthly bin snapshot (D9): every bin's balance at the start of `asOf`, the first day of a
   * month (default: this Ulaanbaatar month), summed from the ledger's movements dated before it,
   * so a run days late is still exact. Running a month again rewrites it, a balance gone to zero
   * since then as 0 (`app` may not delete snapshot rows). The month's partition must exist.
   */
  snapshotBins(asOf?: string): Promise<BinSnapshot> {
    return inTransaction(this.db, async (tx) => {
      const snapshotDate = asOf ?? businessMonthStart(await transactionTime(tx));
      if (!isIsoDate(snapshotDate) || !snapshotDate.endsWith('-01')) {
        throw new Error(`a bin snapshot is taken on the first day of a month, not ${snapshotDate}`);
      }
      const written = await tx.execute(sql`
        INSERT INTO stock_snapshot_bin_monthly
          (snapshot_date, warehouse_id, bin_id, product_id, lot_id, on_hand)
        SELECT ${snapshotDate}::date, l.warehouse_id, l.bin_id, l.product_id, l.lot_id, sum(l.qty_base)
          FROM stock_ledger l
         WHERE l.effective_date < ${snapshotDate}::date
         GROUP BY l.warehouse_id, l.bin_id, l.product_id, l.lot_id
        HAVING sum(l.qty_base) <> 0
            OR EXISTS (
              SELECT 1 FROM stock_snapshot_bin_monthly s
               WHERE s.snapshot_date = ${snapshotDate}::date
                 AND s.warehouse_id = l.warehouse_id AND s.bin_id = l.bin_id
                 AND s.product_id = l.product_id AND s.lot_id IS NOT DISTINCT FROM l.lot_id)
        ON CONFLICT ON CONSTRAINT stock_snapshot_bin_monthly_key DO UPDATE
          SET on_hand = excluded.on_hand`);
      return { snapshotDate, rows: written.rowCount ?? 0 };
    });
  }

  /**
   * Rebuilds both caches' quantities from the ledger (`pnpm inventory:rebuild-balances`), with the
   * tables locked against postings. Averages are kept; a missing warehouse row takes the latest
   * known average (costing history, else the last receipt or outbound ledger row).
   */
  rebuildBalances(): Promise<{ binRows: number; warehouseRows: number; newWarehouseRows: number }> {
    return inTransaction(this.db, async (tx) => {
      await tx.execute(sql`LOCK TABLE warehouse_stock, bin_stock IN EXCLUSIVE MODE`);
      const bins = await tx.execute(sql`
        WITH ledger AS (
          SELECT warehouse_id, bin_id, product_id, lot_id, sum(qty_base) AS on_hand
            FROM stock_ledger GROUP BY warehouse_id, bin_id, product_id, lot_id)
        INSERT INTO bin_stock (warehouse_id, bin_id, product_id, lot_id, on_hand)
        SELECT warehouse_id, bin_id, product_id, lot_id, on_hand FROM ledger
         ORDER BY warehouse_id, bin_id, product_id, lot_id
        ON CONFLICT ON CONSTRAINT bin_stock_key DO UPDATE SET on_hand = excluded.on_hand, updated_at = now()
        WHERE bin_stock.on_hand IS DISTINCT FROM excluded.on_hand`);
      await tx.execute(sql`
        UPDATE bin_stock bs SET on_hand = 0, updated_at = now()
         WHERE bs.on_hand <> 0 AND NOT EXISTS (
           SELECT 1 FROM stock_ledger l
            WHERE l.warehouse_id = bs.warehouse_id AND l.bin_id = bs.bin_id AND l.product_id = bs.product_id
              AND l.lot_id IS NOT DISTINCT FROM bs.lot_id)`);
      const { rows: inserted } = await tx.execute<{ count: string }>(sql`
        WITH ledger AS (
          SELECT l.warehouse_id, l.product_id, l.lot_id, sum(l.qty_base) AS on_hand,
                 coalesce(sum(l.qty_base) FILTER (WHERE b.sellable), 0) AS sellable
            FROM stock_ledger l JOIN bins b ON b.id = l.bin_id
           GROUP BY l.warehouse_id, l.product_id, l.lot_id),
        added AS (
          INSERT INTO warehouse_stock (warehouse_id, product_id, lot_id, on_hand, sellable_on_hand, avg_cost)
          SELECT k.warehouse_id, k.product_id, k.lot_id, k.on_hand, k.sellable,
                 coalesce((SELECT v.avg_after FROM stock_valuation_adjustments v
                            WHERE v.warehouse_id = k.warehouse_id AND v.product_id = k.product_id
                              AND v.lot_id IS NOT DISTINCT FROM k.lot_id ORDER BY v.id DESC LIMIT 1),
                          (SELECT l.unit_cost FROM stock_ledger l
                            WHERE l.warehouse_id = k.warehouse_id AND l.product_id = k.product_id
                              AND l.lot_id IS NOT DISTINCT FROM k.lot_id
                              AND (l.movement_type = 'RECEIPT' OR l.qty_base < 0) ORDER BY l.id DESC LIMIT 1),
                          0)
            FROM ledger k
           ORDER BY k.warehouse_id, k.product_id, k.lot_id
          ON CONFLICT ON CONSTRAINT warehouse_stock_key DO NOTHING
          RETURNING 1)
        SELECT count(*)::text AS count FROM added`);
      const warehouses = await tx.execute(sql`
        WITH ledger AS (
          SELECT l.warehouse_id, l.product_id, l.lot_id, sum(l.qty_base) AS on_hand,
                 coalesce(sum(l.qty_base) FILTER (WHERE b.sellable), 0) AS sellable
            FROM stock_ledger l JOIN bins b ON b.id = l.bin_id
           GROUP BY l.warehouse_id, l.product_id, l.lot_id)
        UPDATE warehouse_stock ws
           SET on_hand = coalesce(k.on_hand, 0), sellable_on_hand = coalesce(k.sellable, 0), updated_at = now()
          FROM warehouse_stock w0
          LEFT JOIN ledger k ON k.warehouse_id = w0.warehouse_id AND k.product_id = w0.product_id
                            AND k.lot_id IS NOT DISTINCT FROM w0.lot_id
         WHERE ws.id = w0.id
           AND (ws.on_hand IS DISTINCT FROM coalesce(k.on_hand, 0)
                OR ws.sellable_on_hand IS DISTINCT FROM coalesce(k.sellable, 0))`);
      // Any product may have moved: the apps refetch their stock (ADR-0173 #4).
      await notifyStockResync(tx);
      return {
        binRows: bins.rowCount ?? 0,
        warehouseRows: warehouses.rowCount ?? 0,
        newWarehouseRows: Number.parseInt(inserted[0]?.count ?? '0', 10),
      };
    });
  }

  // -------------------------------------------------------------------------------------------

  private async differences(tx: Tx): Promise<ReconciliationDiff[]> {
    const { rows } = await tx.execute<{
      level: ReconciliationDiff['level'];
      warehouse_id: string;
      bin_id: string | null;
      product_id: string;
      lot_id: string | null;
      ledger: string;
      cache: string;
    }>(sql`
      WITH bin_ledger AS (
        SELECT warehouse_id, bin_id, product_id, lot_id, sum(qty_base) AS qty
          FROM stock_ledger GROUP BY warehouse_id, bin_id, product_id, lot_id),
      wh_ledger AS (
        SELECT l.warehouse_id, l.product_id, l.lot_id, sum(l.qty_base) AS qty,
               coalesce(sum(l.qty_base) FILTER (WHERE b.sellable), 0) AS sellable
          FROM stock_ledger l JOIN bins b ON b.id = l.bin_id
         GROUP BY l.warehouse_id, l.product_id, l.lot_id),
      bin_diff AS (
        SELECT 'BIN' AS level, coalesce(k.warehouse_id, c.warehouse_id) AS warehouse_id,
               coalesce(k.bin_id, c.bin_id) AS bin_id, coalesce(k.product_id, c.product_id) AS product_id,
               coalesce(k.lot_id, c.lot_id) AS lot_id, coalesce(k.qty, 0) AS ledger, coalesce(c.on_hand, 0) AS cache
          FROM bin_ledger k
          FULL JOIN bin_stock c ON c.warehouse_id = k.warehouse_id AND c.bin_id = k.bin_id
                               AND c.product_id = k.product_id AND coalesce(c.lot_id, 0) = coalesce(k.lot_id, 0)
         WHERE coalesce(k.qty, 0) <> coalesce(c.on_hand, 0)),
      wh_diff AS (
        SELECT 'WAREHOUSE' AS level, coalesce(k.warehouse_id, c.warehouse_id) AS warehouse_id, NULL::bigint AS bin_id,
               coalesce(k.product_id, c.product_id) AS product_id, coalesce(k.lot_id, c.lot_id) AS lot_id,
               coalesce(k.qty, 0) AS ledger, coalesce(c.on_hand, 0) AS cache
          FROM wh_ledger k
          FULL JOIN warehouse_stock c ON c.warehouse_id = k.warehouse_id AND c.product_id = k.product_id
                                     AND coalesce(c.lot_id, 0) = coalesce(k.lot_id, 0)
         WHERE coalesce(k.qty, 0) <> coalesce(c.on_hand, 0)),
      sellable_diff AS (
        SELECT 'SELLABLE' AS level, coalesce(k.warehouse_id, c.warehouse_id) AS warehouse_id, NULL::bigint AS bin_id,
               coalesce(k.product_id, c.product_id) AS product_id, coalesce(k.lot_id, c.lot_id) AS lot_id,
               coalesce(k.sellable, 0) AS ledger, coalesce(c.sellable_on_hand, 0) AS cache
          FROM wh_ledger k
          FULL JOIN warehouse_stock c ON c.warehouse_id = k.warehouse_id AND c.product_id = k.product_id
                                     AND coalesce(c.lot_id, 0) = coalesce(k.lot_id, 0)
         WHERE coalesce(k.sellable, 0) <> coalesce(c.sellable_on_hand, 0)),
      held AS (
        SELECT warehouse_id, product_id, lot_id, sum(qty_base) AS qty
          FROM stock_reservations WHERE status = 'ACTIVE' GROUP BY warehouse_id, product_id, lot_id),
      reserved_diff AS (
        SELECT 'RESERVED' AS level, coalesce(k.warehouse_id, c.warehouse_id) AS warehouse_id, NULL::bigint AS bin_id,
               coalesce(k.product_id, c.product_id) AS product_id, coalesce(k.lot_id, c.lot_id) AS lot_id,
               coalesce(k.qty, 0) AS ledger, coalesce(c.reserved, 0) AS cache
          FROM held k
          FULL JOIN warehouse_stock c ON c.warehouse_id = k.warehouse_id AND c.product_id = k.product_id
                                     AND coalesce(c.lot_id, 0) = coalesce(k.lot_id, 0)
         WHERE coalesce(k.qty, 0) <> coalesce(c.reserved, 0)),
      layers AS (
        SELECT warehouse_id, product_id, lot_id, sum(qty_left) AS qty
          FROM stock_cost_layers WHERE qty_left > 0 GROUP BY warehouse_id, product_id, lot_id),
      -- ADR-0268: the open cost layers hold exactly what the ledger says is on hand; a negative
      -- balance (ADR-0341) holds no layer.
      layer_diff AS (
        SELECT 'LAYERS' AS level, coalesce(k.warehouse_id, c.warehouse_id) AS warehouse_id, NULL::bigint AS bin_id,
               coalesce(k.product_id, c.product_id) AS product_id, coalesce(k.lot_id, c.lot_id) AS lot_id,
               greatest(coalesce(k.qty, 0), 0) AS ledger, coalesce(c.qty, 0) AS cache
          FROM wh_ledger k
          FULL JOIN layers c ON c.warehouse_id = k.warehouse_id AND c.product_id = k.product_id
                            AND coalesce(c.lot_id, 0) = coalesce(k.lot_id, 0)
         WHERE greatest(coalesce(k.qty, 0), 0) <> coalesce(c.qty, 0))
      SELECT level, warehouse_id::text, bin_id::text, product_id::text, lot_id::text, ledger::text, cache::text
        FROM (SELECT * FROM bin_diff UNION ALL SELECT * FROM wh_diff UNION ALL SELECT * FROM sellable_diff
              UNION ALL SELECT * FROM reserved_diff UNION ALL SELECT * FROM layer_diff) d
       ORDER BY level, warehouse_id, bin_id NULLS FIRST, product_id, lot_id NULLS FIRST`);
    return rows.map((row) => ({
      level: row.level,
      warehouseId: toId(row.warehouse_id),
      binId: toInt(row.bin_id),
      productId: toId(row.product_id),
      lotId: toInt(row.lot_id),
      ledger: row.ledger,
      cache: row.cache,
    }));
  }

  private async valuesBefore(
    tx: Tx,
    docId: number,
    lineIds: readonly number[],
  ): Promise<Map<number, Decimal>> {
    const latest = await this.costingOf(docId, tx);
    const provisional = await this.receiptCosts(docId, tx);
    const quantities = await tx
      .select({ docLineId: stockLedger.docLineId, qtyBase: stockLedger.qtyBase })
      .from(stockLedger)
      .where(
        and(
          eq(stockLedger.docType, 'GR'),
          eq(stockLedger.docId, docId),
          eq(stockLedger.movementType, 'RECEIPT'),
          inArray(stockLedger.docLineId, [...lineIds]),
        ),
      );
    const before = new Map<number, Decimal>();
    for (const row of quantities) {
      const costed = latest.get(row.docLineId);
      before.set(
        row.docLineId,
        costed ? costed.amount : valueOf(row.qtyBase, provisional.get(row.docLineId) ?? ZERO),
      );
    }
    return before;
  }

  /**
   * The open cost layers of the warehouse balances these movements touch (ADR-0268), by balance
   * key. The caller holds those balances' rows locked, so no other posting changes their layers.
   */
  private async openLayers(
    tx: Tx,
    movements: readonly Pick<Movement, 'warehouseId' | 'productId' | 'lotId'>[],
  ): Promise<Map<string, LayerState[]>> {
    const keys = [
      ...new Map(
        movements.map((m) => [
          wsKey(m.warehouseId, m.productId, m.lotId),
          { warehouseId: m.warehouseId, productId: m.productId, lotId: m.lotId ?? null },
        ]),
      ).values(),
    ];
    const layers = new Map<string, LayerState[]>();
    for (const part of chunks(keys)) {
      const rows = await tx
        .select()
        .from(stockCostLayers)
        .where(
          and(
            sql`${stockCostLayers.qtyLeft} > 0`,
            sql`(${stockCostLayers.warehouseId}, ${stockCostLayers.productId}, coalesce(${stockCostLayers.lotId}, 0)) IN (${sql.join(
              part.map(
                (k) =>
                  sql`(${k.warehouseId}::bigint, ${k.productId}::bigint, ${k.lotId ?? 0}::bigint)`,
              ),
              sql`, `,
            )})`,
          ),
        )
        .orderBy(stockCostLayers.receivedAt, stockCostLayers.id);
      for (const row of rows) {
        const key = wsKey(row.warehouseId, row.productId, row.lotId);
        const list = layers.get(key) ?? [];
        list.push({
          id: row.id,
          warehouseId: row.warehouseId,
          productId: row.productId,
          lotId: row.lotId,
          receivedAt: row.receivedAt,
          seq: row.id,
          unitCost: new Decimal(row.unitCost.toString()),
          qtyIn: new Decimal(row.qtyIn.toString()),
          qtyLeft: new Decimal(row.qtyLeft.toString()),
          sourceDocType: row.sourceDocType,
          sourceDocId: row.sourceDocId,
          sourceDocLineId: row.sourceDocLineId,
          dirty: false,
        });
        layers.set(key, list);
      }
    }
    return layers;
  }

  /** Writes what a posting changed in its layers: the loaded ones' remainders, the new ones. */
  private async writeLayers(
    tx: Tx,
    layers: ReadonlyMap<string, readonly LayerState[]>,
    at: Date,
  ): Promise<void> {
    const all = [...layers.values()].flat().filter((layer) => layer.dirty);
    const changed = all.filter((layer) => layer.id !== null);
    for (const rows of chunks(changed)) {
      await tx.execute(sql`
        UPDATE stock_cost_layers c SET qty_left = v.qty_left, updated_at = ${at}
          FROM (VALUES ${sql.join(
            rows.map((row) => sql`(${row.id}::bigint, ${row.qtyLeft.toFixed()}::numeric)`),
            sql`, `,
          )}) AS v (id, qty_left)
         WHERE c.id = v.id`);
    }
    const added = all.filter((layer) => layer.id === null);
    for (const rows of chunks(added)) {
      await tx.insert(stockCostLayers).values(
        rows.map((row) => ({
          warehouseId: row.warehouseId,
          productId: row.productId,
          lotId: row.lotId,
          receivedAt: row.receivedAt,
          sourceDocType: row.sourceDocType,
          sourceDocId: row.sourceDocId,
          sourceDocLineId: row.sourceDocLineId,
          unitCost: row.unitCost,
          qtyIn: row.qtyIn,
          qtyLeft: row.qtyLeft,
          createdAt: at,
          updatedAt: at,
        })),
      );
    }
  }

  /** Writes the new unit costs a receipt's costing gave its layers (ADR-0268). */
  private async writeCosts(
    tx: Tx,
    layers: ReadonlyMap<string, readonly LayerState[]>,
    at: Date,
  ): Promise<void> {
    const changed = [...layers.values()].flat().filter((l) => l.dirty && l.id !== null);
    for (const rows of chunks(changed)) {
      await tx.execute(sql`
        UPDATE stock_cost_layers c SET unit_cost = v.unit_cost, updated_at = ${at}
          FROM (VALUES ${sql.join(
            rows.map((row) => sql`(${row.id}::bigint, ${row.unitCost.toFixed()}::numeric)`),
            sql`, `,
          )}) AS v (id, unit_cost)
         WHERE c.id = v.id`);
    }
  }

  /**
   * The leg an edit of these transfer lines posts its goods out on (ADR-0432): the pair after the
   * line's last edit; the goods come in on the leg after it. The caller holds the transfer's lock.
   */
  async nextTransferEditLegs(tx: Tx, lineIds: readonly number[]): Promise<Map<number, number>> {
    const legs = new Map(lineIds.map((id) => [id, TRANSFER_EDIT_LEGS.first as number]));
    for (const part of chunks([...legs.keys()])) {
      const rows = await tx
        .select({ lineId: stockLedger.docLineId, leg: sql<number>`max(${stockLedger.leg})::int` })
        .from(stockLedger)
        .where(
          and(
            eq(stockLedger.docType, 'TR'),
            inArray(stockLedger.docLineId, part),
            gt(stockLedger.leg, TRANSFER_EDIT_LEGS.first),
          ),
        )
        .groupBy(stockLedger.docLineId);
      for (const row of rows) legs.set(row.lineId, row.leg + 1);
    }
    return legs;
  }

  /** The cost each transfer line entered TRANSIT at (its leg 2), for the lines leaving it here. */
  private async transitCosts(
    tx: Tx,
    movements: readonly Movement[],
  ): Promise<Map<number, Decimal>> {
    const lineIds = [
      ...new Set(movements.filter(isTransitExit).map((movement) => movement.docLineId)),
    ].sort((a, b) => a - b);
    const costs = new Map<number, Decimal>();
    for (const part of chunks(lineIds)) {
      const rows = await tx
        .select({ docLineId: stockLedger.docLineId, unitCost: stockLedger.unitCost })
        .from(stockLedger)
        .where(
          and(
            eq(stockLedger.docType, 'TR'),
            eq(stockLedger.movementType, 'TRANSFER_IN'),
            eq(stockLedger.leg, 2),
            inArray(stockLedger.docLineId, part),
          ),
        );
      for (const row of rows) costs.set(row.docLineId, row.unitCost);
    }
    return costs;
  }

  private async lockDoc(tx: Tx, doc: PostingDoc): Promise<void> {
    const status = await this.docStatus(tx, doc);
    if (status === undefined)
      throw new AppError('NOT_FOUND', `${doc.docType} ${doc.docId} not found`, { id: doc.docId });
    if (!doc.partial && status === doc.nextStatus) {
      throw new AppError('DOC_ALREADY_POSTED', `${doc.docType} ${doc.docId} is already ${status}`, {
        status,
      });
    }
    if (status !== doc.expectedStatus) {
      throw new AppError('DOC_STATE_INVALID', `${doc.docType} ${doc.docId} is ${status}`, {
        status,
      });
    }
  }

  private async docStatus(tx: Tx, doc: PostingDoc): Promise<string | undefined> {
    switch (doc.docType) {
      case 'GR': {
        const [row] = await tx
          .select({ status: goodsReceipts.status })
          .from(goodsReceipts)
          .where(eq(goodsReceipts.id, doc.docId))
          .for('update');
        return row?.status;
      }
      case 'BM': {
        const [row] = await tx
          .select({ status: binMoves.status })
          .from(binMoves)
          .where(eq(binMoves.id, doc.docId))
          .for('update');
        return row?.status;
      }
      case 'ADJ': {
        const [row] = await tx
          .select({ status: adjustments.status })
          .from(adjustments)
          .where(eq(adjustments.id, doc.docId))
          .for('update');
        return row?.status;
      }
      case 'ST': {
        const [row] = await tx
          .select({ status: stocktakes.status })
          .from(stocktakes)
          .where(eq(stocktakes.id, doc.docId))
          .for('update');
        return row?.status;
      }
      case 'GI': {
        const [row] = await tx
          .select({ status: goodsIssues.status })
          .from(goodsIssues)
          .where(eq(goodsIssues.id, doc.docId))
          .for('update');
        return row?.status;
      }
      case 'TR': {
        const [row] = await tx
          .select({ status: transfers.status })
          .from(transfers)
          .where(eq(transfers.id, doc.docId))
          .for('update');
        return row?.status;
      }
    }
  }

  /** The number a partly posted goods issue or a saved receipt already carries, if any. */
  private async existingNumber(tx: Tx, doc: PostingDoc): Promise<string | null> {
    if (doc.docType === 'GR') {
      const [row] = await tx
        .select({ number: goodsReceipts.number })
        .from(goodsReceipts)
        .where(eq(goodsReceipts.id, doc.docId));
      return row?.number ?? null;
    }
    if (doc.docType === 'ST') {
      // A product count's later correction (ADR-0372) keeps the approval's number.
      const [row] = await tx
        .select({ number: stocktakes.number })
        .from(stocktakes)
        .where(eq(stocktakes.id, doc.docId));
      return row?.number ?? null;
    }
    if (doc.docType === 'TR') {
      const [row] = await tx
        .select({ number: transfers.number })
        .from(transfers)
        .where(eq(transfers.id, doc.docId));
      return row?.number ?? null;
    }
    if (doc.docType !== 'GI') {
      throw new Error(`${doc.docType} ${doc.docId}: only a goods issue posts in parts`);
    }
    const [row] = await tx
      .select({ number: goodsIssues.number })
      .from(goodsIssues)
      .where(eq(goodsIssues.id, doc.docId));
    return row?.number ?? null;
  }

  private async finishDoc(tx: Tx, doc: PostingDoc, values: DocStamp): Promise<void> {
    if (doc.partial && doc.docType === 'TR') {
      // An edit of a received transfer (ADR-0432): its number, dates and status stay.
      await tx
        .update(transfers)
        .set({ updatedAt: values.postedAt })
        .where(eq(transfers.id, doc.docId));
      return;
    }
    if (doc.docType === 'TR') {
      await this.finishTransfer(tx, doc, values);
      return;
    }
    if (doc.partial && doc.docType === 'GR') {
      // An edit of a posted receipt (ADR-0336): its number, dates and status stay.
      await tx
        .update(goodsReceipts)
        .set({ updatedAt: values.postedAt })
        .where(eq(goodsReceipts.id, doc.docId));
      return;
    }
    if (doc.partial && doc.docType === 'ST') {
      // A refresh of an approved product count (ADR-0372): its number, dates and status stay.
      await tx
        .update(stocktakes)
        .set({ updatedAt: values.postedAt })
        .where(eq(stocktakes.id, doc.docId));
      return;
    }
    if (doc.partial && doc.docType === 'GI') {
      // A part of a goods issue (ADR-0117 #2): the first part numbers and dates the document, the
      // status is the owner's (POSTED once every warehouse confirmed).
      await tx
        .update(goodsIssues)
        .set({
          ...(values.number === null ? {} : { number: values.number }),
          effectiveDate: sql`coalesce(${goodsIssues.effectiveDate}, ${values.effectiveDate}::date)`,
          updatedAt: values.postedAt,
        })
        .where(eq(goodsIssues.id, doc.docId));
      return;
    }
    if (values.number === null) {
      throw new Error(`${doc.docType} ${doc.docId} is numbered when it is posted`);
    }
    const common = {
      number: values.number,
      postedAt: values.postedAt,
      effectiveDate: values.effectiveDate,
      postedBy: values.postedBy,
      updatedAt: values.postedAt,
    };
    switch (doc.docType) {
      case 'GR':
        await tx
          .update(goodsReceipts)
          .set({ ...common, status: 'POSTED', costingStatus: 'PENDING' })
          .where(eq(goodsReceipts.id, doc.docId));
        return;
      case 'BM':
        await tx
          .update(binMoves)
          .set({ ...common, status: 'POSTED' })
          .where(eq(binMoves.id, doc.docId));
        return;
      case 'ADJ':
        await tx
          .update(adjustments)
          .set({ ...common, status: 'POSTED' })
          .where(eq(adjustments.id, doc.docId));
        return;
      case 'ST':
        await tx
          .update(stocktakes)
          .set({ ...common, status: 'APPROVED' })
          .where(eq(stocktakes.id, doc.docId));
        return;
      case 'GI':
        await tx
          .update(goodsIssues)
          .set({ ...common, status: 'POSTED' })
          .where(eq(goodsIssues.id, doc.docId));
        return;
    }
  }

  /** Shipping stamps the shipped columns, receiving the received ones (ADR-0035). */
  private async finishTransfer(tx: Tx, doc: PostingDoc, values: DocStamp): Promise<void> {
    const stamp =
      doc.nextStatus === 'SHIPPED'
        ? {
            status: 'SHIPPED' as const,
            shippedAt: values.postedAt,
            shipDate: values.effectiveDate,
            shippedBy: values.postedBy,
          }
        : doc.nextStatus === 'RECEIVED'
          ? {
              status: 'RECEIVED' as const,
              receivedAt: values.postedAt,
              receiveDate: values.effectiveDate,
              receivedBy: values.postedBy,
            }
          : null;
    if (!stamp) throw new Error(`a transfer is not posted into ${doc.nextStatus}`);
    await tx
      .update(transfers)
      .set({
        ...stamp,
        ...(values.number === null ? {} : { number: values.number }),
        updatedAt: values.postedAt,
      })
      .where(eq(transfers.id, doc.docId));
  }

  private async lockBins(tx: Tx, movements: readonly Movement[]): Promise<Map<number, BinState>> {
    const ids = [...new Set(movements.map((movement) => movement.binId))].sort((a, b) => a - b);
    const states = new Map<number, BinState>();
    for (const part of chunks(ids)) {
      const { rows } = await tx.execute<{
        id: string;
        warehouse_id: string;
        code: string;
        status: string;
        archived: boolean;
        sellable: boolean;
      }>(sql`
        SELECT id, warehouse_id, code, status, archived_at IS NOT NULL AS archived, sellable
          FROM bins WHERE id IN (${sql.join(
            part.map((id) => sql`${id}`),
            sql`, `,
          )})
         ORDER BY id FOR SHARE`);
      for (const row of rows) {
        states.set(toId(row.id), {
          id: toId(row.id),
          warehouseId: toId(row.warehouse_id),
          code: row.code,
          status: row.status,
          archived: row.archived,
          sellable: row.sellable,
        });
      }
    }
    return states;
  }

  /**
   * Creates the empty balance rows (warehouse and bin, lot-less) of these products on one bin, in
   * the posting's own insert order, before any lock. A caller that locks balances before it posts
   * an inbound document (the POS shortfall, ADR-0173) calls this first: otherwise its posting would
   * insert a missing row after holding locks, and an inbound posting that inserted the same row
   * first while waiting for one of those locks would deadlock with it.
   */
  async ensureBalanceRows(
    tx: Tx,
    warehouseId: number,
    binId: number,
    productIds: readonly number[],
  ): Promise<void> {
    await this.insertCacheRows(
      tx,
      productIds.map((productId) => ({ warehouseId, binId, productId, lotId: null })),
    );
  }

  private async ensureCacheRows(tx: Tx, movements: readonly Movement[]): Promise<void> {
    // Every leg since ADR-0341: an outbound leg may take a balance below zero, so its rows must exist.
    await this.insertCacheRows(
      tx,
      movements.filter((movement) => !movement.qtyBase.isZero()),
    );
  }

  private async insertCacheRows(
    tx: Tx,
    inbound: readonly {
      warehouseId: number;
      binId: number;
      productId: number;
      lotId?: number | null;
    }[],
  ): Promise<void> {
    if (inbound.length === 0) return;
    const warehouseKeys = uniqueBy(inbound, (m) => wsKey(m.warehouseId, m.productId, m.lotId)).sort(
      byWarehouseKey,
    );
    for (const part of chunks(warehouseKeys)) {
      await tx.execute(sql`
        INSERT INTO warehouse_stock (warehouse_id, product_id, lot_id)
        SELECT * FROM (VALUES ${sql.join(
          part.map(
            (m) =>
              sql`(${m.warehouseId}::bigint, ${m.productId}::bigint, ${m.lotId ?? null}::bigint)`,
          ),
          sql`, `,
        )}) AS k (warehouse_id, product_id, lot_id)
        ON CONFLICT ON CONSTRAINT warehouse_stock_key DO NOTHING`);
    }
    const binKeys = uniqueBy(inbound, (m) =>
      bsKey(m.warehouseId, m.binId, m.productId, m.lotId),
    ).sort(byBinKey);
    for (const part of chunks(binKeys)) {
      await tx.execute(sql`
        INSERT INTO bin_stock (warehouse_id, bin_id, product_id, lot_id)
        SELECT * FROM (VALUES ${sql.join(
          part.map(
            (m) =>
              sql`(${m.warehouseId}::bigint, ${m.binId}::bigint, ${m.productId}::bigint, ${m.lotId ?? null}::bigint)`,
          ),
          sql`, `,
        )}) AS k (warehouse_id, bin_id, product_id, lot_id)
        ON CONFLICT ON CONSTRAINT bin_stock_key DO NOTHING`);
    }
  }

  /** The (warehouse, product, lot) keys of the lines' ACTIVE reservations, without a lock. */
  private async reservationKeys(
    tx: Tx,
    consume: ReservationConsume,
  ): Promise<{ warehouseId: number; productId: number; lotId: number | null }[]> {
    if (consume.docLineIds.length === 0) return [];
    const rows = await tx
      .selectDistinct({
        warehouseId: stockReservations.warehouseId,
        productId: stockReservations.productId,
        lotId: stockReservations.lotId,
      })
      .from(stockReservations)
      .where(
        and(
          eq(stockReservations.docType, consume.docType),
          idIn(stockReservations.docLineId, consume.docLineIds),
          eq(stockReservations.status, 'ACTIVE'),
        ),
      );
    return rows;
  }

  /**
   * Marks the lines' ACTIVE reservations CONSUMED (a line that moved stock out) or RELEASED (a line
   * picked at zero) and returns the quantity freed per locked warehouse row (ADR-0056 #6).
   */
  private async consumeReservations(
    tx: Tx,
    consume: ReservationConsume,
    movements: readonly Movement[],
    warehouseRows: ReadonlyMap<string, WarehouseRow>,
  ): Promise<Map<string, Decimal>> {
    const picked = [
      ...new Set(
        movements
          .filter((m) => m.docType === consume.docType && m.qtyBase.isNegative())
          .map((m) => m.docLineId),
      ),
    ];
    const { rows } = await tx.execute<{
      warehouse_id: string;
      product_id: string;
      lot_id: string | null;
      qty: string;
    }>(sql`
      WITH done AS (
        UPDATE stock_reservations
           SET status = CASE WHEN doc_line_id = ANY(${sql.param(picked)}::bigint[]) THEN 'CONSUMED' ELSE 'RELEASED' END,
               updated_at = now()
         WHERE doc_type = ${consume.docType}
           AND doc_line_id = ANY(${sql.param([...consume.docLineIds])}::bigint[])
           AND status = 'ACTIVE'
        RETURNING warehouse_id, product_id, lot_id, qty_base)
      SELECT warehouse_id::text, product_id::text, lot_id::text, sum(qty_base)::text AS qty
        FROM done GROUP BY warehouse_id, product_id, lot_id`);
    const freed = new Map<string, Decimal>();
    for (const row of rows) {
      const key = wsKey(toId(row.warehouse_id), toId(row.product_id), toInt(row.lot_id));
      if (!warehouseRows.has(key)) throw new Error(`reservation on an unlocked balance ${key}`);
      freed.set(key, new Decimal(row.qty));
    }
    return freed;
  }

  /** Locks warehouse balances NULL-safely in key order; outbound keys may have no row (insufficient). */
  private async lockWarehouseKeys(
    tx: Tx,
    keys: readonly { warehouseId: number; productId: number; lotId: number | null }[],
  ): Promise<Map<string, WarehouseRow>> {
    const unique = uniqueBy(keys, (k) => wsKey(k.warehouseId, k.productId, k.lotId)).sort(
      byWarehouseKey,
    );
    const locked = new Map<string, WarehouseRow>();
    for (const part of chunks(unique)) {
      const { rows } = await tx.execute<{
        id: string;
        warehouse_id: string;
        product_id: string;
        lot_id: string | null;
        on_hand: string;
        sellable_on_hand: string;
        avg_cost: string;
      }>(sql`
        SELECT ws.id, ws.warehouse_id, ws.product_id, ws.lot_id, ws.on_hand, ws.sellable_on_hand, ws.avg_cost
          FROM warehouse_stock ws
          JOIN (VALUES ${sql.join(
            part.map(
              (k) => sql`(${k.warehouseId}::bigint, ${k.productId}::bigint, ${k.lotId}::bigint)`,
            ),
            sql`, `,
          )}) AS k (warehouse_id, product_id, lot_id)
            ON ws.warehouse_id = k.warehouse_id AND ws.product_id = k.product_id
           AND ws.lot_id IS NOT DISTINCT FROM k.lot_id
         ORDER BY ws.warehouse_id, ws.product_id, ws.lot_id NULLS FIRST
           FOR UPDATE OF ws`);
      for (const row of rows) {
        const value: WarehouseRow = {
          id: toId(row.id),
          warehouseId: toId(row.warehouse_id),
          productId: toId(row.product_id),
          lotId: toInt(row.lot_id),
          onHand: new Decimal(row.on_hand),
          sellableOnHand: new Decimal(row.sellable_on_hand),
          avgCost: new Decimal(row.avg_cost),
        };
        locked.set(wsKey(value.warehouseId, value.productId, value.lotId), value);
      }
    }
    return locked;
  }

  private async lockBinRows(tx: Tx, movements: readonly Movement[]): Promise<Map<string, BinRow>> {
    const unique = uniqueBy(movements, (m) =>
      bsKey(m.warehouseId, m.binId, m.productId, m.lotId),
    ).sort(byBinKey);
    const locked = new Map<string, BinRow>();
    for (const part of chunks(unique)) {
      const { rows } = await tx.execute<{
        id: string;
        warehouse_id: string;
        bin_id: string;
        product_id: string;
        lot_id: string | null;
        on_hand: string;
      }>(sql`
        SELECT bs.id, bs.warehouse_id, bs.bin_id, bs.product_id, bs.lot_id, bs.on_hand
          FROM bin_stock bs
          JOIN (VALUES ${sql.join(
            part.map(
              (m) =>
                sql`(${m.warehouseId}::bigint, ${m.binId}::bigint, ${m.productId}::bigint, ${m.lotId ?? null}::bigint)`,
            ),
            sql`, `,
          )}) AS k (warehouse_id, bin_id, product_id, lot_id)
            ON bs.warehouse_id = k.warehouse_id AND bs.bin_id = k.bin_id AND bs.product_id = k.product_id
           AND bs.lot_id IS NOT DISTINCT FROM k.lot_id
         ORDER BY bs.warehouse_id, bs.bin_id, bs.product_id, bs.lot_id NULLS FIRST
           FOR UPDATE OF bs`);
      for (const row of rows) {
        const value: BinRow = {
          id: toId(row.id),
          warehouseId: toId(row.warehouse_id),
          binId: toId(row.bin_id),
          productId: toId(row.product_id),
          lotId: toInt(row.lot_id),
          onHand: new Decimal(row.on_hand),
        };
        locked.set(bsKey(value.warehouseId, value.binId, value.productId, value.lotId), value);
      }
    }
    return locked;
  }
}

/** The transaction's timestamp (`now()` is fixed for the whole transaction). */
async function transactionTime(tx: Tx): Promise<Date> {
  const { rows } = await tx.execute<{ now: string | Date }>(sql`SELECT now() AS now`);
  const value = rows[0]?.now;
  if (value === undefined) throw new Error('now() returned no row');
  return value instanceof Date ? value : new Date(value);
}

/** A transfer's receive taking a line out of TRANSIT (leg 3, ADR-0035 #4). */
/** The ledger's bin moves inside one warehouse: they touch no cost layer (ADR-0268). */
const BIN_MOVES: ReadonlySet<MovementType> = new Set<MovementType>([
  'PUTAWAY_OUT',
  'PUTAWAY_IN',
  'BIN_MOVE_OUT',
  'BIN_MOVE_IN',
  'PICK_OUT',
  'PICK_IN',
  'DISPATCH_OUT',
  'DISPATCH_IN',
]);

function isBinMove(movement: Pick<Movement, 'movementType'>): boolean {
  return BIN_MOVES.has(movement.movementType);
}

/** A cost layer as a posting holds it: loaded (with its id) or laid by this posting. */
interface LayerState extends CostLayer {
  id: number | null;
  warehouseId: number;
  productId: number;
  lotId: number | null;
  sourceDocId: number;
  qtyIn: Decimal;
  dirty: boolean;
}

/** What one outbound leg took from one layer: its inbound pair lays it down again. */
/**
 * The books' document of a ledger row: a goods issue's reversal rows are booked as a document of
 * their own (ADR-0117 #5).
 */
function bookDocKey(docType: string, docId: number, movementType: string): string {
  return `${docType}:${docId}${movementType === 'GOODS_ISSUE_REVERSAL' ? ':R' : ''}`;
}

interface Piece {
  receivedAt: Date;
  seq: number;
  unitCost: Decimal;
  qty: Decimal;
}

/** New layers order after every loaded one at the same instant (loaded layers order by id). */
const NEW_LAYER_SEQ = Number.MAX_SAFE_INTEGER / 2;

function newLayer(
  movement: Movement,
  receivedAt: Date,
  seq: number,
  unitCost: Decimal,
  qty: Decimal,
): LayerState {
  return {
    id: null,
    warehouseId: movement.warehouseId,
    productId: movement.productId,
    lotId: movement.lotId ?? null,
    receivedAt,
    seq,
    unitCost,
    qtyIn: qty,
    qtyLeft: qty,
    sourceDocType: movement.docType,
    sourceDocId: movement.docId,
    sourceDocLineId: movement.docLineId,
    dirty: true,
  };
}

function isTransitExit(movement: Movement): boolean {
  return (
    movement.docType === 'TR' && movement.movementType === 'TRANSFER_OUT' && movement.leg === 3
  );
}

/** Consecutive slices of at most CHUNK items, in the given order. */
function chunks<T>(items: readonly T[]): T[][] {
  const parts: T[][] = [];
  for (let start = 0; start < items.length; start += CHUNK) {
    parts.push(items.slice(start, start + CHUNK));
  }
  return parts;
}

interface StockKey {
  warehouseId: number;
  productId: number;
  lotId?: number | null;
}

/** The SQL lock order of warehouse balances: warehouse, product, lot with NULL first. */
function byWarehouseKey(a: StockKey, b: StockKey): number {
  return (
    a.warehouseId - b.warehouseId || a.productId - b.productId || (a.lotId ?? 0) - (b.lotId ?? 0)
  );
}

/** The SQL lock order of bin balances: warehouse, bin, product, lot with NULL first. */
function byBinKey(a: StockKey & { binId: number }, b: StockKey & { binId: number }): number {
  return (
    a.warehouseId - b.warehouseId ||
    a.binId - b.binId ||
    a.productId - b.productId ||
    (a.lotId ?? 0) - (b.lotId ?? 0)
  );
}

function uniqueBy<T>(items: readonly T[], key: (item: T) => string): T[] {
  const seen = new Map<string, T>();
  for (const item of items) if (!seen.has(key(item))) seen.set(key(item), item);
  return [...seen.values()];
}

/** Movements must belong to the posted documents and agree with the ledger's rules. */
function validateMovements(docs: readonly AnyPostingDoc[], movements: readonly Movement[]): void {
  const allowed = new Set(docs.map((doc) => `${doc.docType}:${doc.docId}`));
  for (const movement of movements) {
    if (!allowed.has(`${movement.docType}:${movement.docId}`)) {
      throw new Error(
        `movement of ${movement.docType} ${movement.docId} outside the posted documents`,
      );
    }
    const rule = MOVEMENT_TYPES[movement.movementType];
    if (movement.qtyBase.isZero()) throw new Error('a movement needs a quantity');
    const sign = movement.qtyBase.isNegative() ? -1 : 1;
    if (rule.sign !== 0 && sign !== rule.sign) {
      throw new Error(`${movement.movementType} has the wrong sign`);
    }
    if (!(rule.legs as readonly number[]).includes(movement.leg)) {
      throw new Error(`${movement.movementType} cannot use leg ${movement.leg}`);
    }
    if (
      !movement.enteredQty.gt(0) ||
      !movement.qtyBase.abs().equals(movement.enteredQty.times(movement.factorSnapshot))
    ) {
      throw new Error(`line ${movement.docLineId}: entered quantity × factor ≠ base quantity`);
    }
    if (movement.unitCost?.isNegative()) throw new Error('a unit cost is never negative');
  }
}
