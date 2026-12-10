/**
 * The till's transfer code (owner 2026-12-10, ADR-0331): four characters a customer who pays a
 * supermarket till by bank transfer writes at the start of the transaction's description, then
 * their name («K7M3Бат»). The bank statement reads the code back and marks the line with the till
 * by itself, so the floor organiser's «Кассын тайлан» counts it without anyone choosing the till.
 *
 * The code says the till, nothing else: each till keeps its own code for good (owner
 * 2026-12-11 «4 тэмдэгттэй код нь тогтмол байна. касс тус бүр дээр»), so it can stand on a sign at
 * the counter. It is worked out from the till's id, never stored, so the till server and the centre
 * need nothing but this file to agree on it.
 *
 * Shape: letter, digit, letter, digit. The letters are only the ten that look the same on a Latin
 * and a Mongolian Cyrillic keyboard (A B C E H K M P T X), so a customer may type either; the
 * digits leave out 0 and 1 (O, I, l). Lower case is accepted too.
 */

/** Letters that are written alike in Latin and Cyrillic; the code uses the Latin ones. */
const LETTERS = 'ABCEHKMPTX';
const DIGITS = '23456789';
/** Cyrillic letters (and lower case) read as the Latin letter they look like. */
const LOOKALIKES: Record<string, string> = {
  А: 'A',
  В: 'B',
  С: 'C',
  Е: 'E',
  Н: 'H',
  К: 'K',
  М: 'M',
  Р: 'P',
  Т: 'T',
  Х: 'X',
};

/** Till ids 1–1023 have a code; a check value (one in six) makes five shapes in six no till's. */
const TILLS = 1024;
const CHECKS = 6;
const SPACE = TILLS * CHECKS; // 6144, of the 10·8·10·8 = 6400 shapes
/** A fixed shuffle of the space, so neighbouring tills do not look alike. */
const MULTIPLIER = 1913;
const OFFSET = 2741;

/** The largest till id that has a code. */
export const TRANSFER_CODE_MAX_TILL_ID = TILLS - 1;

const mod = (value: number, by: number) => ((value % by) + by) % by;

function inverse(value: number, by: number): number {
  let [a, b, x0, x1] = [value, by, 1, 0];
  while (b !== 0) {
    const q = Math.floor(a / b);
    [a, b] = [b, a - q * b];
    [x0, x1] = [x1, x0 - q * x1];
  }
  return mod(x0, by);
}
const UNSHUFFLE = inverse(MULTIPLIER, SPACE);

const checkOf = (tillId: number) => mod(tillId * 5 + Math.floor(tillId / 7) * 3 + 4, CHECKS);

/** The till's code, the same every day; null for a till id it cannot hold (0 or above 1023). */
export function tillTransferCode(tillId: number): string | null {
  if (!Number.isInteger(tillId) || tillId < 1 || tillId >= TILLS) return null;
  const value = mod((tillId * CHECKS + checkOf(tillId)) * MULTIPLIER + OFFSET, SPACE);
  const d2 = value % 8;
  const l2 = Math.floor(value / 8) % 10;
  const d1 = Math.floor(value / 80) % 8;
  const l1 = Math.floor(value / 640);
  return `${LETTERS[l1]}${DIGITS[d1]}${LETTERS[l2]}${DIGITS[d2]}`;
}

/** The till a code stands for; null when it is no till's code. */
function decode(code: string): number | null {
  const [a, b, c, d] = [...code];
  const l1 = LETTERS.indexOf(a ?? '');
  const d1 = DIGITS.indexOf(b ?? '');
  const l2 = LETTERS.indexOf(c ?? '');
  const d2 = DIGITS.indexOf(d ?? '');
  if (l1 < 0 || d1 < 0 || l2 < 0 || d2 < 0) return null;
  const value = ((l1 * 8 + d1) * 10 + l2) * 8 + d2;
  if (value >= SPACE) return null;
  const raw = mod((value - OFFSET) * UNSHUFFLE, SPACE);
  const tillId = Math.floor(raw / CHECKS);
  if (tillId < 1 || raw % CHECKS !== checkOf(tillId)) return null;
  return tillId;
}

const normalise = (text: string) =>
  [...text.toUpperCase()].map((char) => LOOKALIKES[char] ?? char).join('');

/** Any letter or digit, Latin or Cyrillic: a code starts where none stands before it. */
const WORD_CHAR = /[\p{L}\p{N}]/u;

/**
 * The till a bank transfer's description names by its code. Null when no code, or codes of two
 * tills, are found.
 */
export function tillOfTransferText(description: string): number | null {
  if (description === '') return null;
  const text = normalise(description);
  const found = new Set<number>();
  for (let index = 0; index + 4 <= text.length; index += 1) {
    if (index > 0 && WORD_CHAR.test(text[index - 1] ?? '')) continue;
    const tillId = decode(text.slice(index, index + 4));
    if (tillId !== null) found.add(tillId);
  }
  return found.size === 1 ? ([...found][0] ?? null) : null;
}
