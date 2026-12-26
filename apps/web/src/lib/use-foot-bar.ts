import { useEffect } from 'react';

let shown = 0;

/**
 * While a bar stands at the foot of the screen, toasts rise above it (`--sticky-actions-space`,
 * read by the Toaster).
 */
export function useFootBar(present = true) {
  useEffect(() => {
    if (!present) return undefined;
    shown += 1;
    document.documentElement.style.setProperty('--sticky-actions-space', '4.5rem');
    return () => {
      shown -= 1;
      if (shown === 0) document.documentElement.style.removeProperty('--sticky-actions-space');
    };
  }, [present]);
}
