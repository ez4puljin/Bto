import { createHmac, timingSafeEqual } from 'node:crypto';

/** The module's own way out to Meta; tests replace it with a scripted fetch. */
export const FACEBOOK_FETCH = Symbol('FACEBOOK_FETCH');
export type FacebookFetch = (url: string, init: RequestInit) => Promise<Response>;

/** Meta's Graph API (ADR-0276 #1): v26.0, released 2026-07-29. A new version is a one-line change. */
export const GRAPH_BASE = 'https://graph.facebook.com/v26.0';

const TIMEOUT_MS = 20_000;

/** A string Meta answered, or ''. */
const textOf = (value: unknown): string => (typeof value === 'string' ? value : '');

/** Why a call to Meta failed; `detail` is Meta's own English words, never a token. */
export class FacebookError extends Error {
  constructor(
    readonly reason: 'UNREACHABLE' | 'REFUSED',
    readonly detail: string,
    readonly status: number | null = null,
    /** Meta's error code (190: the token is no longer valid; 10, 200: a missing permission). */
    readonly code: number | null = null,
  ) {
    super(`facebook ${reason}: ${detail}`);
  }
}

export interface PageIdentity {
  id: string;
  name: string;
}

export interface SentMessage {
  messageId: string;
}

/**
 * The few Graph calls Bto makes, with one Page token. Never called inside a transaction; the token
 * is sent in the Authorization header, never in a URL that a log could keep.
 */
export class FacebookGraphClient {
  constructor(
    private readonly token: string,
    private readonly fetchFn: FacebookFetch,
  ) {}

  /** The Page the token belongs to (a Page token answers `/me` as that Page). */
  async page(): Promise<PageIdentity> {
    const body = await this.call('GET', '/me?fields=id,name');
    return { id: textOf(body.id), name: textOf(body.name) };
  }

  /** Subscribes the app to the Page's Messenger events: without it Meta sends nothing. */
  async subscribe(pageId: string): Promise<void> {
    const fields = 'messages,message_echoes';
    await this.call(
      'POST',
      `/${encodeURIComponent(pageId)}/subscribed_apps?subscribed_fields=${fields}`,
    );
  }

  /** A person's name as the Page sees it; null when Meta will not say. */
  async personName(psid: string): Promise<string | null> {
    try {
      const body = await this.call(
        'GET',
        `/${encodeURIComponent(psid)}?fields=first_name,last_name,name`,
      );
      const name =
        typeof body.name === 'string' && body.name.trim()
          ? body.name
          : [body.first_name, body.last_name].filter((part) => typeof part === 'string').join(' ');
      return name.trim() || null;
    } catch (error: unknown) {
      if (error instanceof FacebookError) return null;
      throw error;
    }
  }

  /**
   * A text reply. Within 24 hours of the person's last message it is a RESPONSE; later, up to
   * 7 days, a person's answer carries the HUMAN_AGENT tag (Meta refuses anything later).
   */
  async sendText(psid: string, text: string, humanAgent: boolean): Promise<SentMessage> {
    const body = await this.call('POST', '/me/messages', {
      recipient: { id: psid },
      message: { text },
      ...(humanAgent
        ? { messaging_type: 'MESSAGE_TAG', tag: 'HUMAN_AGENT' }
        : { messaging_type: 'RESPONSE' }),
    });
    return { messageId: textOf(body.message_id) };
  }

  /** A picture published on the Page's timeline with its text; Meta's post id. */
  async publishPhoto(
    pageId: string,
    picture: Buffer,
    contentType: string,
    caption: string | null,
  ): Promise<string> {
    const form = new FormData();
    form.append('source', new Blob([new Uint8Array(picture)], { type: contentType }), 'bto.png');
    if (caption) form.append('message', caption);
    form.append('published', 'true');
    const body = await this.call('POST', `/${encodeURIComponent(pageId)}/photos`, form);
    return textOf(body.post_id) || textOf(body.id);
  }

  private async call(
    method: 'GET' | 'POST',
    path: string,
    payload?: unknown,
  ): Promise<Record<string, unknown>> {
    const headers: Record<string, string> = { Authorization: `Bearer ${this.token}` };
    let body: RequestInit['body'];
    if (payload instanceof FormData) body = payload;
    else if (payload !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(payload);
    }
    let response: Response;
    try {
      response = await this.fetchFn(`${GRAPH_BASE}${path}`, {
        method,
        headers,
        body,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error: unknown) {
      throw new FacebookError(
        'UNREACHABLE',
        error instanceof Error ? error.message : 'fetch failed',
      );
    }
    const text = await response.text();
    let json: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed && typeof parsed === 'object') json = parsed as Record<string, unknown>;
    } catch {
      // Meta answers JSON; anything else is read as a refusal below.
    }
    const error = json.error as { message?: unknown; code?: unknown } | undefined;
    if (!response.ok || error) {
      const detail = typeof error?.message === 'string' ? error.message : `HTTP ${response.status}`;
      const code = typeof error?.code === 'number' ? error.code : null;
      throw new FacebookError('REFUSED', detail.slice(0, 500), response.status, code);
    }
    return json;
  }
}

/**
 * True when `header` (X-Hub-Signature-256, `sha256=<hex>`) is Meta's HMAC-SHA256 of the raw body
 * under the app secret (ADR-0276 #4). The body is hashed exactly as it arrived.
 */
export function signatureMatches(
  raw: Buffer,
  header: string | undefined,
  appSecret: string,
): boolean {
  if (!header?.startsWith('sha256=')) return false;
  const given = Buffer.from(header.slice('sha256='.length), 'hex');
  const expected = createHmac('sha256', appSecret).update(raw).digest();
  return given.length === expected.length && timingSafeEqual(given, expected);
}
