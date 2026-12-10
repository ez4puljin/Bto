import { describe, expect, it } from 'vitest';
import { tillOfTransferText, tillTransferCode } from './transfer-code';

describe('till transfer code', () => {
  it('is four characters: a look-alike letter, a digit, a letter, a digit', () => {
    for (let till = 1; till <= 31; till += 1) {
      const code = tillTransferCode(till, '2026-12-10');
      expect(code).toMatch(/^[ABCEHKMPTX][2-9][ABCEHKMPTX][2-9]$/);
    }
  });

  it('differs between tills and between days, and is the same all day', () => {
    const seen = new Set<string>();
    for (let till = 1; till <= 31; till += 1) {
      for (let day = 1; day <= 31; day += 1) {
        const code = tillTransferCode(till, `2026-12-${String(day).padStart(2, '0')}`);
        expect(code).not.toBeNull();
        seen.add(code ?? '');
      }
    }
    expect(seen.size).toBe(31 * 31);
    expect(tillTransferCode(3, '2026-12-10')).toBe(tillTransferCode(3, '2026-12-10'));
  });

  it('has no code for a till id it cannot hold', () => {
    expect(tillTransferCode(0, '2026-12-10')).toBeNull();
    expect(tillTransferCode(32, '2026-12-10')).toBeNull();
    expect(tillTransferCode(1, '10.12.2026')).toBeNull();
  });

  it('finds the till in a description: code then the name, any case, Cyrillic look-alikes', () => {
    const code = tillTransferCode(2, '2026-12-10') ?? '';
    expect(tillOfTransferText(`${code}Бат-Эрдэнэ`, '2026-12-10')).toBe(2);
    expect(tillOfTransferText(`${code} Бат`, '2026-12-10')).toBe(2);
    expect(tillOfTransferText(`ИБ: ${code.toLowerCase()}bat`, '2026-12-10')).toBe(2);
    const cyrillic = [...code]
      .map(
        (char) =>
          ({ A: 'А', B: 'В', C: 'С', E: 'Е', H: 'Н', K: 'К', M: 'М', P: 'Р', T: 'Т', X: 'Х' })[
            char
          ] ?? char,
      )
      .join('')
      .toLowerCase();
    expect(tillOfTransferText(`${cyrillic}Сараа`, '2026-12-10')).toBe(2);
  });

  it('reads the day against the line: a day later or up to three earlier', () => {
    const code = tillTransferCode(5, '2026-12-10') ?? '';
    expect(tillOfTransferText(code, '2026-12-09')).toBe(5);
    expect(tillOfTransferText(code, '2026-12-13')).toBe(5);
    expect(tillOfTransferText(code, '2026-12-14')).toBeNull();
    expect(tillOfTransferText(code, '2026-12-08')).toBeNull();
  });

  it('does not read a code inside a word or plain text', () => {
    const code = tillTransferCode(4, '2026-12-10') ?? '';
    expect(tillOfTransferText(`Бат${code}`, '2026-12-10')).toBeNull();
    expect(tillOfTransferText('Цалин 2026 оны 12 сар', '2026-12-10')).toBeNull();
    expect(tillOfTransferText('', '2026-12-10')).toBeNull();
  });

  it('leaves a line that names two tills to the person', () => {
    const one = tillTransferCode(1, '2026-12-10') ?? '';
    const two = tillTransferCode(2, '2026-12-10') ?? '';
    expect(tillOfTransferText(`${one} ${two}`, '2026-12-10')).toBeNull();
  });

  it('rarely mistakes random text for a code', () => {
    const letters = 'ABCEHKMPTX';
    let hits = 0;
    let tried = 0;
    for (const a of letters)
      for (let b = 2; b <= 9; b += 1)
        for (const c of letters)
          for (let d = 2; d <= 9; d += 1) {
            tried += 1;
            if (tillOfTransferText(`${a}${b}${c}${d}`, '2026-12-10') !== null) hits += 1;
          }
    // Five days of 31 tills: every real code of the window, nothing else.
    expect(hits).toBe(31 * 5);
    expect(tried).toBe(6400);
  });
});
