import { Inject, Injectable } from '@nestjs/common';
import { Decimal } from '@tugeel/shared/money';
import { isExactFactor } from '@tugeel/shared/units';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError } from '../../../common/errors/app-error';
import { type AuthContext, AuditService } from '../../identity';
import { products, productUnits, uoms } from '../schema';
import type { ProductUnit } from './products.service';
import { invalid, notFound, touchProduct } from './support';

/** Changing the base unit of a product that already has documents (ADR-0319 #2): ADMIN's alone. */
export const BASE_UNIT_RIGHT = 'catalog.products.base_unit';

/**
 * Tables that point at a product or its units without being a use of it in a quantity (ADR-0319
 * #1): the product's own description, its prices, where it is shown, and the two stock caches,
 * whose rows only exist beside ledger rows. Every other table with a foreign key to `products` or
 * `product_units`, also one added later, counts as a use until it is named here.
 */
export const BASE_UNIT_FREE_TABLES: readonly string[] = [
  'product_units',
  'product_barcodes',
  'product_images',
  'product_locations',
  'product_suppliers',
  'product_prices',
  'base_price_states',
  'base_price_events',
  'price_reviews',
  'price_label_prints',
  'supplier_markup_rules',
  'segment_products',
  'customer_favourites',
  'app_notice_products',
  'phone_product_aliases',
  'product_never_order',
  'purchase_order_skips',
  'pos_quick_buttons',
  'receipt_note_aliases',
  'warehouse_stock',
  'bin_stock',
];

interface Reference {
  /** Quoted and, outside the search path, schema-qualified by PostgreSQL itself. */
  table: string;
  name: string;
  column: string;
  byUnit: boolean;
}

/**
 * The base unit of a product takes another unit of measure (ADR-0319): «ш» was chosen where «кг»
 * was meant. Nothing is converted: every quantity, price and factor keeps its number and is read
 * in the new unit from then on. A product no document names is changed by whoever edits products;
 * one that has documents only by the holder of `catalog.products.base_unit`.
 */
@Injectable()
export class ProductBaseUnitService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
  ) {}

  /** Whether any document, stock movement or reservation names the product. */
  async inUse(productId: number): Promise<boolean> {
    const [product] = await this.db
      .select({ id: products.id })
      .from(products)
      .where(eq(products.id, productId));
    if (!product) throw notFound('product', productId);
    return (await this.firstUse(this.db, productId)) !== null;
  }

  change(ctx: AuthContext, productId: number, uomId: number): Promise<ProductUnit> {
    return inTransaction(this.db, (tx) => this.changeInTx(tx, ctx, productId, uomId));
  }

  async changeInTx(
    tx: Tx,
    ctx: AuthContext,
    productId: number,
    uomId: number,
  ): Promise<ProductUnit> {
    if (!(await touchProduct(tx, productId))) throw notFound('product', productId);
    const current = await tx
      .select({ unit: productUnits, fractional: uoms.fractional })
      .from(productUnits)
      .innerJoin(uoms, eq(uoms.id, productUnits.uomId))
      .where(and(eq(productUnits.productId, productId), isNull(productUnits.supersededAt)));
    const base = current.find((row) => row.unit.isBase);
    if (!base) throw new Error(`product ${productId} has no base unit`);
    const [uom] = await tx.select().from(uoms).where(eq(uoms.id, uomId));
    if (!uom) throw invalid('uomId', 'exists', `unit of measure ${uomId} not found`);
    if (uom.id === base.unit.uomId) {
      throw invalid('uomId', 'changed', 'the product already has this base unit');
    }
    if (uom.code === 'BOX') throw invalid('uomId', 'base', 'a box is never a base unit');
    if (current.some((row) => !row.unit.isBase && row.unit.uomId === uom.id)) {
      throw invalid('uomId', 'unique', 'another unit of the product has this unit of measure');
    }
    // Packs of a product counted in pieces hold whole pieces (ADR-0008).
    for (const row of current) {
      if (!row.unit.isBase && !isExactFactor(row.unit.factorToBase, uom.fractional)) {
        throw new AppError(
          'UNIT_FACTOR_INEXACT',
          `factor ${row.unit.factorToBase.toString()} is not exact in the new base unit`,
          { path: 'uomId' },
        );
      }
    }
    const use = await this.firstUse(tx, productId);
    if (use !== null) {
      if (!ctx.permissions.has(BASE_UNIT_RIGHT)) {
        throw new AppError('UNIT_BASE_IN_USE', `product ${productId} is used in ${use}`, {
          table: use,
        });
      }
      // Quantities already written may have decimals, which a unit counted whole cannot read.
      if (base.fractional && !uom.fractional) {
        throw new AppError(
          'UNIT_BASE_WHOLE_ONLY',
          `product ${productId} has quantities in a fractional unit`,
          { table: use },
        );
      }
    }
    await tx.execute(sql`SELECT set_config('tugeel.base_uom_change', 'on', true)`);
    const [after] = await tx
      .update(productUnits)
      .set({ uomId: uom.id, measureUnit: null, updatedAt: sql`now()` })
      .where(eq(productUnits.id, base.unit.id))
      .returning();
    await tx.execute(sql`SELECT set_config('tugeel.base_uom_change', 'off', true)`);
    if (!after) throw notFound('product unit', base.unit.id);
    // One kilogram weighs one kilogram: the weight of a piece no longer says anything.
    if (uom.code === 'KG') {
      await tx
        .update(products)
        .set({ weightKg: new Decimal(1) })
        .where(eq(products.id, productId));
    }
    await this.audit.record(tx, ctx, {
      action: 'UPDATE',
      entity: 'product_units',
      entityId: after.id,
      before: base.unit,
      after: { ...after, usedIn: use },
    });
    return after;
  }

  /**
   * The first table outside BASE_UNIT_FREE_TABLES that holds a row of the product or of one of
   * its units, by the database's own foreign keys, or null.
   */
  private async firstUse(executor: Db | Tx, productId: number): Promise<string | null> {
    const found = await executor.execute<{
      tbl: string;
      name: string;
      col: string;
      by_unit: boolean;
    }>(sql`
      SELECT c.conrelid::regclass::text AS tbl,
             r.relname::text AS name,
             quote_ident(a.attname) AS col,
             c.confrelid = 'public.product_units'::regclass AS by_unit
      FROM pg_constraint c
      JOIN pg_class r ON r.oid = c.conrelid
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
      WHERE c.contype = 'f'
        AND c.conparentid = 0
        AND cardinality(c.conkey) = 1
        AND c.confrelid IN ('public.products'::regclass, 'public.product_units'::regclass)
      ORDER BY 1, 3
    `);
    const references: Reference[] = found.rows
      .map((row) => ({ table: row.tbl, name: row.name, column: row.col, byUnit: row.by_unit }))
      .filter((reference) => !BASE_UNIT_FREE_TABLES.includes(reference.name));
    if (references.length === 0) return null;
    const probes = references.map((reference) => {
      const column = sql.raw(reference.column);
      const match = reference.byUnit
        ? sql`${column} IN (SELECT id FROM product_units WHERE product_id = ${productId})`
        : sql`${column} = ${productId}`;
      return sql`SELECT ${reference.name}::text AS name WHERE EXISTS (SELECT 1 FROM ${sql.raw(reference.table)} WHERE ${match})`;
    });
    const hit = await executor.execute<{ name: string }>(
      sql`SELECT name FROM (${sql.join(probes, sql` UNION ALL `)}) uses LIMIT 1`,
    );
    return hit.rows[0]?.name ?? null;
  }
}
