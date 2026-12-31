import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type components, idempotencyKey } from '@tugeel/api-client';
import { useApiClient } from '@/app/api-client-context';
import { unwrap } from '@/lib/problem';
import { SALES_KEYS } from './pipelines-api';

// The hall movements as one table (ADR-0413).

type Schemas = components['schemas'];
export type TransferBoardData = Schemas['TransferBoard'];
export type TransferHall = Schemas['TransferHall'];
export type TransferWaiting = Schemas['TransferWaiting'];
export type TransferRow = Schemas['TransferRow'];
export type TransferCell = Schemas['TransferCell'];
export type TransferDocuments = Schemas['TransferDocuments'];
export type TransferDocument = Schemas['TransferDocument'];
export type TransferTarget = Schemas['TransferDispatchRequest']['target'];

/** Every hall the user sees, followed while the table stands on the screen. */
export function useTransferBoard(enabled: boolean) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...SALES_KEYS.all, 'transfers'],
    enabled,
    refetchInterval: 10_000,
    refetchOnWindowFocus: true,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/sales-boards/transfers', { signal })),
  });
}

/** The movement documents of these days, both included (ADR-0432). */
export function useTransferDocuments(from: string, to: string) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...SALES_KEYS.all, 'transfer-documents', from, to],
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/sales-boards/transfers/documents', {
          params: { query: { from, to } },
          signal,
        }),
      ),
  });
}

/** «Ачилт болгож хэвлэх»: the waiting orders to the warehouses, a batch a hall. */
export function useDispatchTransfers() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      orderIds,
      target,
      key,
    }: {
      orderIds: number[];
      target: TransferTarget;
      key: string;
    }) =>
      unwrap(
        await api.POST('/api/v1/sales-boards/transfers/dispatch', {
          params: { header: idempotencyKey(key) },
          body: { orderIds, target },
        }),
      ),
    // Refused too: somebody else may have sent one of them.
    onSettled: () => queryClient.invalidateQueries({ queryKey: SALES_KEYS.all }),
  });
}
