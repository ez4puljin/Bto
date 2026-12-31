import { Decimal } from '@tugeel/shared/money';
import { useState } from 'react';

const QTY = /^\d{1,11}(\.\d{1,3})?$/;

/** A product's line with the quantity typed over what its document holds (ADR-0314, ADR-0432). */
export interface DraftLine<T> {
  key: string;
  row: T;
  /** The text in the field; undefined: untouched. */
  typed: string | undefined;
  valid: boolean;
  next: Decimal | null;
  /** What changes; null: nothing. */
  diff: Decimal | null;
}

/** The quantities typed over a document's lines, each in base units. */
export function useCorrectionDraft<T>(
  rows: readonly T[],
  keyOf: (row: T) => string,
  qtyOf: (row: T) => string,
) {
  const [draft, setDraft] = useState<Record<string, string>>({});
  const lines = rows.map((row): DraftLine<T> => {
    const key = keyOf(row);
    const typed = draft[key];
    const text = (typed ?? '').trim().replace(',', '.');
    const valid = typed === undefined || QTY.test(text);
    const next = typed !== undefined && valid ? new Decimal(text) : null;
    const diff = next === null ? null : next.minus(qtyOf(row));
    return { key, row, typed, valid, next, diff: diff?.isZero() ? null : diff };
  });
  /** `undefined`: the line is left as the document holds it. */
  const setQty = (key: string, value: string | undefined) =>
    setDraft((current) => {
      const next = { ...current };
      if (value === undefined) delete next[key];
      else next[key] = value;
      return next;
    });
  const step = (line: DraftLine<T>, by: number) => {
    const held = qtyOf(line.row);
    const to = Decimal.max((line.next ?? new Decimal(held)).plus(by), 0);
    setQty(line.key, to.equals(held) ? undefined : to.toFixed());
  };
  return { lines, setQty, step, reset: () => setDraft({}) };
}
