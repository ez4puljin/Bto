import { useLayoutEffect, useState } from 'react';

/**
 * Whether a box is narrower than `rem` wide, kept current as it resizes (its own width, not the
 * window's: ADR-0201). False until measured, and in jsdom, whose boxes have no size.
 */
export function useNarrowerThan(box: HTMLElement | null, rem: number): boolean {
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    if (!box) return;
    const measure = () => {
      const root = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      setNarrow(box.clientWidth > 0 && box.clientWidth < rem * root);
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(box);
    return () => observer?.disconnect();
  }, [box, rem]);
  return narrow;
}
