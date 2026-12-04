import { Inject, Injectable } from '@nestjs/common';
import { searchKeys } from '@tugeel/shared/text';
import { and, asc, desc, eq, lt, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { invalid } from '../../../common/errors/app-error';
import { DEFAULT_PAGE_LIMIT, decodeCursor, toPage } from '../../../common/pagination/page';
import { CatalogService } from '../../catalog';
import { type AuthContext, AuditService } from '../../identity';
import { PhoneError } from '../phone-agent.errors';
import { PHONE_LIMITS, type PhoneAliasSource, type PhoneAliasStatus } from '../phone-agent.rules';
import { phoneAgentLessons, phoneProductAliases } from '../schema';

export interface PhoneAliasView {
  id: number;
  phrase: string;
  productId: number;
  productName: string;
  productSku: string;
  status: PhoneAliasStatus;
  source: PhoneAliasSource;
  callId: number | null;
  createdAt: Date;
  decidedAt: Date | null;
}

export interface PhoneLessonView {
  id: number;
  text: string;
  active: boolean;
  callId: number | null;
  createdAt: Date;
  updatedAt: Date;
}

/** An AI guess after a call: the caller's words and the product they most likely meant. */
export interface PhoneAliasGuess {
  phrase: string;
  productId: number;
}

type AliasRow = typeof phoneProductAliases.$inferSelect;
type LessonRow = typeof phoneAgentLessons.$inferSelect;

/** «  Улаан   кола » → «Улаан кола»; refused when empty or too long. */
export function cleanPhrase(value: string): { phrase: string; key: string } {
  const phrase = value.replace(/\s+/g, ' ').trim();
  const key = searchKeys(phrase).strict.trim();
  if (phrase.length === 0 || phrase.length > PHONE_LIMITS.aliasMax || key.length === 0) {
    throw invalid(
      'phrase',
      'length',
      `a phrase is 1 to ${PHONE_LIMITS.aliasMax} characters with a letter or digit`,
    );
  }
  return { phrase, key };
}

function cleanLesson(value: string): string {
  const text = value.replace(/\s+/g, ' ').trim();
  if (text.length === 0 || text.length > PHONE_LIMITS.lessonMax) {
    throw invalid('text', 'length', `a lesson is 1 to ${PHONE_LIMITS.lessonMax} characters`);
  }
  return text;
}

/**
 * What the phone line learns (ADR-0283): the words callers use for products (aliases) and the
 * instructions staff teach the agent after reading its calls (lessons). The model itself is never
 * retrained: the search finds a product by its ACTIVE aliases, and every answered call carries the
 * active lessons to the agent. The AI's own guesses after a call wait as SUGGESTED until a person
 * keeps or rejects them; a rejected guess is never offered again.
 */
@Injectable()
export class PhoneLearningService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly catalog: CatalogService,
    private readonly audit: AuditService,
  ) {}

  // ---- aliases ------------------------------------------------------------------------------

  async aliases(query: {
    status?: PhoneAliasStatus;
    cursor?: string;
    limit?: number;
  }): Promise<{ data: PhoneAliasView[]; nextCursor: string | null }> {
    const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
    const cursor = decodeCursor(query.cursor);
    const after = typeof cursor?.id === 'number' ? cursor.id : null;
    const rows = await this.db
      .select()
      .from(phoneProductAliases)
      .where(
        and(
          eq(phoneProductAliases.status, query.status ?? 'ACTIVE'),
          after === null ? undefined : lt(phoneProductAliases.id, after),
        ),
      )
      .orderBy(desc(phoneProductAliases.id))
      .limit(limit + 1);
    const page = toPage(rows, limit, (row) => ({ id: row.id }));
    return { data: await this.views(page.data), nextCursor: page.nextCursor };
  }

  /**
   * A person teaches a word: the product is found by it from the next search on. The same word
   * for the same product again switches it back on (it may have been a rejected AI guess).
   */
  async teachAlias(
    ctx: AuthContext,
    input: { phrase: string; productId: number },
  ): Promise<PhoneAliasView> {
    const { phrase, key } = cleanPhrase(input.phrase);
    await this.productOrThrow(input.productId);
    const row = await inTransaction(this.db, async (tx) => {
      const [before] = await tx
        .select()
        .from(phoneProductAliases)
        .where(
          and(
            eq(phoneProductAliases.productId, input.productId),
            eq(phoneProductAliases.phraseKey, key),
          ),
        )
        .for('update');
      const now = new Date();
      const [after] = before
        ? await tx
            .update(phoneProductAliases)
            .set({
              phrase,
              status: 'ACTIVE',
              decidedBy: ctx.userId,
              decidedAt: now,
              updatedAt: now,
            })
            .where(eq(phoneProductAliases.id, before.id))
            .returning()
        : await tx
            .insert(phoneProductAliases)
            .values({
              phrase,
              phraseKey: key,
              productId: input.productId,
              status: 'ACTIVE',
              source: 'STAFF',
              createdBy: ctx.userId,
            })
            .returning();
      if (!after) throw new Error('phone alias not written');
      await this.audit.record(tx, ctx, {
        action: before ? 'UPDATE' : 'CREATE',
        entity: 'phone_product_aliases',
        entityId: after.id,
        ...(before ? { before: auditableAlias(before) } : {}),
        after: auditableAlias(after),
      });
      return after;
    });
    const [view] = await this.views([row]);
    if (!view) throw new Error('phone alias view missing');
    return view;
  }

  /** Keep (ACTIVE) or reject (REJECTED) a word: an AI guess, or a word that turned out wrong. */
  async decideAlias(
    ctx: AuthContext,
    id: number,
    status: Exclude<PhoneAliasStatus, 'SUGGESTED'>,
  ): Promise<PhoneAliasView> {
    const row = await inTransaction(this.db, async (tx) => {
      const [before] = await tx
        .select()
        .from(phoneProductAliases)
        .where(eq(phoneProductAliases.id, id))
        .for('update');
      if (!before) throw new PhoneError('PHONE_ALIAS_NOT_FOUND', `phone alias ${id}`, { id });
      if (before.status === status) return before;
      const now = new Date();
      const [after] = await tx
        .update(phoneProductAliases)
        .set({ status, decidedBy: ctx.userId, decidedAt: now, updatedAt: now })
        .where(eq(phoneProductAliases.id, id))
        .returning();
      if (!after) throw new Error('phone alias not updated');
      await this.audit.record(tx, ctx, {
        action: 'UPDATE',
        entity: 'phone_product_aliases',
        entityId: id,
        before: auditableAlias(before),
        after: auditableAlias(after),
      });
      return after;
    });
    const [view] = await this.views([row]);
    if (!view) throw new Error('phone alias view missing');
    return view;
  }

  /**
   * The AI's guesses after one call, stored as SUGGESTED: a word already known for that product
   * (taught, suggested or rejected) is left as it is. Returns how many were added.
   */
  async suggestAliases(
    tx: Tx,
    callId: number,
    guesses: readonly PhoneAliasGuess[],
  ): Promise<number> {
    let added = 0;
    for (const guess of guesses) {
      let cleaned: { phrase: string; key: string };
      try {
        cleaned = cleanPhrase(guess.phrase);
      } catch {
        continue;
      }
      const inserted = await tx
        .insert(phoneProductAliases)
        .values({
          phrase: cleaned.phrase,
          phraseKey: cleaned.key,
          productId: guess.productId,
          status: 'SUGGESTED',
          source: 'AI',
          callId,
        })
        .onConflictDoNothing()
        .returning({ id: phoneProductAliases.id });
      added += inserted.length;
    }
    return added;
  }

  /** The ACTIVE words by product, for the phone's search index. */
  async activeAliases(): Promise<Map<number, string[]>> {
    const rows = await this.db
      .select({ productId: phoneProductAliases.productId, phrase: phoneProductAliases.phrase })
      .from(phoneProductAliases)
      .where(eq(phoneProductAliases.status, 'ACTIVE'))
      .orderBy(asc(phoneProductAliases.id));
    const byProduct = new Map<number, string[]>();
    for (const row of rows) {
      byProduct.set(row.productId, [...(byProduct.get(row.productId) ?? []), row.phrase]);
    }
    return byProduct;
  }

  /**
   * Changes whenever a word is taught, kept or rejected: the search rebuilds its index when it
   * differs from the one the index was built with.
   */
  async aliasStamp(): Promise<string> {
    const [row] = await this.db
      .select({
        count: sql<string>`count(*)::text`,
        at: sql<string>`coalesce(max(${phoneProductAliases.updatedAt})::text, '')`,
      })
      .from(phoneProductAliases);
    return `${row?.count ?? '0'}@${row?.at ?? ''}`;
  }

  // ---- lessons ------------------------------------------------------------------------------

  async lessons(): Promise<PhoneLessonView[]> {
    const rows = await this.db
      .select()
      .from(phoneAgentLessons)
      .orderBy(desc(phoneAgentLessons.active), desc(phoneAgentLessons.id));
    return rows.map(lessonView);
  }

  async teachLesson(
    ctx: AuthContext,
    input: { text: string; callId?: number | null },
  ): Promise<PhoneLessonView> {
    const text = cleanLesson(input.text);
    return inTransaction(this.db, async (tx) => {
      await this.assertRoom(tx, text.length, null);
      const [row] = await tx
        .insert(phoneAgentLessons)
        .values({ text, callId: input.callId ?? null, createdBy: ctx.userId })
        .returning();
      if (!row) throw new Error('phone lesson not inserted');
      await this.audit.record(tx, ctx, {
        action: 'CREATE',
        entity: 'phone_agent_lessons',
        entityId: row.id,
        after: auditableLesson(row),
      });
      return lessonView(row);
    });
  }

  async updateLesson(
    ctx: AuthContext,
    id: number,
    patch: { text?: string; active?: boolean },
  ): Promise<PhoneLessonView> {
    return inTransaction(this.db, async (tx) => {
      const [before] = await tx
        .select()
        .from(phoneAgentLessons)
        .where(eq(phoneAgentLessons.id, id))
        .for('update');
      if (!before) throw new PhoneError('PHONE_LESSON_NOT_FOUND', `phone lesson ${id}`, { id });
      const text = patch.text === undefined ? before.text : cleanLesson(patch.text);
      const active = patch.active ?? before.active;
      if (active) await this.assertRoom(tx, text.length, id);
      const [after] = await tx
        .update(phoneAgentLessons)
        .set({ text, active, updatedAt: new Date() })
        .where(eq(phoneAgentLessons.id, id))
        .returning();
      if (!after) throw new Error('phone lesson not updated');
      await this.audit.record(tx, ctx, {
        action: 'UPDATE',
        entity: 'phone_agent_lessons',
        entityId: id,
        before: auditableLesson(before),
        after: auditableLesson(after),
      });
      return lessonView(after);
    });
  }

  /**
   * The active lessons as the agent hears them (the dynamic variable `lessons`): one line each,
   * oldest first; «-» when there is none, so the prompt's placeholder is never empty.
   */
  async lessonsText(executor: Db | Tx = this.db): Promise<string> {
    const rows = await executor
      .select({ text: phoneAgentLessons.text })
      .from(phoneAgentLessons)
      .where(eq(phoneAgentLessons.active, true))
      .orderBy(asc(phoneAgentLessons.id));
    return rows.length === 0 ? '-' : rows.map((row) => `- ${row.text}`).join('\n');
  }

  /** The active lessons together stay within what one call carries. */
  private async assertRoom(tx: Tx, length: number, except: number | null): Promise<void> {
    // One writer at a time, so two people adding lessons at once cannot pass the limit together.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('phone_agent_lessons'))`);
    const rows = await tx
      .select({ id: phoneAgentLessons.id, text: phoneAgentLessons.text })
      .from(phoneAgentLessons)
      .where(eq(phoneAgentLessons.active, true));
    const used = rows
      .filter((row) => row.id !== except)
      .reduce((sum, row) => sum + row.text.length + 3, 0);
    if (used + length + 3 > PHONE_LIMITS.lessonsTotalMax) {
      throw new PhoneError('PHONE_LESSONS_FULL', 'the active lessons are too long together', {
        max: PHONE_LIMITS.lessonsTotalMax,
      });
    }
  }

  private async productOrThrow(productId: number): Promise<void> {
    const [product] = await this.catalog.getMany([productId]);
    if (!product) {
      throw new PhoneError('PHONE_PRODUCT_NOT_FOUND', `product ${productId}`, { productId });
    }
  }

  private async views(rows: readonly AliasRow[]): Promise<PhoneAliasView[]> {
    const products = new Map(
      (await this.catalog.getMany([...new Set(rows.map((row) => row.productId))])).map(
        (product) => [product.id, product],
      ),
    );
    return rows.map((row) => ({
      id: row.id,
      phrase: row.phrase,
      productId: row.productId,
      productName: products.get(row.productId)?.name ?? '',
      productSku: products.get(row.productId)?.sku ?? '',
      status: row.status,
      source: row.source,
      callId: row.callId,
      createdAt: row.createdAt,
      decidedAt: row.decidedAt,
    }));
  }
}

const lessonView = (row: LessonRow): PhoneLessonView => ({
  id: row.id,
  text: row.text,
  active: row.active,
  callId: row.callId,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

const auditableAlias = (row: AliasRow) => ({
  phrase: row.phrase,
  productId: row.productId,
  status: row.status,
  source: row.source,
  callId: row.callId,
});

const auditableLesson = (row: LessonRow) => ({
  text: row.text,
  active: row.active,
  callId: row.callId,
});
