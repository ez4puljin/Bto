import { createHmac } from 'node:crypto';
import { signatureMatches } from './facebook-graph.client';
import { readWebhook, replyWindow } from './facebook-webhook';

const PAGE = '1000';

const body = (messaging: unknown[]) => ({ object: 'page', entry: [{ id: PAGE, messaging }] });

describe('readWebhook', () => {
  it('reads an incoming text and an echo of the Page', () => {
    const messages = readWebhook(
      body([
        {
          sender: { id: '77' },
          recipient: { id: PAGE },
          timestamp: 1_700_000_000_000,
          message: { mid: 'm1', text: 'Сайн байна уу' },
        },
        {
          sender: { id: PAGE },
          recipient: { id: '77' },
          timestamp: 1_700_000_001_000,
          message: { mid: 'm2', text: 'Сайн', is_echo: true },
        },
      ]),
      PAGE,
    );
    expect(messages).toEqual([
      expect.objectContaining({ psid: '77', direction: 'IN', mid: 'm1', text: 'Сайн байна уу' }),
      expect.objectContaining({ psid: '77', direction: 'OUT', mid: 'm2' }),
    ]);
    expect(messages[0]?.sentAt.toISOString()).toBe('2023-11-14T22:13:20.000Z');
  });

  it('keeps attachments and skips what is not a message', () => {
    const messages = readWebhook(
      body([
        { sender: { id: '77' }, recipient: { id: PAGE }, delivery: { mids: ['m1'] } },
        { sender: { id: '77' }, recipient: { id: PAGE }, read: { watermark: 1 } },
        {
          sender: { id: '77' },
          recipient: { id: PAGE },
          message: {
            mid: 'm3',
            attachments: [{ type: 'image', payload: { url: 'https://x/y.jpg' } }],
          },
        },
        'nonsense',
      ]),
      PAGE,
    );
    expect(messages).toHaveLength(1);
    expect(messages[0]?.attachments).toEqual([{ type: 'image', url: 'https://x/y.jpg' }]);
  });

  it("ignores another Page's entries and other objects", () => {
    expect(readWebhook({ object: 'instagram', entry: [] }, PAGE)).toEqual([]);
    const other = { object: 'page', entry: [{ id: '2', messaging: [] }] };
    expect(readWebhook(other, PAGE)).toEqual([]);
  });
});

describe('signatureMatches', () => {
  const raw = Buffer.from('{"object":"page","entry":[]}');
  const sign = (secret: string) =>
    `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;

  it("accepts Meta's signature and refuses any other", () => {
    expect(signatureMatches(raw, sign('s3cret'), 's3cret')).toBe(true);
    expect(signatureMatches(raw, sign('other'), 's3cret')).toBe(false);
    expect(signatureMatches(raw, undefined, 's3cret')).toBe(false);
    expect(signatureMatches(raw, 'sha256=zz', 's3cret')).toBe(false);
  });
});

describe('replyWindow', () => {
  const now = new Date('2026-12-02T10:00:00Z');
  it('is open for 24 hours, a person may answer for 7 days', () => {
    expect(replyWindow(new Date('2026-12-02T00:00:00Z'), now)).toBe('OPEN');
    expect(replyWindow(new Date('2026-11-29T00:00:00Z'), now)).toBe('HUMAN_AGENT');
    expect(replyWindow(new Date('2026-11-20T00:00:00Z'), now)).toBe('CLOSED');
    expect(replyWindow(null, now)).toBe('CLOSED');
  });
});
