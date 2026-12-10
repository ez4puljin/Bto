import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  ERKHET_HELD_BACK_CATEGORY,
  ERKHET_LIMITS,
  ERKHET_LIST_PATHS,
  type ErkhetFailure,
} from '@tugeel/shared/erkhet';
import { nameKey } from '@tugeel/shared/text';
import { businessDate } from '@tugeel/shared/time';
import { and, eq, inArray, lt, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { ErkhetError, ErkhetGateway } from '../../../integrations/erkhet';
import { CatalogImportService } from '../../catalog';
import { systemActor } from '../../identity';
import { CustomerCategoriesService, CustomersService, SuppliersService } from '../../partners';
import { ProductPricesService } from '../../pricing';
import {
  type ErkhetAutoSummary,
  type ErkhetDetailsSummary,
  type ErkhetRunSummary,
  erkhetSyncItems,
  erkhetSyncRuns,
} from '../schema';
import { ErkhetApplyService } from './erkhet-apply.service';
import {
  compareCustomers,
  compareProducts,
  type ErkhetPair,
  type FoundItem,
  itemLookupKeys,
} from './erkhet-compare';
import { ErkhetDetailsService } from './erkhet-details.service';
import { ErkhetSettingsFlowService } from './erkhet-settings-flow.service';
import {
  ErkhetFileError,
  type ErkhetItemRow,
  readErkhetCustomers,
  readErkhetItems,
} from './erkhet-sheets';

const INSERT_CHUNK = 500;

/**
 * One check, in the worker (ADR-0203 #5): signs in to Erkhet and downloads its two lists with no
 * transaction open, reads Bto's side through the owning modules, compares, and writes the rows
 * that differ in one transaction. Nothing is written to Erkhet. After the night's check the full
 * sync brings Bto to Erkhet (ADR-0277) through `ErkhetApplyService`, and its counts join the run's.
 *
 * pg-boss delivers at least once: a check that already ended is left alone, and one found RUNNING
 * (its worker died) simply runs again, since it writes nothing before its last transaction.
 */
@Injectable()
export class ErkhetRunFlowService {
  private readonly logger = new Logger('Erkhet');

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly gateway: ErkhetGateway,
    private readonly settings: ErkhetSettingsFlowService,
    private readonly customers: CustomersService,
    private readonly suppliers: SuppliersService,
    private readonly categories: CustomerCategoriesService,
    private readonly catalog: CatalogImportService,
    private readonly prices: ProductPricesService,
    private readonly applier: ErkhetApplyService,
    private readonly details: ErkhetDetailsService,
  ) {}

  /**
   * `full`: a check started by «Бүгдийг тааруулах» (ADR-0291 #5) brings Bto to Erkhet afterwards as
   * the night's check does; any other check started by hand changes nothing.
   */
  async execute(runId: number, full = false): Promise<{ status: string; failure?: ErkhetFailure }> {
    const [claimed] = await this.db
      .update(erkhetSyncRuns)
      .set({ status: 'RUNNING', startedAt: sql`now()` })
      .where(
        and(eq(erkhetSyncRuns.id, runId), inArray(erkhetSyncRuns.status, ['QUEUED', 'RUNNING'])),
      )
      .returning({ id: erkhetSyncRuns.id, trigger: erkhetSyncRuns.trigger });
    if (!claimed) return { status: 'SKIPPED' };
    try {
      const found = await this.compare();
      if ('failure' in found) return await this.fail(runId, found.failure);
      await this.finish(runId, found.items, found.summary);
      if (claimed.trigger === 'NIGHTLY' || full) {
        const summary = await this.syncAll(runId, found.summary);
        await this.fillDetails(runId, summary, found.pairs, found.erkhetItems);
      }
      return { status: 'DONE' };
    } catch (error: unknown) {
      this.logger.error({ runId, err: error }, 'the Erkhet check failed');
      return this.fail(runId, 'INTERNAL');
    }
  }

  private async compare(): Promise<
    | {
        items: FoundItem[];
        summary: ErkhetRunSummary;
        pairs: ErkhetPair[];
        erkhetItems: ErkhetItemRow[];
      }
    | { failure: ErkhetFailure }
  > {
    const saved = await this.settings.saved();
    if (saved.account === null) return { failure: saved.failure };

    let itemFile: Buffer;
    let customerFile: Buffer;
    try {
      const client = this.gateway.clientFor(saved.account);
      await client.signIn();
      itemFile = (await client.list(ERKHET_LIST_PATHS.items)).data;
      customerFile = (await client.list(ERKHET_LIST_PATHS.customers)).data;
    } catch (error: unknown) {
      if (!(error instanceof ErkhetError)) throw error;
      this.logger.warn({ reason: error.reason, status: error.status }, error.message);
      return { failure: error.reason };
    }

    let erkhetItems: Awaited<ReturnType<typeof readErkhetItems>>;
    let erkhetCustomers: Awaited<ReturnType<typeof readErkhetCustomers>>;
    try {
      erkhetItems = await readErkhetItems(itemFile);
      erkhetCustomers = await readErkhetCustomers(customerFile);
    } catch (error: unknown) {
      if (!(error instanceof ErkhetFileError)) throw error;
      this.logger.warn(error.message);
      return { failure: 'UNEXPECTED_FILE' };
    }

    const btoCustomers = await this.customers.directory();
    const categories = await this.categories.findByNames([
      ...erkhetCustomers.map((row) => row.groupName).filter(Boolean),
      ERKHET_HELD_BACK_CATEGORY,
    ]);
    const categoryByKey = new Map(categories.map((category) => [category.nameKey, category]));
    const heldBack = categoryByKey.get(nameKey(ERKHET_HELD_BACK_CATEGORY));
    const customers = compareCustomers(
      erkhetCustomers,
      btoCustomers,
      (groupName) => {
        const category = categoryByKey.get(nameKey(groupName));
        return category ? { id: category.id, active: category.active } : null;
      },
      heldBack ? { id: heldBack.id, active: heldBack.active } : null,
      new Set((await this.suppliers.allBrief()).map((supplier) => supplier.code)),
    );

    const btoProducts = await this.catalog.directory();
    const owners = await this.catalog.barcodeOwners(itemLookupKeys(erkhetItems));
    const terms = await this.prices.inForce(
      btoProducts.map((product) => product.id),
      businessDate(),
    );
    const products = compareProducts(
      erkhetItems,
      btoProducts,
      new Map([...owners].map(([key, owner]) => [key, owner.productId])),
      new Map([...terms].map(([productId, term]) => [productId, term.warehousePrice])),
    );

    return {
      items: [...customers.items, ...products.items],
      summary: { customers: customers.summary, products: products.summary },
      pairs: products.pairs,
      erkhetItems,
    };
  }

  private async finish(runId: number, items: FoundItem[], summary: ErkhetRunSummary) {
    await inTransaction(this.db, async (tx) => {
      // A second delivery of the job finds the first one's rows: they are written once.
      await tx.delete(erkhetSyncItems).where(eq(erkhetSyncItems.runId, runId));
      for (let start = 0; start < items.length; start += INSERT_CHUNK) {
        await tx
          .insert(erkhetSyncItems)
          .values(items.slice(start, start + INSERT_CHUNK).map((item) => ({ runId, ...item })));
      }
      await tx
        .update(erkhetSyncRuns)
        .set({
          status: 'DONE',
          activeSlot: null,
          finishedAt: sql`now()`,
          summary,
          itemCount: items.length,
        })
        .where(eq(erkhetSyncRuns.id, runId));
      // Only the last few checks keep their rows; older ones keep their counts.
      const kept = await tx
        .select({ id: erkhetSyncRuns.id })
        .from(erkhetSyncRuns)
        .where(eq(erkhetSyncRuns.status, 'DONE'))
        .orderBy(sql`${erkhetSyncRuns.id} DESC`)
        .limit(ERKHET_LIMITS.keptRuns);
      const oldest = kept[kept.length - 1]?.id;
      if (kept.length === ERKHET_LIMITS.keptRuns && oldest !== undefined) {
        await tx.delete(erkhetSyncItems).where(lt(erkhetSyncItems.runId, oldest));
        await tx
          .update(erkhetSyncRuns)
          .set({ itemCount: 0 })
          .where(and(lt(erkhetSyncRuns.id, oldest), sql`${erkhetSyncRuns.itemCount} > 0`));
      }
    });
  }

  /**
   * The full sync after the night's check (ADR-0277). The check stands whatever happens here: a
   * failure is logged and counted, and the rows it did not reach stay open for the next night or
   * a person. Changes are audited as the job's.
   */
  private async syncAll(runId: number, summary: ErkhetRunSummary): Promise<ErkhetRunSummary> {
    let auto: ErkhetAutoSummary | null;
    try {
      auto = await this.applier.applyAll(systemActor('job:erkhet.sync'));
    } catch (error: unknown) {
      this.logger.error({ runId, err: error }, 'the Erkhet full sync failed');
      auto = {
        applied: 0,
        stale: 0,
        refused: 0,
        left: 0,
        failed: true,
        at: new Date().toISOString(),
      };
    }
    if (!auto) return summary;
    const next = { ...summary, auto };
    await this.db.update(erkhetSyncRuns).set({ summary: next }).where(eq(erkhetSyncRuns.id, runId));
    return next;
  }

  /**
   * The details' fill after the full sync (ADR-0291): what Bto lacks of the paired products'
   * barcodes, category, weight, classification, box and supplier. Like the full sync, a failure here
   * is logged and counted and the check stands.
   */
  private async fillDetails(
    runId: number,
    summary: ErkhetRunSummary,
    pairs: readonly ErkhetPair[],
    erkhetItems: readonly ErkhetItemRow[],
  ): Promise<void> {
    let details: ErkhetDetailsSummary;
    try {
      details = await this.details.fill(systemActor('job:erkhet.sync'), pairs, erkhetItems);
    } catch (error: unknown) {
      this.logger.error({ runId, err: error }, 'the Erkhet details fill failed');
      details = {
        products: 0,
        barcodes: 0,
        categories: 0,
        weights: 0,
        classifications: 0,
        boxes: 0,
        suppliers: 0,
        refused: 0,
        failed: true,
        at: new Date().toISOString(),
      };
    }
    await this.db
      .update(erkhetSyncRuns)
      .set({ summary: { ...summary, details } })
      .where(eq(erkhetSyncRuns.id, runId));
  }

  private async fail(runId: number, failure: ErkhetFailure) {
    await this.db
      .update(erkhetSyncRuns)
      .set({ status: 'FAILED', failure, activeSlot: null, finishedAt: sql`now()` })
      .where(and(eq(erkhetSyncRuns.id, runId), eq(erkhetSyncRuns.status, 'RUNNING')));
    return { status: 'FAILED', failure };
  }
}
