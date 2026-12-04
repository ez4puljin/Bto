import { PHONE_LIMITS } from './phone-agent.rules';
import { queryWords } from './phone-search';

// How the line learns a word from one call by itself (ADR-0283): a caller asked for something the
// search did not find, then put it another way and the product was found, and it is the product
// the call went on with. The caller's first words are then a likely name for it, kept as a
// SUGGESTED alias for staff to keep or reject. Pure: the call's stored tool messages in, guesses
// out. No model is asked: the call itself shows what the caller meant.

/** A stored tool message as far as the guess reads it (`phone_call_messages`, role TOOL). */
export interface ToolTurn {
  seq: number;
  meta: {
    tool?: unknown;
    ok?: unknown;
    args?: unknown;
    answer?: unknown;
    no_hit?: unknown;
  };
}

export interface AliasGuess {
  phrase: string;
  productId: number;
}

const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const productIds = (rows: unknown): number[] =>
  Array.isArray(rows)
    ? rows.flatMap((row) => {
        const id = record(row)?.productId;
        return typeof id === 'number' && Number.isInteger(id) ? [id] : [];
      })
    : [];

/** The words of a query that may name a product: «улаан кола байна уу» → «улаан кола». */
export function phraseOf(query: string): string | null {
  const phrase = queryWords(query)
    .map((term) => term.word)
    .join(' ');
  return phrase.length > 0 && phrase.length <= PHONE_LIMITS.aliasMax ? phrase : null;
}

/**
 * The guesses of one call, in the order it went. For each search that found nothing: the next
 * searches that found something, up to the next search that found nothing; of their products,
 * those the call then quoted (or ordered through the quote). When nothing was quoted and the very
 * next search found exactly one product, that one. At most one guess per words and product.
 */
export function guessAliases(turns: readonly ToolTurn[]): AliasGuess[] {
  const ordered = [...turns].sort((a, b) => a.seq - b.seq);
  const quoted = new Set<number>();
  for (const turn of ordered) {
    if (turn.meta.tool === 'quote' && turn.meta.ok === true) {
      for (const id of productIds(record(turn.meta.answer)?.lines)) quoted.add(id);
    }
  }
  const guesses = new Map<string, AliasGuess>();
  ordered.forEach((turn, index) => {
    if (turn.meta.tool !== 'search_products' || turn.meta.no_hit !== true) return;
    const query = record(turn.meta.args)?.query;
    const phrase = typeof query === 'string' ? phraseOf(query) : null;
    if (!phrase) return;
    const found: number[][] = [];
    for (const later of ordered.slice(index + 1)) {
      if (later.meta.tool !== 'search_products' || later.meta.ok !== true) continue;
      if (later.meta.no_hit === true) break;
      found.push(productIds(record(later.meta.answer)?.products));
    }
    const named = found.flat().filter((id) => quoted.has(id));
    const chosen = named.length > 0 ? [...new Set(named)] : found[0]?.length === 1 ? found[0] : [];
    for (const productId of chosen) {
      guesses.set(`${phrase.toLocaleLowerCase('mn')}|${productId}`, { phrase, productId });
    }
  });
  return [...guesses.values()];
}
