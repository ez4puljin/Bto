import { vi } from 'vitest';

/** One printout, as the browser's print dialog had it. */
export interface Printout {
  /** The dialog's heading and a saved PDF's file name. */
  title: string;
  /** The paper: `A4` or `MM80`. */
  format: string | null;
  text: string;
}

/**
 * A printer for what is printed over the page (`components/print-in-place.tsx`): keeps what stood
 * on the paper of each printout and closes the dialog at once.
 */
export function stubPrinter() {
  const printed: Printout[] = [];
  const print = vi.spyOn(window, 'print').mockImplementation(() => {
    const sheets = document.querySelector('[data-print-job]');
    printed.push({
      title: document.title,
      format: sheets?.getAttribute('data-print-job') ?? null,
      text: sheets?.querySelector('[data-format]')?.textContent ?? '',
    });
    window.dispatchEvent(new Event('afterprint'));
  });
  return { printed, restore: () => print.mockRestore() };
}
