import { useQuery } from '@tanstack/react-query';
import type { components } from '@tugeel/api-client';
import { useApiClient } from '@/app/api-client-context';
import { unwrap } from '@/lib/problem';

type Schemas = components['schemas'];
export type ErxesDeal = Schemas['ErxesDeal'];
export type ErxesDealLine = Schemas['ErxesDealLine'];

/**
 * The deal an order was copied from while Bto still copied erxes's deals (ADR-0218; stopped by
 * ADR-0324); `deal` is null for an order made in Bto. Read from Bto's own rows, never from erxes.
 */
export function useErxesOrderDeal(orderId: number) {
  const api = useApiClient();
  return useQuery({
    queryKey: ['erxes', 'order', orderId] as const,
    // A deal was copied once and never changes after: nothing to ask again for.
    staleTime: Number.POSITIVE_INFINITY,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/erxes/orders/{orderId}/deal', {
          params: { path: { orderId } },
          signal,
        }),
      ),
  });
}
