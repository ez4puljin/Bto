import { Inject, Injectable } from '@nestjs/common';
import type { Decimal } from '@tugeel/shared/money';
import { and, asc, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { categories, productBarcodes, products, productUnits, uoms, type VatType } from '../schema';
import {
  type ProductDetail,
  type ProductQuery,
  ProductsService,
  type ProductStatus,
  type ProductSummary,
} from './products.service';

/** A product the store edge may sell (ADR-0067): its current units and their barcode lookup keys. */
export interface PosCatalogueProduct {
  id: number;
  sku: string;
  name: string;
  categoryId: number;
  vatType: VatType;
  cityTax: boolean | null;
  /** e-Barimt (ADR-0065): its own classification code, else its nearest category's default. */
  classificationCode: string | null;
  taxProductCode: string | null;
  units: {
    unitId: number;
    uomId: number;
    uomName: string;
    factor: Decimal;
    isBase: boolean;
    barcodes: string[];
    /** The same barcodes as printed (ADR-0104: shown at the till). */
    codes: string[];
  }[];
}

/** A product as a counter's phone keeps it to count without the server (ADR-0366). */
export interface CountCatalogueProduct {
  id: number;
  sku: string;
  name: string;
  units: {
    unitId: number;
    uomName: string;
    factor: Decimal;
    isBase: boolean;
    fractional: boolean;
    /** Barcode lookup keys (`lookupCandidates` of a read code finds them). */
    barcodes: string[];
  }[];
}

/** What a receipt needs of a sold product and unit (ADR-0185): the codes PosAPI asks for. */
export interface EbarimtAttributes {
  /** By product: its own classification code, else its nearest category's default; the tax code. */
  products: Map<number, { classificationCode: string | null; taxProductCode: string | null }>;
  /** By product unit: its first barcode as printed. */
  barcodes: Map<number, string>;
}

/** A product's status read under FOR SHARE (`lockStatusesInTx`). */
export interface LockedProductStatus {
  id: number;
  sku: string;
  name: string;
  status: ProductStatus;
}

/** Rows per `IN (…)` list, well under PostgreSQL's 65,535 bind parameters. */
const IN_CHUNK = 10_000;

/** Read access to products for other modules (docs/architecture.md §4 catalog row). */
@Injectable()
export class CatalogService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly products: ProductsService,
  ) {}

  get(id: number, executor: Db | Tx = this.db): Promise<ProductDetail> {
    return this.products.get(id, executor);
  }

  async getMany(ids: readonly number[], executor: Db | Tx = this.db): Promise<ProductSummary[]> {
    if (ids.length === 0) return [];
    const rows = await executor
      .select()
      .from(products)
      .where(inArray(products.id, [...ids]));
    return this.products.summaries(rows, executor);
  }

  /**
   * Each product's category and status without the summaries' units and pictures (the supplier
   * price settings, ADR-0286); `ids` null reads every product.
   */
  async categoryRefs(
    ids: readonly number[] | null,
    executor: Db | Tx = this.db,
  ): Promise<{ id: number; categoryId: number; status: 'ACTIVE' | 'INACTIVE' }[]> {
    if (ids?.length === 0) return [];
    return executor
      .select({ id: products.id, categoryId: products.categoryId, status: products.status })
      .from(products)
      .where(ids === null ? undefined : inArray(products.id, [...ids]));
  }

  /**
   * The products' status held FOR SHARE in id order until the caller's transaction ends (a goods
   * receipt's posting, ADR-0258 #5): a status change (FOR UPDATE, `ProductBulkService`) waits for
   * it, or it for the change and then reads the new status; another posting's FOR SHARE or
   * FOR KEY SHARE does not wait. Missing ids are left out.
   */
  async lockStatusesInTx(tx: Tx, ids: readonly number[]): Promise<LockedProductStatus[]> {
    const sorted = [...new Set(ids)].sort((a, b) => a - b);
    if (sorted.length === 0) return [];
    return tx
      .select({ id: products.id, sku: products.sku, name: products.name, status: products.status })
      .from(products)
      .where(inArray(products.id, sorted))
      .orderBy(asc(products.id))
      .for('share');
  }

  /**
   * Every active product that is ready for sale, with its current units, their unit-of-measure names
   * and barcode lookup keys: the store edge's catalogue (ADR-0067). A few queries whatever the count.
   */
  async posCatalogue(executor: Db | Tx = this.db): Promise<PosCatalogueProduct[]> {
    const rows = await executor
      .select({
        id: products.id,
        sku: products.sku,
        name: products.name,
        categoryId: products.categoryId,
        vatType: products.vatType,
        cityTax: products.cityTax,
        ownClassificationCode: products.classificationCode,
        taxProductCode: products.taxProductCode,
      })
      .from(products)
      .where(and(eq(products.status, 'ACTIVE'), isNotNull(products.saleReadyAt)))
      .orderBy(asc(products.id));
    const categoryRows = await executor
      .select({
        id: categories.id,
        parentId: categories.parentId,
        code: categories.defaultClassificationCode,
      })
      .from(categories);
    const categoryOf = new Map(categoryRows.map((row) => [row.id, row]));
    const inherited = (categoryId: number): string | null => {
      const seen = new Set<number>();
      for (let at = categoryOf.get(categoryId); at && !seen.has(at.id);) {
        if (at.code) return at.code;
        seen.add(at.id);
        at = at.parentId === null ? undefined : categoryOf.get(at.parentId);
      }
      return null;
    };
    const byProduct = new Map<number, PosCatalogueProduct>(
      rows.map(({ ownClassificationCode, ...row }) => [
        row.id,
        {
          ...row,
          classificationCode: ownClassificationCode ?? inherited(row.categoryId),
          units: [],
        },
      ]),
    );
    const ids = rows.map((row) => row.id);
    const unitRows: {
      unitId: number;
      productId: number;
      uomId: number;
      uomName: string;
      factor: Decimal;
      isBase: boolean;
    }[] = [];
    for (let at = 0; at < ids.length; at += IN_CHUNK) {
      unitRows.push(
        ...(await executor
          .select({
            unitId: productUnits.id,
            productId: productUnits.productId,
            uomId: productUnits.uomId,
            uomName: uoms.name,
            factor: productUnits.factorToBase,
            isBase: productUnits.isBase,
          })
          .from(productUnits)
          .innerJoin(uoms, eq(uoms.id, productUnits.uomId))
          .where(
            and(
              inArray(productUnits.productId, ids.slice(at, at + IN_CHUNK)),
              isNull(productUnits.supersededAt),
            ),
          )
          .orderBy(asc(productUnits.productId), asc(productUnits.id))),
      );
    }
    const codes = new Map<number, string[]>();
    const printed = new Map<number, string[]>();
    const unitIds = unitRows.map((unit) => unit.unitId);
    for (let at = 0; at < unitIds.length; at += IN_CHUNK) {
      const barcodeRows = await executor
        .select({
          unitId: productBarcodes.productUnitId,
          code: productBarcodes.code,
          lookupKey: productBarcodes.lookupKey,
        })
        .from(productBarcodes)
        .where(inArray(productBarcodes.productUnitId, unitIds.slice(at, at + IN_CHUNK)))
        .orderBy(asc(productBarcodes.id));
      for (const row of barcodeRows) {
        codes.set(row.unitId, [...(codes.get(row.unitId) ?? []), row.lookupKey]);
        printed.set(row.unitId, [...(printed.get(row.unitId) ?? []), row.code]);
      }
    }
    for (const unit of unitRows) {
      byProduct.get(unit.productId)?.units.push({
        unitId: unit.unitId,
        uomId: unit.uomId,
        uomName: unit.uomName,
        factor: unit.factor,
        isBase: unit.isBase,
        barcodes: codes.get(unit.unitId) ?? [],
        codes: printed.get(unit.unitId) ?? [],
      });
    }
    return [...byProduct.values()];
  }

  /**
   * Every active product with its current units and their barcode lookup keys, sale-ready or not:
   * what a counter's phone keeps to recognise a scan without the server (ADR-0366). Three queries
   * whatever the count.
   */
  async countCatalogue(executor: Db | Tx = this.db): Promise<CountCatalogueProduct[]> {
    const rows = await executor
      .select({ id: products.id, sku: products.sku, name: products.name })
      .from(products)
      .where(eq(products.status, 'ACTIVE'))
      .orderBy(asc(products.id));
    const byProduct = new Map<number, CountCatalogueProduct>(
      rows.map((row) => [row.id, { ...row, units: [] }]),
    );
    const unitRows = await executor
      .select({
        unitId: productUnits.id,
        productId: productUnits.productId,
        uomName: uoms.name,
        factor: productUnits.factorToBase,
        isBase: productUnits.isBase,
        fractional: uoms.fractional,
      })
      .from(productUnits)
      .innerJoin(uoms, eq(uoms.id, productUnits.uomId))
      .innerJoin(products, eq(products.id, productUnits.productId))
      .where(and(eq(products.status, 'ACTIVE'), isNull(productUnits.supersededAt)))
      .orderBy(asc(productUnits.productId), asc(productUnits.factorToBase), asc(productUnits.id));
    const keyRows = await executor
      .select({ unitId: productBarcodes.productUnitId, lookupKey: productBarcodes.lookupKey })
      .from(productBarcodes)
      .innerJoin(productUnits, eq(productUnits.id, productBarcodes.productUnitId))
      .innerJoin(products, eq(products.id, productUnits.productId))
      .where(and(eq(products.status, 'ACTIVE'), isNull(productUnits.supersededAt)))
      .orderBy(asc(productBarcodes.id));
    const keys = new Map<number, string[]>();
    for (const row of keyRows)
      keys.set(row.unitId, [...(keys.get(row.unitId) ?? []), row.lookupKey]);
    for (const unit of unitRows) {
      byProduct.get(unit.productId)?.units.push({
        unitId: unit.unitId,
        uomName: unit.uomName,
        factor: unit.factor,
        isBase: unit.isBase,
        fractional: unit.fractional,
        barcodes: keys.get(unit.unitId) ?? [],
      });
    }
    return [...byProduct.values()];
  }

  /**
   * The e-Barimt attributes of the given products and units (ADR-0185), by the rule the store's
   * snapshot uses: a product's own classification code, else its nearest category's default.
   */
  async ebarimtAttributes(
    productIds: readonly number[],
    unitIds: readonly number[],
    executor: Db | Tx = this.db,
  ): Promise<EbarimtAttributes> {
    const result: EbarimtAttributes = { products: new Map(), barcodes: new Map() };
    if (productIds.length === 0) return result;
    const rows = await executor
      .select({
        id: products.id,
        categoryId: products.categoryId,
        classificationCode: products.classificationCode,
        taxProductCode: products.taxProductCode,
      })
      .from(products)
      .where(inArray(products.id, [...new Set(productIds)]));
    const categoryRows = await executor
      .select({
        id: categories.id,
        parentId: categories.parentId,
        code: categories.defaultClassificationCode,
      })
      .from(categories);
    const categoryOf = new Map(categoryRows.map((row) => [row.id, row]));
    const inherited = (categoryId: number): string | null => {
      const seen = new Set<number>();
      for (let at = categoryOf.get(categoryId); at && !seen.has(at.id);) {
        if (at.code) return at.code;
        seen.add(at.id);
        at = at.parentId === null ? undefined : categoryOf.get(at.parentId);
      }
      return null;
    };
    for (const row of rows) {
      result.products.set(row.id, {
        classificationCode: row.classificationCode ?? inherited(row.categoryId),
        taxProductCode: row.taxProductCode,
      });
    }
    if (unitIds.length > 0) {
      const barcodeRows = await executor
        .select({ unitId: productBarcodes.productUnitId, code: productBarcodes.code })
        .from(productBarcodes)
        .where(inArray(productBarcodes.productUnitId, [...new Set(unitIds)]))
        .orderBy(asc(productBarcodes.id));
      for (const row of barcodeRows) {
        if (!result.barcodes.has(row.unitId)) result.barcodes.set(row.unitId, row.code);
      }
    }
    return result;
  }

  search(query: ProductQuery) {
    return this.products.list(query);
  }

  /** Active products waiting for their prices (ADR-0044), counted up to `cap` (ADR-0047 #7). */
  async countWaitingForPrices(cap: number): Promise<number> {
    const rows = await this.db
      .select({ id: products.id })
      .from(products)
      .where(and(eq(products.status, 'ACTIVE'), isNull(products.saleReadyAt)))
      .limit(cap);
    return rows.length;
  }
}
