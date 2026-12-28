import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { components } from '@tugeel/api-client';
import { useCallback, useSyncExternalStore } from 'react';
import { useApiClient } from '@/app/api-client-context';
import { unwrap } from '@/lib/problem';
import { PRINT_FORMATS, type PrintFormat } from '@/lib/print-format';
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
export function useTransferPapers({ enabled = true }: { enabled?: boolean } = {}) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEY, 'all'],
    enabled,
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

/**
 * Papers on this PC's printer, each on its own size: the lead's are A4 («Миний A4», ADR-0413), a
 * warehouse's that its printer did not print go on the paper this PC prints.
 */
function printPapers(papers: readonly TransferPaper[], format: PrintFormat) {
  for (const size of PRINT_FORMATS) {
    printOn(
      papers.filter((paper) => (paper.target === 'LEAD' ? 'A4' : format) === size),
      size,
    );
  }
}

/** The movement documents, and pick lists of one warehouse each. */
function printOn(papers: readonly TransferPaper[], format: PrintFormat) {
  const movements = papers.filter((paper) => paper.kind === 'MOVEMENT');
  if (movements.length > 0) printMovementPapers(movements, format);
  const pickLists = papers.filter((paper) => paper.kind === 'PICK_LIST');
  for (const batchId of new Set(pickLists.map((paper) => paper.batchId))) {
    if (batchId === null) continue;
    printLeftParts(
      { sheet: 'BATCH', batchId, warehouseId: null, format },
      pickLists
        .filter((paper) => paper.batchId === batchId)
        .map((paper) => ({ warehouseId: paper.warehouseId, orderIds: [] })),
    );
  }
  const lists = pickLists.filter((paper) => paper.batchId === null);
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
 * Prints on this PC the pick lists just sent to the lead (ADR-0413). They are taken from the server
 * as every other, so a PC that prints by itself never prints them a second time.
 */
export function usePrintSentLists(format: PrintFormat) {
  const api = useApiClient();
  const print = usePrintPapers(format);
  return async ({ batchIds, orderIds }: { batchIds: number[]; orderIds: number[] }) => {
    const waiting = unwrap(
      await api.GET('/api/v1/printing/transfer-papers', { params: { query: { waiting: true } } }),
    );
    const mine = waiting.filter(
      (paper) =>
        paper.kind === 'PICK_LIST' &&
        paper.target === 'LEAD' &&
        (paper.batchId === null
          ? orderIds.includes(paper.orderId)
          : batchIds.includes(paper.batchId)),
    );
    if (mine.length > 0) await print.mutateAsync(mine);
  };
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
