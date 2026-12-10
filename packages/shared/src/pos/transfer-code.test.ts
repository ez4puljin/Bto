import { describe, expect, it } from 'vitest';
import { tillOfTransferText, tillTransferCode } from './transfer-code';

const CYRILLIC: Record<string, string> = {
  A: 'А',
  B: 'В',
  C: 'С',
  E: 'Е',
  H: 'Н',
  K: 'К',
  M: 'М',
  P: 'Р',
  T: 'Т',
  X: 'Х',
};

describe('till transfer code', () => {
  it('is four characters: a look-alike letter, a digit, a letter, a digit', () => {
    for (let till = 1; till <= 1023; till += 1) {
      expect(tillTransferCode(till)).toMatch(/^[ABCEHKMPTX][2-9][ABCEHKMPTX][2-9]$/);
    }
  });

  it('is fixed per till and differs between tills', () => {
    const seen = new Set<string>();
    for (let till = 1; till <= 1023; till += 1) seen.add(tillTransferCode(till) ?? '');
    expect(seen.size).toBe(1023);
    expect(tillTransferCode(3)).toBe(tillTransferCode(3));
  });

  it('has no code for a till id it cannot hold', () => {
    expect(tillTransferCode(0)).toBeNull();
    expect(tillTransferCode(1024)).toBeNull();
    expect(tillTransferCode(1.5)).toBeNull();
  });

  it('finds the till in a description: code then the name, any case, Cyrillic look-alikes', () => {
    const code = tillTransferCode(2) ?? '';
    expect(tillOfTransferText(`${code}Бат-Эрдэнэ`)).toBe(2);
    expect(tillOfTransferText(`${code} Бат`)).toBe(2);
    expect(tillOfTransferText(`ИБ: ${code.toLowerCase()}bat`)).toBe(2);
    const cyrillic = [...code]
      .map((char) => CYRILLIC[char] ?? char)
      .join('')
      .toLowerCase();
    expect(tillOfTransferText(`${cyrillic}Сараа`)).toBe(2);
  });

  it('finds a code anywhere in the text, even inside a word', () => {
    const code = tillTransferCode(4) ?? '';
    expect(tillOfTransferText(`Бат${code}`)).toBe(4);
    expect(tillOfTransferText(`Худалдан авалт ${code} Бат 99112233`)).toBe(4);
  });

  it('reads nothing from plain text', () => {
    expect(tillOfTransferText('Цалин 2026 оны 12 сар')).toBeNull();
    expect(tillOfTransferText('Бат-Эрдэнэ 99112233 барааны төлбөр')).toBeNull();
    expect(tillOfTransferText('')).toBeNull();
  });

  it('leaves a line that names two tills to the person', () => {
    expect(tillOfTransferText(`${tillTransferCode(1)} ${tillTransferCode(2)}`)).toBeNull();
  });

  it('reads only real codes among all the shapes', () => {
    const letters = 'ABCEHKMPTX';
    let hits = 0;
    for (const a of letters)
      for (let b = 2; b <= 9; b += 1)
        for (const c of letters)
          for (let d = 2; d <= 9; d += 1)
            if (tillOfTransferText(`${a}${b}${c}${d}`) !== null) hits += 1;
    expect(hits).toBe(1023);
  });
});
