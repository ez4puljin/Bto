import { Inject, Injectable } from '@nestjs/common';
import { ownRange, type RangedCategory, rangeConflict } from '@tugeel/shared/catalog';
import { nameKey, normalizeName } from '@tugeel/shared/text';
import { asc, eq, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError } from '../../../common/errors/app-error';
import { type Actor, AuditService, StorageService } from '../../identity';
import { categories, products } from '../schema';
import { invalid, notFound } from './support';

export type Category = typeof categories.$inferSelect;
export type CategoryView = Category & {
  productCount: number;
  childCount: number;
  /** The top category's picture in «Bto300» (ADR-0092 #6), or null. */
  imageUrl: string | null;
};

/** The file kind of a top category's picture (ADR-0092 #6). */
export const CATEGORY_IMAGE = 'catalog.category_image';

export interface CategoryInput {
  parentId?: number | null;
  name: string;
  defaultClassificationCode?: string | null;
  /** The category's block of product codes, both ends or neither (ADR-0044 #1). */
  skuFrom?: string | null;
  skuTo?: string | null;
  /** The drawing chosen for it (ADR-0163); null: the one its name asks for. */
  iconKey?: string | null;
}

export type CategoryPatch = Partial<CategoryInput>;

/** Deepest allowed level of the tree (root = 1). */
export const MAX_CATEGORY_DEPTH = 8;

/** pg_advisory_xact_lock key serialising tree moves, so two moves cannot form a cycle together. */
const CATEGORY_TREE_LOCK = 72_026_104;

/**
 * The category tree (SPEC §5.2): moves never create a cycle; only empty categories are deleted.
 * Code ranges stay laminar (ADR-0044 #1): two ranges that meet are nested, the outer one an
 * ancestor's; a range change or a move is checked against every range under the tree lock. A top
 * category may carry a picture for «Bto300» (ADR-0092 #6); moving it under a parent or deleting it
 * drops the picture in the same statement and marks the file deleted.
 */
@Injectable()
export class CategoriesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
  ) {}

  /** The whole tree as a flat list (a few hundred rows); clients nest it by parentId. */
  async list(): Promise<CategoryView[]> {
    const rows = await this.db
      .select({
        category: categories,
        // Raw, fully qualified subqueries: Drizzle renders single-table columns unqualified.
        productCount: sql<number>`(SELECT count(*)::int FROM products p WHERE p.category_id = categories.id)`,
        childCount: sql<number>`(SELECT count(*)::int FROM categories child WHERE child.parent_id = categories.id)`,
      })
      .from(categories)
      .orderBy(asc(categories.name), asc(categories.id));
    const images = await this.storage.publicUrls(
      rows.flatMap((row) => (row.category.imageFileId === null ? [] : [row.category.imageFileId])),
    );
    return rows.map((row) => ({
      ...row.category,
      productCount: row.productCount,
      childCount: row.childCount,
      imageUrl:
        row.category.imageFileId === null ? null : (images.get(row.category.imageFileId) ?? null),
    }));
  }

  /** Every category's name and parent, nothing else (walking the tree in memory). */
  async tree(
    executor: Db | Tx = this.db,
  ): Promise<{ id: number; name: string; parentId: number | null }[]> {
    return executor
      .select({ id: categories.id, name: categories.name, parentId: categories.parentId })
      .from(categories)
      .orderBy(asc(categories.name), asc(categories.id));
  }

  /**
   * Gives a top category its picture in «Bto300» (ADR-0092 #6), replacing an earlier one (marked
   * deleted). The upload is checked before the transaction, attached inside it.
   */
  async setImage(actor: Actor, id: number, imageFileId: number): Promise<Category> {
    await this.storage.verifyUploaded(imageFileId, CATEGORY_IMAGE);
    return inTransaction(this.db, async (tx) => {
      const before = await this.lockForImage(tx, id);
      if (before.imageFileId === imageFileId) return before;
      await this.storage.confirm(tx, imageFileId, CATEGORY_IMAGE);
      const row = await this.writeImage(tx, id, imageFileId);
      if (before.imageFileId !== null) await this.storage.markDeleted(tx, before.imageFileId);
      await this.auditImage(tx, actor, before, row);
      return row;
    });
  }

  /** Takes a top category's picture away (the file marked deleted); nothing to take is fine. */
  async removeImage(actor: Actor, id: number): Promise<void> {
    await inTransaction(this.db, async (tx) => {
      const before = await this.lockForImage(tx, id);
      if (before.imageFileId === null) return;
      const row = await this.writeImage(tx, id, null);
      await this.storage.markDeleted(tx, before.imageFileId);
      await this.auditImage(tx, actor, before, row);
    });
  }

  async get(id: number, executor: Db | Tx = this.db): Promise<Category> {
    const [row] = await executor.select().from(categories).where(eq(categories.id, id));
    if (!row) throw notFound('category', id);
    return row;
  }

  /** The ids of a category and every category below it. */
  async subtreeIds(id: number, executor: Db | Tx = this.db): Promise<number[]> {
    const result = await executor.execute<{ id: string | number }>(sql`
      WITH RECURSIVE down(id) AS (
        SELECT id FROM categories WHERE id = ${id}
        UNION ALL
        SELECT c.id FROM categories c JOIN down ON c.parent_id = down.id
      )
      SELECT id FROM down`);
    return result.rows.map((row) => Number.parseInt(String(row.id), 10));
  }

  create(actor: Actor, input: CategoryInput): Promise<Category> {
    return inTransaction(this.db, async (tx) => {
      const parentId = input.parentId ?? null;
      const range = rangeOf(input);
      if (parentId !== null) {
        await this.get(parentId, tx);
        await this.assertNoProducts(tx, parentId);
        if ((await this.depthOf(tx, parentId)) + 1 > MAX_CATEGORY_DEPTH) {
          throw invalid(
            'parentId',
            'maxDepth',
            `categories nest at most ${MAX_CATEGORY_DEPTH} levels`,
          );
        }
      }
      const name = normalizeName(input.name);
      const [row] = await tx
        .insert(categories)
        .values({
          parentId,
          name,
          nameKey: nameKey(name),
          defaultClassificationCode: input.defaultClassificationCode ?? null,
          skuFrom: range.skuFrom,
          skuTo: range.skuTo,
          iconKey: input.iconKey ?? null,
        })
        .returning();
      if (!row) throw new Error('category insert returned no row');
      if (range.skuFrom !== null) await this.assertRanges(tx, row.id);
      await this.audit.record(tx, actor, {
        action: 'CREATE',
        entity: 'categories',
        entityId: row.id,
        after: row,
      });
      return row;
    });
  }

  update(actor: Actor, id: number, patch: CategoryPatch): Promise<Category> {
    return inTransaction(this.db, async (tx) => {
      const before = await this.get(id, tx);
      const moving = patch.parentId !== undefined && patch.parentId !== before.parentId;
      if (moving) await this.assertMove(tx, id, patch.parentId ?? null);
      const ranging = patch.skuFrom !== undefined || patch.skuTo !== undefined;
      const range = ranging
        ? rangeOf({ skuFrom: patch.skuFrom ?? null, skuTo: patch.skuTo ?? null })
        : null;
      const name = patch.name === undefined ? undefined : normalizeName(patch.name);
      const [row] = await tx
        .update(categories)
        .set({
          ...(name === undefined ? {} : { name, nameKey: nameKey(name) }),
          ...(moving ? { parentId: patch.parentId ?? null } : {}),
          ...(patch.defaultClassificationCode === undefined
            ? {}
            : { defaultClassificationCode: patch.defaultClassificationCode }),
          ...(range ? { skuFrom: range.skuFrom, skuTo: range.skuTo } : {}),
          ...(patch.iconKey === undefined ? {} : { iconKey: patch.iconKey }),
          // Only a top category has a picture (ADR-0092 #6): moving it under a parent drops it.
          ...(moving && patch.parentId != null && before.imageFileId !== null
            ? { imageFileId: null }
            : {}),
          updatedAt: sql`now()`,
        })
        .where(eq(categories.id, id))
        .returning();
      if (!row) throw notFound('category', id);
      if (before.imageFileId !== null && row.imageFileId === null) {
        await this.storage.markDeleted(tx, before.imageFileId);
      }
      if (moving || (range && range.skuFrom !== null)) await this.assertRanges(tx, id);
      await this.audit.record(tx, actor, {
        action: 'UPDATE',
        entity: 'categories',
        entityId: id,
        before,
        after: row,
      });
      return row;
    });
  }

  remove(actor: Actor, id: number): Promise<void> {
    return inTransaction(this.db, async (tx) => {
      const before = await this.get(id, tx);
      const [child] = await tx
        .select({ id: categories.id })
        .from(categories)
        .where(eq(categories.parentId, id))
        .limit(1);
      const [product] = await tx
        .select({ id: products.id })
        .from(products)
        .where(eq(products.categoryId, id))
        .limit(1);
      if (child || product) {
        throw new AppError('CATEGORY_NOT_EMPTY', `category ${id} has children or products`, { id });
      }
      await tx.delete(categories).where(eq(categories.id, id));
      if (before.imageFileId !== null) await this.storage.markDeleted(tx, before.imageFileId);
      await this.audit.record(tx, actor, {
        action: 'DELETE',
        entity: 'categories',
        entityId: id,
        before,
      });
    });
  }

  /** The category locked for a picture change; only a top category takes one (422 otherwise). */
  private async lockForImage(tx: Tx, id: number): Promise<Category> {
    const [row] = await tx.select().from(categories).where(eq(categories.id, id)).for('update');
    if (!row) throw notFound('category', id);
    if (row.parentId !== null) {
      throw invalid('imageFileId', 'topLevel', 'only a top category has a picture in the app');
    }
    return row;
  }

  private async writeImage(tx: Tx, id: number, imageFileId: number | null): Promise<Category> {
    const [row] = await tx
      .update(categories)
      .set({ imageFileId, updatedAt: sql`now()` })
      .where(eq(categories.id, id))
      .returning();
    if (!row) throw notFound('category', id);
    return row;
  }

  private async auditImage(tx: Tx, actor: Actor, before: Category, after: Category) {
    await this.audit.record(tx, actor, {
      action: 'UPDATE',
      entity: 'categories',
      entityId: before.id,
      before: { imageFileId: before.imageFileId },
      after: { imageFileId: after.imageFileId },
    });
  }

  /**
   * The tree's ranges after a change of `changedId` (its range, or a move of its subtree) must
   * stay laminar; SKU_RANGE_OVERLAP names the category it collides with. Runs after the write,
   * inside the transaction, under the tree lock.
   */
  private async assertRanges(tx: Tx, changedId: number): Promise<void> {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${CATEGORY_TREE_LOCK})`);
    const all: RangedCategory[] = await tx
      .select({
        id: categories.id,
        parentId: categories.parentId,
        name: categories.name,
        skuFrom: categories.skuFrom,
        skuTo: categories.skuTo,
      })
      .from(categories);
    const conflict = rangeConflict(all);
    if (!conflict) return;
    const other = conflict.category.id === changedId ? conflict.other : conflict.category;
    const otherRange = ownRange(other);
    throw new AppError('SKU_RANGE_OVERLAP', `the code range meets category ${other.id}`, {
      category: other.name,
      from: otherRange?.from.toString() ?? '',
      to: otherRange?.to.toString() ?? '',
    });
  }

  /**
   * A category that holds products takes no subcategory (owner 2026-12-10): its products would be
   * left on a group instead of one of its subgroups. They are moved out first.
   */
  private async assertNoProducts(tx: Tx, parentId: number): Promise<void> {
    const [product] = await tx
      .select({ id: products.id })
      .from(products)
      .where(eq(products.categoryId, parentId))
      .limit(1);
    if (product) {
      throw invalid(
        'parentId',
        'holdsProducts',
        `category ${parentId} holds products: move them before giving it subcategories`,
      );
    }
  }

  /** Refuses a move under the category itself or its descendants, or deeper than the limit. */
  private async assertMove(tx: Tx, id: number, parentId: number | null): Promise<void> {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${CATEGORY_TREE_LOCK})`);
    if (parentId === null) return;
    await this.get(parentId, tx);
    await this.assertNoProducts(tx, parentId);
    const subtree = await this.subtreeIds(id, tx);
    if (subtree.includes(parentId)) {
      throw new AppError('CATEGORY_CYCLE', `category ${parentId} is inside ${id}`, {
        id,
        parentId,
      });
    }
    const height = await this.heightOf(tx, id);
    if ((await this.depthOf(tx, parentId)) + height > MAX_CATEGORY_DEPTH) {
      throw invalid('parentId', 'maxDepth', `categories nest at most ${MAX_CATEGORY_DEPTH} levels`);
    }
  }

  /** Level of a category, the root being 1. */
  private async depthOf(tx: Tx, id: number): Promise<number> {
    const result = await tx.execute<{ depth: number }>(sql`
      WITH RECURSIVE up(id, parent_id, depth) AS (
        SELECT id, parent_id, 1 FROM categories WHERE id = ${id}
        UNION ALL
        SELECT c.id, c.parent_id, up.depth + 1 FROM categories c JOIN up ON c.id = up.parent_id
        WHERE up.depth < ${MAX_CATEGORY_DEPTH + 1}
      )
      SELECT max(depth)::int AS depth FROM up`);
    return result.rows[0]?.depth ?? 0;
  }

  /** Levels of the subtree below and including a category. */
  private async heightOf(tx: Tx, id: number): Promise<number> {
    const result = await tx.execute<{ height: number }>(sql`
      WITH RECURSIVE down(id, height) AS (
        SELECT id, 1 FROM categories WHERE id = ${id}
        UNION ALL
        SELECT c.id, down.height + 1 FROM categories c JOIN down ON c.parent_id = down.id
        WHERE down.height < ${MAX_CATEGORY_DEPTH + 1}
      )
      SELECT max(height)::int AS height FROM down`);
    return result.rows[0]?.height ?? 1;
  }
}

/** Both ends or neither, the first not above the last (the DTOs check the digit format). */
function rangeOf(input: { skuFrom?: string | null; skuTo?: string | null }): {
  skuFrom: string | null;
  skuTo: string | null;
} {
  const from = input.skuFrom ?? null;
  const to = input.skuTo ?? null;
  if ((from === null) !== (to === null)) {
    throw invalid(from === null ? 'skuFrom' : 'skuTo', 'pair', 'a code range needs both ends');
  }
  if (from !== null && to !== null && BigInt(from) > BigInt(to)) {
    throw invalid('skuTo', 'order', 'the first code of a range is above the last');
  }
  return {
    skuFrom: from === null ? null : BigInt(from).toString(),
    skuTo: to === null ? null : BigInt(to).toString(),
  };
}
