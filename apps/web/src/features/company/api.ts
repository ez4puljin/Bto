import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { components } from '@tugeel/api-client';
import { useTranslation } from 'react-i18next';
import { useApiClient } from '@/app/api-client-context';
import { unwrap } from '@/lib/problem';
import { typedDetails } from './typed-details';

type Schemas = components['schemas'];
export type Company = Schemas['Company'];
export type CompanyUpdate = Schemas['CompanyUpdateRequest'];
export type CompanyProfile = Schemas['CompanyProfile'];

const KEY = ['company'] as const;

/** The installation's Finance Core company (ADR-0084): every staff member may read it. */
export function useCompany() {
  const api = useApiClient();
  return useQuery({
    queryKey: KEY,
    // It changes only on «Компани», which refreshes it; print pages reuse the cached copy.
    staleTime: 5 * 60_000,
    queryFn: async ({ signal }) => unwrap(await api.GET('/api/v1/company', { signal })),
  });
}

/** The legal name for document headers; the brand name until the company has loaded. */
export function useCompanyName(): string {
  const { t } = useTranslation();
  return useCompany().data?.legalName ?? t('brand.company');
}

/** The organisation as papers print it: '' where nothing is given. */
export type Organisation = {
  /** The company has loaded (or failed to): a print dialog may open. */
  ready: boolean;
  name: string;
  registerNo: string;
  tin: string;
} & Record<keyof CompanyProfile, string>;

/** Whether the organisation's details were ever saved on the server. */
export const hasProfile = (profile: CompanyProfile) =>
  Object.values(profile).some((value) => value !== null);

/**
 * «Байгууллагын мэдээлэл» (ADR-0383), the one source of every letterhead, report header and
 * director's signature. Until it is first saved on the server, what this computer kept before
 * then («Бичиг баримт», 2026-12-21) stands in.
 */
export function useOrganisation(): Organisation {
  const company = useCompany();
  const name = useCompanyName();
  const profile = company.data?.profile;
  const typed = profile && !hasProfile(profile) ? typedDetails() : null;
  const of = (key: keyof CompanyProfile) => profile?.[key] ?? typed?.[key] ?? '';
  return {
    // Not `isPending`: a failed load is pending again when a sheet mounts and asks anew, and a page
    // that waits on it would take the sheet away and bring it back without end.
    ready: company.isFetched,
    name,
    registerNo: company.data?.registerNo ?? typed?.registerNo ?? '',
    tin: company.data?.tin ?? '',
    address: of('address'),
    phone: of('phone'),
    email: of('email'),
    city: of('city'),
    directorTitle: of('directorTitle'),
    directorName: of('directorName'),
    accountantName: of('accountantName'),
  };
}

export function useSaveCompanyProfile() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: CompanyProfile) =>
      unwrap(await api.PUT('/api/v1/company/profile', { body })),
    onSuccess: (company) => queryClient.setQueryData(KEY, company),
  });
}

export function useUpdateCompany() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: CompanyUpdate) => unwrap(await api.PATCH('/api/v1/company', { body })),
    onSuccess: (company) => queryClient.setQueryData(KEY, company),
  });
}
