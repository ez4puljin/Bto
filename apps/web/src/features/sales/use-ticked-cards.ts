import { useState } from 'react';
import type { OrderCard, StageCards } from './pipelines-api';

/**
 * The cards ticked on the board (ADR-0404), of one stage at a time: what is done with them is that
 * stage's next step. A tick on another stage starts anew. A card that left its stage — moved,
 * archived, filtered away — is no longer among them; one in a batch moves with its batch and is
 * never ticked (ADR-0280).
 */
export function useTickedCards(columns: readonly StageCards[] | undefined) {
  const [ticked, setTicked] = useState<{ stageId: number; ids: ReadonlySet<number> } | null>(null);
  const singlesOf = (stageId: number): OrderCard[] =>
    (columns?.find((column) => column.stageId === stageId)?.cards ?? []).filter(
      (card) => card.batchId === null,
    );
  const cards = ticked ? singlesOf(ticked.stageId).filter((card) => ticked.ids.has(card.id)) : [];
  return {
    /** Their stage; null while nothing is ticked. */
    stageId: cards.length > 0 ? (ticked?.stageId ?? null) : null,
    /** In the order they stand in their column. */
    cards,
    has: (cardId: number) => cards.some((card) => card.id === cardId),
    /** How many of a stage's cards may be ticked. */
    singles: (stageId: number) => singlesOf(stageId).length,
    tick(stageId: number, cardId: number, on: boolean) {
      setTicked((current) => {
        const ids = new Set(current?.stageId === stageId ? current.ids : []);
        if (on) ids.add(cardId);
        else ids.delete(cardId);
        return { stageId, ids };
      });
    },
    tickAll(stageId: number, on: boolean) {
      setTicked(on ? { stageId, ids: new Set(singlesOf(stageId).map((card) => card.id)) } : null);
    },
    clear: () => setTicked(null),
  };
}
