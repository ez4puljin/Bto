import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { type components, idempotencyKey } from '@tugeel/api-client';
import type { AccountJournal } from '@tugeel/shared/finance';
import { useApiClient } from '@/app/api-client-context';
import { ATTENTION_KEY } from '@/features/home/api';
import { unwrap } from '@/lib/problem';

type Schemas = components['schemas'];
export type AccountTransactionRequest = Schemas['AccountTransactionRequest'];
export type Invoice = Schemas['Invoice'];
export type InvoiceDetail = Schemas['InvoiceDetail'];
export type InvoiceLine = Schemas['InvoiceLine'];
export type Settlement = Invoice['settlement'];
export type CreditNote = Schemas['CreditNote'];
export type CreditNoteDetail = Schemas['CreditNoteDetail'];
export type CreditNoteRequest = Schemas['CreditNoteRequest'];
export type Payment = Schemas['Payment'];
export type PaymentDetail = Schemas['PaymentDetail'];
export type PaymentRequest = Schemas['PaymentRequest'];
export type PaymentKind = Payment['kind'];
export type PaymentStatus = Payment['status'];
export type CashBookRow = Schemas['CashBookRow'];
export type MoneyAccount = Schemas['MoneyAccount'];
export type MoneyAccountRequest = Schemas['MoneyAccountRequest'];
export type MoneyAccountPatch = Schemas['MoneyAccountPatch'];
export type GlAccount = Schemas['GlAccount'];
export type GlAccountRequest = Schemas['GlAccountRequest'];
export type GlAccountPatch = Schemas['GlAccountPatch'];
export type GlAccountGroup = Schemas['GlAccountGroup'];
export type GlAccountGroupRequest = Schemas['GlAccountGroupRequest'];
export type GlAccountGroupPatch = Schemas['GlAccountGroupPatch'];
export type GlRole = NonNullable<GlAccount['role']>;
export type AccountLedgerLine = Schemas['AccountLedgerLine'];
export type JournalEntry = Schemas['JournalEntry'];
export type JournalEntryDetail = Schemas['JournalEntryDetail'];
export type JournalEntryRequest = Schemas['JournalEntryRequest'];
export type JournalCorrectRequest = Schemas['JournalCorrectRequest'];
export type JournalSource = JournalEntry['source'];
export type CustomerBalance = Schemas['CustomerBalance'];
export type LedgerEntry = Schemas['LedgerEntry'];
export type FinanceNumbering = Schemas['FinanceNumbering'];
export type FinanceNumberingRequest = Schemas['FinanceNumberingRequest'];
export type FinanceAttention = Schemas['FinanceAttention'];
export type OpenItem = Schemas['OpenItem'];
export type AllocationRequest = Schemas['AllocationRequest'];
export type InvoiceAllocation = Schemas['InvoiceAllocation'];
export type SupplierBalance = Schemas['SupplierBalance'];
export type PayableEntry = Schemas['PayableEntry'];
export type PayableOpenItem = Schemas['PayableOpenItem'];
export type VatWaiver = Schemas['VatWaiver'];
export type VatWaiverBlock = NonNullable<Schemas['VatWaiverPreview']['blockedBy']>;
export type CustomerVatTotals = Schemas['CustomerVatTotals'];
export type VatTotalsSide = Schemas['VatTotalsSide'];
export type CustomerCounterAccount = Schemas['CustomerCounterAccount'];
export type VatWaiverSettings = Schemas['VatWaiverSettings'];

/** Idempotent routes take the key from the caller: one key per user intent (ADR-0004). */
type Keyed<T> = T & { key: string };

const KEYS = {
  invoices: ['finance', 'invoices'] as const,
  creditNotes: ['finance', 'credit-notes'] as const,
  payments: ['finance', 'payments'] as const,
  moneyAccounts: ['finance', 'money-accounts'] as const,
  book: ['finance', 'book'] as const,
  accounts: ['finance', 'gl-accounts'] as const,
  accountLedger: ['finance', 'account-ledger'] as const,
  journal: ['finance', 'journal'] as const,
  balances: ['finance', 'balances'] as const,
  supplierBalances: ['finance', 'supplier-balances'] as const,
  ledger: ['finance', 'ledger'] as const,
  openItems: ['finance', 'open-items'] as const,
  numbering: ['finance', 'numbering'] as const,
  vatTotals: ['finance', 'vat-totals'] as const,
  counterAccount: ['finance', 'counter-account'] as const,
  vatWaiverSettings: ['finance', 'vat-waiver-settings'] as const,
};

export interface InvoiceFilter {
  q?: string;
  customerId?: number;
  orderId?: number;
  settlement?: Settlement;
  status?: Invoice['status'];
  overdue?: boolean;
  /** ADR-0240: only invoices whose VAT receipt is waived (true) or is not (false). */
  vatWaived?: boolean;
  from?: string;
  to?: string;
}

export function useInvoices(filter: InvoiceFilter, options: { enabled?: boolean } = {}) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: [...KEYS.invoices, 'list', filter],
    enabled: options.enabled ?? true,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/invoices', {
          params: {
            query: {
              q: filter.q || undefined,
              customerId: filter.customerId,
              orderId: filter.orderId,
              settlement: filter.settlement,
              status: filter.status,
              overdue: filter.overdue,
              vatWaived: filter.vatWaived,
              from: filter.from,
              to: filter.to,
              cursor: pageParam,
              limit: 50,
            },
          },
          signal,
        }),
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });
}

export function useInvoice(id: number | null) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEYS.invoices, id],
    enabled: id !== null && id > 0,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/invoices/{id}', { params: { path: { id: id ?? 0 } }, signal })),
  });
}

/** The invoice of an order, for the order panel: the first match, or null. */
export function useOrderInvoice(orderId: number, enabled: boolean) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEYS.invoices, 'order', orderId],
    enabled,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/invoices', {
          params: { query: { orderId, limit: 1 } },
          signal,
        }),
      ).data[0] ?? null,
  });
}

export function useCreditNotes(filter: { invoiceId?: number; customerId?: number }) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: [...KEYS.creditNotes, 'list', filter],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/credit-notes', {
          params: { query: { ...filter, cursor: pageParam, limit: 50 } },
          signal,
        }),
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });
}

/** One credit note with its lines: what came back and the document it came back by. */
export function useCreditNote(id: number | null) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEYS.creditNotes, id],
    enabled: id !== null && id > 0,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/credit-notes/{id}', { params: { path: { id: id ?? 0 } }, signal }),
      ),
  });
}

export interface PaymentFilter {
  q?: string;
  moneyAccountId?: number;
  customerId?: number;
  kind?: PaymentKind;
  status?: PaymentStatus;
  from?: string;
  to?: string;
}

export function usePayments(filter: PaymentFilter) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: [...KEYS.payments, 'list', filter],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/payments', {
          params: {
            query: {
              q: filter.q || undefined,
              moneyAccountId: filter.moneyAccountId,
              customerId: filter.customerId,
              kind: filter.kind,
              status: filter.status,
              from: filter.from,
              to: filter.to,
              cursor: pageParam,
              limit: 50,
            },
          },
          signal,
        }),
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });
}

export function usePayment(id: number | null) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEYS.payments, id],
    enabled: id !== null && id > 0,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/payments/{id}', { params: { path: { id: id ?? 0 } }, signal })),
  });
}

export function useMoneyAccounts() {
  const api = useApiClient();
  return useQuery({
    queryKey: KEYS.moneyAccounts,
    queryFn: async ({ signal }) => unwrap(await api.GET('/api/v1/money-accounts', { signal })),
  });
}

export function useCashBook(moneyAccountId: number | null, range: { from?: string; to?: string }) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: [...KEYS.book, moneyAccountId, range],
    enabled: moneyAccountId !== null,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/money-accounts/{id}/book', {
          params: {
            path: { id: moneyAccountId ?? 0 },
            query: { from: range.from, to: range.to, cursor: pageParam, limit: 50 },
          },
          signal,
        }),
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });
}

export function useGlAccounts() {
  const api = useApiClient();
  return useQuery({
    queryKey: KEYS.accounts,
    queryFn: async ({ signal }) => unwrap(await api.GET('/api/v1/gl-accounts', { signal })),
  });
}

/** The chart's group tree (ADR-0148). */
export function useGlAccountGroups() {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEYS.accounts, 'groups'],
    queryFn: async ({ signal }) => unwrap(await api.GET('/api/v1/gl-accounts/groups', { signal })),
  });
}

export function useAccountLedger(
  accountId: number | null,
  range: { from?: string; to?: string; partyId?: string },
) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: [...KEYS.accountLedger, accountId, range],
    enabled: accountId !== null,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/gl-accounts/{id}/ledger', {
          params: {
            path: { id: accountId ?? 0 },
            query: {
              from: range.from,
              to: range.to,
              partyId: range.partyId,
              cursor: pageParam,
              limit: 50,
            },
          },
          signal,
        }),
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });
}

export type AccountParty = Schemas['AccountParty'];

/** The parties with lines on an account: the account report's party filter (ADR-0117 #2). */
export function useAccountParties(accountId: number | null) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEYS.accountLedger, accountId, 'parties'],
    enabled: accountId !== null,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/gl-accounts/{id}/parties', {
          params: { path: { id: accountId ?? 0 } },
          signal,
        }),
      ),
  });
}

export interface JournalFilter {
  journal?: AccountJournal;
  from?: string;
  to?: string;
  source?: JournalSource;
  accountId?: number;
  customerId?: number;
  /** Leave out an entry taken back on its own day and that reversal (ADR-0326). */
  hideCancelled?: boolean;
}

export function useJournal(filter: JournalFilter) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: [...KEYS.journal, 'list', filter],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/journal-entries', {
          params: { query: { ...filter, cursor: pageParam, limit: 50 } },
          signal,
        }),
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });
}

export function useJournalEntry(id: number | null) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEYS.journal, id],
    enabled: id !== null && id > 0,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/journal-entries/{id}', {
          params: { path: { id: id ?? 0 } },
          signal,
        }),
      ),
  });
}

export function useCustomerBalances(filter: { q?: string; overdue?: boolean }) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: [...KEYS.balances, 'list', filter],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/customer-balances', {
          params: {
            query: {
              q: filter.q || undefined,
              overdue: filter.overdue,
              cursor: pageParam,
              limit: 50,
            },
          },
          signal,
        }),
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });
}

export function useCustomerBalance(customerId: number, enabled = true) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEYS.balances, customerId],
    enabled: enabled && customerId > 0,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/customer-balances/{customerId}', {
          params: { path: { customerId } },
          signal,
        }),
      ),
  });
}

export function useCustomerLedger(customerId: number, range: { from?: string; to?: string }) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: [...KEYS.ledger, customerId, range],
    enabled: customerId > 0,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/customer-balances/{customerId}/ledger', {
          params: {
            path: { customerId },
            query: { from: range.from, to: range.to, cursor: pageParam, limit: 50 },
          },
          signal,
        }),
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });
}

/**
 * A customer's totals for a range (ADR-0216): opening, debit, credit and closing, the range's end
 * cut to today by the server. Only while both ends are chosen.
 */
export function useCustomerStatementTotals(
  customerId: number,
  range: { from?: string; to?: string },
) {
  const api = useApiClient();
  const { from, to } = range;
  return useQuery({
    queryKey: [...KEYS.ledger, customerId, 'totals', range],
    enabled: customerId > 0 && Boolean(from) && Boolean(to),
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/customer-balances/{customerId}/statement-totals', {
          params: { path: { customerId }, query: { from: from ?? '', to: to ?? '' } },
          signal,
        }),
      ),
  });
}

/**
 * A customer's issued invoices of a range, split into «НӨАТ авах» and «НӨАТ авахгүй» (ADR-0240).
 */
export function useCustomerVatTotals(
  customerId: number,
  range: { from?: string; to?: string },
  enabled = true,
) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEYS.vatTotals, customerId, range],
    enabled: enabled && customerId > 0,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/customer-balances/{customerId}/vat-totals', {
          params: { path: { customerId }, query: { from: range.from, to: range.to } },
          signal,
        }),
      ),
    placeholderData: keepPreviousData,
  });
}

/** «Харилцсан данс» of a customer (ADR-0240): what a VAT waiver of theirs debits. */
export function useCustomerCounterAccount(customerId: number, enabled = true) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEYS.counterAccount, customerId],
    enabled: enabled && customerId > 0,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/customer-balances/{customerId}/counter-account', {
          params: { path: { customerId } },
          signal,
        }),
      ),
  });
}

/** The waiver's percent and the words of its entry (ADR-0240). */
export function useVatWaiverSettings(enabled = true) {
  const api = useApiClient();
  return useQuery({
    queryKey: KEYS.vatWaiverSettings,
    enabled,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/finance-settings/vat-waiver', { signal })),
  });
}

/** A customer's open receivable items (ADR-0090): invoices and refunds to settle, credits to use. */
export function useOpenItems(customerId: number, enabled = true) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEYS.openItems, customerId],
    enabled: enabled && customerId > 0,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/customer-balances/{customerId}/open-items', {
          params: { path: { customerId } },
          signal,
        }),
      ).data,
  });
}

export type SupplierSite = 'muron' | 'kharkhorin';

/** The suppliers' payables, largest first (F3, ADR-0091). */
export function useSupplierBalances(filter: {
  q?: string;
  categoryId?: number | undefined;
  segmentId?: number | undefined;
}) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: [...KEYS.supplierBalances, 'list', filter],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/supplier-balances', {
          params: {
            query: {
              q: filter.q || undefined,
              categoryId: filter.categoryId,
              segmentId: filter.segmentId,
              cursor: pageParam,
              limit: 50,
            },
          },
          signal,
        }),
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
}

export function useSupplierBalance(supplierId: number, site: SupplierSite) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEYS.supplierBalances, supplierId, site],
    enabled: supplierId > 0,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/supplier-balances/{supplierId}', {
          params: { path: { supplierId }, query: { site } },
          signal,
        }),
      ),
  });
}

export function useSupplierLedger(
  supplierId: number,
  range: { site: SupplierSite; from?: string; to?: string },
) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: [...KEYS.supplierBalances, supplierId, 'ledger', range],
    enabled: supplierId > 0,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/supplier-balances/{supplierId}/ledger', {
          params: {
            path: { supplierId },
            query: {
              site: range.site,
              from: range.from,
              to: range.to,
              cursor: pageParam,
              limit: 50,
            },
          },
          signal,
        }),
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
}

/** A supplier's open payable items (F3): bills to pay, payments and returns to pair with them. */
export function useSupplierOpenItems(supplierId: number, enabled = true) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEYS.supplierBalances, supplierId, 'open-items'],
    enabled: enabled && supplierId > 0,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/supplier-balances/{supplierId}/open-items', {
          params: { path: { supplierId } },
          signal,
        }),
      ).data,
  });
}

export function useFinanceNumbering() {
  const api = useApiClient();
  return useQuery({
    queryKey: KEYS.numbering,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/finance-settings/numbering', { signal })),
  });
}

/** The home tile's counts (ADR-0060 #11): fresh for 30 s, read again every minute while visible. */
export function useFinanceAttention(enabled: boolean) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...ATTENTION_KEY, 'finance'],
    queryFn: async ({ signal }) => unwrap(await api.GET('/api/v1/finance/attention', { signal })),
    enabled,
    staleTime: 30_000,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });
}

export function useFinanceMutations() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  // Every finance read, the sales reads (an invoice changes the order) and the home tile.
  const changed = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ['finance'] }),
      queryClient.invalidateQueries({ queryKey: ['sales'] }),
      queryClient.invalidateQueries({ queryKey: ATTENTION_KEY }),
    ]);
  return {
    waiveVat: useMutation({
      mutationFn: async ({ id, key }: Keyed<{ id: number }>) =>
        unwrap(
          await api.POST('/api/v1/invoices/{id}/vat-waiver', {
            params: { path: { id }, header: idempotencyKey(key) },
          }),
        ),
      onSuccess: () => changed(),
    }),
    reverseVatWaiver: useMutation({
      mutationFn: async ({ id, key, reason }: Keyed<{ id: number; reason: string | null }>) =>
        unwrap(
          await api.POST('/api/v1/invoices/{id}/vat-waiver/reverse', {
            params: { path: { id }, header: idempotencyKey(key) },
            body: { reason },
          }),
        ),
      onSuccess: () => changed(),
    }),
    setCounterAccount: useMutation({
      mutationFn: async ({
        customerId,
        accountId,
      }: {
        customerId: number;
        accountId: number | null;
      }) =>
        unwrap(
          await api.PUT('/api/v1/customer-balances/{customerId}/counter-account', {
            params: { path: { customerId } },
            body: { accountId },
          }),
        ),
      onSuccess: (row) => {
        queryClient.setQueryData([...KEYS.counterAccount, row.customerId], row);
      },
    }),
    setVatWaiverSettings: useMutation({
      mutationFn: async (body: Schemas['VatWaiverSettingsRequest']) =>
        unwrap(await api.PUT('/api/v1/finance-settings/vat-waiver', { body })),
      onSuccess: () => changed(),
    }),
    voidInvoice: useMutation({
      mutationFn: async ({ id, key, reason }: Keyed<{ id: number; reason: string }>) =>
        unwrap(
          await api.POST('/api/v1/invoices/{id}/void', {
            params: { path: { id }, header: idempotencyKey(key) },
            body: { reason },
          }),
        ),
      onSuccess: () => changed(),
    }),
    createCreditNote: useMutation({
      mutationFn: async ({ key, body }: Keyed<{ body: CreditNoteRequest }>) =>
        unwrap(
          await api.POST('/api/v1/credit-notes', {
            params: { header: idempotencyKey(key) },
            body,
          }),
        ),
      onSuccess: () => changed(),
    }),
    recordPayment: useMutation({
      mutationFn: async ({ key, body }: Keyed<{ body: PaymentRequest }>) =>
        unwrap(
          await api.POST('/api/v1/payments', { params: { header: idempotencyKey(key) }, body }),
        ),
      onSuccess: () => changed(),
    }),
    voidPayment: useMutation({
      mutationFn: async ({ id, key, reason }: Keyed<{ id: number; reason: string }>) =>
        unwrap(
          await api.POST('/api/v1/payments/{id}/void', {
            params: { path: { id }, header: idempotencyKey(key) },
            body: { reason },
          }),
        ),
      onSuccess: () => changed(),
    }),
    /** ADR-0362 #10: the voucher leaves the books for «Архив», nothing reversed. */
    deletePayment: useMutation({
      mutationFn: async ({ id, reason }: { id: number; reason: string }) =>
        unwrap(
          await api.POST('/api/v1/payments/{id}/delete', {
            params: { path: { id } },
            body: { reason },
          }),
        ),
      onSuccess: () =>
        Promise.all([
          changed(),
          queryClient.invalidateQueries({ queryKey: ['inventory', 'archive'] }),
        ]),
    }),
    allocate: useMutation({
      mutationFn: async ({ key, body }: Keyed<{ body: AllocationRequest }>) =>
        unwrap(
          await api.POST('/api/v1/finance/allocations', {
            params: { header: idempotencyKey(key) },
            body,
          }),
        ),
      onSuccess: () => changed(),
    }),
    reverseAllocation: useMutation({
      mutationFn: async ({ id, key, reason }: Keyed<{ id: number; reason: string }>) =>
        unwrap(
          await api.POST('/api/v1/finance/allocations/{id}/reverse', {
            params: { path: { id }, header: idempotencyKey(key) },
            body: { reason },
          }),
        ),
      onSuccess: () => changed(),
    }),
    postTransaction: useMutation({
      mutationFn: async ({ key, body }: { key: string; body: AccountTransactionRequest }) =>
        unwrap(
          await api.POST('/api/v1/journal-entries/by-account', {
            params: { header: idempotencyKey(key) },
            body,
          }),
        ),
      onSuccess: () => changed(),
    }),
    postEntry: useMutation({
      mutationFn: async ({ key, body }: Keyed<{ body: JournalEntryRequest }>) =>
        unwrap(
          await api.POST('/api/v1/journal-entries', {
            params: { header: idempotencyKey(key) },
            body,
          }),
        ),
      onSuccess: () => changed(),
    }),
    correctEntry: useMutation({
      mutationFn: async ({ id, key, body }: Keyed<{ id: number; body: JournalCorrectRequest }>) =>
        unwrap(
          await api.POST('/api/v1/journal-entries/{id}/correct', {
            params: { path: { id }, header: idempotencyKey(key) },
            body,
          }),
        ),
      onSuccess: () => changed(),
    }),
    reverseEntry: useMutation({
      mutationFn: async ({ id, key, description }: Keyed<{ id: number; description: string }>) =>
        unwrap(
          await api.POST('/api/v1/journal-entries/{id}/reverse', {
            params: { path: { id }, header: idempotencyKey(key) },
            body: { description },
          }),
        ),
      onSuccess: () => changed(),
    }),
    createAccount: useMutation({
      mutationFn: async (body: GlAccountRequest) =>
        unwrap(await api.POST('/api/v1/gl-accounts', { body })),
      onSuccess: () => changed(),
    }),
    updateAccount: useMutation({
      mutationFn: async ({ id, body }: { id: number; body: GlAccountPatch }) =>
        unwrap(await api.PUT('/api/v1/gl-accounts/{id}', { params: { path: { id } }, body })),
      onSuccess: () => changed(),
    }),
    createGroup: useMutation({
      mutationFn: async (body: GlAccountGroupRequest) =>
        unwrap(await api.POST('/api/v1/gl-accounts/groups', { body })),
      onSuccess: () => changed(),
    }),
    updateGroup: useMutation({
      mutationFn: async ({ id, body }: { id: number; body: GlAccountGroupPatch }) =>
        unwrap(
          await api.PUT('/api/v1/gl-accounts/groups/{id}', { params: { path: { id } }, body }),
        ),
      onSuccess: () => changed(),
    }),
    deleteGroup: useMutation({
      mutationFn: async (id: number) =>
        unwrap(await api.DELETE('/api/v1/gl-accounts/groups/{id}', { params: { path: { id } } })),
      onSuccess: () => changed(),
    }),
    setRole: useMutation({
      mutationFn: async ({ id, role }: { id: number; role: GlRole | null }) =>
        unwrap(
          await api.PUT('/api/v1/gl-accounts/{id}/role', {
            params: { path: { id } },
            body: { role },
          }),
        ),
      onSuccess: () => changed(),
    }),
    createMoneyAccount: useMutation({
      mutationFn: async (body: MoneyAccountRequest) =>
        unwrap(await api.POST('/api/v1/money-accounts', { body })),
      onSuccess: () => changed(),
    }),
    updateMoneyAccount: useMutation({
      mutationFn: async ({ id, body }: { id: number; body: MoneyAccountPatch }) =>
        unwrap(await api.PUT('/api/v1/money-accounts/{id}', { params: { path: { id } }, body })),
      onSuccess: () => changed(),
    }),
    setNumbering: useMutation({
      mutationFn: async (body: FinanceNumberingRequest) =>
        unwrap(await api.PUT('/api/v1/finance-settings/numbering', { body })),
      onSuccess: () => changed(),
    }),
  };
}

export type FinancePeriod = Schemas['FinancePeriod'];
export type FinancePeriodEvent = Schemas['FinancePeriodEvent'];

const PERIOD_KEYS = {
  periods: ['finance', 'periods'] as const,
  events: ['finance', 'period-events'] as const,
};

/** The company's months with their status (ADR-0102), the newest first. */
export function useFinancePeriods() {
  const api = useApiClient();
  return useQuery({
    queryKey: PERIOD_KEYS.periods,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/finance/periods', { signal })).data,
  });
}

/** Every close and reopen, the newest first. */
export function useFinancePeriodEvents() {
  const api = useApiClient();
  return useQuery({
    queryKey: PERIOD_KEYS.events,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/finance/periods/events', { signal })).data,
  });
}

export function usePeriodMutations() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  const changed = () => queryClient.invalidateQueries({ queryKey: ['finance'] });
  return {
    close: useMutation({
      mutationFn: async ({ code, key }: Keyed<{ code: string }>) =>
        unwrap(
          await api.POST('/api/v1/finance/periods/{code}/close', {
            params: { path: { code }, header: idempotencyKey(key) },
          }),
        ),
      onSuccess: () => changed(),
    }),
    reopen: useMutation({
      mutationFn: async ({ code, key, reason }: Keyed<{ code: string; reason: string }>) =>
        unwrap(
          await api.POST('/api/v1/finance/periods/{code}/reopen', {
            params: { path: { code }, header: idempotencyKey(key) },
            body: { reason },
          }),
        ),
      onSuccess: () => changed(),
    }),
  };
}

export type TrialBalance = Schemas['TrialBalance'];
export type TrialBalanceRow = Schemas['TrialBalanceRow'];
export type VatReport = Schemas['VatReport'];
export type YearCloseStatus = Schemas['YearCloseStatus'];
export type OpeningCheck = Schemas['OpeningCheck'];
export type OpeningCheckRow = Schemas['OpeningCheckRow'];
export type IssueExpenseAccount = Schemas['IssueExpenseAccount'];

const REPORT_KEYS = {
  trialBalance: ['finance', 'trial-balance'] as const,
  vat: ['finance', 'vat'] as const,
  yearClose: ['finance', 'year-close'] as const,
  openingCheck: ['finance', 'opening-check'] as const,
  issueExpenseAccounts: ['finance', 'issue-expense-accounts'] as const,
  stockCountAccounts: ['finance', 'stock-count-accounts'] as const,
};

/** Balances per account × party at a date (default: the opening's), for the sign-off (ADR-0106). */
export function useOpeningCheck(date: string | null) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...REPORT_KEYS.openingCheck, date],
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/finance/reports/opening-check', {
          params: { query: date ? { date } : {} },
          signal,
        }),
      ),
  });
}

/** Which account each goods-issue expense type books to (ADR-0106 #3). */
export function useIssueExpenseAccounts(enabled = true) {
  const api = useApiClient();
  return useQuery({
    queryKey: REPORT_KEYS.issueExpenseAccounts,
    enabled,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/finance/issue-expense-accounts', { signal })),
  });
}

export function useIssueExpenseAccountMutation() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ typeId, accountId }: { typeId: number; accountId: number | null }) =>
      unwrap(
        await api.PUT('/api/v1/finance/issue-expense-accounts/{typeId}', {
          params: { path: { typeId } },
          body: { accountId },
        }),
      ),
    onSuccess: (rows) => queryClient.setQueryData(REPORT_KEYS.issueExpenseAccounts, rows),
  });
}

export type StockCountAccount = Schemas['StockCountAccount'];

/** The accounts a product count may post its differences to (ADR-0176 #7). */
export function useStockCountAccounts(enabled = true) {
  const api = useApiClient();
  return useQuery({
    queryKey: REPORT_KEYS.stockCountAccounts,
    enabled,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/finance/stock-count-accounts', { signal })),
  });
}

export function useStockCountAccountMutation() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ accountId, listed }: { accountId: number; listed: boolean }) => {
      const params = { params: { path: { accountId } } };
      return unwrap(
        listed
          ? await api.PUT('/api/v1/finance/stock-count-accounts/{accountId}', params)
          : await api.DELETE('/api/v1/finance/stock-count-accounts/{accountId}', params),
      );
    },
    onSuccess: (rows) => {
      queryClient.setQueryData(REPORT_KEYS.stockCountAccounts, rows);
      void queryClient.invalidateQueries({ queryKey: ['inventory', 'counts', 'accounts'] });
    },
  });
}

/** The trial balance of a date range (ADR-0105). */
export function useTrialBalance(range: { from: string; to: string; all: boolean } | null) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...REPORT_KEYS.trialBalance, range],
    enabled: range !== null,
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/finance/reports/trial-balance', {
          params: {
            query: {
              from: range?.from ?? '',
              to: range?.to ?? '',
              ...(range?.all ? { all: true } : {}),
            },
          },
          signal,
        }),
      ),
  });
}

/** The month's VAT by document type and its documents (ADR-0105). */
export function useVatReport(period: string | null) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...REPORT_KEYS.vat, period],
    enabled: period !== null,
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/finance/reports/vat', {
          params: { query: { period: period ?? '' } },
          signal,
        }),
      ),
  });
}

/** What the year close of `year` would close, or did. */
export function useYearClose(year: number | null) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...REPORT_KEYS.yearClose, year],
    enabled: year !== null,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/finance/year-close/{year}', {
          params: { path: { year: year ?? 0 } },
          signal,
        }),
      ),
  });
}

export function useReportMutations() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  const changed = () => queryClient.invalidateQueries({ queryKey: ['finance'] });
  return {
    closeYear: useMutation({
      mutationFn: async ({ year, key }: Keyed<{ year: number }>) =>
        unwrap(
          await api.POST('/api/v1/finance/year-close/{year}', {
            params: { path: { year }, header: idempotencyKey(key) },
          }),
        ),
      onSuccess: () => changed(),
    }),
    revertYear: useMutation({
      mutationFn: async ({ year, key }: Keyed<{ year: number }>) =>
        unwrap(
          await api.POST('/api/v1/finance/year-close/{year}/revert', {
            params: { path: { year }, header: idempotencyKey(key) },
          }),
        ),
      onSuccess: () => changed(),
    }),
    trialBalanceXlsx: useMutation({
      mutationFn: async (range: { from: string; to: string; all: boolean }): Promise<Blob> =>
        unwrap(
          await api.GET('/api/v1/finance/reports/trial-balance.xlsx', {
            params: {
              query: { from: range.from, to: range.to, ...(range.all ? { all: true } : {}) },
            },
            parseAs: 'blob',
          }),
        ),
    }),
    openingCheckXlsx: useMutation({
      mutationFn: async (date: string): Promise<Blob> =>
        unwrap(
          await api.GET('/api/v1/finance/reports/opening-check.xlsx', {
            params: { query: { date } },
            parseAs: 'blob',
          }),
        ),
    }),
    vatXlsx: useMutation({
      mutationFn: async (period: string): Promise<Blob> =>
        unwrap(
          await api.GET('/api/v1/finance/reports/vat.xlsx', {
            params: { query: { period } },
            parseAs: 'blob',
          }),
        ),
    }),
  };
}
