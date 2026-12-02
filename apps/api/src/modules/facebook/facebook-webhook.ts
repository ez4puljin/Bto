/**
 * Meta's Messenger webhook body read into what Bto keeps (ADR-0276 #3). Pure: the inbox stores what
 * this returns. Read defensively: anything that is not a message (a delivery, a read, a reaction)
 * is skipped, and a malformed event never fails the others.
 */

export interface WebhookAttachment {
  type: string;
  url: string | null;
  /** The file's name, for a file a staff member sent from Bto (Meta gives none). */
  name?: string | null;
}

export interface WebhookMessage {
  /** The person's page-scoped id: the sender of an incoming message, the recipient of an echo. */
  psid: string;
  direction: 'IN' | 'OUT';
  mid: string;
  text: string | null;
  attachments: WebhookAttachment[];
  sentAt: Date;
}

const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

const str = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value : null;

/** The longest text kept; Messenger's own limit is 2,000 characters. */
export const FACEBOOK_TEXT_MAX = 4000;

function attachmentsOf(message: Record<string, unknown>): WebhookAttachment[] {
  const out: WebhookAttachment[] = [];
  for (const item of list(message.attachments)) {
    const attachment = record(item);
    if (!attachment) continue;
    const type = str(attachment.type) ?? 'file';
    const payload = record(attachment.payload);
    out.push({ type: type.slice(0, 40), url: str(payload?.url)?.slice(0, 2000) ?? null });
  }
  return out;
}

/** The messages of a body Meta sent for `object: "page"`; the Page's own id tells echoes apart. */
export function readWebhook(body: unknown, pageId: string | null): WebhookMessage[] {
  const root = record(body);
  if (!root || root.object !== 'page') return [];
  const out: WebhookMessage[] = [];
  for (const rawEntry of list(root.entry)) {
    const entry = record(rawEntry);
    if (!entry) continue;
    if (pageId !== null && str(entry.id) !== null && entry.id !== pageId) continue;
    for (const rawEvent of list(entry.messaging)) {
      const event = record(rawEvent);
      const message = record(event?.message);
      if (!event || !message) continue;
      const sender = str(record(event.sender)?.id);
      const recipient = str(record(event.recipient)?.id);
      const mid = str(message.mid);
      if (!sender || !recipient || !mid) continue;
      const echo = message.is_echo === true || (pageId !== null && sender === pageId);
      const text = str(message.text)?.slice(0, FACEBOOK_TEXT_MAX) ?? null;
      const attachments = attachmentsOf(message);
      if (text === null && attachments.length === 0) continue;
      const millis = typeof event.timestamp === 'number' ? event.timestamp : Date.now();
      out.push({
        psid: echo ? recipient : sender,
        direction: echo ? 'OUT' : 'IN',
        mid: mid.slice(0, 200),
        text,
        attachments,
        sentAt: new Date(millis),
      });
    }
  }
  return out;
}

/** What the conversation list shows of a message. */
export function previewOf(message: Pick<WebhookMessage, 'text' | 'attachments'>): string {
  if (message.text) return message.text.slice(0, 200);
  return `[${message.attachments.map((item) => item.type).join(', ')}]`;
}

/** How long after a person's last message the Page may still answer (ADR-0276 #3). */
export const RESPONSE_WINDOW_MS = 24 * 60 * 60 * 1000;
export const HUMAN_AGENT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export type ReplyWindow = 'OPEN' | 'HUMAN_AGENT' | 'CLOSED';

export function replyWindow(lastIncomingAt: Date | null, now: Date): ReplyWindow {
  if (!lastIncomingAt) return 'CLOSED';
  const age = now.getTime() - lastIncomingAt.getTime();
  if (age <= RESPONSE_WINDOW_MS) return 'OPEN';
  if (age <= HUMAN_AGENT_WINDOW_MS) return 'HUMAN_AGENT';
  return 'CLOSED';
}
