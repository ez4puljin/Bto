import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { StoreReceivingBatchSupplier } from './receivings-api';

/** What tells a supplier's delivery notes of one day apart (ADR-0403): «2-р падаан · №П-17». */
export function useNoteLabel() {
  const { t } = useTranslation();
  return (note: Pick<StoreReceivingBatchSupplier, 'noteNo' | 'supplierDocNo'>): string => {
    if (note.noteNo === null) {
      return note.supplierDocNo
        ? t('pos.receivingDays.notes.withDoc', { doc: note.supplierDocNo })
        : '';
    }
    return note.supplierDocNo
      ? t('pos.receivingDays.notes.nthWithDoc', { no: note.noteNo, doc: note.supplierDocNo })
      : t('pos.receivingDays.notes.nth', { no: note.noteNo });
  };
}

/** The notes the page shows, a supplier's notes side by side in the place of its first one. */
export function shownNotes(
  notes: readonly StoreReceivingBatchSupplier[],
): StoreReceivingBatchSupplier[] {
  // An empty OPEN note is what goods moved away from, unless someone wrote its number.
  const shown = notes.filter(
    (note) =>
      (note.status !== 'CANCELLED' && note.status !== 'OPEN') ||
      note.lineCount > 0 ||
      (note.status === 'OPEN' && note.supplierDocNo !== null),
  );
  const first = new Map<number | null, number>();
  shown.forEach((note, index) => {
    if (!first.has(note.supplierId)) first.set(note.supplierId, index);
  });
  return [...shown].sort(
    (a, b) =>
      (first.get(a.supplierId) ?? 0) - (first.get(b.supplierId) ?? 0) ||
      a.receivingId - b.receivingId,
  );
}

/** Ticked rows; a row that went away (moved, matched by someone else) loses its tick by itself. */
export function useTicks(tickable: readonly number[]) {
  const [ticked, setTicked] = useState<ReadonlySet<number>>(new Set());
  const ids = tickable.filter((id) => ticked.has(id));
  return {
    ids,
    has: (id: number) => ids.includes(id),
    toggle: (id: number, on: boolean) => {
      const next = new Set(ids);
      if (on) next.add(id);
      else next.delete(id);
      setTicked(next);
    },
    all: tickable.length > 0 && ids.length === tickable.length,
    toggleAll: (on: boolean) => setTicked(new Set(on ? tickable : [])),
    clear: () => setTicked(new Set()),
  };
}

export type Ticks = ReturnType<typeof useTicks>;
