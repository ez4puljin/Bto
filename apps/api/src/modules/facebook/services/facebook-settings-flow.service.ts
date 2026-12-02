import { randomBytes } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { AppConfig } from '../../../common/config/app-config';
import { maskSecret, openSealed, seal } from '../../../common/crypto/secret-box';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError } from '../../../common/errors/app-error';
import { type AuthContext, AuditService, UserNamesService } from '../../identity';
import {
  FACEBOOK_FETCH,
  type FacebookFetch,
  FacebookError,
  FacebookGraphClient,
} from '../facebook-graph.client';
import { type FacebookAiMode, facebookSettings } from '../schema';

/** Bind each sealed value to its column (the secret also seals Erkhet's, erxes's and WeSend's). */
const TOKEN_CONTEXT = 'facebook_settings.page_token';
const APP_SECRET_CONTEXT = 'facebook_settings.app_secret';

/** The path Meta calls (ADR-0276 #4); the settings page shows it under the public host. */
export const WEBHOOK_PATH = '/api/v1/facebook/webhook';

type SettingsRow = typeof facebookSettings.$inferSelect;

export interface FacebookSettingsView {
  /** What the admin types into Meta's dashboard: the path (under the public host) and the token. */
  webhookPath: string;
  verifyToken: string;
  pageId: string | null;
  pageName: string | null;
  /** The company's public group, offered when a post is shared. */
  groupUrl: string | null;
  /** How the model answers Messenger: DRAFT for a person to send, AUTO on its own. */
  aiMode: FacebookAiMode;
  hasPageToken: boolean;
  hasAppSecret: boolean;
  /** The saved token's and app secret's first characters, then **** (never the whole value). */
  pageTokenMask: string | null;
  appSecretMask: string | null;
  /** A saved value ERKHET_KEY_SECRET no longer opens. */
  unreadable: boolean;
  secretReady: boolean;
  /** Page, token and app secret are all saved: messages are received and replies can be sent. */
  connected: boolean;
  lastEventAt: Date | null;
  lastBadSignatureAt: Date | null;
  updatedAt: Date | null;
  updatedBy: string | null;
}

export interface FacebookSettingsInput {
  /** A new Page token (Meta's dashboard, «Generate token»); null disconnects the Page. */
  pageToken?: string | null;
  /** The app secret (App settings → Basic); null removes it. */
  appSecret?: string | null;
  /** The company's public group (https://www.facebook.com/groups/…); null or '' removes it. */
  groupUrl?: string | null;
  aiMode?: FacebookAiMode;
}

/** A Facebook group's address, as the settings save it. */
export const GROUP_URL = /^https:\/\/(www\.)?facebook\.com\/groups\/[A-Za-z0-9._-]+\/?$/;

/** The saved connection opened, for the inbox and the posts. */
export interface FacebookConnection {
  pageId: string;
  client: FacebookGraphClient;
}

/**
 * The connection to the company's Facebook Page (ADR-0276 #2). A flow service: saving a token asks
 * Meta which Page it belongs to and subscribes the app to that Page's messages, between
 * transactions. Neither the token nor the app secret ever leaves the server or reaches an audit row
 * or a log.
 */
@Injectable()
export class FacebookSettingsFlowService {
  private readonly logger = new Logger(FacebookSettingsFlowService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(FACEBOOK_FETCH) private readonly fetchFn: FacebookFetch,
    private readonly config: AppConfig,
    private readonly audit: AuditService,
    private readonly names: UserNamesService,
  ) {}

  async view(): Promise<FacebookSettingsView> {
    const row = await this.ensureRow();
    const names = row.updatedBy ? await this.names.namesOf([row.updatedBy]) : null;
    const token = this.open(row.pageTokenSealed, TOKEN_CONTEXT);
    const appSecret = this.open(row.appSecretSealed, APP_SECRET_CONTEXT);
    return {
      webhookPath: WEBHOOK_PATH,
      verifyToken: row.verifyToken,
      pageId: row.pageId,
      pageName: row.pageName,
      groupUrl: row.groupUrl,
      aiMode: row.aiMode,
      hasPageToken: Boolean(row.pageTokenSealed),
      hasAppSecret: Boolean(row.appSecretSealed),
      pageTokenMask: maskSecret(token),
      appSecretMask: maskSecret(appSecret),
      unreadable: token === null || appSecret === null,
      secretReady: Boolean(this.config.get('ERKHET_KEY_SECRET')),
      connected: Boolean(row.pageId && token && appSecret),
      lastEventAt: row.lastEventAt,
      lastBadSignatureAt: row.lastBadSignatureAt,
      updatedAt: row.updatedAt,
      updatedBy: row.updatedBy ? (names?.get(row.updatedBy) ?? null) : null,
    };
  }

  async update(actor: AuthContext, input: FacebookSettingsInput): Promise<FacebookSettingsView> {
    const secret = this.config.get('ERKHET_KEY_SECRET');
    const typesSecret = typeof input.pageToken === 'string' || typeof input.appSecret === 'string';
    if (typesSecret && !secret) {
      throw new AppError('ERKHET_KEY_SECRET_MISSING', 'ERKHET_KEY_SECRET is not set on the server');
    }
    await this.ensureRow();
    // A new token is checked with Meta first: which Page it is, and that the Page sends us its messages.
    let page: { id: string; name: string } | null = null;
    if (typeof input.pageToken === 'string') {
      const client = new FacebookGraphClient(input.pageToken.trim(), this.fetchFn);
      try {
        page = await client.page();
        if (!page.id) throw new FacebookError('REFUSED', 'the token names no Page');
        await client.subscribe(page.id);
      } catch (error: unknown) {
        if (error instanceof FacebookError) {
          throw new AppError('FACEBOOK_REFUSED', `facebook refused the token: ${error.detail}`, {
            detail: error.detail,
          });
        }
        throw error;
      }
    }
    await inTransaction(this.db, async (tx) => {
      const [before] = await tx
        .select()
        .from(facebookSettings)
        .where(eq(facebookSettings.id, 1))
        .for('update');
      const next: Partial<SettingsRow> = {};
      if (input.pageToken === null) {
        Object.assign(next, { pageTokenSealed: null, pageId: null, pageName: null });
      } else if (typeof input.pageToken === 'string' && page && secret) {
        next.pageTokenSealed = seal(input.pageToken.trim(), secret, TOKEN_CONTEXT);
        next.pageId = page.id;
        next.pageName = page.name;
      }
      if (input.groupUrl !== undefined) {
        const url = input.groupUrl?.trim() ?? '';
        if (url && !GROUP_URL.test(url)) {
          throw new AppError('VALIDATION_FAILED', 'not a Facebook group address');
        }
        next.groupUrl = url || null;
      }
      if (input.aiMode !== undefined) next.aiMode = input.aiMode;
      if (input.appSecret === null) next.appSecretSealed = null;
      else if (typeof input.appSecret === 'string' && secret) {
        next.appSecretSealed = seal(input.appSecret.trim(), secret, APP_SECRET_CONTEXT);
      }
      await tx
        .update(facebookSettings)
        .set({ ...next, updatedBy: actor.userId, updatedAt: sql`now()` })
        .where(eq(facebookSettings.id, 1));
      await this.audit.record(tx, actor, {
        action: 'UPDATE',
        entity: 'facebook_settings',
        entityId: 1,
        before: { pageId: before?.pageId ?? null, pageName: before?.pageName ?? null },
        after: {
          pageId: next.pageId === undefined ? (before?.pageId ?? null) : next.pageId,
          pageName: next.pageName === undefined ? (before?.pageName ?? null) : next.pageName,
          pageTokenChanged: input.pageToken !== undefined,
          appSecretChanged: input.appSecret !== undefined,
          aiMode: next.aiMode ?? before?.aiMode ?? 'DRAFT',
          groupUrl: next.groupUrl === undefined ? (before?.groupUrl ?? null) : next.groupUrl,
        },
      });
    });
    return this.view();
  }

  /** The row; the first read makes it with a fresh verify token. */
  async ensureRow(): Promise<SettingsRow> {
    const [row] = await this.db.select().from(facebookSettings).where(eq(facebookSettings.id, 1));
    if (row) return row;
    await this.db
      .insert(facebookSettings)
      .values({ id: 1, verifyToken: randomBytes(18).toString('base64url') })
      .onConflictDoNothing();
    const [made] = await this.db.select().from(facebookSettings).where(eq(facebookSettings.id, 1));
    if (!made) throw new Error('facebook_settings row missing after insert');
    return made;
  }

  /** The saved Page and a client for it, or null when the Page is not connected. */
  async connection(): Promise<FacebookConnection | null> {
    const [row] = await this.db.select().from(facebookSettings).where(eq(facebookSettings.id, 1));
    if (!row?.pageId || !row.pageTokenSealed) return null;
    const token = this.open(row.pageTokenSealed, TOKEN_CONTEXT);
    if (!token) {
      this.logger.error('the saved Facebook Page token cannot be opened: check ERKHET_KEY_SECRET');
      return null;
    }
    return { pageId: row.pageId, client: new FacebookGraphClient(token, this.fetchFn) };
  }

  /** The connection or 409 FACEBOOK_NOT_CONNECTED. */
  async aiMode(): Promise<FacebookAiMode> {
    const [row] = await this.db
      .select({ aiMode: facebookSettings.aiMode })
      .from(facebookSettings)
      .where(eq(facebookSettings.id, 1));
    return row?.aiMode ?? 'DRAFT';
  }

  /** The company's public group, or null. */
  async groupUrl(): Promise<string | null> {
    const [row] = await this.db
      .select({ groupUrl: facebookSettings.groupUrl })
      .from(facebookSettings)
      .where(eq(facebookSettings.id, 1));
    return row?.groupUrl ?? null;
  }

  async requireConnection(): Promise<FacebookConnection> {
    const connection = await this.connection();
    if (!connection) {
      throw new AppError('FACEBOOK_NOT_CONNECTED', 'the Facebook Page is not connected');
    }
    return connection;
  }

  /** What the webhook needs: the verify token, the app secret and the Page id. */
  async webhookKeys(): Promise<{
    verifyToken: string;
    appSecret: string | null;
    pageId: string | null;
  }> {
    const row = await this.ensureRow();
    return {
      verifyToken: row.verifyToken,
      appSecret: this.open(row.appSecretSealed, APP_SECRET_CONTEXT) ?? null,
      pageId: row.pageId,
    };
  }

  async recordEvent(signed: boolean): Promise<void> {
    await this.db
      .update(facebookSettings)
      .set(signed ? { lastEventAt: sql`now()` } : { lastBadSignatureAt: sql`now()` })
      .where(eq(facebookSettings.id, 1));
  }

  /** undefined: nothing saved; null: saved and ERKHET_KEY_SECRET does not open it. */
  private open(sealed: string | null, context: string): string | null | undefined {
    if (!sealed) return undefined;
    const secret = this.config.get('ERKHET_KEY_SECRET');
    return secret ? openSealed(sealed, secret, context) : null;
  }
}
