import { Inject, Injectable } from '@nestjs/common';
import { Decimal } from '@tugeel/shared/money';
import { nameKey, normalizeName } from '@tugeel/shared/text';
import { asc, count, eq, isNull, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError } from '../../../common/errors/app-error';
import { type Actor, AuditService } from '../../identity';
import { freightClasses, products } from '../schema';
import { notFound } from './support';

export type FreightClass = typeof freightClasses.$inferSelect;
export type FreightClassView = FreightClass & { productCount: number };

export interface FreightClassInput {
  name: string;
  /** MNT per tonne as a decimal string; absent = 0. */
  costPerTonne?: string;
  position?: number;
}

export type FreightClassPatch = Partial<FreightClassInput>;

/**
 * Freight classes (ADR-0355): a name and the transport cost of one tonne. A class that products
 * carry is never deleted (a second class of the same name is refused by `freight_classes_name_key_key`); its cost and name may change at any time (nothing posts from it yet).
 */
@Injectable()
export class FreightClassesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
  ) {}

  async list(): Promise<FreightClassView[]> {
    const used = this.db
      .select({ freightClassId: products.freightClassId, n: count().as('n') })
      .from(products)
      .groupBy(products.freightClassId)
      .as('used');
    const rows = await this.db
      .select({ row: freightClasses, n: used.n })
      .from(freightClasses)
      .leftJoin(used, eq(used.freightClassId, freightClasses.id))
      .orderBy(asc(freightClasses.position), asc(freightClasses.id));
    return rows.map(({ row, n }) => ({ ...row, productCount: n ?? 0 }));
  }

  /** Products that carry no freight class yet, inactive ones included (the list's default). */
  async countWithout(): Promise<number> {
    const [row] = await this.db
      .select({ n: count() })
      .from(products)
      .where(isNull(products.freightClassId));
    return row?.n ?? 0;
  }

  async get(id: number, executor: Db | Tx = this.db): Promise<FreightClass> {
    const [row] = await executor.select().from(freightClasses).where(eq(freightClasses.id, id));
    if (!row) throw notFound('freight class', id);
    return row;
  }

  create(actor: Actor, input: FreightClassInput): Promise<FreightClass> {
    return inTransaction(this.db, async (tx) => {
      const name = normalizeName(input.name);
      const position =
        input.position ??
        (
          await tx
            .select({ next: sql<number>`coalesce(max(${freightClasses.position}), 0)::int + 1` })
            .from(freightClasses)
        )[0]?.next ??
        1;
      const [row] = await tx
        .insert(freightClasses)
        .values({
          name,
          nameKey: nameKey(name),
          costPerTonne: new Decimal(input.costPerTonne ?? '0'),
          position,
        })
        .returning();
      if (!row) throw new Error('freight class insert returned no row');
      await this.audit.record(tx, actor, {
        action: 'CREATE',
        entity: 'freight_classes',
        entityId: row.id,
        after: row,
      });
      return row;
    });
  }

  update(actor: Actor, id: number, patch: FreightClassPatch): Promise<FreightClass> {
    return inTransaction(this.db, async (tx) => {
      const before = await this.get(id, tx);
      const name = patch.name === undefined ? undefined : normalizeName(patch.name);
      const [row] = await tx
        .update(freightClasses)
        .set({
          ...(name === undefined ? {} : { name, nameKey: nameKey(name) }),
          ...(patch.costPerTonne === undefined
            ? {}
            : { costPerTonne: new Decimal(patch.costPerTonne) }),
          ...(patch.position === undefined ? {} : { position: patch.position }),
          updatedAt: sql`now()`,
        })
        .where(eq(freightClasses.id, id))
        .returning();
      if (!row) throw notFound('freight class', id);
      await this.audit.record(tx, actor, {
        action: 'UPDATE',
        entity: 'freight_classes',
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
      const [used] = await tx
        .select({ id: products.id })
        .from(products)
        .where(eq(products.freightClassId, id))
        .limit(1);
      if (used) {
        throw new AppError('IN_USE', `freight class ${id} is in use`, {
          resource: 'freight_classes',
        });
      }
      await tx.delete(freightClasses).where(eq(freightClasses.id, id));
      await this.audit.record(tx, actor, {
        action: 'DELETE',
        entity: 'freight_classes',
        entityId: id,
        before,
      });
    });
  }
}
