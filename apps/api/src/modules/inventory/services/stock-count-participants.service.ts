import { Inject, Injectable } from '@nestjs/common';
import {
  countRatingNeedsNote,
  type CountParticipantRating,
  MAX_COUNT_PARTICIPANTS,
} from '@tugeel/shared/inventory';
import { and, asc, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { businessDayOf, onBusinessDays } from '../../../common/db/days';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid, notFound } from '../../../common/errors/app-error';
import {
  actorUserId,
  AuditService,
  type AuthContext,
  OrgService,
  ScopeService,
  UserNamesService,
} from '../../identity';
import { stockCountParticipants, stocktakes } from '../schema';
import { optionalText } from './support';

type Row = typeof stockCountParticipants.$inferSelect;
type HeaderRow = typeof stocktakes.$inferSelect;

/** A person looks back at this many of the counts they were called to. */
const MY_COUNTS = 20;

export interface CountParticipant {
  userId: number;
  name: string;
  /** Null until marked. */
  came: boolean | null;
  rating: CountParticipantRating | null;
  note: string | null;
  markedAt: Date | null;
  markedByName: string | null;
  /** Products this person counted, voided entries aside: what the marker sees beside the name. */
  products: number;
}

export interface CountMarkInput {
  userId: number;
  came: boolean;
  rating?: CountParticipantRating | null;
  note?: string | null;
}

/** A count someone was called to, as they see it themselves. */
export interface MyParticipation {
  stocktakeId: number;
  number: string | null;
  day: string;
  warehouseName: string;
  scopeLabel: string | null;
  came: boolean | null;
  rating: CountParticipantRating | null;
  note: string | null;
}

/** One person on one count for the KPI (ADR-0393). */
export interface CountAttendance {
  userId: number;
  /** The Ulaanbaatar day the count began. */
  day: string;
  came: boolean | null;
  rating: CountParticipantRating | null;
}

/**
 * Who is called to a product count and how they took part (ADR-0393). The list is chosen when the
 * count is made, or later; whoever manages the counts marks each person «Ирсэн» with «Сайн», «Дунд»
 * or «Муу», or «Ирээгүй». It moves no stock and closes no count.
 */
@Injectable()
export class StockCountParticipantsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly org: OrgService,
    private readonly scope: ScopeService,
    private readonly users: UserNamesService,
  ) {}

  async list(stocktakeId: number, executor: Db | Tx = this.db): Promise<CountParticipant[]> {
    await this.header(executor, stocktakeId);
    const rows = await executor
      .select()
      .from(stockCountParticipants)
      .where(eq(stockCountParticipants.stocktakeId, stocktakeId));
    if (rows.length === 0) return [];
    const [names, counted] = await Promise.all([
      this.users.namesOf(
        rows.flatMap((row) => (row.markedBy === null ? [row.userId] : [row.userId, row.markedBy])),
        executor,
      ),
      executor.execute<{ user_id: string; products: number }>(sql`
        SELECT s.user_id, count(DISTINCT e.product_id)::int AS products
        FROM stock_count_sessions s
        JOIN stock_count_entries e ON e.session_id = s.id AND e.voided_at IS NULL
        WHERE s.stocktake_id = ${stocktakeId}
        GROUP BY s.user_id`),
    ]);
    const products = new Map(
      counted.rows.map((row) => [Number.parseInt(row.user_id, 10), row.products]),
    );
    return rows
      .map((row) => ({
        userId: row.userId,
        name: names.get(row.userId) ?? '',
        came: row.came,
        rating: row.rating,
        note: row.note,
        markedAt: row.markedAt,
        markedByName: row.markedBy === null ? null : (names.get(row.markedBy) ?? ''),
        products: products.get(row.userId) ?? 0,
      }))
      .sort((a, b) => a.name.localeCompare(b.name, 'mn'));
  }

  /** How many people each count calls, and how many of them nobody marked yet. */
  async totals(
    stocktakeIds: readonly number[],
    executor: Db | Tx = this.db,
  ): Promise<Map<number, { participants: number; unmarked: number }>> {
    if (stocktakeIds.length === 0) return new Map();
    const rows = await executor
      .select({
        stocktakeId: stockCountParticipants.stocktakeId,
        participants: sql<number>`count(*)::int`,
        unmarked: sql<number>`count(*) FILTER (WHERE ${stockCountParticipants.came} IS NULL)::int`,
      })
      .from(stockCountParticipants)
      .where(inArray(stockCountParticipants.stocktakeId, [...stocktakeIds]))
      .groupBy(stockCountParticipants.stocktakeId);
    return new Map(rows.map(({ stocktakeId, ...row }) => [stocktakeId, row]));
  }

  /** The people called to a count being created, in its transaction. */
  async callInTx(tx: Tx, stocktakeId: number, userIds: readonly number[]): Promise<number[]> {
    const ids = await this.active(tx, userIds, []);
    if (ids.length > 0) {
      await tx
        .insert(stockCountParticipants)
        .values(ids.map((userId) => ({ stocktakeId, userId })))
        .onConflictDoNothing();
    }
    return ids;
  }

  /** The whole list at once: whoever is new is added, whoever is left out goes with their mark. */
  async set(
    ctx: AuthContext,
    stocktakeId: number,
    userIds: readonly number[],
  ): Promise<CountParticipant[]> {
    await inTransaction(this.db, async (tx) => {
      await this.lock(tx, ctx, stocktakeId);
      const before = await this.rowsOf(tx, stocktakeId);
      const listed = before.map((row) => row.userId);
      const ids = await this.active(tx, userIds, listed);
      const gone = before.filter((row) => !ids.includes(row.userId));
      const added = ids.filter((id) => !listed.includes(id));
      if (gone.length === 0 && added.length === 0) return;
      if (gone.length > 0) {
        await tx.delete(stockCountParticipants).where(
          and(
            eq(stockCountParticipants.stocktakeId, stocktakeId),
            inArray(
              stockCountParticipants.userId,
              gone.map((row) => row.userId),
            ),
          ),
        );
      }
      if (added.length > 0) {
        await tx
          .insert(stockCountParticipants)
          .values(added.map((userId) => ({ stocktakeId, userId })));
      }
      await this.audit.record(tx, ctx, {
        action: 'PARTICIPANTS',
        entity: 'stocktakes',
        entityId: stocktakeId,
        before: { removed: gone },
        after: { added },
      });
    });
    return this.list(stocktakeId);
  }

  /** Marks some of the people; marked again it replaces the mark, and the audit keeps the old one. */
  async mark(
    ctx: AuthContext,
    stocktakeId: number,
    marks: readonly CountMarkInput[],
  ): Promise<CountParticipant[]> {
    const wanted = marks.map((mark, index) => {
      const at = `marks.${index}`;
      const rating = mark.came ? (mark.rating ?? null) : null;
      const note = optionalText(mark.note) ?? null;
      if (mark.came && rating === null) throw invalid(`${at}.rating`, 'required', 'how they did');
      if (rating !== null && countRatingNeedsNote(rating) && note === null) {
        throw invalid(`${at}.note`, 'required', 'why it was not good');
      }
      if (mark.userId === ctx.userId) {
        throw new AppError('FORBIDDEN', 'one does not mark oneself', { reason: 'SELF' });
      }
      return { userId: mark.userId, came: mark.came, rating, note };
    });
    if (new Set(wanted.map((mark) => mark.userId)).size !== wanted.length) {
      throw invalid('marks', 'unique', 'a person marked twice');
    }
    await inTransaction(this.db, async (tx) => {
      await this.lock(tx, ctx, stocktakeId);
      const rows = new Map(
        (await this.rowsOf(tx, stocktakeId)).map((row) => [row.userId, row] as const),
      );
      const changed = wanted.filter((mark) => {
        const old = rows.get(mark.userId);
        if (!old) throw notFound('stock_count_participant', mark.userId);
        return old.came !== mark.came || old.rating !== mark.rating || old.note !== mark.note;
      });
      if (changed.length === 0) return;
      for (const { userId, ...mark } of changed) {
        await tx
          .update(stockCountParticipants)
          .set({ ...mark, markedAt: sql`now()`, markedBy: actorUserId(ctx) })
          .where(
            and(
              eq(stockCountParticipants.stocktakeId, stocktakeId),
              eq(stockCountParticipants.userId, userId),
            ),
          );
      }
      await this.audit.record(tx, ctx, {
        action: 'PARTICIPANTS',
        entity: 'stocktakes',
        entityId: stocktakeId,
        before: { marks: changed.map((mark) => rows.get(mark.userId)) },
        after: { marks: changed },
      });
    });
    return this.list(stocktakeId);
  }

  /** The counts the caller was called to, newest first, with the mark and its note. */
  async mine(ctx: AuthContext): Promise<MyParticipation[]> {
    const rows = await this.db
      .select({
        stocktakeId: stocktakes.id,
        number: stocktakes.number,
        day: businessDayOf(stocktakes.startedAt),
        scopeLabel: stocktakes.scopeLabel,
        warehouseId: stocktakes.warehouseId,
        came: stockCountParticipants.came,
        rating: stockCountParticipants.rating,
        note: stockCountParticipants.note,
      })
      .from(stockCountParticipants)
      .innerJoin(stocktakes, eq(stocktakes.id, stockCountParticipants.stocktakeId))
      .where(and(eq(stockCountParticipants.userId, ctx.userId), ne(stocktakes.status, 'CANCELLED')))
      .orderBy(desc(stocktakes.id))
      .limit(MY_COUNTS);
    const names = await this.org.warehouseNames([...new Set(rows.map((row) => row.warehouseId))]);
    return rows.map(({ warehouseId, ...row }) => ({
      ...row,
      warehouseName: names.get(warehouseId) ?? '',
    }));
  }

  /** Everyone called to a count that began in the days; a cancelled count is nobody's. */
  async attendance(range: { from: string; to: string }): Promise<CountAttendance[]> {
    if (range.from > range.to) return [];
    return this.db
      .select({
        userId: stockCountParticipants.userId,
        day: businessDayOf(stocktakes.startedAt),
        came: stockCountParticipants.came,
        rating: stockCountParticipants.rating,
      })
      .from(stockCountParticipants)
      .innerJoin(stocktakes, eq(stocktakes.id, stockCountParticipants.stocktakeId))
      .where(and(ne(stocktakes.status, 'CANCELLED'), onBusinessDays(stocktakes.startedAt, range)));
  }

  private rowsOf(tx: Tx, stocktakeId: number): Promise<Row[]> {
    return tx
      .select()
      .from(stockCountParticipants)
      .where(eq(stockCountParticipants.stocktakeId, stocktakeId))
      .orderBy(asc(stockCountParticipants.userId))
      .for('update');
  }

  /** The ids once each; a person not on the list yet must work here now. */
  private async active(
    tx: Tx,
    userIds: readonly number[],
    listed: readonly number[],
  ): Promise<number[]> {
    const ids = [...new Set(userIds)];
    if (ids.length > MAX_COUNT_PARTICIPANTS) {
      throw invalid('userIds', 'max', `at most ${MAX_COUNT_PARTICIPANTS} people`);
    }
    const people = await this.users.summariesOf(ids, tx);
    for (const id of ids) {
      if (!listed.includes(id) && people.get(id)?.status !== 'ACTIVE') {
        throw invalid('userIds', 'active', `user ${id} is not an active employee`);
      }
    }
    return ids;
  }

  private async header(executor: Db | Tx, id: number): Promise<HeaderRow> {
    const [row] = await executor
      .select()
      .from(stocktakes)
      .where(and(eq(stocktakes.id, id), eq(stocktakes.kind, 'PRODUCT')));
    if (!row) throw notFound('stocktake', id);
    return row;
  }

  /** A count that was cancelled calls nobody; an approved one is still marked. */
  private async lock(tx: Tx, ctx: AuthContext, id: number): Promise<void> {
    const [row] = await tx
      .select()
      .from(stocktakes)
      .where(and(eq(stocktakes.id, id), eq(stocktakes.kind, 'PRODUCT')))
      .for('share');
    if (!row) throw notFound('stocktake', id);
    this.scope.assertCanWriteWarehouse(ctx, row.warehouseId);
    if (row.status === 'CANCELLED') {
      throw new AppError('DOC_STATE_INVALID', 'the count was cancelled', { status: row.status });
    }
  }
}
