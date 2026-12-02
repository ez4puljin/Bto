import { Injectable, Logger } from '@nestjs/common';
import { AppError } from '../../../common/errors/app-error';
import type { AuthContext } from '../../identity';
import { FacebookError, signatureMatches } from '../facebook-graph.client';
import { FACEBOOK_TEXT_MAX, readWebhook, replyWindow } from '../facebook-webhook';
import { type FacebookMessageView, FacebookInboxService } from './facebook-inbox.service';
import { FacebookSettingsFlowService } from './facebook-settings-flow.service';

export type WebhookOutcome = 'STORED' | 'BAD_SIGNATURE' | 'NOT_CONFIGURED';

/**
 * Meta's webhook and the replies (ADR-0276 #3, #4): Meta's calls are checked against the app
 * secret before anything is kept; a reply goes to Meta first and is kept once Meta took it. Meta is
 * never called inside a transaction.
 */
@Injectable()
export class FacebookInboxFlowService {
  private readonly logger = new Logger(FacebookInboxFlowService.name);

  constructor(
    private readonly settings: FacebookSettingsFlowService,
    private readonly inbox: FacebookInboxService,
  ) {}

  /** Meta's first call: the challenge is answered only for our verify token. */
  async verify(mode: unknown, token: unknown, challenge: unknown): Promise<string | null> {
    const keys = await this.settings.webhookKeys();
    if (mode !== 'subscribe' || typeof challenge !== 'string') return null;
    return token === keys.verifyToken ? challenge : null;
  }

  async receive(raw: Buffer | undefined, signature: string | undefined): Promise<WebhookOutcome> {
    const keys = await this.settings.webhookKeys();
    if (!keys.appSecret) return 'NOT_CONFIGURED';
    if (!raw || !signatureMatches(raw, signature, keys.appSecret)) {
      await this.settings.recordEvent(false);
      this.logger.warn('a Facebook webhook call with a wrong signature was refused');
      return 'BAD_SIGNATURE';
    }
    await this.settings.recordEvent(true);
    let body: unknown;
    try {
      body = JSON.parse(raw.toString('utf8'));
    } catch {
      return 'STORED';
    }
    const unnamed = await this.inbox.store(readWebhook(body, keys.pageId));
    // Names are asked after Meta has its answer: the webhook must answer within seconds.
    if (unnamed.length > 0) {
      setImmediate(() => {
        void this.fillNames(unnamed);
      });
    }
    return 'STORED';
  }

  async reply(
    actor: AuthContext,
    conversationId: number,
    text: string,
  ): Promise<FacebookMessageView> {
    const body = text.trim();
    if (!body || body.length > FACEBOOK_TEXT_MAX) {
      throw new AppError('VALIDATION_FAILED', 'the reply is empty or too long', undefined, [
        { path: 'text', constraint: 'length', message: 'the reply is empty or too long' },
      ]);
    }
    const conversation = await this.inbox.row(conversationId);
    const window = replyWindow(conversation.lastIncomingAt, new Date());
    if (window === 'CLOSED') {
      throw new AppError('FACEBOOK_WINDOW_CLOSED', 'more than 7 days since the last message');
    }
    const { client } = await this.settings.requireConnection();
    let sent;
    try {
      sent = await client.sendText(conversation.psid, body, window === 'HUMAN_AGENT');
    } catch (error: unknown) {
      if (error instanceof FacebookError) {
        throw new AppError('FACEBOOK_REFUSED', `facebook refused the reply: ${error.detail}`, {
          detail: error.detail,
        });
      }
      throw error;
    }
    return this.inbox.recordReply(conversationId, actor.userId, sent.messageId, body);
  }

  private async fillNames(psids: readonly string[]): Promise<void> {
    try {
      const connection = await this.settings.connection();
      if (!connection) return;
      for (const psid of psids) {
        const name = await connection.client.personName(psid);
        if (name) await this.inbox.setName(psid, name);
      }
    } catch (error: unknown) {
      this.logger.warn(`Facebook names were not read: ${String(error)}`);
    }
  }
}
