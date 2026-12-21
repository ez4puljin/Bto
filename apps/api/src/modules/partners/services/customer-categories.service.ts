import { Inject, Injectable } from '@nestjs/common';
import { nameKey, normalizeName } from '@tugeel/shared/text';
import { type SQL, eq, inArray, isNull, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid, notFound } from '../../../common/errors/app-error';
import { type Actor, AuditService } from '../../identity';
import { customerCategories, customers } from '../schema';

export const CUSTOMER_CATEGORY_NAME_MAX = 80;

type CategoryRow = typeof customerCategories.$inferSelect;

/** A category as the screens read it: in tree order, with where it sits and what it holds. */
export interface CustomerCategory {
  id: number;
  /** The category it sits under (ADR-0379); null at the top. */
  parentId: number | null;
  name: string;
  /** «Мөрөн сум / Мөрөн зүүн бүс», from the top. */
  path: string;
  /** 0 at the top. */
  depth: number;
  active: boolean;
  sortOrder: number;
  /** Customers in it and in everything below it. */
  customerCount: number;
}

export interface CustomerCategoryInput {
  name: string;
  parentId?: number | null;
  sortOrder?: number;
}

export type CustomerCategoryPatch = Partial<CustomerCategoryInput> & { active?: boolean };

function checkedName(text: string): string {
  const name = normalizeName(text);
  if (name.length === 0 || name.length > CUSTOMER_CATEGORY_NAME_MAX) {
    throw invalid('name', 'length', `1–${CUSTOMER_CATEGORY_NAME_MAX} characters`);
  }
  return name;
}

/**
 * Customer categories (ADR-0107; a tree since ADR-0379): the office keeps them
 * (`partners.customers.manage`), the Erkhet groups at the migration. A name stays unique over the
 * whole list (the import and the Erkhet sync find a category by its name). Never deleted (customers
 * name them); a retired one stays on its customers and leaves the pickers, and it retires only once
 * nothing active sits below it. A taken name is DUPLICATE_VALUE `customer_categories_name_key_key`.
 */
@Injectable()
export class CustomerCategoriesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
  ) {}

  /** Every category, retired ones too, parents before their children, siblings in their order. */
  async list(executor: Db | Tx = this.db): Promise<CustomerCategory[]> {
    const rows = await executor.select().from(customerCategories);
    const counted = await executor
      .select({ categoryId: customers.categoryId, count: sql<number>`count(*)::int` })
      .from(customers)
      .groupBy(customers.categoryId);
    const own = new Map(counted.map((row) => [row.categoryId, row.count]));
    const known = new Set(rows.map((row) => row.id));
    const children = new Map<number | null, CategoryRow[]>();
    for (const row of rows) {
      // A parent that is not there cannot happen (a foreign key); the row would show at the top.
      const parentId = row.parentId !== null && known.has(row.parentId) ? row.parentId : null;
      children.set(parentId, [...(children.get(parentId) ?? []), row]);
    }
    const ordered: CustomerCategory[] = [];
    const walk = (parentId: number | null, prefix: string, depth: number): number => {
      const siblings = [...(children.get(parentId) ?? [])].sort(
        (a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name) || a.id - b.id,
      );
      let total = 0;
      for (const row of siblings) {
        const path = prefix ? `${prefix} / ${row.name}` : row.name;
        const entry: CustomerCategory = {
          id: row.id,
          parentId: row.parentId,
          name: row.name,
          path,
          depth,
          active: row.active,
          sortOrder: row.sortOrder,
          customerCount: 0,
        };
        ordered.push(entry);
        entry.customerCount = (own.get(row.id) ?? 0) + walk(row.id, path, depth + 1);
        total += entry.customerCount;
      }
      return total;
    };
    walk(null, '', 0);
    return ordered;
  }

  async get(id: number, executor: Db | Tx = this.db): Promise<CustomerCategory> {
    const found = (await this.list(executor)).find((category) => category.id === id);
    if (!found) throw notFound('customer_category', id);
    return found;
  }

  /** Categories by name, compared by their search key (the import's «Ангилал» column). */
  async findByNames(names: readonly string[], executor: Db | Tx = this.db) {
    const keys = [...new Set(names.map((name) => nameKey(normalizeName(name))))].filter(Boolean);
    if (keys.length === 0) return [];
    return executor
      .select({
        id: customerCategories.id,
        name: customerCategories.name,
        active: customerCategories.active,
        sortOrder: customerCategories.sortOrder,
        nameKey: customerCategories.nameKey,
      })
      .from(customerCategories)
      .where(inArray(customerCategories.nameKey, keys));
  }

  /**
   * An active category, share-locked so it cannot be retired while a customer takes it:
   * 422 at `field` for an unknown one, 409 CUSTOMER_CATEGORY_INACTIVE for a retired one.
   */
  async assertActive(tx: Tx, id: number, field = 'categoryId'): Promise<void> {
    const [row] = await tx
      .select({ active: customerCategories.active })
      .from(customerCategories)
      .where(eq(customerCategories.id, id))
      .for('share');
    if (!row) throw invalid(field, 'exists', `customer category ${id} does not exist`);
    if (!row.active) {
      throw new AppError('CUSTOMER_CATEGORY_INACTIVE', `customer category ${id} is retired`, {
        id,
      });
    }
  }

  create(actor: Actor, input: CustomerCategoryInput): Promise<CustomerCategory> {
    const name = checkedName(input.name);
    const parentId = input.parentId ?? null;
    return inTransaction(this.db, async (tx) => {
      if (parentId !== null) await this.assertActive(tx, parentId, 'parentId');
      const [row] = await tx
        .insert(customerCategories)
        .values({
          name,
          nameKey: nameKey(name),
          parentId,
          sortOrder: input.sortOrder ?? (await this.nextOrder(tx, parentId)),
        })
        .returning();
      if (!row) throw new Error('customer category insert returned no row');
      await this.audit.record(tx, actor, {
        action: 'CREATE',
        entity: 'customer_categories',
        entityId: row.id,
        after: row,
      });
      return this.get(row.id, tx);
    });
  }

  update(actor: Actor, id: number, patch: CustomerCategoryPatch): Promise<CustomerCategory> {
    const name = patch.name === undefined ? undefined : checkedName(patch.name);
    return inTransaction(this.db, async (tx) => {
      // The whole tree is locked: a move and a move at once could otherwise close a circle.
      const rows = await tx.select().from(customerCategories).for('update');
      const before = rows.find((row) => row.id === id);
      if (!before) throw notFound('customer_category', id);
      const parentId = patch.parentId === undefined ? before.parentId : patch.parentId;
      if (parentId !== before.parentId) assertNoCircle(rows, id, parentId);
      const active = patch.active ?? before.active;
      if (!active && before.active && rows.some((row) => row.parentId === id && row.active)) {
        throw new AppError(
          'CUSTOMER_CATEGORY_HAS_CHILDREN',
          `customer category ${id} has active categories below it`,
          { id },
        );
      }
      // A category moved or brought back needs a live parent; one already there keeps it.
      if (parentId !== null && active && (parentId !== before.parentId || !before.active)) {
        await this.assertActive(tx, parentId, 'parentId');
      }
      const [after] = await tx
        .update(customerCategories)
        .set({
          ...(name === undefined ? {} : { name, nameKey: nameKey(name) }),
          ...(patch.sortOrder === undefined ? {} : { sortOrder: patch.sortOrder }),
          parentId,
          active,
          updatedAt: sql`now()`,
        })
        .where(eq(customerCategories.id, id))
        .returning();
      await this.audit.record(tx, actor, {
        action: 'UPDATE',
        entity: 'customer_categories',
        entityId: id,
        before,
        after,
      });
      return this.get(id, tx);
    });
  }

  private async nextOrder(tx: Tx, parentId: number | null): Promise<number> {
    const [row] = await tx
      .select({ max: sql<number | null>`max(${customerCategories.sortOrder})` })
      .from(customerCategories)
      .where(
        parentId === null
          ? isNull(customerCategories.parentId)
          : eq(customerCategories.parentId, parentId),
      );
    return (row?.max ?? 0) + 10;
  }
}

/** The new parent must not be the category itself or anything below it. */
function assertNoCircle(rows: readonly CategoryRow[], id: number, parentId: number | null): void {
  const parents = new Map(rows.map((row) => [row.id, row.parentId]));
  let at = parentId;
  for (let steps = 0; at !== null && steps <= rows.length; steps += 1) {
    if (at === id) throw invalid('parentId', 'circle', 'a category cannot sit below itself');
    at = parents.get(at) ?? null;
  }
}

/** The ids of these categories and of every category below them, as a sub-select. */
export function categoryTreeSql(categoryIds: readonly number[]): SQL {
  return sql`WITH RECURSIVE sub AS (
      SELECT id FROM public.customer_categories WHERE id IN (${sql.join(
        categoryIds.map((id) => sql`${id}`),
        sql`, `,
      )})
      UNION SELECT k.id FROM public.customer_categories k JOIN sub ON k.parent_id = sub.id)
    SELECT id FROM sub`;
}
