/**
 * The till's transfer code (owner 2026-12-10, ADR-0331): four characters a customer who pays a
 * supermarket till by bank transfer writes at the start of the transaction's description, then
 * their name («K7M3Бат»). The bank statement reads the code back and marks the line with the till
 * by itself, so the floor organiser's «Кассын тайлан» counts it without anyone choosing the till.
 *
 * The code says the till and the business day, nothing else: the same code all day at one till.
 * It is worked out from the two, never stored, so the till server and the centre need nothing
 * but this file to agree on it.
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

/** Tills and days the code can tell apart: till ids 1–31, days in a 32-day cycle. */
const TILLS = 32;
const DAYS = 32;
/** A check digit (0–5) beside the till and the day: five codes in six are not a till's. */
const CHECKS = 6;
const SPACE = TILLS * DAYS * CHECKS; // 6144, of the 10·8·10·8 = 6400 shapes
/** A fixed shuffle of the space, so neighbouring tills and days do not look alike. */
const MULTIPLIER = 1913;
const OFFSET = 2741;

/** The largest till id that has a code. */
export const TRANSFER_CODE_MAX_TILL_ID = TILLS - 1;

function dayNumber(day: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return null;
  const [, y, m, d] = match;
  return Math.floor(Date.UTC(+(y ?? 0), +(m ?? 1) - 1, +(d ?? 1)) / 86_400_000);
}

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

const checkOf = (payload: number) => mod(payload * 5 + Math.floor(payload / 7) * 3 + 4, CHECKS);

/**
 * The code of a till's day, or null for a till id the code cannot hold (0 or above 31).
 * `day` is the business day, `YYYY-MM-DD` in Ulaanbaatar.
 */
export function tillTransferCode(tillId: number, day: string): string | null {
  const days = dayNumber(day);
  if (days === null || !Number.isInteger(tillId) || tillId < 1 || tillId >= TILLS) return null;
  const payload = tillId * DAYS + mod(days, DAYS);
  const value = mod((payload * CHECKS + checkOf(payload)) * MULTIPLIER + OFFSET, SPACE);
  const d2 = value % 8;
  const l2 = Math.floor(value / 8) % 10;
  const d1 = Math.floor(value / 80) % 8;
  const l1 = Math.floor(value / 640);
  return `${LETTERS[l1]}${DIGITS[d1]}${LETTERS[l2]}${DIGITS[d2]}`;
}

/** The till and the day (within 32 days) a code stands for; null when it is no till's code. */
function decode(code: string): { tillId: number; dayCycle: number } | null {
  const [a, b, c, d] = [...code];
  const l1 = LETTERS.indexOf(a ?? '');
  const d1 = DIGITS.indexOf(b ?? '');
  const l2 = LETTERS.indexOf(c ?? '');
  const d2 = DIGITS.indexOf(d ?? '');
  if (l1 < 0 || d1 < 0 || l2 < 0 || d2 < 0) return null;
  const value = ((l1 * 8 + d1) * 10 + l2) * 8 + d2;
  if (value >= SPACE) return null;
  const raw = mod((value - OFFSET) * UNSHUFFLE, SPACE);
  const payload = Math.floor(raw / CHECKS);
  if (raw % CHECKS !== checkOf(payload)) return null;
  const tillId = Math.floor(payload / DAYS);
  if (tillId < 1) return null;
  return { tillId, dayCycle: payload % DAYS };
}

const normalise = (text: string) =>
  [...text.toUpperCase()].map((char) => LOOKALIKES[char] ?? char).join('');

/** Any letter or digit, Latin or Cyrillic: a code starts where none stands before it. */
const WORD_CHAR = /[\p{L}\p{N}]/u;

/**
 * The till a bank transfer's description names by its code, read against the line's own business
 * day: the code's day may be up to one day after it (a clock's edge) or three days before it (a
 * transfer the bank booked late). Null when no code, or codes of two tills, are found.
 */
export function tillOfTransferText(description: string, lineDay: string): number | null {
  const days = dayNumber(lineDay);
  if (days === null || description === '') return null;
  const text = normalise(description);
  const found = new Set<number>();
  for (let index = 0; index + 4 <= text.length; index += 1) {
    if (index > 0 && WORD_CHAR.test(text[index - 1] ?? '')) continue;
    const hit = decode(text.slice(index, index + 4));
    if (!hit) continue;
    const back = mod(days - hit.dayCycle, DAYS);
    if (back <= 3 || back === DAYS - 1) found.add(hit.tillId);
  }
  return found.size === 1 ? ([...found][0] ?? null) : null;
}
