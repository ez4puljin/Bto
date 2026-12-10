import { Inject, Injectable, Logger } from '@nestjs/common';
import { productCategoryOf } from '@tugeel/shared/catalog';
import { classifyBarcode, lookupCandidates } from '@tugeel/shared/gtin';
import type { Decimal } from '@tugeel/shared/money';
import { nameKey } from '@tugeel/shared/text';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError } from '../../../common/errors/app-error';
import { databaseErrorOf } from '../../../common/errors/problem-details';
import {
  BarcodeService,
  type CatalogReference,
  CatalogImportService,
  type ImportProduct,
  type ProductPatch,
  ProductsService,
  UnitsService,
} from '../../catalog';
import type { Actor } from '../../identity';
import { ProductSuppliersService, SuppliersService } from '../../partners';
import type { ErkhetDetailsSummary } from '../schema';
import { type ErkhetPair, erkhetCodeAsBarcode } from './erkhet-compare';
import { packQtyOf, uomOf, weightOf } from './erkhet-new-product';
import type { ErkhetItemRow } from './erkhet-sheets';

/** Bto's catch-all category: a product filed there takes Erkhet's category. */
const UNFILED = nameKey('Ангилаагүй');
/** The e-Barimt product classification (`products_classification_code`). */
const CLASSIFICATION = /^[0-9]{7}$/;

/** What is known before any transaction: Bto's reference data and Erkhet's repeated barcodes. */
interface Context {
  /** Bto categories by name, the catch-all ones left out. */
  categoryByName: ReadonlyMap<string, number>;
  unfiled: ReadonlySet<number>;
  uoms: CatalogReference['uoms'];
  pcs: CatalogReference['uoms'][number];
  box: CatalogReference['uoms'][number];
  /** Lookup keys that stand on more than one Erkhet item: such a barcode is never copied. */
  repeated: ReadonlySet<string>;
}

/** What one product takes from its Erkhet item. */
interface Fill {
  patch: ProductPatch;
  baseUnitId: number | null;
  barcodes: string[];
  box: Decimal | null;
}

const emptySummary = (): ErkhetDetailsSummary => ({
  products: 0,
  barcodes: 0,
  categories: 0,
  weights: 0,
  classifications: 0,
  boxes: 0,
  suppliers: 0,
  refused: 0,
  failed: false,
  at: new Date().toISOString(),
});

/**
 * The details of the full sync (ADR-0291, owner 2026-12-06 «эрхэтийн бараа болон харилцагчдын бүх
 * мэдээллийг тулгаж бүгдийн bto-д оруул»): for every Erkhet item paired with one active Bto product,
 * what Bto lacks and Erkhet has is filled in, never what Bto already holds: the barcodes no Bto
 * product carries and no other Erkhet item repeats, Erkhet's category for a product filed under
 * «Ангилаагүй», the weight and the e-Barimt classification where Bto has none, a box where Bto has
 * no unit beside the base one, and the supplier («Брэнд код») of a product without one. Names,
 * prices, units that differ and factors stay Bto's (ADR-0287 #4); nothing is removed.
 *
 * One product and one transaction at a time, through the owning services, each re-reading the
 * product first, so a change made in Bto since the check wins. Audited as the job's.
 */
@Injectable()
export class ErkhetDetailsService {
  private readonly logger = new Logger('ErkhetDetails');

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly catalog: CatalogImportService,
    private readonly products: ProductsService,
    private readonly units: UnitsService,
    private readonly barcodes: BarcodeService,
    private readonly suppliers: SuppliersService,
    private readonly links: ProductSuppliersService,
  ) {}

  async fill(
    actor: Actor,
    pairs: readonly ErkhetPair[],
    erkhet: readonly ErkhetItemRow[],
  ): Promise<ErkhetDetailsSummary> {
    const summary = emptySummary();
    if (pairs.length === 0) return summary;
    const context = await this.context(erkhet);
    // A first look outside any transaction keeps the transactions to the products that lack
    // something; each is looked at again under its lock.
    const current = new Map(
      (await this.catalog.productsByIds(pairs.map((pair) => pair.productId))).map((product) => [
        product.id,
        product,
      ]),
    );
    const owners = await this.catalog.barcodeOwners(
      pairs.flatMap((pair) => codesOf(pair.row).flatMap((code) => lookupCandidates(code))),
    );
    const wanting = pairs.filter((pair) => {
      const product = current.get(pair.productId);
      return product?.status === 'ACTIVE' && !emptyFill(planOf(product, pair.row, context, owners));
    });
    for (const pair of wanting) {
      try {
        const done = await inTransaction(this.db, (tx) => this.fillOne(tx, actor, pair, context));
        if (done === null) continue;
        summary.products += 1;
        summary.barcodes += done.barcodes;
        summary.categories += done.category ? 1 : 0;
        summary.weights += done.weight ? 1 : 0;
        summary.classifications += done.classification ? 1 : 0;
        summary.boxes += done.box ? 1 : 0;
      } catch (error: unknown) {
        if (!(error instanceof AppError) && !isConstraintViolation(error)) throw error;
        this.logger.warn({ productId: pair.productId, err: error }, 'a detail was refused');
        summary.refused += 1;
      }
    }
    summary.suppliers = await this.fillSuppliers(actor, pairs);
    return summary;
  }

  private async context(erkhet: readonly ErkhetItemRow[]): Promise<Context> {
    const reference = await this.catalog.reference();
    const pcs = reference.uoms.find((uom) => uom.code === 'PCS');
    const box = reference.uoms.find((uom) => uom.code === 'BOX');
    if (!pcs || !box) throw new Error('the PCS and BOX units of measure are missing');
    const unfiled = new Set(
      reference.categories
        .filter((category) => category.nameKey === UNFILED)
        .map((category) => category.id),
    );
    const categoryByName = new Map<string, number>();
    for (const category of reference.categories) {
      // A group with subcategories holds no products (owner 2026-12-10): its name is no target.
      if (
        !unfiled.has(category.id) &&
        productCategoryOf(reference.categories, category.id) === category.id
      ) {
        categoryByName.set(category.nameKey, category.id);
      }
    }
    const holders = new Map<string, Set<string>>();
    for (const row of erkhet) {
      for (const code of [...row.barcodes, row.code]) {
        for (const key of lookupCandidates(code)) {
          const items = holders.get(key) ?? new Set<string>();
          items.add(row.code);
          holders.set(key, items);
        }
      }
    }
    const repeated = new Set([...holders].filter(([, items]) => items.size > 1).map(([k]) => k));
    return { categoryByName, unfiled, uoms: reference.uoms, pcs, box, repeated };
  }

  /** null: nothing to fill, or the product is not active any more. */
  private async fillOne(tx: Tx, actor: Actor, pair: ErkhetPair, context: Context) {
    const [product] = await this.catalog.productsByIds([pair.productId], tx);
    if (!product || product.status !== 'ACTIVE') return null;
    const owners = await this.catalog.barcodeOwners(
      codesOf(pair.row).flatMap((code) => lookupCandidates(code)),
      tx,
    );
    const fill = planOf(product, pair.row, context, owners);
    if (emptyFill(fill)) return null;
    const changed = Object.keys(fill.patch).length > 0;
    if (changed) await this.products.updateInTx(tx, actor, product.id, fill.patch);
    if (fill.baseUnitId !== null) {
      for (const code of fill.barcodes) {
        await this.barcodes.addInTx(tx, actor, fill.baseUnitId, code);
      }
    }
    if (fill.box !== null) {
      await this.units.addInTx(tx, actor, product.id, {
        uomId: context.box.id,
        factorToBase: fill.box,
      });
    }
    return {
      barcodes: fill.barcodes.length,
      category: fill.patch.categoryId !== undefined,
      weight: fill.patch.weightKg !== undefined,
      classification: fill.patch.classificationCode !== undefined,
      box: fill.box !== null,
    };
  }

  /**
   * The supplier of products that have none: Erkhet's «Брэнд код» is the code of an active Bto
   * supplier (Bto's suppliers came from Erkhet's brands). A product's first link is its main one.
   */
  private async fillSuppliers(actor: Actor, pairs: readonly ErkhetPair[]): Promise<number> {
    const codes = [...new Set(pairs.map((pair) => pair.row.brandCode).filter(Boolean))];
    if (codes.length === 0) return 0;
    const byCode = new Map(
      (await this.suppliers.findByCodes(codes))
        .filter((supplier) => supplier.status === 'ACTIVE')
        .map((supplier) => [supplier.code, supplier.id]),
    );
    const linked = new Set(
      (await this.links.ofProductIds(pairs.map((pair) => pair.productId))).map(
        (link) => link.productId,
      ),
    );
    const wanted: { productId: number; supplierId: number }[] = [];
    const taken = new Set<number>();
    for (const pair of pairs) {
      const supplierId = byCode.get(pair.row.brandCode);
      if (supplierId === undefined || linked.has(pair.productId) || taken.has(pair.productId)) {
        continue;
      }
      taken.add(pair.productId);
      wanted.push({ productId: pair.productId, supplierId });
    }
    if (wanted.length === 0) return 0;
    const added = await inTransaction(this.db, (tx) => this.links.linkManyInTx(tx, actor, wanted));
    return added.size;
  }
}

/** What a product takes from its Erkhet item, given who holds the item's barcodes in Bto. */
function planOf(
  product: ImportProduct,
  row: ErkhetItemRow,
  context: Context,
  owners: ReadonlyMap<string, unknown>,
): Fill {
  const patch: ProductPatch = {};
  if (context.unfiled.has(product.categoryId) && row.category) {
    const categoryId = context.categoryByName.get(nameKey(row.category));
    if (categoryId !== undefined) patch.categoryId = categoryId;
  }
  if (product.weightKg === null) {
    const weight = weightOf(row.weight);
    if (weight !== null) patch.weightKg = weight;
  }
  if (product.classificationCode === null && CLASSIFICATION.test(row.classification)) {
    patch.classificationCode = row.classification;
  }

  const base = product.units.find((unit) => unit.isBase) ?? null;
  // A barcode is copied only when no Bto product holds it and no other Erkhet item repeats it.
  const wanted = new Map<string, string>();
  for (const code of codesOf(row)) {
    const classified = classifyBarcode(code);
    if (!classified.ok) continue;
    const keys = lookupCandidates(code);
    if (keys.some((key) => context.repeated.has(key) || owners.has(key))) continue;
    if (!wanted.has(classified.value.lookupKey)) wanted.set(classified.value.lookupKey, code);
  }
  const barcodes = base === null ? [] : [...wanted.values()];

  // A box only where Bto has no unit beside the base one and Erkhet's base unit is Bto's.
  let box: Decimal | null = null;
  const pack = packQtyOf(row.packRatio);
  const erkhetBase = uomOf(context.uoms, row.unitCode || null, row.unitName || null) ?? context.pcs;
  if (
    pack !== null &&
    base !== null &&
    product.units.length === 1 &&
    base.uomId === erkhetBase.id &&
    base.uomId !== context.box.id
  ) {
    box = pack;
  }
  return { patch, baseUnitId: base?.id ?? null, barcodes, box };
}

/**
 * The codes a product takes as barcodes: the item's barcodes, and its own code when that is an old
 * Erkhet code with letters (ADR-0296, owner 2026-12-07: «26Q3285» belongs in the barcode field).
 */
function codesOf(row: ErkhetItemRow): string[] {
  return erkhetCodeAsBarcode(row.code) ? [...row.barcodes, row.code] : [...row.barcodes];
}

function emptyFill(fill: Fill): boolean {
  return Object.keys(fill.patch).length === 0 && fill.barcodes.length === 0 && fill.box === null;
}

/** A unique or CHECK constraint refused the change: Bto's rule, not a fault. */
function isConstraintViolation(error: unknown): boolean {
  const code = databaseErrorOf(error)?.code;
  return code === '23505' || code === '23514';
}
