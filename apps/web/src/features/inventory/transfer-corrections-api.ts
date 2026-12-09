import { type components, idempotencyKey } from '@tugeel/api-client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useApiClient } from '@/app/api-client-context';
import { unwrap } from '@/lib/problem';

// «Хөдөлгөөний засвар» (ADR-0314): a transfer order's moved quantities, corrected afterwards.
// A posted correction refreshes `['transfer-corrections']`.

export type TransferCorrectionDetail = components['schemas']['SalesTransferCorrectionDetail'];
export type TransferCorrectionTransfer = components['schemas']['SalesTransferCorrectionTransfer'];
export type TransferCorrectionHistory = components['schemas']['SalesTransferCorrectionHistory'];
export type TransferCorrectionRequest = components['schemas']['SalesTransferCorrectionRequest'];

const KEY = ['transfer-corrections'] as const;

export function useRecentTransferCorrections() {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEY, 'recent'],
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/sales-transfer-corrections', { signal })),
  });
}

/** The transferred order behind a document number; `order` null when nothing carries it. */
export function useTransferCorrectionOrder(number: string) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEY, 'find', number],
    enabled: number !== '',
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/sales-transfer-corrections/find', {
          params: { query: { number } },
          signal,
        }),
      ),
  });
}

export function usePostTransferCorrection() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  return useMutation({
    /** `key`: one per attempt the person makes (a retry of the same posting reuses it). */
    mutationFn: async (input: { orderId: number; key: string; body: TransferCorrectionRequest }) =>
      unwrap(
        await api.POST('/api/v1/sales-transfer-corrections/{orderId}', {
          params: { path: { orderId: input.orderId }, header: idempotencyKey(input.key) },
          body: input.body,
        }),
      ),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: KEY }),
  });
}
