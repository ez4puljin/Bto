import { useInfiniteQuery } from '@tanstack/react-query';
import { ArrowRight, ChevronDown, History } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApiClient } from '@/app/api-client-context';
import { LoadMore } from '@/components/list';
import { ProblemAlert } from '@/components/problem-alert';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { formatUbDateTime } from '@/lib/dayjs';
import { formatTugrik } from '@/lib/money';
import { problemFromError, unwrap } from '@/lib/problem';
import { cn } from '@/lib/utils';
import { useCustomerCategories } from './api';
import { localPhone } from './phone';

type Payload = Record<string, unknown> | null | undefined;

interface Change {
  label: string;
  from?: string;
  to?: string;
}

/** The customer's own fields a person changes, in the order the form shows them. */
const CUSTOMER_FIELDS = [
  ['categoryId', 'partners.customer.category'],
  ['code', 'partners.customer.code'],
  ['name', 'partners.customer.name'],
  ['kind', 'partners.customer.kind'],
  ['phone', 'partners.customer.phone'],
  ['status', 'partners.customer.status'],
  ['note', 'partners.customer.note'],
  ['regNo', 'partners.customer.regNo'],
  ['tin', 'partners.customer.tin'],
  ['consumerNo', 'partners.customer.consumerNo'],
  ['vatPayer', 'partners.customer.vatPayer'],
  ['cityPayer', 'partners.customer.cityPayer'],
] as const;

const CREDIT_FIELDS = [
  ['creditHold', 'partners.credit.status'],
  ['creditLimit', 'partners.customers.columns.creditLimit'],
  ['settlementGroup', 'partners.settlement.group'],
  ['creditHoldReason', 'partners.credit.holdReason'],
] as const;

const ADDRESS_FIELDS = [
  ['label', 'partners.addresses.label'],
  ['address', 'partners.addresses.address'],
  ['note', 'partners.addresses.note'],
] as const;

const CONTACT_FIELDS = [
  ['name', 'partners.contacts.name'],
  ['position', 'partners.contacts.position'],
  ['phone', 'partners.contacts.phone'],
  ['note', 'partners.contacts.note'],
] as const;

/** The labels above: i18n keys, so `t` checks them. */
type FieldLabel =
  | (typeof CUSTOMER_FIELDS)[number][1]
  | (typeof CREDIT_FIELDS)[number][1]
  | (typeof ADDRESS_FIELDS)[number][1]
  | (typeof CONTACT_FIELDS)[number][1];

const text = (value: unknown): string => {
  if (value === null || value === undefined) return '';
  return typeof value === 'string' ? value : JSON.stringify(value);
};

const differs = (from: unknown, to: unknown) => text(from) !== text(to);

/**
 * «Өөрчлөлтийн түүх» on the customer's page (owner 2026-12-08): who changed what and when — the
 * customer's facts, its credit (opened, closed, the limit), its addresses and contacts, and its
 * «Bto300» app (opened, closed, the phone). Closed at first; the audit is read only once opened,
 * as most visits never look at it.
 */
export function CustomerHistoryCard({ customerId }: { customerId: number }) {
  const { t } = useTranslation();
  const titleId = useId();
  const bodyId = useId();
  const [open, setOpen] = useState(false);
  return (
    <Card role="region" aria-labelledby={titleId}>
      <CardHeader>
        <CardTitle id={titleId}>
          <button
            type="button"
            aria-expanded={open}
            aria-controls={bodyId}
            className="-m-1 flex w-[calc(100%+0.5rem)] min-h-11 items-center gap-3 rounded-lg p-1 text-left hover:bg-accent/60"
            onClick={() => setOpen((value) => !value)}
          >
            <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-secondary text-primary">
              <History aria-hidden className="size-4" />
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span>{t('partners.history.title')}</span>
              <span className="text-xs font-normal text-muted-foreground">
                {t('partners.history.hint')}
              </span>
            </span>
            <span className="text-xs font-medium text-link">
              {open ? t('partners.history.hide') : t('partners.history.show')}
            </span>
            <ChevronDown
              aria-hidden
              className={cn(
                'size-4 text-muted-foreground transition-transform',
                !open && '-rotate-90',
              )}
            />
          </button>
        </CardTitle>
      </CardHeader>
      {open ? (
        <CardContent id={bodyId} className="@container flex flex-col gap-2">
          <HistoryList customerId={customerId} />
        </CardContent>
      ) : null}
    </Card>
  );
}

function HistoryList({ customerId }: { customerId: number }) {
  const { t } = useTranslation();
  const api = useApiClient();
  const categories = useCustomerCategories();
  const history = useInfiniteQuery({
    queryKey: ['partners', 'customers', customerId, 'history'],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/customers/{id}/history', {
          params: { path: { id: customerId }, query: { cursor: pageParam } },
          signal,
        }),
      ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const rows = history.data?.pages.flatMap((page) => page.data) ?? [];
  const none = t('common.none');

  const valueOf = (field: string, value: unknown): string => {
    const raw = text(value);
    if (value === true)
      return field === 'creditHold' ? t('partners.credit.closed') : t('common.yes');
    if (value === false) return field === 'creditHold' ? t('partners.credit.open') : t('common.no');
    if (raw === '') return field === 'creditLimit' ? t('partners.credit.limitUndecided') : none;
    switch (field) {
      case 'categoryId':
        return categories.data?.find((entry) => String(entry.id) === raw)?.name ?? raw;
      case 'kind':
        return t(`partners.kinds.${raw}`, { defaultValue: raw });
      case 'status':
        return t(`partners.status.${raw}`, { defaultValue: raw });
      case 'settlementGroup':
        return t(`partners.settlement.groups.${raw}`, { defaultValue: raw });
      case 'creditLimit':
        return formatTugrik(raw);
      case 'phone':
        return localPhone(raw);
      default:
        return raw;
    }
  };

  const fieldChanges = (
    fields: readonly (readonly [string, FieldLabel])[],
    before: Payload,
    after: Payload,
    created: boolean,
  ): Change[] =>
    fields
      .filter(([field]) =>
        created
          ? text(after?.[field]) !== ''
          : after?.[field] !== undefined && differs(before?.[field], after[field]),
      )
      .map(([field, label]) => ({
        label: t(label),
        ...(created ? {} : { from: valueOf(field, before?.[field]) }),
        to: valueOf(field, after?.[field]),
      }));

  const changesOf = (entity: string, action: string, before: Payload, after: Payload): Change[] => {
    const created = action === 'CREATE';
    if (entity === 'customers') {
      if (action === 'CREDIT') return fieldChanges(CREDIT_FIELDS, before, after, false);
      if (action === 'UPDATE') return fieldChanges(CUSTOMER_FIELDS, before, after, false);
      return [];
    }
    if (entity === 'customer_addresses') {
      if (action === 'ARCHIVE') return [];
      const changes = fieldChanges(ADDRESS_FIELDS, before, after, created);
      if (!created && (differs(before?.lat, after?.lat) || differs(before?.lng, after?.lng))) {
        const point = (p: Payload) => (text(p?.lat) ? `${text(p?.lat)}, ${text(p?.lng)}` : none);
        changes.push({ label: t('partners.history.gps'), from: point(before), to: point(after) });
      }
      if (!created && differs(before?.isDefault, after?.isDefault) && after?.isDefault === true) {
        changes.push({ label: t('partners.history.default') });
      }
      return changes;
    }
    if (entity === 'customer_contacts') {
      return action === 'DELETE' ? [] : fieldChanges(CONTACT_FIELDS, before, after, created);
    }
    if (entity === 'customer_users') {
      if (action === 'CREATE') {
        return [{ label: t('partners.history.phone'), to: valueOf('phone', after?.phone) }];
      }
      if (action === 'PHONE_CHANGE') {
        return [
          {
            label: t('partners.history.phone'),
            from: valueOf('phone', before?.phone),
            to: valueOf('phone', after?.phone),
          },
        ];
      }
    }
    return [];
  };

  /** What the headline names beside the action: the address or the person it was about. */
  const subjectOf = (entity: string, before: Payload, after: Payload) => {
    if (entity === 'customer_addresses') {
      return text(after?.label ?? before?.label) || text(after?.address ?? before?.address);
    }
    if (entity === 'customer_contacts') return text(after?.name ?? before?.name);
    return '';
  };

  /** The tone of the dot on the line: closing is red, opening green, the rest neutral. */
  const toneOf = (entity: string, action: string, after: Payload) => {
    if (action === 'DISABLE' || action === 'ARCHIVE' || action === 'DELETE')
      return 'bg-destructive';
    if (action === 'ENABLE' || action === 'CREATE') return 'bg-success';
    if (entity === 'customers' && action === 'CREDIT') {
      return after?.creditHold === true ? 'bg-destructive' : 'bg-primary';
    }
    return 'bg-primary';
  };

  if (history.isPending) {
    return <p className="text-sm text-muted-foreground">{t('common.loading')}</p>;
  }
  return (
    <>
      <ProblemAlert problem={problemFromError(history.error)} onRetry={history.refetch} />
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('partners.history.empty')}</p>
      ) : (
        <ol className="relative flex flex-col">
          {rows.map((row, index) => {
            const before = row.before as Payload;
            const after = row.after as Payload;
            const subject = subjectOf(row.entity, before, after);
            const changes = changesOf(row.entity, row.action, before, after);
            const last = index === rows.length - 1;
            return (
              <li key={row.id} className="relative flex gap-3 pb-4 last:pb-1">
                {last ? null : (
                  <span
                    aria-hidden
                    className="absolute top-4 bottom-0 left-[0.3125rem] w-px bg-border"
                  />
                )}
                <span
                  aria-hidden
                  className={cn(
                    'relative mt-1.5 size-2.5 shrink-0 rounded-full ring-4 ring-card',
                    toneOf(row.entity, row.action, after),
                  )}
                />
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                    <span className="text-sm font-medium">
                      {t(`partners.history.actions.${row.entity}.${row.action}`, {
                        defaultValue: t('partners.history.changed'),
                      })}
                      {subject ? (
                        <span className="ml-1.5 font-normal text-muted-foreground">{subject}</span>
                      ) : null}
                    </span>
                    <span className="font-mono text-xs text-muted-foreground">
                      {formatUbDateTime(Date.parse(row.occurredAt))}
                    </span>
                  </div>
                  {changes.length > 0 ? (
                    <ul className="flex flex-col gap-1 rounded-lg bg-fill/60 px-3 py-2 text-[0.8125rem]">
                      {changes.map((change) => (
                        <li
                          key={change.label}
                          className="grid gap-x-3 @md:grid-cols-[9rem_minmax(0,1fr)]"
                        >
                          <span className="text-muted-foreground">{change.label}</span>
                          {change.to === undefined ? null : (
                            <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                              {change.from === undefined ? null : (
                                <>
                                  <span className="break-words text-muted-foreground line-through">
                                    {change.from}
                                  </span>
                                  <ArrowRight
                                    aria-hidden
                                    className="size-3.5 shrink-0 text-muted-foreground"
                                  />
                                </>
                              )}
                              <span className="font-medium break-words">{change.to}</span>
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  <span className="text-xs text-muted-foreground">
                    {row.actorName ??
                      row.actorUsername ??
                      row.actorLabel ??
                      t('partners.history.system')}
                  </span>
                </div>
              </li>
            );
          })}
        </ol>
      )}
      <LoadMore query={history} />
    </>
  );
}
