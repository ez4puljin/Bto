import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type components, idempotencyKey } from '@tugeel/api-client';
import { useApiClient } from '@/app/api-client-context';
import { unwrap } from '@/lib/problem';
import { uploadFile } from '@/lib/upload';

/*
 * Payroll with KPI (ADR-0235): the rates, the KPI templates, each employee's pay terms, advances,
 * the monthly runs and the scoring. Keys sit under ['payroll', …]; every write refreshes them all.
 */

type Schemas = components['schemas'];
export type PayrollSettings = Schemas['PayrollSettings'];
export type PayrollKpiItem = Schemas['PayrollKpiItem'];
export type PayrollKpiItemRequest = Schemas['PayrollKpiItemRequest'];
export type PayrollTemplate = Schemas['PayrollKpiTemplate'];
export type PayrollPositionPay = Schemas['PayrollPositionPay'];
export type PayrollPositionKpiItem = Schemas['PayrollPositionKpiItem'];
export type PayrollPositionKpiItemRequest = Schemas['PayrollPositionKpiItemRequest'];
export type PayrollTerms = Schemas['PayrollTerms'];
export type PayrollTermsRequest = Schemas['PayrollTermsRequest'];
export type PayrollSalaryRequest = Schemas['PayrollSalaryRequest'];
export type PayrollAdvance = Schemas['PayrollAdvance'];
export type PayrollRun = Schemas['PayrollRun'];
export type PayrollRunDetail = Schemas['PayrollRunDetail'];
export type PayrollTurnPerson = Schemas['PayrollTurnPerson'];
export type PayrollLine = Schemas['PayrollLine'];
export type PayrollScoring = Schemas['PayrollScoring'];
export type PayrollScoringRun = Schemas['PayrollScoringRun'];
export type PayrollAdjustmentRequest = Schemas['PayrollAdjustmentRequest'];
export type PayrollKpiBasis = Schemas['PayrollKpiBasis'];
export type PayrollRatingsMonth = Schemas['PayrollRatingsMonth'];
export type PayrollRatingEntry = Schemas['PayrollRatingEntry'];
export type PayrollRating = Schemas['PayrollRating'];
export type PayrollRatingEntryRequest = Schemas['PayrollRatingEntryRequest'];

export const PAYROLL_KEYS = {
  all: ['payroll'] as const,
  settings: ['payroll', 'settings'] as const,
  templates: ['payroll', 'templates'] as const,
  positions: ['payroll', 'positions'] as const,
  terms: ['payroll', 'terms'] as const,
  banks: ['payroll', 'banks'] as const,
  advances: ['payroll', 'advances'] as const,
  runs: ['payroll', 'runs'] as const,
  turns: ['payroll', 'turns'] as const,
  scoring: ['payroll', 'scoring'] as const,
  ratings: ['payroll', 'ratings'] as const,
  kpiSettings: ['payroll', 'kpi-settings'] as const,
};

export interface PayrollSourceDeduction {
  id: number;
  name: string;
  sourceKind: 'EXPIRY_SALE' | 'EXPIRY_RETURN';
  sourceKey: string;
  sourceReference: string;
  userId: number;
  amount: string;
  requestedMonth: string | null;
  assignedMonth: string | null;
  reversesId: number | null;
  state:
    | 'NEEDS_MONTH'
    | 'WAITING_RUN'
    | 'WAITING_TURN'
    | 'MONTH_CLOSED'
    | 'MISSING_LINE'
    | 'READY'
    | 'SETTLED';
  createdAt: string;
  settlements: {
    id: number;
    runId: number;
    amount: string;
    createdAt: string;
    releasedAt: string | null;
  }[];
}

export function useSourceDeductions(
  filter: { sourceReference?: string; pendingOnly?: boolean },
  enabled = true,
) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...PAYROLL_KEYS.all, 'source-deductions', filter],
    enabled,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/payroll/source-deductions', { params: { query: filter }, signal }),
      ) as PayrollSourceDeduction[],
  });
}

export function useAssignSourceMonth() {
  const api = useApiClient();
  const cache = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, month }: { id: number; month: string }) =>
      unwrap(
        await api.PUT('/api/v1/payroll/source-deductions/{id}/month', {
          params: { path: { id } },
          body: { month },
        }),
      ) as PayrollSourceDeduction[],
    onSuccess: () => cache.invalidateQueries({ queryKey: PAYROLL_KEYS.all }),
  });
}

export function usePayrollSettings() {
  const api = useApiClient();
  return useQuery({
    queryKey: PAYROLL_KEYS.settings,
    queryFn: async ({ signal }) => unwrap(await api.GET('/api/v1/payroll/settings', { signal })),
  });
}

export function useTemplates(includeArchived = false) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...PAYROLL_KEYS.templates, includeArchived],
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/payroll/templates', {
          params: { query: { includeArchived } },
          signal,
        }),
      ),
  });
}

/** Each position's pay definition: base salary and KPI items (ADR-0378). */
export function usePositionPays(includeArchived = false) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...PAYROLL_KEYS.positions, includeArchived],
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/payroll/positions', {
          params: { query: { includeArchived } },
          signal,
        }),
      ),
  });
}

/** The banks an account is chosen from (ADR-0359 #3). */
export function useBanks(enabled = true) {
  const api = useApiClient();
  return useQuery({
    queryKey: PAYROLL_KEYS.banks,
    enabled,
    queryFn: async ({ signal }) => unwrap(await api.GET('/api/v1/payroll/banks', { signal })).banks,
  });
}

/** Whether this person rates someone's KPI, and how many ratings wait for them (ADR-0385). */
export function useRatingsStatus(enabled = true) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...PAYROLL_KEYS.ratings, 'status'],
    enabled,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/payroll/ratings/status', { signal })),
  });
}

/** A month's ratings: the caller's to give, or everyone's (payroll rights). */
export function useRatings(month: string, scope: 'MINE' | 'ALL') {
  const api = useApiClient();
  return useQuery({
    queryKey: [...PAYROLL_KEYS.ratings, scope, month],
    enabled: month !== '',
    queryFn: async ({ signal }) => {
      const request = { params: { query: { month } }, signal };
      return unwrap(
        scope === 'ALL'
          ? await api.GET('/api/v1/payroll/ratings', request)
          : await api.GET('/api/v1/payroll/ratings/mine', request),
      );
    },
  });
}

/** The day KPI results are counted from. */
export function useKpiSettings() {
  const api = useApiClient();
  return useQuery({
    queryKey: PAYROLL_KEYS.kpiSettings,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/payroll/kpi-settings', { signal })),
  });
}

export function useAllTerms(enabled = true) {
  const api = useApiClient();
  return useQuery({
    queryKey: PAYROLL_KEYS.terms,
    enabled,
    queryFn: async ({ signal }) => unwrap(await api.GET('/api/v1/payroll/terms', { signal })),
  });
}

export function useAdvances(filter: { month?: string; includeVoided: boolean }) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...PAYROLL_KEYS.advances, filter],
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/payroll/advances', { params: { query: filter }, signal })),
  });
}

export function useRuns() {
  const api = useApiClient();
  return useQuery({
    queryKey: [...PAYROLL_KEYS.runs, 'list'],
    queryFn: async ({ signal }) => unwrap(await api.GET('/api/v1/payroll/runs', { signal })),
  });
}

export function useRun(id: number) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...PAYROLL_KEYS.runs, id],
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/payroll/runs/{id}', { params: { path: { id } }, signal })),
  });
}

/** The turns' pay, newest first (ADR-0402); each opens as a run of one person. */
export function useTurns() {
  const api = useApiClient();
  return useQuery({
    queryKey: [...PAYROLL_KEYS.turns, 'list'],
    queryFn: async ({ signal }) => unwrap(await api.GET('/api/v1/payroll/turns', { signal })),
  });
}

/** Who is paid by the turn, and the turns their punches show that have no pay yet. */
export function useTurnPeople() {
  const api = useApiClient();
  return useQuery({
    queryKey: [...PAYROLL_KEYS.turns, 'people'],
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/payroll/turns/people', { signal })),
  });
}

export function useScoringRuns() {
  const api = useApiClient();
  return useQuery({
    queryKey: [...PAYROLL_KEYS.scoring, 'runs'],
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/payroll/scoring/runs', { signal })),
  });
}

export function useScoring(id: number | null) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...PAYROLL_KEYS.scoring, id],
    enabled: id !== null,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/payroll/scoring/runs/{id}', {
          params: { path: { id: id ?? 0 } },
          signal,
        }),
      ),
  });
}

/** The run as Excel. */
export function useRunDownload() {
  const api = useApiClient();
  return useMutation({
    mutationFn: async (id: number): Promise<Blob> =>
      unwrap(
        await api.GET('/api/v1/payroll/runs/{id}/export.xlsx', {
          params: { path: { id } },
          parseAs: 'blob',
        }),
      ),
  });
}

/** The reports of an approved month (ADR-0359 #11). */
export const PAYROLL_REPORTS = ['socialInsurance', 'pit', 'bankTransfer'] as const;
export type PayrollReport = (typeof PAYROLL_REPORTS)[number];

export function useRunReportDownload() {
  const api = useApiClient();
  return useMutation({
    mutationFn: async ({ id, report }: { id: number; report: PayrollReport }): Promise<Blob> => {
      const options = { params: { path: { id } }, parseAs: 'blob' as const };
      switch (report) {
        case 'socialInsurance':
          return unwrap(await api.GET('/api/v1/payroll/runs/{id}/social-insurance.xlsx', options));
        case 'pit':
          return unwrap(await api.GET('/api/v1/payroll/runs/{id}/pit.xlsx', options));
        case 'bankTransfer':
          return unwrap(await api.GET('/api/v1/payroll/runs/{id}/bank-transfer.xlsx', options));
      }
    },
  });
}

export function usePayrollMutations() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: PAYROLL_KEYS.all });
  const run = (id: number) => ({ params: { path: { id } } });
  return {
    saveSettings: useMutation({
      mutationFn: async (body: PayrollSettings) =>
        unwrap(await api.PUT('/api/v1/payroll/settings', { body })),
      onSuccess: refresh,
    }),
    saveTemplate: useMutation({
      mutationFn: async ({
        id,
        key,
        ...body
      }: {
        id: number | null;
        key: string;
        name: string;
        items: PayrollKpiItemRequest[];
      }) =>
        id === null
          ? unwrap(
              await api.POST('/api/v1/payroll/templates', {
                params: { header: idempotencyKey(key) },
                body,
              }),
            )
          : unwrap(
              await api.PUT('/api/v1/payroll/templates/{id}', {
                params: { path: { id } },
                body,
              }),
            ),
      onSuccess: refresh,
    }),
    savePositionPay: useMutation({
      mutationFn: async ({
        positionId,
        ...body
      }: {
        positionId: number;
        baseSalary: string;
        deductAttendance: boolean;
        monthlyRun: boolean;
        items: PayrollPositionKpiItemRequest[];
      }) =>
        unwrap(
          await api.PUT('/api/v1/payroll/positions/{positionId}', {
            params: { path: { positionId } },
            body,
          }),
        ),
      onSuccess: refresh,
    }),
    applyPositionPay: useMutation({
      mutationFn: async ({
        positionId,
        effective,
      }: {
        positionId: number;
        effective: PayrollSalaryRequest['effective'];
      }) =>
        unwrap(
          await api.PUT('/api/v1/payroll/positions/{positionId}/salaries', {
            params: { path: { positionId } },
            body: { effective },
          }),
        ),
      onSuccess: refresh,
    }),
    archiveTemplate: useMutation({
      mutationFn: async ({ id, archived }: { id: number; archived: boolean }) =>
        unwrap(
          await api.PUT('/api/v1/payroll/templates/{id}/archived', {
            ...run(id),
            body: { archived },
          }),
        ),
      onSuccess: refresh,
    }),
    applyTemplate: useMutation({
      mutationFn: async ({ id, userIds }: { id: number; userIds: number[] }) =>
        unwrap(
          await api.POST('/api/v1/payroll/templates/{id}/apply', {
            ...run(id),
            body: { userIds },
          }),
        ),
      onSuccess: refresh,
    }),
    saveTerms: useMutation({
      mutationFn: async ({ userId, ...body }: PayrollTermsRequest & { userId: number }) =>
        unwrap(
          await api.PUT('/api/v1/payroll/terms/{userId}', {
            params: { path: { userId } },
            body,
          }),
        ),
      onSuccess: refresh,
    }),
    saveSalary: useMutation({
      mutationFn: async ({ userId, ...body }: PayrollSalaryRequest & { userId: number }) =>
        unwrap(
          await api.PUT('/api/v1/payroll/terms/{userId}/salary', {
            params: { path: { userId } },
            body,
          }),
        ),
      onSuccess: refresh,
    }),
    saveKpiSettings: useMutation({
      mutationFn: async (kpiFrom: string | null) =>
        unwrap(await api.PUT('/api/v1/payroll/kpi-settings', { body: { kpiFrom } })),
      onSuccess: refresh,
    }),
    saveBanks: useMutation({
      mutationFn: async (banks: string[]) =>
        unwrap(await api.PUT('/api/v1/payroll/banks', { body: { banks } })),
      onSuccess: refresh,
    }),
    createAdvance: useMutation({
      mutationFn: async ({ key, ...body }: Schemas['PayrollAdvanceRequest'] & { key: string }) =>
        unwrap(
          await api.POST('/api/v1/payroll/advances', {
            params: { header: idempotencyKey(key) },
            body,
          }),
        ),
      onSuccess: refresh,
    }),
    voidAdvance: useMutation({
      mutationFn: async ({ id, reason }: { id: number; reason: string }) =>
        unwrap(
          await api.POST('/api/v1/payroll/advances/{id}/void', {
            ...run(id),
            body: { reason },
          }),
        ),
      onSuccess: refresh,
    }),
    createRun: useMutation({
      mutationFn: async ({ key, ...body }: Schemas['PayrollRunCreateRequest'] & { key: string }) =>
        unwrap(
          await api.POST('/api/v1/payroll/runs', {
            params: { header: idempotencyKey(key) },
            body,
          }),
        ),
      onSuccess: refresh,
    }),
    createTurn: useMutation({
      mutationFn: async ({ key, ...body }: Schemas['PayrollTurnCreateRequest'] & { key: string }) =>
        unwrap(
          await api.POST('/api/v1/payroll/turns', {
            params: { header: idempotencyKey(key) },
            body,
          }),
        ),
      onSuccess: refresh,
    }),
    changeTurn: useMutation({
      mutationFn: async ({ id, ...body }: Schemas['PayrollTurnDaysRequest'] & { id: number }) =>
        unwrap(await api.PUT('/api/v1/payroll/turns/{id}', { ...run(id), body })),
      onSuccess: refresh,
    }),
    removeTurn: useMutation({
      mutationFn: async (id: number) =>
        unwrap(await api.DELETE('/api/v1/payroll/turns/{id}', run(id))),
      onSuccess: refresh,
    }),
    recompute: useMutation({
      mutationFn: async ({ id, refreshTerms }: { id: number; refreshTerms: boolean }) =>
        unwrap(
          await api.POST('/api/v1/payroll/runs/{id}/recompute', {
            ...run(id),
            body: { refreshTerms },
          }),
        ),
      onSuccess: refresh,
    }),
    submit: useMutation({
      mutationFn: async (id: number) =>
        unwrap(await api.POST('/api/v1/payroll/runs/{id}/submit', run(id))),
      onSuccess: refresh,
    }),
    approve: useMutation({
      mutationFn: async (id: number) =>
        unwrap(await api.POST('/api/v1/payroll/runs/{id}/approve', run(id))),
      onSuccess: refresh,
    }),
    reopen: useMutation({
      mutationFn: async ({ id, reason }: { id: number; reason: string }) =>
        unwrap(
          await api.POST('/api/v1/payroll/runs/{id}/reopen', { ...run(id), body: { reason } }),
        ),
      onSuccess: refresh,
    }),
    addAdjustment: useMutation({
      mutationFn: async ({
        runId,
        lineId,
        key,
        ...body
      }: PayrollAdjustmentRequest & { runId: number; lineId: number; key: string }) =>
        unwrap(
          await api.POST('/api/v1/payroll/runs/{id}/lines/{lineId}/adjustments', {
            params: { path: { id: runId, lineId }, header: idempotencyKey(key) },
            body,
          }),
        ),
      onSuccess: refresh,
    }),
    removeAdjustment: useMutation({
      mutationFn: async (input: { runId: number; lineId: number; adjustmentId: number }) =>
        unwrap(
          await api.DELETE('/api/v1/payroll/runs/{id}/lines/{lineId}/adjustments/{adjustmentId}', {
            params: {
              path: { id: input.runId, lineId: input.lineId, adjustmentId: input.adjustmentId },
            },
          }),
        ),
      onSuccess: refresh,
    }),
    saveScores: useMutation({
      mutationFn: async ({
        runId,
        scores,
      }: {
        runId: number;
        scores: Schemas['PayrollScoreEntry'][];
      }) =>
        unwrap(
          await api.PUT('/api/v1/payroll/scoring/runs/{id}/scores', {
            params: { path: { id: runId } },
            body: { scores },
          }),
        ),
      onSuccess: refresh,
    }),
  };
}

/** Saving ratings, and a photo for one about to be saved; every payroll view follows. */
export function useRatingMutations() {
  const api = useApiClient();
  const cache = useQueryClient();
  return {
    save: useMutation({
      mutationFn: async (ratings: PayrollRatingEntryRequest[]) =>
        unwrap(await api.PUT('/api/v1/payroll/ratings', { body: { ratings } })),
      onSuccess: () => cache.invalidateQueries({ queryKey: PAYROLL_KEYS.all }),
    }),
    addPhoto: useMutation({
      mutationFn: async ({ photo, key }: { photo: Blob; key: string }) => {
        const fileId = await uploadFile(api, 'payroll.rating_upload', photo);
        return unwrap(
          await api.POST('/api/v1/payroll/ratings/photos', {
            params: { header: idempotencyKey(key) },
            body: { fileId },
          }),
        );
      },
    }),
  };
}
