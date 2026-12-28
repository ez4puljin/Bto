import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import {
  countRefreshExpected,
  countRefreshTakesByDefault,
  countShareNet,
  SELLABLE_BIN_TYPES,
  splitByPercent,
} from '@tugeel/shared/inventory';
import { Decimal, toWholeMnt } from '@tugeel/shared/money';
import { businessDate } from '@tugeel/shared/time';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid, notFound } from '../../../common/errors/app-error';
import { CatalogService, UnitConversionService } from '../../catalog';
import {
  actorUserId,
  AuditQueryService,
  type AuthContext,
  AuditService,
  ScopeService,
  UserNamesService,
} from '../../identity';
import {
  COUNT_PAYROLL_DEDUCTIONS,
  type CountPayrollDeductions,
  SALE_PRICE_READER,
  type SalePriceReader,
} from '../hooks';
import {
  binStock,
  bins,
  stockCountLines,
  stockCountRefreshDocs,
  stockCountRefreshLines,
  stockCountRefreshes,
  stockCountShares,
  stocktakeLines,
  stocktakes,
} from '../schema';
import { BinsService } from './bins.service';
import { carryIntoLaterCounts } from './count-carry';
import { ProductLocationsService } from './product-locations.service';
import {
  type CountRefreshCandidate,
  MAX_MOVEMENTS_PER_POST,
  type Movement,
  StockPostingService,
} from './stock-posting.service';

type HeaderRow = typeof stocktakes.$inferSelect;
type LineRow = typeof stockCountLines.$inferSelect;

const ZERO = new Decimal(0);
const REFRESHABLE: readonly HeaderRow['status'][] = ['COUNTING', 'REVIEW', 'APPROVED'];
/** At most this many documents in one refresh: the window lists them one by one. */
export const MAX_REFRESH_DOCS = 2000;

/** A document a refresh may take, with what it moved of each counted product. */
export interface CountRefreshDoc {
  docType: string;
  docId: number;
  number: string | null;
  postedAt: Date;
  effectiveDate: string;
  /** A receipt's delivery-note date. */
  docDate: string | null;
  /** The document's own day (ADR-0426): on or before the day the count is compared with. */
  day: string;
  throughLedgerId: number;
  qty: Decimal;
  takenByDefault: boolean;
  products: { productId: number; qty: Decimal }[];
}

export interface CountRefreshProduct {
  productId: number;
  sku: string;
  name: string;
  unitName: string;
  expectedQty: Decimal;
  countedQty: Decimal | null;
  /** Counted less expected before approval; what the count posted after it. */
  differenceQty: Decimal | null;
}

export interface CountRefreshPreview {
  approved: boolean;
  /** The business day the count was created: a receipt dated after it is not taken by default. */
  createdOn: string;
  /** The day whose closing balance the count is compared with: nothing is taken by default. */
  balanceDate: string | null;
  docs: CountRefreshDoc[];
  products: CountRefreshProduct[];
}

export interface CountRefreshInput {
  docs: readonly { docType: string; docId: number; throughLedgerId: number }[];
}

export interface CountRefreshResult {
  refreshId: number | null;
  /** Products whose expected quantity moved. */
  products: number;
  /** Of them, products whose posted correction changed (after approval). */
  posted: number;
}

export interface CountRefreshRecord {
  id: number;
  afterApproval: boolean;
  createdAt: Date;
  createdByName: string | null;
  sharesBefore: Decimal | null;
  sharesAfter: Decimal | null;
  lines: {
    productId: number;
    sku: string;
    name: string;
    unitName: string;
    countedQty: Decimal | null;
    expectedBefore: Decimal;
    expectedAfter: Decimal;
    differenceBefore: Decimal | null;
    differenceAfter: Decimal | null;
  }[];
  docs: { docType: string; docId: number; number: string | null; qty: Decimal }[];
}

export const COUNT_HISTORY_KINDS = [
  'CREATED',
  'STATUS',
  'COUNTED',
  'REASON',
  'LINE_SETTLEMENT',
  'DEFAULTS',
  'SENT_FOR',
  'RECOUNT',
  'APPROVED',
  'CANCELLED',
  'REFRESHED',
  'BALANCE_DATE',
  'POSTED_DATE',
  'EARLIER_COUNT',
  'ZEROED',
  'OTHER',
] as const;
export type CountHistoryKind = (typeof COUNT_HISTORY_KINDS)[number];

/** One thing that happened to a count, read from its audit rows (ADR-0372). */
export interface CountHistoryEvent {
  id: number;
  occurredAt: Date;
  actorName: string | null;
  kind: CountHistoryKind;
  productId: number | null;
  productName: string | null;
  /** STATUS, BALANCE_DATE, POSTED_DATE, COUNTED: the old and new value; REASON: the new text. */
  from: string | null;
  to: string | null;
  /** APPROVED: the number; REFRESHED, ZEROED: the refresh's id; EARLIER_COUNT: its number; SENT_FOR: the counter's name. */
  ref: string | null;
}

export interface CountHistory {
  events: CountHistoryEvent[];
  refreshes: CountRefreshRecord[];
}

interface HeldRow {
  binId: number;
  lotId: number | null;
  onHand: Decimal;
  sellable: boolean;
  active: boolean;
}

interface Change {
  line: LineRow;
  before: Decimal;
  after: Decimal;
}

interface Correction {
  line: LineRow;
  delta: Decimal;
  parts: { binId: number; lotId: number | null; expected: Decimal; qty: Decimal }[];
}

/**
 * «Үлдэгдэл шинэчлэх» on a product count (ADR-0372). A product's expected quantity is what the
 * warehouse held when it was first counted, or when the count's day closed (ADR-0405); documents posted after that which belong before the
 * count — a receipt entered late, a transfer missed — are taken into it. Before approval only the
 * expected quantity moves. After approval each changed product's correction is posted for the
 * change alone, under the count's own number: a product whose expected quantity did not move is
 * never touched again. Every refresh is kept with what it took and what each product was before.
 */
@Injectable()
export class StockCountRefreshService implements OnModuleInit {
  private salePrices: SalePriceReader | null = null;
  private payroll: CountPayrollDeductions | null = null;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly auditQuery: AuditQueryService,
    private readonly binsService: BinsService,
    private readonly catalog: CatalogService,
    private readonly locations: ProductLocationsService,
    private readonly posting: StockPostingService,
    private readonly scope: ScopeService,
    private readonly units: UnitConversionService,
    private readonly users: UserNamesService,
    private readonly moduleRef: ModuleRef,
  ) {}

  onModuleInit(): void {
    this.salePrices = this.optional<SalePriceReader>(SALE_PRICE_READER);
    this.payroll = this.optional<CountPayrollDeductions>(COUNT_PAYROLL_DEDUCTIONS);
  }

  private optional<T>(token: symbol): T | null {
    try {
      return this.moduleRef.get<T>(token, { strict: false });
    } catch {
      return null;
    }
  }

  // ───────────────────────────── the preview ─────────────────────────────

  /** The documents a refresh may take now, and the counted products they moved. */
  async preview(id: number): Promise<CountRefreshPreview> {
    const header = await this.header(this.db, id);
    assertRefreshable(header);
    const createdOn = businessDate(header.createdAt);
    const candidates = await this.posting.countRefreshCandidates(id);
    const docs = docsOf(candidates, createdOn, header.balanceDate !== null);
    const productIds = [...new Set(candidates.map((row) => row.productId))];
    const lines =
      productIds.length === 0
        ? []
        : await this.db
            .select()
            .from(stockCountLines)
            .where(
              and(
                eq(stockCountLines.stocktakeId, id),
                inArray(stockCountLines.productId, productIds),
              ),
            );
    const names = await this.productNames(this.db, productIds);
    const approved = header.status === 'APPROVED';
    return {
      approved,
      createdOn,
      balanceDate: header.balanceDate,
      docs,
      products: lines
        .filter((line) => line.expectedQty !== null)
        .map((line) => {
          const product = names.get(line.productId);
          return {
            productId: line.productId,
            sku: product?.sku ?? '',
            name: product?.name ?? '',
            unitName: product?.unitName ?? '',
            expectedQty: line.expectedQty ?? ZERO,
            countedQty: line.countedQty,
            differenceQty: approved
              ? (line.differenceQty ?? ZERO)
              : line.countedQty === null
                ? null
                : line.countedQty.minus(line.expectedQty ?? ZERO),
          };
        })
        .sort((a, b) => a.name.localeCompare(b.name, 'mn') || a.productId - b.productId),
    };
  }

  // ───────────────────────────── the refresh ─────────────────────────────

  async refresh(
    ctx: AuthContext,
    id: number,
    input: CountRefreshInput,
  ): Promise<CountRefreshResult> {
    if (input.docs.length > MAX_REFRESH_DOCS) {
      throw invalid('docs', 'arraySize', `at most ${MAX_REFRESH_DOCS} documents`);
    }
    const wanted = new Map<string, number>();
    for (const doc of input.docs) {
      if (!Number.isSafeInteger(doc.docId) || !Number.isSafeInteger(doc.throughLedgerId)) {
        throw invalid('docs', 'isInt', 'whole ids');
      }
      wanted.set(`${doc.docType}:${doc.docId}`, doc.throughLedgerId);
    }
    if (wanted.size === 0) throw invalid('docs', 'arrayNotEmpty', 'choose a document');

    return inTransaction(this.db, async (tx) => {
      const [header] = await tx
        .select()
        .from(stocktakes)
        .where(eq(stocktakes.id, id))
        .for('update');
      if (header?.kind !== 'PRODUCT') throw notFound('stocktake', id);
      this.scope.assertCanWriteWarehouse(ctx, header.warehouseId);
      assertRefreshable(header);

      // What the chosen documents moved, only up to the row the window showed for each.
      const taken = (await this.posting.countRefreshCandidates(id, tx, wanted)).filter((row) =>
        wanted.has(`${row.docType}:${row.docId}`),
      );
      if (taken.length === 0) return { refreshId: null, products: 0, posted: 0 };
      const byProduct = new Map<number, Decimal>();
      for (const row of taken) {
        byProduct.set(row.productId, (byProduct.get(row.productId) ?? ZERO).plus(row.qty));
      }
      const lines = await tx
        .select()
        .from(stockCountLines)
        .where(
          and(
            eq(stockCountLines.stocktakeId, id),
            inArray(stockCountLines.productId, [...byProduct.keys()]),
          ),
        )
        .orderBy(asc(stockCountLines.productId))
        .for('update');

      const changes: Change[] = [];
      for (const line of lines) {
        if (line.expectedQty === null) continue;
        const after = countRefreshExpected(line.expectedQty, byProduct.get(line.productId) ?? ZERO);
        if (after.eq(line.expectedQty)) continue;
        changes.push({ line, before: line.expectedQty, after });
      }
      const docs = docsOf(taken, businessDate(header.createdAt), header.balanceDate !== null);
      return this.apply(tx, ctx, header, changes, docs);
    });
  }

  /**
   * An approved count's products that nobody had counted, counted as none after it was posted
   * (owner 2026-12-26): each posts what it was compared with, under the count's own number and
   * day, and the employees' shares follow. The lines hold their count of zero already.
   */
  async postZeroed(
    tx: Tx,
    ctx: AuthContext,
    header: HeaderRow,
    lineIds: readonly number[],
  ): Promise<CountRefreshResult> {
    const lines = await tx
      .select()
      .from(stockCountLines)
      .where(
        and(eq(stockCountLines.stocktakeId, header.id), inArray(stockCountLines.id, [...lineIds])),
      )
      .orderBy(asc(stockCountLines.productId))
      .for('update');
    const changes = lines.map((line): Change => {
      const expected = line.expectedQty ?? ZERO;
      return { line, before: expected, after: expected };
    });
    return this.apply(tx, ctx, header, changes, [], true);
  }

  /** Keeps what moved each product, posts the corrections of an approved count, and records it. */
  private async apply(
    tx: Tx,
    ctx: AuthContext,
    header: HeaderRow,
    changes: readonly Change[],
    docs: readonly CountRefreshDoc[],
    zeroed = false,
  ): Promise<CountRefreshResult> {
    const id = header.id;
    const approved = header.status === 'APPROVED';
    // Worked out first: the refresh row is written once, whole, as the app may not update it.
    const corrections: Correction[] = [];
    const charged: number[] = [];
    const moves = changes.map((change) => {
      const { line } = change;
      const before = approved ? (line.differenceQty ?? ZERO) : null;
      const after =
        approved && line.countedQty !== null ? line.countedQty.minus(change.after) : before;
      if (before !== null && after !== null && !after.eq(before)) {
        corrections.push({ line, delta: after.minus(before), parts: [] });
        if (line.charged) charged.push(line.productId);
      }
      return { change, before, after };
    });
    // The refresh's place among this count's refreshes names its payroll source; the header
    // is locked, so two refreshes of one count never take the same place.
    const [{ n: earlier } = { n: 0 }] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(stockCountRefreshes)
      .where(eq(stockCountRefreshes.stocktakeId, id));
    const shares =
      approved && header.shareMonth !== null && corrections.length > 0
        ? await this.followShares(tx, ctx, header, earlier + 1, corrections, header.number)
        : null;

    const [refresh] = await tx
      .insert(stockCountRefreshes)
      .values({
        stocktakeId: id,
        afterApproval: approved,
        products: changes.length,
        sharesBefore: shares?.before ?? null,
        sharesAfter: shares?.after ?? null,
        createdBy: actorUserId(ctx),
      })
      .returning({ id: stockCountRefreshes.id });
    if (!refresh) throw new Error('stock count refresh was not created');

    for (const part of chunksOf(docs)) {
      await tx.insert(stockCountRefreshDocs).values(
        part.map((doc) => ({
          refreshId: refresh.id,
          stocktakeId: id,
          docType: doc.docType,
          docId: doc.docId,
          number: doc.number,
          throughLedgerId: doc.throughLedgerId,
          qty: doc.qty,
        })),
      );
    }

    for (const { change, before, after } of moves) {
      const { line } = change;
      await tx
        .update(stockCountLines)
        .set({
          expectedQty: change.after,
          ...(approved && after !== null ? { differenceQty: after } : {}),
          updatedAt: sql`now()`,
        })
        .where(eq(stockCountLines.id, line.id));
      await tx.insert(stockCountRefreshLines).values({
        refreshId: refresh.id,
        stocktakeId: id,
        productId: line.productId,
        countedQty: line.countedQty,
        expectedBefore: change.before,
        expectedAfter: change.after,
        differenceBefore: before,
        differenceAfter: after,
      });
    }

    if (corrections.length > 0) {
      await this.postCorrections(tx, ctx, header, refresh.id, corrections);
    }
    await this.audit.record(tx, ctx, {
      action: 'REFRESH',
      entity: 'stocktakes',
      entityId: id,
      after: {
        refreshId: refresh.id,
        afterApproval: approved,
        docs: docs.length,
        products: changes.length,
        posted: corrections.length,
        ...(zeroed ? { zeroed } : {}),
        ...(shares
          ? { sharesBefore: shares.before.toFixed(2), sharesAfter: shares.after.toFixed(2) }
          : {}),
        // A charge to a party made at approval is not redone by a refresh.
        ...(charged.length > 0 ? { chargedUnchanged: charged } : {}),
      },
    });
    return { refreshId: refresh.id, products: changes.length, posted: corrections.length };
  }

  /** Posts each changed product's correction for the change alone (ADR-0372). */
  private async postCorrections(
    tx: Tx,
    ctx: AuthContext,
    header: HeaderRow,
    refreshId: number,
    corrections: Correction[],
  ): Promise<string | null> {
    const productIds = corrections.map((item) => item.line.productId);
    const held = await this.heldIn(tx, header.warehouseId, productIds);
    const fixed = await this.locations.defaultBinOf(header.warehouseId, productIds, tx);
    let receiving: number | null = null;
    const receivingBin = async () =>
      (receiving ??= (await this.binsService.systemBin(header.warehouseId, 'RECEIVING', tx)).id);

    for (const item of corrections) {
      const rows = held.get(item.line.productId) ?? [];
      const parts = new Map<string, Correction['parts'][number]>();
      const add = (binId: number, lotId: number | null, qty: Decimal) => {
        const key = `${binId}:${lotId ?? ''}`;
        const there = rows.find((row) => row.binId === binId && row.lotId === lotId);
        const part = parts.get(key) ?? { binId, lotId, expected: there?.onHand ?? ZERO, qty: ZERO };
        part.qty = part.qty.plus(qty);
        parts.set(key, part);
      };
      if (item.delta.gt(0)) {
        const shelf = [...rows]
          .filter((row) => row.sellable && row.active)
          .sort((a, b) => b.onHand.comparedTo(a.onHand) || a.binId - b.binId)[0];
        add(
          fixed.get(item.line.productId) ?? shelf?.binId ?? (await receivingBin()),
          null,
          item.delta,
        );
      } else {
        let left = item.delta.abs();
        const ordered = rows
          .filter((row) => row.onHand.gt(0))
          .sort(
            (a, b) =>
              (a.sellable === b.sellable ? 0 : a.sellable ? -1 : 1) ||
              b.onHand.comparedTo(a.onHand) ||
              a.binId - b.binId,
          );
        for (const row of ordered) {
          if (left.isZero()) break;
          const take = Decimal.min(left, row.onHand);
          add(row.binId, row.lotId, take.negated());
          left = left.minus(take);
        }
        // Negative stock is allowed (owner 2026-12-11): what the shelves lack leaves the usual one.
        if (left.gt(0)) {
          add(
            fixed.get(item.line.productId) ?? ordered[0]?.binId ?? (await receivingBin()),
            null,
            left.negated(),
          );
        }
      }
      item.parts = [...parts.values()].filter((part) => !part.qty.isZero());
    }

    const rows = corrections.flatMap((item) =>
      item.parts.map((part) => {
        const expected = part.expected.lt(0) ? ZERO : part.expected;
        const counted = expected.plus(part.qty);
        return {
          stocktakeId: header.id,
          binId: part.binId,
          productId: item.line.productId,
          lotId: part.lotId,
          expectedQty: expected,
          countedQty: counted.lt(0) ? ZERO : counted,
          countedAt: sql`now()`,
          refreshId,
        };
      }),
    );
    const rowIds = new Map<string, number>();
    for (const part of chunksOf(rows)) {
      const inserted = await tx.insert(stocktakeLines).values(part).returning({
        id: stocktakeLines.id,
        binId: stocktakeLines.binId,
        productId: stocktakeLines.productId,
        lotId: stocktakeLines.lotId,
      });
      for (const row of inserted) {
        rowIds.set(`${row.binId}:${row.productId}:${row.lotId ?? ''}`, row.id);
      }
    }
    const baseUnits = await this.units.baseUnits(productIds, tx);
    const movements: Movement[] = corrections.flatMap((item) => {
      const unit = baseUnits.get(item.line.productId);
      if (!unit) throw new Error(`product ${item.line.productId} has no base unit`);
      return item.parts.map((part) => {
        const docLineId = rowIds.get(`${part.binId}:${item.line.productId}:${part.lotId ?? ''}`);
        if (docLineId === undefined) throw new Error('count refresh row is missing');
        return {
          docType: 'ST',
          docId: header.id,
          docLineId,
          movementType: 'COUNT_CORRECTION',
          leg: 1,
          warehouseId: header.warehouseId,
          binId: part.binId,
          productId: item.line.productId,
          lotId: part.lotId,
          qtyBase: part.qty,
          enteredQty: part.qty.abs(),
          productUnitId: unit.unitId,
          factorSnapshot: unit.factorToBase,
        };
      });
    });
    if (movements.length > MAX_MOVEMENTS_PER_POST) {
      throw invalid('docs', 'max', `at most ${MAX_MOVEMENTS_PER_POST} corrections in one refresh`);
    }
    const result = await this.posting.post(tx, ctx, {
      docs: [
        {
          docType: 'ST',
          docId: header.id,
          expectedStatus: 'APPROVED',
          nextStatus: 'APPROVED',
          partial: true,
        },
      ],
      movements,
      ...(header.balanceDate === null ? {} : { effectiveDate: header.balanceDate }),
    });
    await carryIntoLaterCounts(
      tx,
      ctx,
      this.audit,
      header,
      header.number ?? '',
      new Map(corrections.map((item) => [item.line.productId, item.delta])),
    );
    return result.numbers.get(header.id) ?? header.number;
  }

  /**
   * ADR-0369 after a refresh: the shortage and the surplus move by the changed products alone, at
   * today's selling price; the employees' parts are split again by the same percents. A rise is
   * deducted from the same month's pay; a fall is kept on the share (`deducted` above `amount`)
   * for the accountant, as payroll takes no credit from a count.
   */
  private async followShares(
    tx: Tx,
    ctx: AuthContext,
    header: HeaderRow,
    place: number,
    corrections: readonly Correction[],
    number: string | null,
  ): Promise<{ before: Decimal; after: Decimal } | null> {
    const month = header.shareMonth;
    if (month === null) return null;
    const items = corrections.filter((item) => !item.line.settleOwn);
    const shortageBefore = header.shareShortage ?? ZERO;
    const surplusBefore = header.shareSurplus ?? ZERO;
    const before = countShareNet(shortageBefore, surplusBefore);
    if (items.length === 0) return null;
    if (!this.salePrices) {
      throw new AppError('PRICE_MISSING', 'no price reader is bound', { productId: null });
    }
    const prices = await this.salePrices.warehousePricesInTx(
      tx,
      items.map((item) => item.line.productId),
      businessDate(),
    );
    let shortage = shortageBefore;
    let surplus = surplusBefore;
    for (const item of items) {
      const price = prices.get(item.line.productId);
      if (!price) {
        const [product] = await this.catalog.getMany([item.line.productId], tx);
        throw new AppError('PRICE_MISSING', `product ${item.line.productId} has no sale price`, {
          productId: item.line.productId,
          product: product?.name ?? '',
          sku: product?.sku ?? '',
        });
      }
      const old = item.line.differenceQty ?? ZERO;
      const next = old.plus(item.delta);
      for (const [delta, sign] of [
        [old, -1],
        [next, 1],
      ] as const) {
        const amount = toWholeMnt(price.times(delta.abs())).times(sign);
        if (delta.lt(0)) shortage = shortage.plus(amount);
        else if (delta.gt(0)) surplus = surplus.plus(amount);
      }
    }
    if (shortage.lt(0)) shortage = ZERO;
    if (surplus.lt(0)) surplus = ZERO;
    const after = countShareNet(shortage, surplus);
    const people = await tx
      .select()
      .from(stockCountShares)
      .where(eq(stockCountShares.stocktakeId, header.id))
      .orderBy(asc(stockCountShares.id))
      .for('update');
    const parts = splitByPercent(
      after,
      people.map((row) => row.percent),
    );
    const rises: { userId: number; amount: string }[] = [];
    for (const [index, row] of people.entries()) {
      const amount = parts[index] ?? ZERO;
      let deducted = row.deducted ?? row.amount;
      if (amount.gt(deducted)) {
        rises.push({ userId: row.userId, amount: amount.minus(deducted).toFixed(2) });
        deducted = amount;
      }
      await tx
        .update(stockCountShares)
        .set({ amount, deducted: deducted.eq(amount) ? null : deducted })
        .where(eq(stockCountShares.id, row.id));
    }
    await tx
      .update(stocktakes)
      .set({ shareShortage: shortage, shareSurplus: surplus })
      .where(eq(stocktakes.id, header.id));
    if (rises.length > 0) {
      if (!this.payroll) throw new Error('no payroll deduction sink is bound');
      await this.payroll.recordInTx(tx, ctx, {
        sourceKey: `count:${header.id}:shares:refresh:${place}`,
        sourceReference: number || `count:${header.id}`,
        month,
        allocations: rises,
      });
    }
    return { before, after };
  }

  // ───────────────────────────── the history ─────────────────────────────

  /** Everything recorded on a count, newest first, with each refresh in full (ADR-0372). */
  async history(id: number): Promise<CountHistory> {
    await this.header(this.db, id);
    const rows: Awaited<ReturnType<AuditQueryService['entriesOf']>>['data'] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 10; page += 1) {
      const result = await this.auditQuery.entriesOf({
        targets: [{ entity: 'stocktakes', ids: [id] }],
        limit: 100,
        ...(cursor === undefined ? {} : { cursor }),
      });
      rows.push(...result.data);
      if (!result.nextCursor) break;
      cursor = result.nextCursor;
    }
    const refreshRows = await this.db
      .select()
      .from(stockCountRefreshes)
      .where(eq(stockCountRefreshes.stocktakeId, id))
      .orderBy(desc(stockCountRefreshes.id));
    const refreshIds = refreshRows.map((row) => row.id);
    const lineRows =
      refreshIds.length === 0
        ? []
        : await this.db
            .select()
            .from(stockCountRefreshLines)
            .where(inArray(stockCountRefreshLines.refreshId, refreshIds))
            .orderBy(asc(stockCountRefreshLines.id));
    const docRows =
      refreshIds.length === 0
        ? []
        : await this.db
            .select()
            .from(stockCountRefreshDocs)
            .where(inArray(stockCountRefreshDocs.refreshId, refreshIds))
            .orderBy(asc(stockCountRefreshDocs.id));

    const events = rows.map((row) => eventOf(row));
    const productIds = [
      ...new Set([
        ...events.flatMap((event) => (event.productId === null ? [] : [event.productId])),
        ...lineRows.map((row) => row.productId),
      ]),
    ];
    const products = await this.productNames(this.db, productIds);
    const staff = [
      ...rows.flatMap((row) =>
        row.actorKind === 'STAFF' && row.actorId !== null ? [row.actorId] : [],
      ),
      ...refreshRows.flatMap((row) => (row.createdBy === null ? [] : [row.createdBy])),
      ...events.flatMap((event) =>
        event.kind === 'SENT_FOR' && event.ref !== null ? [Number.parseInt(event.ref, 10)] : [],
      ),
    ];
    const names = await this.users.namesOf([...new Set(staff)]);
    return {
      events: events.map((event, index) => {
        const row = rows[index];
        return {
          ...event,
          actorName:
            row?.actorId === null || row?.actorId === undefined
              ? (row?.actorLabel ?? null)
              : (names.get(row.actorId) ?? row.actorUsername ?? null),
          productName:
            event.productId === null ? null : (products.get(event.productId)?.name ?? null),
          ref:
            event.kind === 'SENT_FOR' && event.ref !== null
              ? (names.get(Number.parseInt(event.ref, 10)) ?? null)
              : event.ref,
        };
      }),
      refreshes: refreshRows.map((row) => ({
        id: row.id,
        afterApproval: row.afterApproval,
        createdAt: row.createdAt,
        createdByName: row.createdBy === null ? null : (names.get(row.createdBy) ?? null),
        sharesBefore: row.sharesBefore,
        sharesAfter: row.sharesAfter,
        lines: lineRows
          .filter((line) => line.refreshId === row.id)
          .map((line) => {
            const product = products.get(line.productId);
            return {
              productId: line.productId,
              sku: product?.sku ?? '',
              name: product?.name ?? '',
              unitName: product?.unitName ?? '',
              countedQty: line.countedQty,
              expectedBefore: line.expectedBefore,
              expectedAfter: line.expectedAfter,
              differenceBefore: line.differenceBefore,
              differenceAfter: line.differenceAfter,
            };
          }),
        docs: docRows
          .filter((doc) => doc.refreshId === row.id)
          .map((doc) => ({
            docType: doc.docType,
            docId: doc.docId,
            number: doc.number,
            qty: doc.qty,
          })),
      })),
    };
  }

  // ───────────────────────────── helpers ─────────────────────────────

  private async header(executor: Db | Tx, id: number): Promise<HeaderRow> {
    const [row] = await executor.select().from(stocktakes).where(eq(stocktakes.id, id));
    if (row?.kind !== 'PRODUCT') throw notFound('stocktake', id);
    return row;
  }

  private async productNames(
    executor: Db | Tx,
    productIds: readonly number[],
  ): Promise<Map<number, { sku: string; name: string; unitName: string }>> {
    const result = new Map<number, { sku: string; name: string; unitName: string }>();
    for (const part of chunksOf(productIds)) {
      for (const product of await this.catalog.getMany(part, executor)) {
        result.set(product.id, {
          sku: product.sku,
          name: product.name,
          unitName: product.baseUnit.uomName,
        });
      }
    }
    return result;
  }

  /** The shelves that hold the products now, by product. */
  private async heldIn(
    tx: Tx,
    warehouseId: number,
    productIds: readonly number[],
  ): Promise<Map<number, HeldRow[]>> {
    const held = new Map<number, HeldRow[]>();
    const sellable: readonly string[] = SELLABLE_BIN_TYPES;
    for (const part of chunksOf(productIds)) {
      const rows = await tx
        .select({
          productId: binStock.productId,
          binId: binStock.binId,
          lotId: binStock.lotId,
          onHand: binStock.onHand,
          type: bins.type,
          status: bins.status,
        })
        .from(binStock)
        .innerJoin(bins, eq(bins.id, binStock.binId))
        .where(
          and(
            eq(binStock.warehouseId, warehouseId),
            inArray(binStock.productId, part),
            sql`${binStock.onHand} <> 0`,
            isNull(bins.archivedAt),
          ),
        );
      for (const row of rows) {
        const list = held.get(row.productId) ?? [];
        list.push({
          binId: row.binId,
          lotId: row.lotId,
          onHand: row.onHand,
          sellable: sellable.includes(row.type),
          active: row.status === 'ACTIVE',
        });
        held.set(row.productId, list);
      }
    }
    return held;
  }
}

function assertRefreshable(header: HeaderRow): void {
  if (REFRESHABLE.includes(header.status)) return;
  throw new AppError('DOC_STATE_INVALID', `stock count ${header.id} is ${header.status}`, {
    status: header.status,
  });
}

/**
 * The candidates by document, oldest first, each with its products. On a count compared with a
 * day's closing balance (ADR-0405) every one of them was posted after that day, though it belongs to
 * it or to an earlier one (ADR-0426): none is taken unasked.
 */
function docsOf(
  rows: readonly CountRefreshCandidate[],
  createdOn: string,
  dated: boolean,
): CountRefreshDoc[] {
  const docs = new Map<string, CountRefreshDoc>();
  for (const row of rows) {
    const key = `${row.docType}:${row.docId}`;
    const doc: CountRefreshDoc = docs.get(key) ?? {
      docType: row.docType,
      docId: row.docId,
      number: row.number,
      postedAt: row.postedAt,
      effectiveDate: row.effectiveDate,
      docDate: row.docDate,
      day: row.day,
      throughLedgerId: row.throughId,
      qty: ZERO,
      takenByDefault: !dated && countRefreshTakesByDefault(row.docType, row.docDate, createdOn),
      products: [],
    };
    doc.qty = doc.qty.plus(row.qty);
    doc.throughLedgerId = Math.max(doc.throughLedgerId, row.throughId);
    if (row.postedAt > doc.postedAt) doc.postedAt = row.postedAt;
    if (row.effectiveDate > doc.effectiveDate) doc.effectiveDate = row.effectiveDate;
    doc.products.push({ productId: row.productId, qty: row.qty });
    docs.set(key, doc);
  }
  return [...docs.values()].sort((a, b) => a.throughLedgerId - b.throughLedgerId);
}

type AuditLike = { action: string; before: unknown; after: unknown };

const field = (value: unknown, key: string): unknown =>
  value !== null && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined;

const text = (value: unknown): string | null => {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return null;
};

/** An audit row of a count as an event of its history. */
export function eventOf(row: AuditLike & { id: number; occurredAt: Date }): CountHistoryEvent {
  const base: CountHistoryEvent = {
    id: row.id,
    occurredAt: row.occurredAt,
    actorName: null,
    kind: 'OTHER',
    productId: null,
    productName: null,
    from: null,
    to: null,
    ref: null,
  };
  const after = row.after;
  const before = row.before;
  const productId = field(after, 'productId') ?? field(before, 'productId');
  const product =
    typeof productId === 'number'
      ? productId
      : typeof productId === 'string'
        ? Number.parseInt(productId, 10)
        : null;
  switch (row.action) {
    case 'CREATE':
      return { ...base, kind: 'CREATED', to: text(field(after, 'products')) };
    case 'CANCEL':
      return { ...base, kind: 'CANCELLED' };
    case 'POST':
      return {
        ...base,
        kind: 'APPROVED',
        ref: text(field(after, 'number')),
        to: text(field(after, 'corrections')),
      };
    case 'REFRESH':
      return {
        ...base,
        kind: field(after, 'zeroed') === true ? 'ZEROED' : 'REFRESHED',
        ref: text(field(after, 'refreshId')),
        to: text(field(after, 'products')),
      };
  }
  if (field(after, 'status') !== undefined) {
    return {
      ...base,
      kind: 'STATUS',
      from: text(field(before, 'status')),
      to: text(field(after, 'status')),
    };
  }
  if (field(after, 'countedQty') !== undefined) {
    return {
      ...base,
      kind: 'COUNTED',
      productId: product,
      from: text(field(before, 'countedQty')),
      to: text(field(after, 'countedQty')),
    };
  }
  if (field(after, 'reason') !== undefined) {
    return { ...base, kind: 'REASON', productId: product, to: text(field(after, 'reason')) };
  }
  if (field(after, 'settlement') !== undefined) {
    return { ...base, kind: 'LINE_SETTLEMENT', productId: product };
  }
  // Not the creation, whose row holds the whole header.
  if (field(after, 'balanceDate') !== undefined) {
    return {
      ...base,
      kind: 'BALANCE_DATE',
      from: text(field(before, 'balanceDate')),
      to: text(field(after, 'balanceDate')),
    };
  }
  // ADR-0407: a count posted before that decision moved to its own day.
  if (field(after, 'effectiveDate') !== undefined) {
    return {
      ...base,
      kind: 'POSTED_DATE',
      from: text(field(before, 'effectiveDate')),
      to: text(field(after, 'effectiveDate')),
    };
  }
  if (field(after, 'earlierCount') !== undefined) {
    return {
      ...base,
      kind: 'EARLIER_COUNT',
      ref: text(field(after, 'earlierCount')),
      to: text(field(after, 'products')),
    };
  }
  if (field(after, 'surplus') !== undefined) return { ...base, kind: 'DEFAULTS' };
  if (field(after, 'sentSessionOf') !== undefined) {
    return { ...base, kind: 'SENT_FOR', ref: text(field(after, 'sentSessionOf')) };
  }
  if (field(after, 'recountAt') !== undefined) return { ...base, kind: 'RECOUNT' };
  return base;
}

function chunksOf<T>(items: readonly T[], size = 1000): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    result.push(items.slice(index, index + size));
  }
  return result;
}
