import { guessAliases, phraseOf, type ToolTurn } from './phone-learning';
import { PhoneSearchIndex } from './phone-search';

const search = (seq: number, query: string, ids: number[]): ToolTurn => ({
  seq,
  meta: {
    tool: 'search_products',
    ok: true,
    args: { query },
    answer: { products: ids.map((productId) => ({ productId })) },
    ...(ids.length === 0 ? { no_hit: true } : {}),
  },
});
const quote = (seq: number, ids: number[]): ToolTurn => ({
  seq,
  meta: { tool: 'quote', ok: true, answer: { lines: ids.map((productId) => ({ productId })) } },
});

describe('the line learns a word from a call by itself (ADR-0283)', () => {
  it('keeps only the words that may name a product', () => {
    expect(phraseOf('улаан кола байна уу')).toBe('улаан кола');
    expect(phraseOf('байна уу')).toBeNull();
  });

  it('guesses the product the call quoted after the words found nothing', () => {
    const turns = [
      search(3, 'улаан кола байна уу', []),
      search(5, 'кока кола', [7, 8]),
      quote(9, [8]),
    ];
    expect(guessAliases(turns)).toEqual([{ phrase: 'улаан кола', productId: 8 }]);
  });

  it('takes a single hit of the next search when nothing was quoted', () => {
    expect(guessAliases([search(1, 'том ус', []), search(3, 'ус 5л', [4])])).toEqual([
      { phrase: 'том ус', productId: 4 },
    ]);
    // Several hits and no quote: no guess.
    expect(guessAliases([search(1, 'том ус', []), search(3, 'ус', [4, 5])])).toEqual([]);
  });

  it('stops at the next search that found nothing, and ignores refused tools', () => {
    const turns: ToolTurn[] = [
      search(1, 'шар ус', []),
      search(2, 'өөр юм', []),
      search(4, 'жүүс', [11]),
      { seq: 5, meta: { tool: 'quote', ok: false, answer: { lines: [{ productId: 11 }] } } },
    ];
    expect(guessAliases(turns)).toEqual([{ phrase: 'өөр', productId: 11 }]);
  });
});

describe('the search finds a product by a taught word (ADR-0283)', () => {
  const index = new PhoneSearchIndex([
    { id: 1, sku: '1', name: 'Coca-Cola 1.5л', categoryNames: ['Ундаа'], aliases: ['улаан кола'] },
    { id: 2, sku: '2', name: 'Кола зеро 1.5л', categoryNames: ['Ундаа'] },
    { id: 3, sku: '3', name: 'Улаан буудай гурил', categoryNames: ['Гурил'] },
  ]);

  it('puts the taught product first when the whole word is said', () => {
    const hits = index.search('улаан кола авъя', 5);
    expect(hits[0]).toMatchObject({ id: 1, exact: true });
  });

  it('does not count half of a taught word as saying it', () => {
    const hits = index.search('улаан гурил', 5);
    expect(hits[0]?.id).toBe(3);
  });
});
