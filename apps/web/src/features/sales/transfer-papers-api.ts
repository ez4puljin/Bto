import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { components } from '@tugeel/api-client';
import { useCallback, useSyncExternalStore } from 'react';
import { useApiClient } from '@/app/api-client-context';
import { unwrap } from '@/lib/problem';
import type { PrintFormat } from '@/lib/print-format';
import { printLeftParts, printMovementPapers } from './print-jobs';

type Schemas = components['schemas'];
export type TransferPaper = Schemas['TransferPaper'];
export type TransferPaperState = Schemas['TransferPaperState'];

const KEY = ['printing', 'transfer-papers'] as const;

const WAITING: ReadonlySet<TransferPaperState> = new Set<TransferPaperState>([
  'lead',
  'no_printer',
  'not_ready',
  'failed',
  'late',
]);
/** This PC may print it: the lead's own, or one the warehouse's printer did not. */
export const paperWaits = (paper: TransferPaper) => WAITING.has(paper.state);

/** Every open hall movement's papers and where each stands (ADR-0411), the newest first. */
export function useTransferPapers() {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEY, 'all'],
    refetchInterval: 15_000,
    refetchOnWindowFocus: true,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/printing/transfer-papers', { signal })),
  });
}

/**
 * Only the papers waiting for the warehouse lead's PC. The PC that prints them by itself asks on
 * behind another window too: nobody may be looking at Bto when a warehouse finishes.
 */
export function useWaitingPapers({ enabled, auto }: { enabled: boolean; auto: boolean }) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEY, 'waiting'],
    enabled,
    refetchInterval: auto ? 8_000 : 20_000,
    refetchIntervalInBackground: auto,
    refetchOnWindowFocus: true,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/printing/transfer-papers', {
          params: { query: { waiting: true } },
          signal,
        }),
      ),
  });
}

/** Papers on this PC's printer: the movement documents, and pick lists of one warehouse each. */
function printPapers(papers: readonly TransferPaper[], format: PrintFormat) {
  const movements = papers.filter((paper) => paper.kind === 'MOVEMENT');
  if (movements.length > 0) printMovementPapers(movements, format);
  const lists = papers.filter((paper) => paper.kind === 'PICK_LIST');
  if (lists.length > 0) {
    printLeftParts(
      {
        sheet: 'ORDERS',
        kind: 'PICK_LIST',
        orderIds: [...new Set(lists.map((paper) => paper.orderId))],
        reprint: false,
        format,
      },
      lists.map((paper) => ({ warehouseId: paper.warehouseId, orderIds: [paper.orderId] })),
    );
  }
}

/**
 * Prints these on this PC. The waiting ones are taken first, so two PCs never print the same one;
 * the rest are printed again because someone asked.
 */
export function usePrintPapers(format: PrintFormat) {
  const api = useApiClient();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (papers: readonly TransferPaper[]) => {
      const ids = papers.filter(paperWaits).map((paper) => paper.id);
      const mine =
        ids.length === 0
          ? []
          : unwrap(await api.POST('/api/v1/printing/transfer-papers/take', { body: { ids } }));
      printPapers([...mine, ...papers.filter((paper) => !paperWaits(paper))], format);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: KEY }),
  });
}

/**
 * «Энэ компьютер автоматаар хэвлэнэ» (ADR-0411): the choice belongs to the PC with the lead's
 * printer, so this browser keeps it.
 */
const STORAGE_KEY = 'tugeel.autoPapers.v1';
const listeners = new Set<() => void>();
/** The choice of a browser whose storage is blocked, until the page is closed. */
let unsaved: boolean | null = null;

function read(): boolean {
  if (unsaved !== null) return unsaved;
  try {
    return window.localStorage.getItem(STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener('storage', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
}

export function useAutoPapers() {
  const on = useSyncExternalStore(subscribe, read, () => false);
  const choose = useCallback((next: boolean) => {
    try {
      if (next) window.localStorage.setItem(STORAGE_KEY, '1');
      else window.localStorage.removeItem(STORAGE_KEY);
      unsaved = null;
    } catch {
      unsaved = next;
    }
    for (const listener of listeners) listener();
  }, []);
  return [on, choose] as const;
}
