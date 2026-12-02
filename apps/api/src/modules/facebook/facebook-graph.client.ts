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

/** A post on the Page's timeline as Meta reports it now (nothing of it is stored in Bto). */
export interface GraphPagePost {
  id: string;
  message: string | null;
  createdTime: string;
  permalinkUrl: string | null;
  picture: string | null;
  reactions: number;
  comments: number;
  shares: number;
}

/** A comment on a post, or a reply to one. */
export interface GraphComment {
  id: string;
  message: string;
  fromName: string | null;
  /** Written by the Page itself (an answer from Bto or Facebook). */
  fromPage: boolean;
  createdTime: string;
  replies: GraphComment[];
}

/** A Graph object id: a post or a comment (`<page>_<post>`), or a plain number. */
export const GRAPH_ID = /^\d+(_\d+)?$/;

const POST_FIELDS = [
  'id',
  'message',
  'created_time',
  'permalink_url',
  'full_picture',
  'shares',
  'reactions.summary(total_count).limit(0)',
  'comments.summary(total_count).limit(0)',
].join(',');

export interface PersonPicture {
  bytes: Buffer;
  contentType: string;
}

const PICTURE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const PICTURE_MAX_BYTES = 2 * 1024 * 1024;

/** Meta serves profile pictures from its own hosts over https; nothing else is fetched. */
export function isMetaPictureLink(link: string): boolean {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.port !== '') return false;
  return ['fbsbx.com', 'fbcdn.net', 'facebook.com'].some(
    (host) => url.hostname === host || url.hostname.endsWith(`.${host}`),
  );
}

const COMMENT_FIELDS = 'id,message,from{id,name},created_time';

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
      if (name.trim()) return name.trim();
    } catch (error: unknown) {
      if (!(error instanceof FacebookError)) throw error;
    }
    return this.participantName(psid);
  }

  /**
   * A person's profile picture, read through Meta's short-lived `profile_pic` link. Meta answers it
   * only for the app's own people until the app has «Business Asset User Profile Access»; null
   * otherwise. Only Meta's own picture hosts are fetched, and only an image of at most 2 MB.
   */
  async personPicture(psid: string): Promise<PersonPicture | null> {
    let link: string;
    try {
      const body = await this.call('GET', `/${encodeURIComponent(psid)}?fields=profile_pic`);
      link = textOf(body.profile_pic);
    } catch (error: unknown) {
      if (error instanceof FacebookError) return null;
      throw error;
    }
    if (!isMetaPictureLink(link)) return null;
    try {
      const response = await this.fetchFn(link, {
        method: 'GET',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const contentType = (response.headers.get('content-type') ?? '').split(';')[0]?.trim() ?? '';
      if (!response.ok || !PICTURE_TYPES.has(contentType)) return null;
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.length === 0 || bytes.length > PICTURE_MAX_BYTES) return null;
      return { bytes, contentType };
    } catch {
      return null;
    }
  }

  /**
   * The name from the Page's own conversation with the person. Meta answers the profile call above
   * only for the app's own people until the app has «Business Asset User Profile Access»; the
   * conversation's participants carry the name without it.
   */
  private async participantName(psid: string): Promise<string | null> {
    try {
      const body = await this.call(
        'GET',
        `/me/conversations?platform=messenger&user_id=${encodeURIComponent(psid)}&fields=participants`,
      );
      const conversations: unknown[] = Array.isArray(body.data) ? body.data : [];
      for (const conversation of conversations) {
        const participants = (conversation as { participants?: { data?: unknown } }).participants
          ?.data;
        if (!Array.isArray(participants)) continue;
        for (const participant of participants as { id?: unknown; name?: unknown }[]) {
          if (participant.id === psid && typeof participant.name === 'string') {
            const name = participant.name.trim();
            if (name) return name;
          }
        }
      }
      return null;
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

  /** A file sent to a person (a picture as `image`, anything else as `file`), uploaded with it. */
  async sendFile(
    psid: string,
    file: { bytes: Buffer; contentType: string; name: string },
    humanAgent: boolean,
  ): Promise<SentMessage> {
    const type = file.contentType.startsWith('image/') ? 'image' : 'file';
    const form = new FormData();
    form.append('recipient', JSON.stringify({ id: psid }));
    form.append(
      'message',
      JSON.stringify({ attachment: { type, payload: { is_reusable: false } } }),
    );
    if (humanAgent) {
      form.append('messaging_type', 'MESSAGE_TAG');
      form.append('tag', 'HUMAN_AGENT');
    } else form.append('messaging_type', 'RESPONSE');
    form.append(
      'filedata',
      new Blob([new Uint8Array(file.bytes)], { type: file.contentType }),
      file.name,
    );
    const body = await this.call('POST', '/me/messages', form);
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

  /** The Page's latest posts, newest first, a page of ten at a time (Meta's cursor). */
  async pagePosts(
    pageId: string,
    after: string | null,
  ): Promise<{ data: GraphPagePost[]; nextCursor: string | null }> {
    const cursor = after ? `&after=${encodeURIComponent(after)}` : '';
    const body = await this.call(
      'GET',
      `/${encodeURIComponent(pageId)}/posts?fields=${POST_FIELDS}&limit=10${cursor}`,
    );
    const rows = Array.isArray(body.data) ? (body.data as Record<string, unknown>[]) : [];
    const paging = body.paging as { next?: unknown; cursors?: { after?: unknown } } | undefined;
    return {
      data: rows.map((row) => ({
        id: textOf(row.id),
        message: textOf(row.message) || null,
        createdTime: textOf(row.created_time),
        permalinkUrl: textOf(row.permalink_url) || null,
        picture: textOf(row.full_picture) || null,
        reactions: totalOf(row.reactions),
        comments: totalOf(row.comments),
        shares: countOf((row.shares as { count?: unknown } | undefined)?.count),
      })),
      nextCursor: paging?.next ? textOf(paging.cursors?.after) || null : null,
    };
  }

  /**
   * How many people saw a post (Meta's `post_total_media_view_unique`, which replaced the reach
   * metric in 2026); null when Meta will not say (a missing right, a metric Meta retired).
   */
  async postViewers(postId: string): Promise<number | null> {
    try {
      const body = await this.call(
        'GET',
        `/${encodeURIComponent(postId)}/insights?metric=post_total_media_view_unique`,
      );
      const rows = Array.isArray(body.data) ? (body.data as Record<string, unknown>[]) : [];
      const values = rows[0]?.values;
      const first = Array.isArray(values) ? (values[0] as { value?: unknown } | undefined) : null;
      return typeof first?.value === 'number' ? first.value : null;
    } catch (error: unknown) {
      if (error instanceof FacebookError) return null;
      throw error;
    }
  }

  /** A post's comments, oldest first, each with its replies. */
  async comments(postId: string, pageId: string): Promise<GraphComment[]> {
    const body = await this.call(
      'GET',
      `/${encodeURIComponent(postId)}/comments?filter=toplevel&order=chronological&limit=100` +
        `&fields=${COMMENT_FIELDS},comments.limit(50){${COMMENT_FIELDS}}`,
    );
    const rows = Array.isArray(body.data) ? (body.data as Record<string, unknown>[]) : [];
    return rows.map((row) => commentOf(row, pageId));
  }

  /** A comment on a post, or a reply under a comment, written as the Page; Meta's id. */
  async comment(targetId: string, message: string): Promise<string> {
    const body = await this.call('POST', `/${encodeURIComponent(targetId)}/comments`, {
      message,
    });
    return textOf(body.id);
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

function countOf(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/** `{ summary: { total_count } }` as Meta answers a counted edge. */
function totalOf(edge: unknown): number {
  const summary = (edge as { summary?: { total_count?: unknown } } | undefined)?.summary;
  return countOf(summary?.total_count);
}

function commentOf(row: Record<string, unknown>, pageId: string): GraphComment {
  const from = row.from as { id?: unknown; name?: unknown } | undefined;
  const replies = row.comments as { data?: unknown } | undefined;
  return {
    id: textOf(row.id),
    message: textOf(row.message),
    fromName: textOf(from?.name) || null,
    fromPage: textOf(from?.id) === pageId,
    createdTime: textOf(row.created_time),
    replies: Array.isArray(replies?.data)
      ? (replies.data as Record<string, unknown>[]).map((reply) => commentOf(reply, pageId))
      : [],
  };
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
