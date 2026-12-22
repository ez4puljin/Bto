import { useQuery } from '@tanstack/react-query';
import type { components } from '@tugeel/api-client';
import { useApiClient } from '@/app/api-client-context';
import { unwrap } from '@/lib/problem';
import { SALES_KEYS } from './pipelines-api';

type Schemas = components['schemas'];
export type BoardOverviewData = Schemas['SalesBoardOverview'];
export type OverviewPipeline = Schemas['SalesOverviewPipeline'];
export type OverviewOrder = Schemas['SalesOverviewOrder'];
export type OverviewPart = Schemas['SalesOverviewPart'];

/** The preparation numbers of every board (ADR-0388); read again every minute and on focus. */
export function useBoardOverview(enabled: boolean) {
  const api = useApiClient();
  return useQuery({
    queryKey: SALES_KEYS.overview,
    enabled,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/sales-boards/overview', { signal })),
  });
}

const COUNTS = ['waiting', 'preparing', 'ready', 'late'] as const;
export type OverviewCount = (typeof COUNTS)[number];
export const OVERVIEW_COUNTS: readonly OverviewCount[] = COUNTS;

/** One number over every board, with the board that holds the most of it (null when all are 0). */
export function totalOf(pipelines: readonly OverviewPipeline[], count: OverviewCount) {
  let top: OverviewPipeline | null = null;
  let total = 0;
  for (const pipeline of pipelines) {
    total += pipeline[count];
    if (pipeline[count] > (top?.[count] ?? 0)) top = pipeline;
  }
  return { total, top };
}

/** Every order of a board that has not left the warehouse yet. */
export function loadOf(pipeline: OverviewPipeline): number {
  return pipeline.waiting + pipeline.preparing + pipeline.ready;
}

/** A warehouse's unfinished goods on one board: a row of «Агуулахаар», the slowest first. */
export function warehouseRows(pipelines: readonly OverviewPipeline[]) {
  return pipelines
    .flatMap((pipeline) => pipeline.warehouses.map((warehouse) => ({ pipeline, ...warehouse })))
    .sort((a, b) => a.oldestAt.localeCompare(b.oldestAt) || b.open - a.open);
}

/** How long since `iso`, in whole days, hours and minutes. */
export function waitOf(iso: string, now: number) {
  const minutes = Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000));
  return {
    unit: minutes >= 1440 ? 'days' : minutes >= 60 ? 'hours' : 'minutes',
    days: Math.floor(minutes / 1440),
    hours: Math.floor(minutes / 60) % 24,
    minutes: minutes % 60,
  } as const;
}
