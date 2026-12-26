import {
  QueryClient,
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import type { EdgeCartLine, EdgeCustomer, EdgeDayCountRequest } from '@tugeel/shared/pos';
import { EdgeError } from './edge-client';
import { type TerminalInfo, TerminalUnavailable } from './khan-terminal';
import { useCredentials, useKiosk } from './kiosk-context';

/** How often the header asks the edge whether the centre is reachable. */
export const HEALTH_POLL_MS = 10_000;

/** Refusals (4xx) are answers, not hiccups: only a network failure or a 5xx is tried again. */
export function createKioskQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: (failures, error) =>
          failures < 1 &&
          !(
            error instanceof EdgeError &&
            error.problem.status >= 400 &&
            error.problem.status < 500
          ),
        refetchOnWindowFocus: false,
        staleTime: 5_000,
      },
      mutations: { retry: false },
    },
  });
}

export const kioskKeys = {
  all: ['kiosk'] as const,
  health: ['kiosk', 'health'] as const,
  link: ['kiosk', 'link'] as const,
  tills: ['kiosk', 'tills'] as const,
  device: (epoch: number) => ['kiosk', epoch, 'device'] as const,
  session: (epoch: number) => ['kiosk', epoch, 'session'] as const,
  recent: (epoch: number) => ['kiosk', epoch, 'recent'] as const,
  /** Below `recent`: a sale refreshes it. */
  nextNumber: (epoch: number) => ['kiosk', epoch, 'recent', 'next-number'] as const,
  /** Below `recent`: a sale or a return refreshes every day's history with it. */
  history: (epoch: number, day: string, q: string) =>
    ['kiosk', epoch, 'recent', 'history', day, q] as const,
  daySummary: (epoch: number, day: string) => ['kiosk', epoch, 'day-summary', day] as const,
  quickButtons: (epoch: number) => ['kiosk', epoch, 'quick-buttons'] as const,
  supervisors: (epoch: number) => ['kiosk', epoch, 'supervisors'] as const,
  parked: (epoch: number) => ['kiosk', epoch, 'parked'] as const,
  creditStanding: (epoch: number, id: number) => ['kiosk', epoch, 'credit-standing', id] as const,
  ebarimt: (epoch: number) => ['kiosk', epoch, 'ebarimt'] as const,
  search: (epoch: number, q: string) => ['kiosk', epoch, 'search', q] as const,
  quote: (epoch: number, lines: readonly EdgeCartLine[], codes: readonly string[] = []) =>
    [
      'kiosk',
      epoch,
      'quote',
      lines.map((line) => `${line.productUnitId}:${line.expiryBarcode ?? ''}:${line.qty}`),
      [...codes],
    ] as const,
};

/**
 * ADR-0136: whether the edge is linked to its centre. An edge older than the link answers 404:
 * read as linked (its environment links it).
 */
export function useLinkState() {
  const { client } = useKiosk();
  return useQuery({
    queryKey: kioskKeys.link,
    queryFn: ({ signal }) => client.linkState(signal),
    refetchInterval: 30_000,
    retry: false,
    staleTime: 0,
  });
}

/** The receipt number the sale being rung up will take (owner 2026-11-04): from the first line on. */
export function useNextSaleNumber(enabled: boolean) {
  const { client } = useKiosk();
  const { epoch } = useCredentials();
  return useQuery({
    queryKey: kioskKeys.nextNumber(epoch),
    queryFn: ({ signal }) => client.nextNumber(signal),
    enabled,
    staleTime: 0,
  });
}

/** How often the till asks again what a customer may still take on credit while it is shown. */
const CREDIT_POLL_MS = 15_000;

/**
 * ADR-0408: what the customer may still take on credit, asked of the centre when they are chosen
 * and again while they are shown; until it answers, what the customers' list said.
 */
export function useCreditStanding(customer: EdgeCustomer | null): EdgeCustomer | null {
  const { client } = useKiosk();
  const { epoch } = useCredentials();
  const id = customer?.id ?? 0;
  const live = useQuery({
    queryKey: kioskKeys.creditStanding(epoch, id),
    queryFn: ({ signal }) => client.customer(id, signal),
    enabled: customer !== null,
    refetchInterval: CREDIT_POLL_MS,
    retry: false,
    staleTime: 0,
    gcTime: 0,
  });
  return customer === null ? null : (live.data ?? customer);
}

export function useHealth() {
  const { client } = useKiosk();
  return useQuery({
    queryKey: kioskKeys.health,
    queryFn: ({ signal }) => client.health(signal),
    refetchInterval: HEALTH_POLL_MS,
    retry: false,
    staleTime: 0,
  });
}

export function useDevice() {
  const { client } = useKiosk();
  const { epoch } = useCredentials();
  return useQuery({
    queryKey: kioskKeys.device(epoch),
    queryFn: ({ signal }) => client.device(signal),
  });
}

export function useSession() {
  const { client } = useKiosk();
  const { epoch } = useCredentials();
  return useQuery({
    queryKey: kioskKeys.session(epoch),
    queryFn: ({ signal }) => client.session(signal),
    staleTime: 0,
  });
}

/** The session as last read, never fetched here: for parts mounted before the cashier signs in (the printout). */
export function useCachedSession() {
  const { client } = useKiosk();
  const { epoch } = useCredentials();
  return useQuery({
    queryKey: kioskKeys.session(epoch),
    queryFn: ({ signal }) => client.session(signal),
    enabled: false,
  });
}

/** «Борлуулалтын түүх» (ADR-0111): the till's sales and returns of `day`, narrowed by number. */
export function useSalesHistory(day: string, q: string) {
  const { client } = useKiosk();
  const { epoch } = useCredentials();
  return useQuery({
    queryKey: kioskKeys.history(epoch, day, q),
    queryFn: ({ signal }) => client.sales(day, q || undefined, signal),
    placeholderData: keepPreviousData,
    staleTime: 0,
  });
}

/** «Картын гүйлгээ» (ADR-0208): the till's card charges and settlements of `day`. */
export function useCardAttempts(day: string) {
  const { client } = useKiosk();
  const { epoch } = useCredentials();
  return useQuery({
    queryKey: ['kiosk', epoch, 'card-attempts', day] as const,
    queryFn: ({ signal }) => client.cardAttempts(day, signal),
    placeholderData: keepPreviousData,
    staleTime: 0,
  });
}

/** «Өдрийн нэгтгэл» (ADR-0111): the till's money of `day` by payment type and its count. */
export function useDaySummary(day: string) {
  const { client } = useKiosk();
  const { epoch } = useCredentials();
  return useQuery({
    queryKey: kioskKeys.daySummary(epoch, day),
    queryFn: ({ signal }) => client.daySummary(day, signal),
    staleTime: 0,
  });
}

/**
 * ADR-0294: the senior cashier's void code while its window is open, asked every two seconds so the
 * next code shows as soon as one is used (ADR-0270).
 */
export function useApprovalCode(enabled: boolean) {
  const { client } = useKiosk();
  const { epoch } = useCredentials();
  return useQuery({
    queryKey: ['kiosk', epoch, 'approval-code'] as const,
    queryFn: ({ signal }) => client.approvalCode(signal),
    enabled,
    staleTime: 0,
    gcTime: 0,
    refetchInterval: 2_000,
    retry: false,
  });
}

/** Records the banknotes handed over; the edge's answer replaces the day's summary. */
export function useCountDay() {
  const { client } = useKiosk();
  const { epoch } = useCredentials();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: EdgeDayCountRequest) => client.countDay(body),
    onSuccess: (summary) =>
      queryClient.setQueryData(kioskKeys.daySummary(epoch, summary.day), summary),
  });
}

export function useProductSearch(q: string) {
  const { client } = useKiosk();
  const { epoch } = useCredentials();
  return useQuery({
    queryKey: kioskKeys.search(epoch, q),
    queryFn: ({ signal }) => client.searchProducts(q, signal),
    enabled: q.length > 0,
    placeholderData: keepPreviousData,
  });
}

/** The edge's prices for the cart, asked again on every change; the screen never computes them. */
/** The cart's quote, with the coupons and partner vouchers taken (ADR-0110). */
export function useQuote(lines: readonly EdgeCartLine[], codes: readonly string[] = []) {
  const { client } = useKiosk();
  const { epoch } = useCredentials();
  return useQuery({
    queryKey: kioskKeys.quote(epoch, lines, codes),
    queryFn: ({ signal }) =>
      client.quote({ lines: [...lines], ...(codes.length ? { codes: [...codes] } : {}) }, signal),
    enabled: lines.length > 0,
    placeholderData: keepPreviousData,
    staleTime: 0,
  });
}

/** The F7 panel's groups with today's prices (ADR-0104). */
export function useQuickButtons(enabled: boolean) {
  const { client } = useKiosk();
  const { epoch } = useCredentials();
  return useQuery({
    queryKey: kioskKeys.quickButtons(epoch),
    queryFn: ({ signal }) => client.quickButtons(signal),
    enabled,
    staleTime: 30_000,
  });
}

export function useSupervisors(enabled: boolean) {
  const { client } = useKiosk();
  const { epoch } = useCredentials();
  return useQuery({
    queryKey: kioskKeys.supervisors(epoch),
    queryFn: ({ signal }) => client.supervisors(signal),
    enabled,
    staleTime: 30_000,
  });
}

/** This till's parked baskets (ADR-0104). */
export function useParked() {
  const { client } = useKiosk();
  const { epoch } = useCredentials();
  return useQuery({
    queryKey: kioskKeys.parked(epoch),
    queryFn: ({ signal }) => client.parked(signal),
    staleTime: 0,
  });
}

/** The store PosAPI's receipts that wait, failed or need checking, and PosAPI's facts (ADR-0065). */
export function useEbarimtQueue(enabled: boolean) {
  const { client } = useKiosk();
  const { epoch } = useCredentials();
  return useQuery({
    queryKey: kioskKeys.ebarimt(epoch),
    queryFn: ({ signal }) => client.ebarimtQueue(signal),
    enabled,
    staleTime: 0,
    refetchInterval: enabled ? HEALTH_POLL_MS : false,
  });
}

/** Re-check the card terminal this often while it does not answer, and while it is ready. */
export const CARD_TERMINAL_DOWN_POLL_MS = 60_000;
export const CARD_TERMINAL_READY_POLL_MS = 300_000;

/**
 * ADR-0208: whether the bank's card terminal on this till PC answers. One query for the header's
 * pill and the payment dialog, so one check updates both. `get-status-info` is free to ask.
 */
export function useCardTerminalStatus(enabled: boolean) {
  const { terminal } = useKiosk();
  return useQuery<TerminalInfo>({
    queryKey: ['kiosk', 'card-terminal', 'status'],
    queryFn: ({ signal }) => {
      if (!terminal) throw new TerminalUnavailable();
      return terminal.checkStatus(signal);
    },
    enabled,
    refetchInterval: (query) =>
      query.state.status === 'success' ? CARD_TERMINAL_READY_POLL_MS : CARD_TERMINAL_DOWN_POLL_MS,
    retry: false,
    staleTime: 0,
    gcTime: 0,
  });
}
