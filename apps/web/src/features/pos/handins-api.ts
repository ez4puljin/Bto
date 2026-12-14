import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type components, idempotencyKey } from '@tugeel/api-client';
import { useApiClient } from '@/app/api-client-context';
import { unwrap } from '@/lib/problem';
import { POS_KEYS } from './api';

// What the tills handed in against what they sold (ADR-0310): by till and day under «Посын
// борлуулалт», and «Кассын тайлан»'s month. Every write refreshes `['pos-handins']` and the shifts.

type Schemas = components['schemas'];
export type HandinView = Schemas['PosHandinView'];
export type HandinDay = Schemas['PosHandinDay'];
export type HandinTotals = Schemas['PosHandinTotals'];
export type HandinShift = Schemas['PosHandinShift'];
export type HandinCashierCash = Schemas['PosHandinCashierCash'];
export type HandinChange = Schemas['PosHandinChange'];
export type HandinMonth = Schemas['PosHandinMonth'];
export type HandinTillAccount = Schemas['PosHandinTillAccount'];

export const HANDIN_KINDS = ['CASH', 'TRANSFER', 'CARD', 'CREDIT'] as const;
export type HandinKind = (typeof HANDIN_KINDS)[number];

const KEY = ['pos-handins'] as const;

export interface HandinFilter {
  from: string;
  to: string;
  tillId?: number | undefined;
  cashierUserId?: number | undefined;
}

export function useHandins(filter: HandinFilter | null) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEY, 'view', filter],
    enabled: filter !== null,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/pos/handins', {
          params: {
            query: {
              from: filter?.from ?? '',
              to: filter?.to ?? '',
              ...(filter?.tillId ? { tillId: filter.tillId } : {}),
              ...(filter?.cashierUserId ? { cashierUserId: filter.cashierUserId } : {}),
            },
          },
          signal,
        }),
      ),
    placeholderData: keepPreviousData,
  });
}

export function useHandinMonth(month: string) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEY, 'month', month],
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/pos/handins/month', { params: { query: { month } }, signal })),
    placeholderData: keepPreviousData,
  });
}

export function useHandinTills(enabled = true) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEY, 'tills'],
    enabled,
    queryFn: async ({ signal }) => unwrap(await api.GET('/api/v1/pos/handins/tills', { signal })),
  });
}

export function useHandinMutations() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  const done = async () => {
    await queryClient.invalidateQueries({ queryKey: KEY });
    await queryClient.invalidateQueries({ queryKey: POS_KEYS.shifts });
  };
  return {
    setAmount: useMutation({
      mutationFn: async (body: {
        tillId: number;
        day: string;
        kind: 'CARD' | 'CREDIT' | 'TRANSFER';
        amount: string | null;
        cashierUserId?: number;
      }) => unwrap(await api.PUT('/api/v1/pos/handins/amount', { body })),
      onSuccess: done,
    }),
    /** ADR-0339: a cashier's cash typed by hand; its cash receipt voucher is posted at once. */
    setCash: useMutation({
      mutationFn: async (body: {
        tillId: number;
        day: string;
        cashierUserId: number;
        amount: string | null;
        note?: string | null;
      }) => unwrap(await api.PUT('/api/v1/pos/handins/cash', { body })),
      onSuccess: done,
    }),
    changeShiftCash: useMutation({
      mutationFn: async ({
        id,
        amount,
        reason,
      }: {
        id: number;
        amount: string | null;
        reason: string | null;
      }) =>
        unwrap(
          await api.PUT('/api/v1/pos/handins/shifts/{id}/cash', {
            params: { path: { id } },
            body: { amount, reason },
          }),
        ),
      onSuccess: done,
    }),
    setShiftCashier: useMutation({
      mutationFn: async ({ id, cashierUserId }: { id: number; cashierUserId: number }) =>
        unwrap(
          await api.PUT('/api/v1/pos/handins/shifts/{id}/cashier', {
            params: { path: { id } },
            body: { cashierUserId },
          }),
        ),
      onSuccess: done,
    }),
    confirmCash: useMutation({
      mutationFn: async ({ id, amount, key }: { id: number; amount: string | null; key: string }) =>
        unwrap(
          await api.POST('/api/v1/pos/handins/shifts/{id}/cash', {
            params: { path: { id }, header: idempotencyKey(key) },
            body: amount === null ? {} : { amount },
          }),
        ),
      onSuccess: done,
    }),
    setTransferAccount: useMutation({
      mutationFn: async ({
        tillId,
        moneyAccountId,
      }: {
        tillId: number;
        moneyAccountId: number | null;
      }) =>
        unwrap(
          await api.PUT('/api/v1/pos/handins/tills/{id}/transfer-account', {
            params: { path: { id: tillId } },
            body: { moneyAccountId },
          }),
        ),
      onSuccess: done,
    }),
  };
}

/** Where «Шилжүүлэг» of a till-day opens: its bank account's statement, else the day's statements. */
export function statementHref(day: HandinDay): string {
  if (day.transferStatement) {
    return `/finance/bank-statements?date=${day.transferStatement.statementDate}&statement=${day.transferStatement.id}`;
  }
  return `/finance/bank-statements?date=${day.day}`;
}
