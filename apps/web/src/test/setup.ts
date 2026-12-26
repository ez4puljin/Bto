import '@testing-library/jest-dom/vitest';
import { cleanup, configure, getConfig } from '@testing-library/react';
import { afterEach, vi } from 'vitest';
import { clearToasts } from '@/lib/toast';
import { clearQueryClients } from '@/test/query-clients';

// The shelves are on hold on screen (lib/features.ts); the tests cover the shelf paths as built.
// The news dialog stays shut so that it never covers the page a test reads (ADR-0251).
vi.mock('@/lib/features', () => ({
  BINS_SOON: false,
  EBARIMT_PER_PRODUCT: true,
  NEWS_DIALOG: false,
}));

// `pnpm check` runs every workspace's tests at once; a page that waits for sign-in, then its
// data, can need more than the default 1 s under that load (the first test of a file booting the
// app took 3.3 s on 2026-10-14). A longer wait, not a retry.
configure({ asyncUtilTimeout: 5000 });

// A wait (`findBy…`, `waitFor`) looks again every 50 ms and at every change of the page, and the
// library prints the whole page into the error of each look that finds nothing, though only the
// last one is ever read. On a runner half as fast that took the processor from the very page being
// waited for: a wait of half a second ran past its five (2026-12-26, main went red and the update
// was taken back). The page is printed once, when the wait gives up.
const { getElementError: withThePage } = getConfig();
const getElementError: typeof withThePage = (message, container) => {
  const { _disableExpensiveErrorDiagnostics: looking = false } = getConfig() as {
    _disableExpensiveErrorDiagnostics?: boolean;
  };
  if (looking) {
    const error = new Error(message ?? '');
    error.name = 'TestingLibraryElementError';
    return error;
  }
  const error = withThePage(message, container);
  // A failure points at the test's own line, not at this one. The call is Node's, which runs the
  // tests; the web's types know only the browser.
  const { captureStackTrace } = Error as unknown as {
    captureStackTrace(target: Error, above: unknown): void;
  };
  captureStackTrace(error, getElementError);
  return error;
};
configure({ getElementError });

// jsdom has no ResizeObserver; Radix measures checkboxes inside a <form> with it.
if (!('ResizeObserver' in globalThis)) {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {
        return undefined;
      }
      unobserve() {
        return undefined;
      }
      disconnect() {
        return undefined;
      }
    },
  );
}

afterEach(() => {
  cleanup();
  // QueryClientProvider unmounts observers but leaves their five-minute query GC timers alive.
  clearQueryClients();
  // Toasts live in a module-level store (lib/toast); each test starts with none.
  clearToasts();
  // Lists remember hidden columns in localStorage (ADR-0037); each test starts with none.
  localStorage.clear();
  // The product list keeps its ticks in sessionStorage (ADR-0052); each test starts with none.
  sessionStorage.clear();
});
