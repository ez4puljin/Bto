import { Inject, Injectable } from '@nestjs/common';
import { Decimal } from '@tugeel/shared/money';
import {
  pickSupplierRule,
  type PriceProfileValues,
  type SupplierRuleRetail,
  supplierRulePrices,
  supplierRuleProfile,
  type SupplierRuleScope,
  type SupplierRuleValues,
} from '@tugeel/shared/pricing';
import { businessDate } from '@tugeel/shared/time';
import { asc, eq, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid } from '../../../common/errors/app-error';
import { CatalogService, CategoriesService } from '../../catalog';
import { type Actor, type AuthContext, AuditService } from '../../identity';
import { ReceiptPriceQueryService } from '../../inventory';
import { ProductSuppliersService, SuppliersService } from '../../partners';
import type {
  SupplierMarkupDashboardDto,
  SupplierMarkupRuleInputDto,
  SupplierMarkupSettingsDto,
  SupplierMarkupSettingsInputDto,
  SupplierMarkupSummaryDto,
} from '../dto/supplier-markup.dto';
import { supplierMarkupRules, supplierPriceRules } from '../schema';
import { PriceProfilesService } from './price-profiles.service';
import { ProductPricesService } from './product-prices.service';
import { SupplierPricingService } from './supplier-pricing.service';

type LineRow = typeof supplierMarkupRules.$inferSelect;
const MAX_PRICE = new Decimal('999999999999');

/** The line a product takes, as values (Decimals). `version` is the supplier header's. */
export interface ResolvedMarkupRule extends SupplierRuleValues {
  ruleId: number;
  scope: SupplierRuleScope;
  categoryId: number | null;
  productId: number | null;
  /** The tills the supermarket part names; null: every till. Not read by tills yet. */
  retailTillIds: number[] | null;
  version: number;
}

interface RuleSet {
  enabled: boolean;
  version: number;
  all: ResolvedMarkupRule | null;
  byCategory: Map<number, ResolvedMarkupRule>;
  byProduct: Map<number, ResolvedMarkupRule>;
  lines: ResolvedMarkupRule[];
}

/**
 * A supplier's markup lines (ADR-0286): for every product, a category's subtree or one product,
 * what is added to the last received price for the warehouse price and for the supermarket's.
 * This service keeps the lines and answers which one a product takes; putting prices in force
 * stays with `SupplierPricingService` (a receipt's posting, a product's registration).
 */
@Injectable()
export class SupplierMarkupRulesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly catalog: CatalogService,
    private readonly categories: CategoriesService,
    private readonly suppliers: SuppliersService,
    private readonly links: ProductSuppliersService,
    private readonly receipts: ReceiptPriceQueryService,
    private readonly audit: AuditService,
    private readonly prices: ProductPricesService,
    private readonly profiles: PriceProfilesService,
    private readonly gate: SupplierPricingService,
  ) {}

  /**
   * The line each product takes: its own, else its nearest category's, else «бүх бараа»; null
   * when none covers it, and for every product while the supplier has no enabled settings.
   */
  async resolveMany(
    supplierId: number,
    productIds: readonly number[],
    executor: Db | Tx = this.db,
  ): Promise<Map<number, ResolvedMarkupRule | null>> {
    const ids = [...new Set(productIds)];
    const set = await this.load(supplierId, executor);
    if (!set.enabled) return new Map(ids.map((id) => [id, null]));
    const parentOf = await this.parents(executor);
    const refs = new Map(
      (await this.catalog.categoryRefs(ids, executor)).map((p) => [p.id, p.categoryId]),
    );
    return new Map(
      ids.map((id) => [id, pickSupplierRule(set, id, refs.get(id) ?? null, parentOf)]),
    );
  }

  /** The line a product registered in this category would take, before the product exists. */
  async resolveForCategory(
    supplierId: number,
    categoryId: number,
    executor: Db | Tx = this.db,
  ): Promise<ResolvedMarkupRule | null> {
    const set = await this.load(supplierId, executor);
    if (!set.enabled) return null;
    return pickSupplierRule(
      { ...set, byProduct: new Map<number, ResolvedMarkupRule>() },
      0,
      categoryId,
      await this.parents(executor),
    );
  }

  /**
   * The price profile a line's supermarket part stands for, made when none carries its values;
   * null: the line leaves the product's profile as it is.
   */
  async profileIdForInTx(
    tx: Tx,
    actor: Actor,
    rule: Pick<SupplierRuleValues, 'retail'>,
    date: string = businessDate(),
  ): Promise<number | null> {
    if (!rule.retail) return null;
    return this.profiles.ensureForValuesInTx(tx, actor, supplierRuleProfile(rule.retail), date);
  }

  /** The supplier's products: those linked to it and those its posted receipts brought. */
  private async productIdsOf(supplierId: number): Promise<number[]> {
    const [linked, received] = await Promise.all([
      this.links.pairs(supplierId),
      this.receipts.receivedPairs(supplierId),
    ]);
    return [...new Set([...linked, ...received].map((p) => p.productId))];
  }

  async settings(ctx: AuthContext, supplierId: number): Promise<SupplierMarkupSettingsDto> {
    const supplier = await this.suppliers.get(supplierId);
    const set = await this.load(supplierId, this.db);
    const tree = await this.categories.tree();
    const parentOf = new Map(tree.map((c) => [c.id, c.parentId]));
    const nameOf = new Map(tree.map((c) => [c.id, c.name]));
    const refs = (await this.catalog.categoryRefs(await this.productIdsOf(supplierId))).filter(
      (p) => p.status === 'ACTIVE',
    );
    const ids = refs.map((p) => p.id);
    const today = businessDate();
    const [summaries, last, terms] = await Promise.all([
      this.catalog.getMany(ids),
      this.receipts.lastOfSupplier(supplierId),
      this.prices.inForce(ids, today),
    ]);
    const profileValues = await this.profiles.versionsInForce(
      [...terms.values()].map((t) => t.profileId),
      today,
    );
    const showCosts = ctx.permissions.has('inventory.costs.manage');
    const counts = new Map<number, number>();
    const products = summaries
      .map((product) => {
        const rule = pickSupplierRule(set, product.id, product.categoryId, parentOf);
        if (rule) counts.set(rule.ruleId, (counts.get(rule.ruleId) ?? 0) + 1);
        const received = last.get(product.id) ?? null;
        const current = terms.get(product.id) ?? null;
        const computed =
          rule && received
            ? computeOrNull(
                received.amount,
                received.qtyBase,
                rule,
                current ? (profileValues.get(current.profileId) ?? null) : null,
              )
            : null;
        return {
          productId: product.id,
          sku: product.sku,
          name: product.name,
          categoryId: product.categoryId,
          baseUomName: product.baseUnit.uomName,
          ruleId: rule?.ruleId ?? null,
          ruleScope: rule?.scope ?? null,
          ...(showCosts
            ? {
                lastPrice: received
                  ? received.amount.dividedBy(received.qtyBase).toDecimalPlaces(2).toFixed()
                  : null,
                lastPriceAmount: received?.amount.toFixed() ?? null,
                lastPriceQtyBase: received?.qtyBase.toFixed() ?? null,
              }
            : {}),
          lastReceiptNumber: received?.receiptNumber ?? null,
          lastReceivedAt: received?.postedAt.toISOString() ?? null,
          ruleWarehousePrice: computed?.warehouse.toFixed(0) ?? null,
          ruleRetailPrice: computed?.retail?.toFixed(0) ?? null,
          ruleRetailBulkPrice: computed?.retailBulk?.toFixed(0) ?? null,
          currentWarehousePrice: current?.warehousePrice.toFixed(0) ?? null,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name, 'mn') || a.productId - b.productId);
    const ruleProducts = new Map(
      (
        await this.catalog.getMany(set.lines.flatMap((l) => (l.productId ? [l.productId] : [])))
      ).map((p) => [p.id, p.name]),
    );
    const shown = new Set<number>();
    for (const start of [
      ...products.map((p) => p.categoryId),
      ...set.lines.flatMap((l) => (l.categoryId ? [l.categoryId] : [])),
    ]) {
      let at: number | null = start;
      while (at !== null && !shown.has(at)) {
        shown.add(at);
        at = parentOf.get(at) ?? null;
      }
    }
    return {
      supplierId,
      supplierName: supplier.name,
      enabled: set.enabled,
      version: set.version,
      rules: set.lines.map((line) => ({
        id: line.ruleId,
        scope: line.scope,
        categoryId: line.categoryId,
        categoryName: line.categoryId ? (nameOf.get(line.categoryId) ?? '') : null,
        productId: line.productId,
        productName: line.productId ? (ruleProducts.get(line.productId) ?? '') : null,
        markupPct: line.markupPct.toFixed(),
        markupAmount: line.markupAmount.toFixed(0),
        rounding: line.rounding,
        retail: line.retail
          ? {
              markupPct: line.retail.markupPct.toFixed(),
              markupAmount: line.retail.markupAmount.toFixed(0),
              rounding: line.retail.rounding,
              bulkMinQty: line.retail.bulkMinQty?.toFixed() ?? null,
              bulkMarkupPct: line.retail.bulkMarkupPct?.toFixed() ?? null,
              tillIds: line.retailTillIds,
            }
          : null,
        productCount: counts.get(line.ruleId) ?? 0,
      })),
      products,
      categories: tree.filter((c) => shown.has(c.id)),
    };
  }

  /** Every active supplier with products: how many of them no line covers. */
  async dashboard(): Promise<SupplierMarkupDashboardDto> {
    const [suppliers, linked, received, refs, tree, headers, lines] = await Promise.all([
      this.suppliers.allBrief(),
      this.links.pairs(),
      this.receipts.receivedPairs(),
      this.catalog.categoryRefs(null),
      this.categories.tree(),
      this.db.select().from(supplierPriceRules),
      this.db.select().from(supplierMarkupRules).orderBy(asc(supplierMarkupRules.id)),
    ]);
    const parentOf = new Map(tree.map((c) => [c.id, c.parentId]));
    const categoryOf = new Map(
      refs.filter((p) => p.status === 'ACTIVE').map((p) => [p.id, p.categoryId]),
    );
    const productsOf = new Map<number, Set<number>>();
    for (const pair of [...linked, ...received]) {
      if (!categoryOf.has(pair.productId)) continue;
      const set = productsOf.get(pair.supplierId);
      if (set) set.add(pair.productId);
      else productsOf.set(pair.supplierId, new Set([pair.productId]));
    }
    const headerOf = new Map(headers.map((h) => [h.supplierId, h]));
    const linesOf = new Map<number, LineRow[]>();
    for (const line of lines) {
      const list = linesOf.get(line.supplierId);
      if (list) list.push(line);
      else linesOf.set(line.supplierId, [line]);
    }
    const rows: SupplierMarkupSummaryDto[] = [];
    for (const supplier of suppliers) {
      const products = productsOf.get(supplier.id);
      const own = linesOf.get(supplier.id) ?? [];
      if (supplier.status !== 'ACTIVE' || !products || products.size === 0) continue;
      const header = headerOf.get(supplier.id);
      const set = ruleSet(header?.enabled ?? false, header?.version ?? 0, own);
      let missing = 0;
      for (const productId of products)
        if (!pickSupplierRule(set, productId, categoryOf.get(productId) ?? null, parentOf))
          missing += 1;
      rows.push({
        supplierId: supplier.id,
        supplierName: supplier.name,
        supplierCode: supplier.code,
        enabled: set.enabled,
        productCount: products.size,
        missingCount: missing,
        state: missing === 0 ? 'FULL' : missing === products.size ? 'NONE' : 'PARTIAL',
      });
    }
    return {
      full: rows.filter((r) => r.state === 'FULL').length,
      partial: rows.filter((r) => r.state === 'PARTIAL').length,
      none: rows.filter((r) => r.state === 'NONE').length,
      productsMissing: rows.reduce((sum, r) => sum + r.missingCount, 0),
      suppliers: rows,
    };
  }

  /**
   * Saves the supplier's whole set of lines: what is sent replaces what was. The header's version
   * is the set's: a form opened on an older one is refused (409, reason PRICE_VERSION).
   */
  async save(
    ctx: AuthContext,
    supplierId: number,
    input: SupplierMarkupSettingsInputDto,
  ): Promise<SupplierMarkupSettingsDto> {
    const rows = input.rules.map((rule, index) => checkedLine(rule, index));
    const keys = new Set<string>();
    rows.forEach((row, index) => {
      const key = `${row.scope}:${row.categoryId ?? row.productId ?? ''}`;
      if (keys.has(key)) throw invalid(`rules.${index}`, 'duplicate', 'one line for each target');
      keys.add(key);
    });
    await inTransaction(this.db, async (tx) => {
      await this.gate.lockInTx(tx);
      await this.suppliers.get(supplierId, tx);
      const [header] = await tx
        .select()
        .from(supplierPriceRules)
        .where(eq(supplierPriceRules.supplierId, supplierId));
      if ((header?.version ?? 0) !== input.expectedVersion)
        throw new AppError('CONFLICT', 'pricing changed; review the current values before saving', {
          reason: 'PRICE_VERSION',
        });
      const categoryIds = new Set((await this.categories.tree(tx)).map((c) => c.id));
      const productIds = rows.flatMap((r) => (r.productId ? [r.productId] : []));
      const known = new Set((await this.catalog.categoryRefs(productIds, tx)).map((p) => p.id));
      rows.forEach((row, index) => {
        if (row.categoryId !== null && !categoryIds.has(row.categoryId))
          throw invalid(`rules.${index}.categoryId`, 'unknown', 'no such category');
        if (row.productId !== null && !known.has(row.productId))
          throw invalid(`rules.${index}.productId`, 'unknown', 'no such product');
      });
      const all = rows.find((r) => r.scope === 'ALL');
      // The header keeps ADR-0246's own markup columns in step with the «бүх бараа» line.
      const values = {
        enabled: input.enabled,
        markupPct: all?.markupPct ?? header?.markupPct ?? new Decimal(0),
        markupAmount: all?.markupAmount ?? header?.markupAmount ?? new Decimal(0),
        rounding: all?.rounding ?? header?.rounding ?? ('WHOLE' as const),
        version: (header?.version ?? 0) + 1,
        updatedBy: ctx.userId,
        updatedAt: sql`clock_timestamp()`,
      };
      if (header)
        await tx
          .update(supplierPriceRules)
          .set(values)
          .where(eq(supplierPriceRules.supplierId, supplierId));
      else await tx.insert(supplierPriceRules).values({ supplierId, ...values });
      await tx.delete(supplierMarkupRules).where(eq(supplierMarkupRules.supplierId, supplierId));
      if (rows.length > 0)
        await tx
          .insert(supplierMarkupRules)
          .values(rows.map((row) => ({ supplierId, ...row, updatedBy: ctx.userId })));
      await this.audit.record(tx, ctx, {
        action: 'UPDATE',
        entity: 'supplier_markup_rules',
        entityId: supplierId,
        after: {
          enabled: input.enabled,
          version: values.version,
          rules: rows.map((row) => ({
            scope: row.scope,
            categoryId: row.categoryId,
            productId: row.productId,
            markupPct: row.markupPct.toFixed(),
            markupAmount: row.markupAmount.toFixed(0),
            rounding: row.rounding,
            retailMarkupPct: row.retailMarkupPct?.toFixed() ?? null,
            retailMarkupAmount: row.retailMarkupAmount?.toFixed(0) ?? null,
            retailBulkMinQty: row.retailBulkMinQty?.toFixed() ?? null,
            retailBulkMarkupPct: row.retailBulkMarkupPct?.toFixed() ?? null,
          })),
        },
      });
    });
    return this.settings(ctx, supplierId);
  }

  private async parents(executor: Db | Tx): Promise<Map<number, number | null>> {
    return new Map((await this.categories.tree(executor)).map((c) => [c.id, c.parentId]));
  }

  private async load(supplierId: number, executor: Db | Tx): Promise<RuleSet> {
    const [header] = await executor
      .select()
      .from(supplierPriceRules)
      .where(eq(supplierPriceRules.supplierId, supplierId));
    const rows = await executor
      .select()
      .from(supplierMarkupRules)
      .where(eq(supplierMarkupRules.supplierId, supplierId))
      .orderBy(asc(supplierMarkupRules.id));
    return ruleSet(header?.enabled ?? false, header?.version ?? 0, rows);
  }
}

function ruleSet(enabled: boolean, version: number, rows: readonly LineRow[]): RuleSet {
  const lines = rows.map((row) => resolved(row, version));
  return {
    enabled,
    version,
    lines,
    all: lines.find((l) => l.scope === 'ALL') ?? null,
    byCategory: new Map(lines.flatMap((l) => (l.categoryId ? [[l.categoryId, l] as const] : []))),
    byProduct: new Map(lines.flatMap((l) => (l.productId ? [[l.productId, l] as const] : []))),
  };
}

function resolved(row: LineRow, version: number): ResolvedMarkupRule {
  const retail: SupplierRuleRetail | null =
    row.retailMarkupPct !== null && row.retailMarkupAmount !== null && row.retailRounding !== null
      ? {
          markupPct: row.retailMarkupPct,
          markupAmount: row.retailMarkupAmount,
          rounding: row.retailRounding,
          bulkMinQty: row.retailBulkMinQty,
          bulkMarkupPct: row.retailBulkMarkupPct,
        }
      : null;
  return {
    ruleId: row.id,
    scope: row.scope,
    categoryId: row.categoryId,
    productId: row.productId,
    markupPct: row.markupPct,
    markupAmount: row.markupAmount,
    rounding: row.rounding,
    retail,
    retailTillIds: row.retailTillIds,
    version,
  };
}

function computeOrNull(
  amount: Decimal,
  qtyBase: Decimal,
  rule: SupplierRuleValues,
  profile: PriceProfileValues | null,
) {
  const prices = supplierRulePrices(amount, qtyBase, rule, profile);
  return prices.warehouse.isFinite() && prices.warehouse.gt(0) && !prices.warehouse.gt(MAX_PRICE)
    ? prices
    : null;
}

function checkedLine(rule: SupplierMarkupRuleInputDto, index: number) {
  const at = `rules.${index}`;
  const categoryId = rule.categoryId ?? null;
  const productId = rule.productId ?? null;
  if (
    (rule.scope === 'ALL' && (categoryId !== null || productId !== null)) ||
    (rule.scope === 'CATEGORY' && (categoryId === null || productId !== null)) ||
    (rule.scope === 'PRODUCT' && (productId === null || categoryId !== null))
  )
    throw invalid(`${at}.scope`, 'target', 'a line names what its scope asks for');
  const retail = rule.retail;
  const retailPct = retail ? new Decimal(retail.markupPct) : null;
  const bulkQty = retail?.bulkMinQty != null ? new Decimal(retail.bulkMinQty) : null;
  const bulkPct = retail?.bulkMarkupPct != null ? new Decimal(retail.bulkMarkupPct) : null;
  if (retail && (bulkQty === null) !== (bulkPct === null))
    throw invalid(`${at}.retail.bulkMinQty`, 'pair', 'a bulk quantity comes with its markup');
  if (bulkQty !== null && !bulkQty.gt(0))
    throw invalid(`${at}.retail.bulkMinQty`, 'positive', 'a bulk quantity above zero');
  if (bulkPct !== null && retailPct !== null && !bulkPct.lt(retailPct))
    throw invalid(
      `${at}.retail.bulkMarkupPct`,
      'belowRetail',
      'the bulk markup is below the supermarket markup',
    );
  return {
    scope: rule.scope,
    categoryId,
    productId,
    markupPct: new Decimal(rule.markupPct),
    markupAmount: new Decimal(rule.markupAmount),
    rounding: rule.rounding,
    retailMarkupPct: retailPct,
    retailMarkupAmount: retail ? new Decimal(retail.markupAmount) : null,
    retailRounding: retail?.rounding ?? null,
    retailBulkMinQty: bulkQty,
    retailBulkMarkupPct: bulkPct,
    retailTillIds: retail?.tillIds ?? null,
  };
}
