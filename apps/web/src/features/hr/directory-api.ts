import { useQuery } from '@tanstack/react-query';
import type { components } from '@tugeel/api-client';
import { useApiClient } from '@/app/api-client-context';
import { unwrap } from '@/lib/problem';

export type DirectoryEntry = components['schemas']['HrDirectoryEntry'];

/** Everyone who works here, with their position and division; every staff member may read it. */
export function useStaffDirectory() {
  const api = useApiClient();
  return useQuery({
    queryKey: ['hr', 'directory'],
    staleTime: 60_000,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/hr/directory', { params: { query: {} }, signal })),
  });
}
