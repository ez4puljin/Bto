import { Inject, Injectable } from '@nestjs/common';
import { inArray, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { invalid, notFound } from '../../../common/errors/app-error';
import { CatalogService } from '../../catalog';
import { type AuthContext, AuditService, OrgService } from '../../identity';
import { posHallSkips, posStockOutRules, type StockOutPeakWindow } from '../schema';

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const MAX_WINDOWS = 12;

export interface StockOutRulesInput {
  peakWindows: StockOutPeakWindow[];
  restockHours: number | null;
}

export interface StockOutRulesView extends StockOutRulesInput {
  warehouseId: number;
  warehouseName: string;
}

/** «HH:MM» as minutes since midnight. */
function minutes(value: string): number {
  return Number.parseInt(value.slice(0, 2), 10) * 60 + Number.parseInt(value.slice(3, 5), 10);
}

/** The windows as stored: days sorted and unique, «HH:MM» checked, start before end. */
export function cleanWindows(windows: readonly StockOutPeakWindow[]): StockOutPeakWindow[] {
  if (windows.length > MAX_WINDOWS) {
    throw invalid('peakWindows', 'max', `at most ${MAX_WINDOWS} windows`);
  }
  return windows.map((window, index) => {
    const days = [...new Set(window.days)].sort((a, b) => a - b);
    if (days.length === 0 || days.some((day) => !Number.isInteger(day) || day < 1 || day > 7)) {
      throw invalid(`peakWindows.${index}.days`, 'isoWeekdays', 'weekdays 1 (Monday) to 7');
    }
    if (!TIME.test(window.from) || !TIME.test(window.to)) {
      throw invalid(`peakWindows.${index}`, 'time', 'times as HH:MM');
    }
    if (minutes(window.from) >= minutes(window.to)) {
      throw invalid(`peakWindows.${index}.to`, 'afterFrom', 'the end comes after the start');
    }
    return { days, from: window.from, to: window.to };
  });
}

/**
 * «Тасарсан бараа» at the halls (ADR-0337): each hall's peak hours and restock deadline, and the
 * products no hall sells. Who answers for an outage is `PosStockDecisionsService`'s (ADR-0395).
 */
@Injectable()
export class PosStockOutsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly org: OrgService,
    private readonly audit: AuditService,
    private readonly catalog: CatalogService,
  ) {}

  /** Every active hall with its rules (empty where none are set). */
  async rules(): Promise<StockOutRulesView[]> {
    const halls = (await this.org.listWarehouses({ kind: 'STORE' })).filter(
      (warehouse) => warehouse.status === 'ACTIVE',
    );
    const rows = await this.db.select().from(posStockOutRules);
    return halls
      .map((hall) => {
        const row = rows.find((rule) => rule.warehouseId === hall.id);
        return {
          warehouseId: hall.id,
          warehouseName: hall.name,
          peakWindows: row?.peakWindows ?? [],
          restockHours: row?.restockHours ?? null,
        };
      })
      .sort((a, b) => a.warehouseName.localeCompare(b.warehouseName));
  }

  async setRules(ctx: AuthContext, warehouseId: number, input: StockOutRulesInput): Promise<void> {
    const warehouse = await this.org.getWarehouse(warehouseId);
    if (warehouse.kind !== 'STORE') {
      throw invalid('warehouseId', 'store', 'peak hours belong to a supermarket hall');
    }
    const peakWindows = cleanWindows(input.peakWindows);
    const restockHours = input.restockHours;
    if (
      restockHours !== null &&
      (!Number.isInteger(restockHours) || restockHours < 1 || restockHours > 720)
    ) {
      throw invalid('restockHours', 'range', '1 to 720 hours');
    }
    const values = { peakWindows, restockHours };
    await inTransaction(this.db, async (tx) => {
      await tx
        .insert(posStockOutRules)
        .values({ warehouseId, ...values, updatedBy: ctx.userId })
        .onConflictDoUpdate({
          target: posStockOutRules.warehouseId,
          set: { ...values, updatedBy: ctx.userId, updatedAt: sql`now()` },
        });
      await this.audit.record(tx, ctx, {
        action: 'UPDATE',
        entity: 'pos_stock_out_rules',
        entityId: warehouseId,
        after: values,
      });
    });
  }

  /**
   * «Заалд гаргахгүй» (ADR-0390): takes products no hall sells off «Заалд гараагүй», or puts them
   * back. Answers how many changed.
   */
  async setHallSkips(
    ctx: AuthContext,
    productIds: readonly number[],
    skip: boolean,
  ): Promise<number> {
    const ids = [...new Set(productIds)].sort((a, b) => a - b);
    const known = new Set((await this.catalog.getMany(ids)).map((product) => product.id));
    for (const id of ids) if (!known.has(id)) throw notFound('product', id);
    return inTransaction(this.db, async (tx) => {
      const changed = skip
        ? await tx
            .insert(posHallSkips)
            .values(ids.map((productId) => ({ productId, createdBy: ctx.userId })))
            .onConflictDoNothing({ target: posHallSkips.productId })
            .returning({ productId: posHallSkips.productId })
        : await tx
            .delete(posHallSkips)
            .where(inArray(posHallSkips.productId, ids))
            .returning({ productId: posHallSkips.productId });
      await this.audit.recordMany(
        tx,
        ctx,
        changed.flatMap(({ productId }) =>
          productId === null
            ? []
            : [
                {
                  action: 'UPDATE' as const,
                  entity: 'pos_hall_skips',
                  entityId: productId,
                  after: { skip },
                },
              ],
        ),
      );
      return changed.length;
    });
  }
}
