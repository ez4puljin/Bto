import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  ERKHET_STOCK_LIMITS,
  ERKHET_STOCK_LOCATIONS,
  type ErkhetOpeningFailure,
  type ErkhetStockDiffState,
} from '@tugeel/shared/erkhet';
import { lookupCandidates } from '@tugeel/shared/gtin';
import { Decimal } from '@tugeel/shared/money';
import { nameKey } from '@tugeel/shared/text';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { CodedError } from '../../../common/errors/coded-error';
import {
  ErkhetError,
  ErkhetGateway,
  ErkhetPageError,
  type ErkhetStockBalance,
  readStockReport,
} from '../../../integrations/erkhet';
import { CatalogImportService, type UnitInfo, UnitConversionService } from '../../catalog';
import { type Actor, OrgService } from '../../identity';
import { AdjustmentsService, BinsService } from '../../inventory';
import { type ErkhetStockSummary, erkhetStockRuns } from '../schema';
import { ErkhetSettingsFlowService } from './erkhet-settings-flow.service';
import {
  listedRows,
  planStockTieOut,
  type StockCorrection,
  type StockProduct,
} from './erkhet-stock-plan';

type RunRow = typeof erkhetStockRuns.$inferSelect;

class StockStop extends Error {
  constructor(
    readonly failure: ErkhetOpeningFailure,
    readonly detail: Record<string, string> = {},
  ) {
    super(`the Erkhet stock tie-out stopped: ${failure}`);
    this.name = 'StockStop';
  }
}

/** A product paired with Erkhet's item, with what posting it needs. */
interface Paired extends StockProduct {
  unit: UnitInfo | undefined;
}

/**
 * One run of the stock tie-out (ADR-0370), in the worker: reads Erkhet's stock report of the opening
 * day location by location (read-only report forms; the store's takes Erkhet about three minutes),
 * holds Bto's opening stock of each location's warehouse against it and, when the run corrects,
 * posts what differs as opening adjustments (OPENING up, OPENING_REVERSAL down) as the person who
 * started it. A repeat after a correction finds nothing to post.
 */
@Injectable()
export class ErkhetStockFlowService {
  private readonly logger = new Logger(ErkhetStockFlowService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly gateway: ErkhetGateway,
    private readonly signIn: ErkhetSettingsFlowService,
    private readonly catalog: CatalogImportService,
    private readonly units: UnitConversionService,
    private readonly org: OrgService,
    private readonly adjustments: AdjustmentsService,
    private readonly bins: BinsService,
  ) {}

  async execute(runId: number): Promise<{ status: string; failure?: ErkhetOpeningFailure }> {
    const [run] = await this.db
      .update(erkhetStockRuns)
      .set({ status: 'RUNNING', startedAt: sql`now()` })
      .where(
        and(eq(erkhetStockRuns.id, runId), inArray(erkhetStockRuns.status, ['QUEUED', 'RUNNING'])),
      )
      .returning();
    if (!run) return { status: 'SKIPPED' };
    try {
      if (run.correct && run.startedBy === null) throw new StockStop('NO_POSTER');
      const saved = await this.signIn.saved();
      if (saved.account === null) throw new StockStop(saved.failure);
      const client = this.gateway.clientFor(saved.account);
      await client.signIn();
      const balances: ErkhetStockBalance[] = [];
      for (const location of ERKHET_STOCK_LOCATIONS) {
        const read = readStockReport(await client.stockReport(location.value, run.openingDate));
        const stray = read.find((row) => row.location !== location.code);
        if (stray) {
          throw new StockStop('UNEXPECTED_REPORT', {
            location: location.code,
            found: stray.location,
          });
        }
        balances.push(...read);
      }
      await this.tieOut(run, balances);
      return { status: 'DONE' };
    } catch (error: unknown) {
      if (error instanceof StockStop) return this.fail(run.id, error.failure, error.detail);
      if (error instanceof ErkhetError) {
        this.logger.warn({ reason: error.reason, status: error.status }, error.message);
        return this.fail(run.id, error.reason);
      }
      if (error instanceof ErkhetPageError) {
        this.logger.warn({ runId }, error.message);
        return this.fail(run.id, 'UNEXPECTED_REPORT');
      }
      if (error instanceof CodedError) {
        const { code } = error as CodedError<string>;
        this.logger.warn({ runId, code }, 'inventory refused the stock tie-out correction');
        return this.fail(run.id, 'POSTING_REFUSED', { code });
      }
      this.logger.error({ runId, err: error }, 'the Erkhet stock tie-out failed');
      return this.fail(run.id, 'INTERNAL');
    }
  }

  private async tieOut(run: RunRow, balances: readonly ErkhetStockBalance[]): Promise<void> {
    const warehouses = await this.org.listWarehouses();
    const byCode = new Map(warehouses.map((row) => [row.code, row]));
    const warehouseOf = new Map<string, number | null>(
      ERKHET_STOCK_LOCATIONS.map((location) => [
        location.code,
        location.warehouse === null ? null : (byCode.get(location.warehouse)?.id ?? null),
      ]),
    );
    const warehouseIds = [...warehouseOf.values()].filter((id): id is number => id !== null);
    const kindOf = new Map(warehouses.map((row) => [row.id, row.kind]));
    const productOf = await this.pairing(balances);
    await inTransaction(this.db, async (tx) => {
      const openings = await this.adjustments.openingTotals(warehouseIds, tx);
      const productIds = [
        ...new Set([
          ...openings.map((row) => row.productId),
          ...balances.map(productOf).filter((id): id is number => id !== null),
        ]),
      ];
      const products = await this.products(productIds, tx);
      const plan = planStockTieOut({ balances, warehouseOf, productOf, products, openings });
      const correcting = run.correct && plan.corrections.length > 0;
      const documents = correcting
        ? await this.correct(tx, run, plan.corrections, products, kindOf)
        : [];
      const rows = plan.rows.map((row) =>
        correcting && row.state === 'FOUND' ? { ...row, state: 'CORRECTED' as const } : row,
      );
      const states: Partial<Record<ErkhetStockDiffState, number>> = {};
      for (const row of rows) states[row.state] = (states[row.state] ?? 0) + 1;
      const listed = listedRows(rows);
      const summary: ErkhetStockSummary = {
        date: run.openingDate,
        states,
        documents,
        rows: listed.rows,
        truncated: listed.truncated,
      };
      await tx
        .update(erkhetStockRuns)
        .set({ status: 'DONE', summary, activeSlot: null, finishedAt: sql`now()` })
        .where(eq(erkhetStockRuns.id, run.id));
    });
  }

  /**
   * Erkhet's item → Bto's product: its code as a SKU, else its code as a barcode (an old code kept
   * on the renewed product, owner 2026-12-07), else its name when exactly one active product bears
   * it (as the opening import paired them, 2026-12-07). A code or name two products share pairs none.
   */
  private async pairing(
    balances: readonly ErkhetStockBalance[],
  ): Promise<(balance: ErkhetStockBalance) => number | null> {
    const directory = await this.catalog.directory();
    const bySku = new Map(directory.map((row) => [row.sku, row.id]));
    const byName = new Map<string, number | null>();
    for (const row of directory) {
      if (row.status !== 'ACTIVE') continue;
      const key = nameKey(row.name);
      byName.set(key, byName.has(key) ? null : row.id);
    }
    const unpaired = [...new Set(balances.map((row) => row.itemCode))].filter(
      (code) => !bySku.has(code),
    );
    const keysOf = new Map(unpaired.map((code) => [code, lookupCandidates(code)]));
    const owners = await this.catalog.barcodeOwners([...keysOf.values()].flat());
    const byBarcode = new Map<string, number | null>();
    for (const [code, keys] of keysOf) {
      const ids = new Set(
        keys.flatMap((key) => {
          const owner = owners.get(key);
          return owner ? [owner.productId] : [];
        }),
      );
      if (ids.size > 0) byBarcode.set(code, ids.size === 1 ? ([...ids][0] ?? null) : null);
    }
    return (balance) => {
      const sku = bySku.get(balance.itemCode);
      if (sku !== undefined) return sku;
      if (byBarcode.has(balance.itemCode)) return byBarcode.get(balance.itemCode) ?? null;
      return byName.get(nameKey(balance.itemName)) ?? null;
    };
  }

  private async products(
    productIds: readonly number[],
    executor: Db | Tx,
  ): Promise<Map<number, Paired>> {
    const reference = await this.catalog.reference(executor);
    const fractional = new Map(reference.uoms.map((uom) => [uom.id, uom.fractional]));
    const found = await this.catalog.productsByIds(productIds, executor);
    const units = await this.units.baseUnits(productIds, executor);
    return new Map(
      found.map((product) => {
        const unit = units.get(product.id);
        return [
          product.id,
          {
            id: product.id,
            sku: product.sku,
            name: product.name,
            fractional: unit ? (fractional.get(unit.uomId) ?? false) : false,
            unit,
          },
        ];
      }),
    );
  }

  /** The FOUND rows as opening adjustments, per warehouse: one up, one down. Their numbers. */
  private async correct(
    tx: Tx,
    run: RunRow,
    corrections: readonly StockCorrection[],
    products: ReadonlyMap<number, Paired>,
    kindOf: ReadonlyMap<number, string>,
  ): Promise<string[]> {
    const actor: Actor = { kind: 'STAFF', userId: run.startedBy as number };
    const numbers: string[] = [];
    const warehouseIds = [...new Set(corrections.map((row) => row.warehouseId))];
    const allBins = await this.bins.ofWarehouses(warehouseIds, tx);
    const floorOf = new Map(
      allBins
        .filter((bin) => bin.isSystem && bin.type === 'SALESFLOOR')
        .map((bin) => [bin.warehouseId, bin.id]),
    );
    for (const warehouseId of warehouseIds) {
      let fallback: number | null =
        kindOf.get(warehouseId) === 'STORE' ? (floorOf.get(warehouseId) ?? null) : null;
      const binFor = async (correction: StockCorrection): Promise<number> => {
        if (correction.binId !== null) return correction.binId;
        fallback ??= (await this.bins.ensureNoShelfInTx(tx, actor, warehouseId)).id;
        return fallback;
      };
      for (const up of [true, false]) {
        const mine = corrections.filter(
          (row) => row.warehouseId === warehouseId && row.delta.gt(0) === up,
        );
        for (let start = 0; start < mine.length; start += ERKHET_STOCK_LIMITS.linesPerDocument) {
          const part = mine.slice(start, start + ERKHET_STOCK_LIMITS.linesPerDocument);
          const lines = [];
          for (const correction of part) {
            const unit = products.get(correction.productId)?.unit;
            if (!unit)
              throw new StockStop('POSTING_REFUSED', { product: `${correction.productId}` });
            lines.push({
              productId: correction.productId,
              productUnitId: unit.unitId,
              enteredQty: correction.delta.abs(),
              factorSnapshot: new Decimal(1),
              binId: await binFor(correction),
              unitCost: up ? correction.unitCost : null,
            });
          }
          const posted = await this.adjustments.postSystemInTx(tx, actor, {
            warehouseId,
            reason: up ? 'OPENING' : 'OPENING_REVERSAL',
            note: `Erkhet ${run.openingDate} #${run.id}`,
            lines,
          });
          numbers.push(posted.number);
        }
      }
    }
    return numbers;
  }

  private async fail(
    runId: number,
    failure: ErkhetOpeningFailure,
    detail: Record<string, string> = {},
  ): Promise<{ status: string; failure: ErkhetOpeningFailure }> {
    await this.db
      .update(erkhetStockRuns)
      .set({
        status: 'FAILED',
        failure,
        failureDetail: Object.keys(detail).length > 0 ? detail : null,
        activeSlot: null,
        finishedAt: sql`now()`,
      })
      .where(and(eq(erkhetStockRuns.id, runId), eq(erkhetStockRuns.status, 'RUNNING')));
    return { status: 'FAILED', failure };
  }
}
