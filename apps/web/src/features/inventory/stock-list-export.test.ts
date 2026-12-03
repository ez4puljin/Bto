import { describe, expect, it } from 'vitest';
import { sheetToXlsx } from './stock-list-export';

describe('stock list export (owner 2026-12-03)', () => {
  it('writes a zip workbook with numbers and escaped text', async () => {
    const blob = sheetToXlsx({
      title: 'Үлдэгдэл',
      header: ['Код', 'Бараа', 'Үлдэгдэл'],
      numeric: [false, false, true],
      rows: [['P1', 'A & <B>', { n: '1704' }]],
    });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    // A zip: local header first, end of central directory last.
    expect([...bytes.slice(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]);
    expect([...bytes.slice(-22, -18)]).toEqual([0x50, 0x4b, 0x05, 0x06]);
    const text = new TextDecoder().decode(bytes);
    expect(text).toContain('<c r="C2"><v>1704</v></c>');
    expect(text).toContain('A &amp; &lt;B&gt;');
    expect(text).toContain('<sheet name="Үлдэгдэл"');
  });
});
