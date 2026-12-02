import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { components } from '@tugeel/api-client';
import { useApiClient } from '@/app/api-client-context';
import { unwrap } from '@/lib/problem';

export type CleaningMonth = components['schemas']['FacilityCleaningMonthDto'];
export type CleaningRow = components['schemas']['FacilityCleaningRowDto'];
export type CleaningCell = components['schemas']['FacilityCleaningCellDto'];

/** The month's cleaning ratings by cleaner (owner 2026-12-02); `month` is YYYY-MM. */
export function useCleaningMonth(month: string) {
  const api = useApiClient();
  return useQuery({
    queryKey: ['facility', 'cleaning-month', month],
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/facility/cleaning/month', { params: { query: { month } }, signal }),
      ),
  });
}
