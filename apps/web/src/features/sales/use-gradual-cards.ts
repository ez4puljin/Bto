import { startTransition, useEffect, useState } from 'react';

/** What a laptop's window shows of a column; the rest of a taller screen follows at once. */
const FIRST = 6;
const STEP = 6;
/** Between two steps the browser draws, and takes a press or a scroll. */
const PAUSE_MS = 30;

/**
 * How many cards of each column are drawn. A board just opened shows the first ones of every
 * column at once and adds the others step by step, all of them within a moment: drawn in one go,
 * hundreds of cards held a slow PC still for seconds before the first press was answered.
 */
export function useGradualCards(
  /** Another board starts over; the same one, once full, stays full. */
  board: number,
  /** Cards in the longest column, null while they load. */
  longest: number | null,
): number {
  const [drawn, setDrawn] = useState({ board, count: FIRST });
  if (drawn.board !== board) setDrawn({ board, count: FIRST });
  const filling = longest !== null && Number.isFinite(drawn.count);
  useEffect(() => {
    if (!filling) return undefined;
    const timer = window.setTimeout(
      () =>
        startTransition(() =>
          setDrawn((now) => ({
            ...now,
            count: now.count + STEP >= longest ? Infinity : now.count + STEP,
          })),
        ),
      PAUSE_MS,
    );
    return () => window.clearTimeout(timer);
  }, [filling, longest, drawn]);
  return drawn.count;
}
