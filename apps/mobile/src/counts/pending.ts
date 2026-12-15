import type { LaterEntry } from '../later/queue';

/**
 * A count's number typed while the phone could not reach the server (ADR-0366). It goes to the
 * counter's own session under its own key, so a repeat after a lost answer is counted once, and a
 * number never replaces anyone's: every number is its own entry that adds up. A code the phone did
 * not know waits with `productId` null and is looked up on the server first.
 */
export interface PendingCount extends LaterEntry {
  countId: number;
  /** Null: read by a code the phone's list did not know; found by `code` before it is sent. */
  productId: number | null;
  unitId: number | null;
  code: string | null;
  qty: string;
  /** What the history shows (the code itself for an unknown one). */
  name: string;
  sku: string;
  unitName: string;
  videoUri: string | null;
}

/** The problem code of a code the server does not know either: the number cannot be placed. */
export const COUNT_CODE_UNKNOWN = 'COUNT_OFFLINE_CODE_UNKNOWN';

export function isPendingCount(value: unknown): value is PendingCount {
  if (typeof value !== 'object' || value === null) return false;
  const p = value as Partial<PendingCount>;
  return (
    typeof p.key === 'string' &&
    typeof p.writtenAt === 'string' &&
    (p.status === 'waiting' || p.status === 'refused') &&
    typeof p.countId === 'number' &&
    (typeof p.productId === 'number' || p.productId === null) &&
    (typeof p.unitId === 'number' || p.unitId === null) &&
    typeof p.qty === 'string' &&
    typeof p.name === 'string'
  );
}

/** A count's entries still on the phone, newest first (as the history lists). */
export function pendingOf(list: readonly PendingCount[], countId: number): PendingCount[] {
  return list
    .filter((entry) => entry.countId === countId)
    .sort((a, b) => (a.writtenAt < b.writtenAt ? 1 : a.writtenAt > b.writtenAt ? -1 : 0));
}
