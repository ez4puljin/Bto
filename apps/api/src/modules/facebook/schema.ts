import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { jsonValue } from '../../common/db/types';
import { users } from '../identity/schema';
import { marketingImages } from '../marketing/schema';

// The tables owned by the facebook module (docs/modules/facebook.md, ADR-0276): the company's
// Facebook Page connected to Bto, its Messenger conversations and the pictures published to it.

const id = () => bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity();
const ref = (name: string) => bigint(name, { mode: 'number' });
const userRef = (name: string) => ref(name).references(() => users.id);
const at = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => at('created_at').notNull().defaultNow();

export const FACEBOOK_DIRECTIONS = ['IN', 'OUT'] as const;
export type FacebookDirection = (typeof FACEBOOK_DIRECTIONS)[number];

/** How the model answers Messenger (owner 2026-12-03): it drafts for a person, or sends itself. */
export const FACEBOOK_AI_MODES = ['DRAFT', 'AUTO'] as const;
export type FacebookAiMode = (typeof FACEBOOK_AI_MODES)[number];

export const FACEBOOK_POST_STATUSES = ['PUBLISHED', 'FAILED'] as const;
export type FacebookPostStatus = (typeof FACEBOOK_POST_STATUSES)[number];

/**
 * The connection, one row (ADR-0276 #2): the Page the token belongs to, the app secret that signs
 * Meta's webhook calls and the Page token, both sealed under ERKHET_KEY_SECRET with their own
 * context, and the verify token the admin types into Meta's dashboard (not a secret: it only proves
 * that the webhook address is ours when Meta first calls it).
 */
export const facebookSettings = pgTable(
  'facebook_settings',
  {
    id: smallint('id').primaryKey(),
    verifyToken: text('verify_token').notNull(),
    pageId: text('page_id'),
    pageName: text('page_name'),
    appSecretSealed: text('app_secret_sealed'),
    pageTokenSealed: text('page_token_sealed'),
    /** The company's public Facebook group (owner 2026-12-03): Bto offers it when a post is shared. */
    groupUrl: text('group_url'),
    aiMode: text('ai_mode', { enum: FACEBOOK_AI_MODES }).notNull().default('DRAFT'),
    /** When Meta last delivered a signed event, and the last one it signed wrongly. */
    lastEventAt: at('last_event_at'),
    lastBadSignatureAt: at('last_bad_signature_at'),
    updatedBy: userRef('updated_by'),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => [
    check('facebook_settings_single', sql`${t.id} = 1`),
    check('facebook_settings_verify_token', sql`char_length(${t.verifyToken}) BETWEEN 16 AND 200`),
    check('facebook_settings_ai_mode', sql`${t.aiMode} IN ('DRAFT', 'AUTO')`),
    check(
      'facebook_settings_group_url',
      sql`${t.groupUrl} IS NULL OR ${t.groupUrl} ~ '^https://(www\\.)?facebook\\.com/groups/[A-Za-z0-9._-]+/?$'`,
    ),
  ],
);

/**
 * A person who wrote to the Page (ADR-0276 #3), by the page-scoped id Meta gives them (`psid`).
 * `last_incoming_at` is their last message: Meta lets the Page answer freely for 24 hours after it,
 * and a person for 7 days (the HUMAN_AGENT tag). `unread` counts their messages since staff last
 * opened the conversation.
 */
export const facebookConversations = pgTable(
  'facebook_conversations',
  {
    id: id(),
    psid: text('psid').notNull(),
    name: text('name'),
    lastMessageAt: at('last_message_at').notNull(),
    lastMessageText: text('last_message_text'),
    lastIncomingAt: at('last_incoming_at'),
    unread: integer('unread').notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('facebook_conversations_psid_key').on(t.psid),
    index('facebook_conversations_last_idx').on(t.lastMessageAt, t.id),
    check('facebook_conversations_unread', sql`${t.unread} >= 0`),
  ],
);

/**
 * A message (ADR-0276 #3), written once. `mid` is Meta's id: a webhook delivered twice, or the echo
 * of a reply sent from Bto, is stored once. OUT with `sent_by` was written in Bto; OUT without it was
 * written in Facebook's own inbox (an echo). `attachments` is `[{ type, url }]` as Meta sent it.
 */
export const facebookMessages = pgTable(
  'facebook_messages',
  {
    id: id(),
    conversationId: ref('conversation_id')
      .notNull()
      .references(() => facebookConversations.id),
    mid: text('mid'),
    direction: text('direction', { enum: FACEBOOK_DIRECTIONS }).notNull(),
    body: text('body'),
    attachments: jsonValue('attachments'),
    sentBy: userRef('sent_by'),
    /** Sent by the model on its own (the AUTO mode), never by a person. */
    byAi: boolean('by_ai').notNull().default(false),
    sentAt: at('sent_at').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('facebook_messages_mid_key').on(t.mid),
    index('facebook_messages_conversation_idx').on(t.conversationId, t.sentAt, t.id),
    check('facebook_messages_direction', sql`${t.direction} IN ('IN', 'OUT')`),
    check('facebook_messages_sent_by', sql`${t.sentBy} IS NULL OR ${t.direction} = 'OUT'`),
    check(
      'facebook_messages_by_ai',
      sql`NOT ${t.byAi} OR (${t.direction} = 'OUT' AND ${t.sentBy} IS NULL)`,
    ),
    check(
      'facebook_messages_content',
      sql`${t.body} IS NOT NULL OR jsonb_typeof(${t.attachments}) = 'array'`,
    ),
  ],
);

/** A marketing picture published to the Page (ADR-0276 #5), or the attempt Meta refused. */
export const facebookPosts = pgTable(
  'facebook_posts',
  {
    id: id(),
    marketingImageId: ref('marketing_image_id')
      .notNull()
      .references(() => marketingImages.id),
    caption: text('caption'),
    status: text('status', { enum: FACEBOOK_POST_STATUSES }).notNull(),
    facebookPostId: text('facebook_post_id'),
    failure: text('failure'),
    createdBy: userRef('created_by').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index('facebook_posts_image_idx').on(t.marketingImageId),
    check('facebook_posts_status', sql`${t.status} IN ('PUBLISHED', 'FAILED')`),
    check(
      'facebook_posts_outcome',
      sql`(${t.status} = 'PUBLISHED') = (${t.facebookPostId} IS NOT NULL)`,
    ),
  ],
);
