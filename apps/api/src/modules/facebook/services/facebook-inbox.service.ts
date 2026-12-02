import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, gt, isNull, lt, or, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { notFound } from '../../../common/errors/app-error';
import { decodeCursor, invalidCursor, toPage } from '../../../common/pagination/page';
import { UserNamesService } from '../../identity';
import {
  previewOf,
  type ReplyWindow,
  replyWindow,
  type WebhookAttachment,
  type WebhookMessage,
} from '../facebook-webhook';
import { facebookConversations, facebookMessages } from '../schema';

export interface FacebookConversationView {
  id: number;
  psid: string;
  name: string | null;
  lastMessageAt: Date;
  lastMessageText: string | null;
  lastIncomingAt: Date | null;
  unread: number;
  window: ReplyWindow;
}

export interface FacebookMessageView {
  id: number;
  direction: 'IN' | 'OUT';
  body: string | null;
  attachments: WebhookAttachment[];
  /** The staff member who wrote it in Bto; null for the person's messages and Facebook's own inbox. */
  sentByName: string | null;
  sentInBto: boolean;
  /** Sent by the model on its own (the AUTO mode). */
  byAi: boolean;
  sentAt: Date;
}

type ConversationRow = typeof facebookConversations.$inferSelect;

const PAGE = 30;

/**
 * The Page's Messenger conversations in Bto (ADR-0276 #3): what the webhook delivered and what staff
 * answered. Only this service writes the facebook conversation and message tables.
 */
@Injectable()
export class FacebookInboxService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly names: UserNamesService,
  ) {}

  /**
   * Stores the messages of one webhook call; a message already kept (by Meta's `mid`) is skipped.
   * Returns the people whose name is not known yet.
   */
  async store(
    messages: readonly WebhookMessage[],
  ): Promise<{ unnamed: string[]; incoming: number[] }> {
    if (messages.length === 0) return { unnamed: [], incoming: [] };
    return inTransaction(this.db, async (tx) => {
      const unnamed = new Set<string>();
      const incomingIds = new Set<number>();
      for (const message of messages) {
        const conversation = await this.conversationOf(tx, message.psid, message.sentAt);
        const [inserted] = await tx
          .insert(facebookMessages)
          .values({
            conversationId: conversation.id,
            mid: message.mid,
            direction: message.direction,
            body: message.text,
            attachments: message.attachments.length > 0 ? message.attachments : null,
            sentAt: message.sentAt,
          })
          .onConflictDoNothing()
          .returning({ id: facebookMessages.id });
        if (!inserted) continue;
        const incoming = message.direction === 'IN';
        await tx
          .update(facebookConversations)
          .set({
            lastMessageAt: sql`greatest(${facebookConversations.lastMessageAt}, ${message.sentAt})`,
            lastMessageText: previewOf(message),
            ...(incoming
              ? {
                  lastIncomingAt: sql`greatest(coalesce(${facebookConversations.lastIncomingAt}, ${message.sentAt}), ${message.sentAt})`,
                  unread: sql`${facebookConversations.unread} + 1`,
                }
              : {}),
          })
          .where(eq(facebookConversations.id, conversation.id));
        if (conversation.name === null) unnamed.add(message.psid);
        if (incoming) incomingIds.add(conversation.id);
      }
      return { unnamed: [...unnamed], incoming: [...incomingIds] };
    });
  }

  async setName(psid: string, name: string): Promise<void> {
    await this.db
      .update(facebookConversations)
      .set({ name: name.slice(0, 200) })
      .where(and(eq(facebookConversations.psid, psid), isNull(facebookConversations.name)));
  }

  /** A reply sent from Bto; the echo Meta sends of it later is skipped by its `mid`. */
  async recordReply(
    conversationId: number,
    userId: number | null,
    mid: string,
    body: string | null,
    attachments: WebhookAttachment[] = [],
    inTx?: (tx: Tx) => Promise<void>,
  ): Promise<FacebookMessageView> {
    const byAi = userId === null;
    const now = new Date();
    const preview = body ?? previewOf({ text: null, attachments });
    const [row] = await inTransaction(this.db, async (tx) => {
      const rows = await tx
        .insert(facebookMessages)
        .values({
          conversationId,
          mid: mid || null,
          direction: 'OUT',
          body,
          attachments: attachments.length > 0 ? attachments : null,
          sentBy: userId,
          byAi,
          sentAt: now,
        })
        .onConflictDoNothing()
        .returning();
      await tx
        .update(facebookConversations)
        .set({
          lastMessageAt: now,
          lastMessageText: preview.slice(0, 200),
          // The model's answer leaves the conversation unread: no person has seen it yet.
          ...(byAi ? {} : { unread: 0 }),
        })
        .where(eq(facebookConversations.id, conversationId));
      if (inTx) await inTx(tx);
      return rows;
    });
    const names = userId === null ? new Map<number, string>() : await this.names.namesOf([userId]);
    return {
      id: row?.id ?? 0,
      direction: 'OUT',
      body,
      attachments,
      sentByName: userId === null ? null : (names.get(userId) ?? null),
      sentInBto: true,
      byAi,
      sentAt: now,
    };
  }

  /** The conversations, latest message first. */
  async list(input: {
    cursor?: string;
    limit?: number;
    unreadOnly?: boolean;
  }): Promise<{ data: FacebookConversationView[]; nextCursor: string | null }> {
    const limit = input.limit ?? PAGE;
    const after = decodeCursor(input.cursor);
    let keyset;
    if (after) {
      const { at, id } = after;
      if (typeof at !== 'string' || typeof id !== 'number') throw invalidCursor();
      const when = new Date(at);
      keyset = or(
        lt(facebookConversations.lastMessageAt, when),
        and(eq(facebookConversations.lastMessageAt, when), lt(facebookConversations.id, id)),
      );
    }
    const rows = await this.db
      .select()
      .from(facebookConversations)
      .where(and(keyset, input.unreadOnly ? gt(facebookConversations.unread, 0) : undefined))
      .orderBy(desc(facebookConversations.lastMessageAt), desc(facebookConversations.id))
      .limit(limit + 1);
    const now = new Date();
    const page = toPage(rows, limit, (row) => ({
      at: row.lastMessageAt.toISOString(),
      id: row.id,
    }));
    return { data: page.data.map((row) => viewOf(row, now)), nextCursor: page.nextCursor };
  }

  async one(id: number): Promise<FacebookConversationView> {
    return viewOf(await this.row(id), new Date());
  }

  async row(id: number): Promise<ConversationRow> {
    const [row] = await this.db
      .select()
      .from(facebookConversations)
      .where(eq(facebookConversations.id, id));
    if (!row) throw notFound('facebook conversation', id);
    return row;
  }

  /** The newest messages of a conversation, oldest first; older ones page by `before`. */
  async messages(
    id: number,
    before: number | undefined,
  ): Promise<{ data: FacebookMessageView[]; hasOlder: boolean }> {
    await this.row(id);
    const rows = await this.db
      .select()
      .from(facebookMessages)
      .where(
        and(
          eq(facebookMessages.conversationId, id),
          before === undefined ? undefined : lt(facebookMessages.id, before),
        ),
      )
      .orderBy(desc(facebookMessages.id))
      .limit(51);
    const page = rows.slice(0, 50).reverse();
    const staff = [...new Set(page.flatMap((row) => (row.sentBy ? [row.sentBy] : [])))];
    const names = staff.length > 0 ? await this.names.namesOf(staff) : new Map<number, string>();
    return {
      hasOlder: rows.length > 50,
      data: page.map((row) => ({
        id: row.id,
        direction: row.direction,
        body: row.body,
        attachments: Array.isArray(row.attachments) ? (row.attachments as WebhookAttachment[]) : [],
        sentByName: row.sentBy ? (names.get(row.sentBy) ?? null) : null,
        sentInBto: row.sentBy !== null || row.byAi,
        byAi: row.byAi,
        sentAt: row.sentAt,
      })),
    };
  }

  async markRead(id: number): Promise<void> {
    await this.db
      .update(facebookConversations)
      .set({ unread: 0 })
      .where(eq(facebookConversations.id, id));
  }

  /** How many conversations hold unread messages: the menu's badge. */
  async unreadCount(): Promise<number> {
    const [row] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(facebookConversations)
      .where(gt(facebookConversations.unread, 0));
    return row?.count ?? 0;
  }

  private async conversationOf(tx: Tx, psid: string, at: Date): Promise<ConversationRow> {
    await tx
      .insert(facebookConversations)
      .values({ psid, lastMessageAt: at })
      .onConflictDoNothing();
    const [row] = await tx
      .select()
      .from(facebookConversations)
      .where(eq(facebookConversations.psid, psid))
      .for('update');
    if (!row) throw new Error(`facebook conversation of ${psid} missing after insert`);
    return row;
  }
}

function viewOf(row: ConversationRow, now: Date): FacebookConversationView {
  return {
    id: row.id,
    psid: row.psid,
    name: row.name,
    lastMessageAt: row.lastMessageAt,
    lastMessageText: row.lastMessageText,
    lastIncomingAt: row.lastIncomingAt,
    unread: row.unread,
    window: replyWindow(row.lastIncomingAt, now),
  };
}
