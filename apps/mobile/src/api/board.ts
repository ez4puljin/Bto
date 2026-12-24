import type { components } from '@tugeel/api-client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSignedIn } from '../state/session';
import { unwrap } from './problem';

// «Захиалгын шат» (owner 2026-12-10): the office's boards on the phone, read with the web
// board's own routes, and a card moved with the board's own move (ADR-0056 #3): the server keeps
// every rule (the stage rights of the position, one stage at a time, ADR-0129, the VAT stages,
// ADR-0302). The cards re-read every 30 s, as on the web: others move cards too.

export type BoardTree = components['schemas']['SalesBoard'][];
export type Pipeline = components['schemas']['SalesPipeline'];
export type Stage = Pipeline['stages'][number];
export type StageCards = components['schemas']['SalesStageCards'];
export type Card = components['schemas']['SalesOrderCard'];
export type EbarimtBuyer = components['schemas']['SalesEbarimtBuyer'];

const POLL_MS = 30_000;

export function useBoardTree() {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: ['board', 'tree'],
    queryFn: async () => unwrap(await session.client.GET('/api/v1/sales-boards', {})),
  });
}

export function usePipeline(id: number | null) {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: ['board', 'pipeline', id],
    enabled: id !== null,
    queryFn: async () =>
      unwrap(
        await session.client.GET('/api/v1/sales-pipelines/{id}', {
          params: { path: { id: id ?? 0 } },
        }),
      ),
  });
}

export function useStageCards(id: number | null) {
  const { session } = useSignedIn();
  return useQuery({
    queryKey: ['board', 'cards', id],
    enabled: id !== null,
    refetchInterval: POLL_MS,
    queryFn: async () =>
      unwrap(
        await session.client.GET('/api/v1/sales-pipelines/{id}/cards', {
          params: { path: { id: id ?? 0 }, query: {} },
        }),
      ),
  });
}

/** ADR-0302: the organisation of a VAT receipt, looked up before the move. */
export function useFindBuyer() {
  const { session } = useSignedIn();
  return useMutation({
    mutationFn: async (no: string) =>
      unwrap(
        await session.client.GET('/api/v1/sales-orders/ebarimt-buyer', {
          params: { query: { no } },
        }),
      ),
  });
}

/** The card into the stage (one Idempotency-Key per attempt). */
export function useMoveCard() {
  const { session } = useSignedIn();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      key,
      orderId,
      stageId,
      fromStageId,
      ebarimtBuyerNo,
    }: {
      key: string;
      orderId: number;
      stageId: number;
      /** ADR-0399: where the phone shows the card. */
      fromStageId?: number;
      ebarimtBuyerNo?: string;
    }) =>
      unwrap(
        await session.client.POST('/api/v1/sales-orders/{id}/move', {
          params: { path: { id: orderId }, header: { 'Idempotency-Key': key } },
          body: {
            stageId,
            ...(fromStageId ? { fromStageId } : {}),
            ...(ebarimtBuyerNo ? { ebarimtBuyerNo } : {}),
          },
        }),
      ),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['board', 'cards'] }),
  });
}
