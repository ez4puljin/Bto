import type { components } from '@tugeel/api-client';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useApiClient } from '@/app/api-client-context';
import { unwrap } from '@/lib/problem';

export type OrderEbarimt = components['schemas']['EbarimtOrderPrintable'];

/** The store edge asks the centre every 5 s (ADR-0185): the wait is followed closely. */
const WAIT_MS = 2_000;
/** How long a sales document waits for its receipt before it prints without it. */
const GIVE_UP_MS = 45_000;

export const waiting = (row: OrderEbarimt) => row.status === 'PENDING' || row.status === 'SENDING';

/**
 * The e-Barimt receipts of the orders on a sales document (owner 2026-12-14, ADR-0352): asked once
 * for all of them, again every 2 s while one still waits for the store's PosAPI, for at most
 * 45 s. `settled` tells the page it may print: nothing waits any more, or the wait is over. The
 * answer is never cached: the lottery and the QR live only while the page is open.
 */
export function useOrderEbarimt(orderNumbers: readonly string[], enabled: boolean) {
  const api = useApiClient();
  const started = useRef<number | null>(null);
  const numbers = [...new Set(orderNumbers)];
  const active = enabled && numbers.length > 0;
  const [gaveUp, setGaveUp] = useState(false);
  useEffect(() => {
    if (!active) return;
    const timer = window.setTimeout(() => setGaveUp(true), GIVE_UP_MS);
    return () => window.clearTimeout(timer);
  }, [active]);
  const query = useQuery({
    queryKey: ['sales', 'order-ebarimt', numbers],
    enabled: active,
    queryFn: async () => {
      started.current ??= Date.now();
      return unwrap(
        await api.POST('/api/v1/ebarimt/receipts/orders/print', {
          body: { orderNumbers: numbers },
        }),
      ).data;
    },
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchInterval: (current) => {
      const rows = current.state.data;
      if (!rows?.some(waiting)) return false;
      return Date.now() - (started.current ?? Date.now()) < GIVE_UP_MS ? WAIT_MS : false;
    },
  });
  const rows = query.data;
  const settled = !active || query.isError || gaveUp || (rows !== undefined && !rows.some(waiting));
  const byOrder = new Map((rows ?? []).map((row) => [row.orderNumber, row]));
  return { settled, of: (orderNumber: string | null) => byOrder.get(orderNumber ?? '') ?? null };
}
