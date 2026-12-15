import { AGING_BUCKETS, settlementSummary } from '@tugeel/shared/finance';
import { businessDate } from '@tugeel/shared/time';
import { ArrowLeftRight, Plus } from 'lucide-react';
import { type ReactNode, useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams, useSearchParams } from 'react-router';
import { useHasPermission } from '@/app/auth-context';
import {
  EmptyState,
  FilterBar,
  ListCard,
  ListTable,
  LoadMore,
  SegmentedControl,
  SkeletonRows,
} from '@/components/list';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { ColumnSpec } from '@/lib/column-layout';
import { formatMnt, formatTugrik } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { useSetParam } from '@/lib/search-params';
import { useCreateParam } from '@/lib/use-create-param';
import { cn } from '@/lib/utils';
import { AllocationDialog } from './allocation-dialog';
import { DateRangeFilter } from './date-range-filter';
import {
  type CustomerBalance,
  type LedgerEntry,
  useCustomerBalance,
  useCustomerLedger,
  useCustomerStatementTotals,
} from './api';
import { erkhetKeysOf, useErkhetLinks } from '@/features/erkhet/api';
import { ErkhetDocument, ErkhetKind } from '@/features/erkhet/erkhet-entry';
import { CounterAccountRow, CustomerSalesTab } from './customer-sales-tab';
import { PaymentDialog } from './payment-dialog';
import { PeekLink, type RecordPeek } from '@/features/reports/books/record-peek';
import { usePeek } from '@/features/reports/books/use-peek';

/** The ledger's columns (ADR-0119): date, kind, document number, two sides, balance after. */
const LEDGER_COLUMNS: readonly ColumnSpec[] = [
  { key: 'date', kind: 'date' },
  { key: 'kind', kind: 'text', weight: 1 },
  { key: 'document', kind: 'number' },
  { key: 'debit', kind: 'money' },
  { key: 'credit', kind: 'money' },
  { key: 'balanceAfter', kind: 'money', width: 10 },
];

/** The page's two views (ADR-0240): the ledger as it always was, and the customer's sales. */
const TABS = ['ledger', 'sales'] as const;

/**
 * One customer's receivables (ADR-0060 #4): the balance with its aging and credit terms, then the
 * ledger newest first with the balance after each entry; «Төлбөр бүртгэх» starts a payment for
 * this customer (`?new=1`), «Тулгалт хийх» pairs its open credits with its invoices by hand
 * (`?allocate=1`, ADR-0090). «Борлуулалт» (`?tab=sales`, ADR-0240) lists the customer's invoices
 * by whether the VAT receipt is taken; «Харилцсан данс» sits under the balance.
 */
export function CustomerLedgerPage() {
  const { t } = useTranslation();
  const customerId = Number.parseInt(useParams().id ?? '', 10);
  const canRecord = useHasPermission('finance.payments.record');
  const [params] = useSearchParams();
  const setParam = useSetParam();
  const [creating, setCreating] = useCreateParam();
  const from = params.get('from') ?? undefined;
  const to = params.get('to') ?? undefined;
  const allocating = params.get('allocate') === '1';
  const tab = params.get('tab') === 'sales' ? 'sales' : 'ledger';
  // A document opens over the ledger, which stays as it was (2026-11-16, the owner).
  const peek = usePeek();
  const balance = useCustomerBalance(customerId);
  const ledger = useCustomerLedger(customerId, { from, to });
  // The range's totals (ADR-0216), only when both ends are chosen: the page without them is as before.
  const totals = useCustomerStatementTotals(customerId, { from, to });
  const rows = ledger.data?.pages.flatMap((page) => page.data) ?? [];
  const erkhetLinks = useErkhetLinks(erkhetKeysOf(rows));
  const summary = balance.data;

  const crumbs = [{ label: t('finance.balances.title'), to: '/finance/customers' }];
  // Loading or refused, the page keeps its header and breadcrumb.
  const loadProblem = problemFromError(balance.error);
  if (loadProblem || !summary) {
    return (
      <div className="space-y-4">
        <PageHeader title={t('finance.balances.ledgerTitle')} crumbs={crumbs} />
        {loadProblem ? (
          <ProblemAlert problem={loadProblem} />
        ) : (
          <p className="text-sm text-muted-foreground">{t('common.loading')}</p>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <PageHeader
        title={summary.name}
        crumbs={crumbs}
        meta={
          <>
            <span className="font-mono">{summary.code}</span>
            {summary.creditHold ? (
              <Badge variant="destructive">{t('finance.balances.hold')}</Badge>
            ) : null}
            <Link
              className="text-link underline-offset-2 hover:underline"
              to={`/partners/customers/${customerId}`}
            >
              {t('partners.customer.info')}
            </Link>
          </>
        }
        actions={
          canRecord ? (
            <>
              <Button variant="outline" onClick={() => setParam('allocate', '1')}>
                <ArrowLeftRight />
                {t('finance.allocations.action')}
              </Button>
              <Button onClick={() => setCreating(true)}>
                <Plus />
                {t('finance.actions.record')}
              </Button>
            </>
          ) : null
        }
      />
      <BalanceCard balance={summary} />
      <CounterAccountRow customer={{ id: summary.customerId, name: summary.name }} />
      <SegmentedControl
        name={t('finance.vatWaiver.tabs.label')}
        options={TABS}
        value={tab}
        label={(value) => t(`finance.vatWaiver.tabs.${value}`)}
        onChange={(value) => setParam('tab', value === 'ledger' ? null : value)}
      />
      {tab === 'sales' ? (
        <CustomerSalesTab customerId={customerId} onOpen={peek.open} />
      ) : (
        <section aria-label={t('finance.balances.ledgerTitle')} className="space-y-3">
          <FilterBar>
            <DateRangeFilter
              label={t('finance.fields.date')}
              fromLabel={t('finance.fields.from')}
              toLabel={t('finance.fields.to')}
              from={from}
              to={to}
              onFrom={(value) => setParam('from', value)}
              onTo={(value) => setParam('to', value)}
            />
            {ledger.data?.pages[0] && from ? (
              <span className="text-sm text-muted-foreground">
                {t('finance.fields.opening')}:{' '}
                <span className="font-mono">{formatMnt(ledger.data.pages[0].opening)}</span>
              </span>
            ) : null}
          </FilterBar>
          {from && to ? (
            <StatementTotals
              data={totals.data}
              problem={problemFromError(totals.error)}
              onRetry={totals.refetch}
            />
          ) : null}
          <ProblemAlert problem={problemFromError(ledger.error)} onRetry={ledger.refetch} />
          <ListCard scroll>
            <ListTable columns={LEDGER_COLUMNS}>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('finance.fields.date')}</TableHead>
                  <TableHead>{t('finance.fields.kind')}</TableHead>
                  <TableHead>{t('finance.balances.document')}</TableHead>
                  <TableHead className="text-right">{t('finance.fields.debit')}</TableHead>
                  <TableHead className="text-right">{t('finance.fields.credit')}</TableHead>
                  <TableHead className="text-right">{t('finance.fields.balanceAfter')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {ledger.isPending ? <SkeletonRows columns={6} /> : null}
                {rows.map((entry) => (
                  <TableRow key={entry.id}>
                    <TableCell className="font-mono">{entry.entryDate}</TableCell>
                    <TableCell>
                      {entry.erkhet ? (
                        <ErkhetKind erkhet={entry.erkhet} reversal={entry.kind === 'VOID'} />
                      ) : (
                        t(`finance.arKinds.${entry.kind}`)
                      )}
                    </TableCell>
                    <TableCell className="font-mono">
                      {entry.erkhet ? (
                        <ErkhetDocument
                          erkhet={entry.erkhet}
                          number={entry.docNumber}
                          link={entry.erkhet.key ? erkhetLinks.get(entry.erkhet.key) : undefined}
                        />
                      ) : (
                        <DocumentLink entry={entry} onOpen={peek.open} />
                      )}
                    </TableCell>
                    <TableCell className="text-right font-mono">
                      {entry.debit === '0.00' ? '' : formatMnt(entry.debit)}
                    </TableCell>
                    <TableCell className="text-right font-mono">
                      {entry.credit === '0.00' ? '' : formatMnt(entry.credit)}
                    </TableCell>
                    <TableCell className="text-right font-mono">
                      {formatMnt(entry.balanceAfter)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </ListTable>
            {!ledger.isPending && rows.length === 0 ? (
              <EmptyState title={t('finance.balances.ledgerEmpty')} />
            ) : null}
            <LoadMore query={ledger} />
          </ListCard>
        </section>
      )}
      <PaymentDialog
        open={creating}
        customer={{ id: summary.customerId, code: summary.code, name: summary.name }}
        onClose={() => setCreating(false)}
        onRecorded={() => setCreating(false)}
      />
      <AllocationDialog
        open={canRecord && allocating}
        party={{ kind: 'customer', id: summary.customerId }}
        onClose={() => setParam('allocate', null)}
      />
      {peek.panel}
    </div>
  );
}

/**
 * «Тооцоо» (ADR-0060 #4): the balance, the open invoices, the overdue amount and the credit limit
 * as tiles, the aging as a row of smaller ones (ADR-0066: the ledger starts near the top). Tiles
 * wrap by the card's own width, so a side column of the customer page keeps them readable;
 * `compact` (the customer page, whose Credit card shows the limit) leaves the limit and the aging out.
 */
export function BalanceCard({
  balance,
  compact,
  action,
}: {
  balance: CustomerBalance;
  compact?: boolean;
  /** A link in the card's header (the customer page's «Дэвтэр харах»). */
  action?: ReactNode;
}) {
  const { t } = useTranslation();
  const titleId = useId();
  // «Тооцоо хийх өдөр» (ADR-0101): the current period's day and everything due by it.
  const settlement = settlementSummary(balance.settlementGroup, businessDate(), {
    net: balance.balance,
    overdue: balance.overdueAmount,
  });
  const tiles: { label: string; value: string; hint?: string; danger?: boolean }[] = [
    {
      label: t('finance.fields.balance'),
      value: formatTugrik(balance.balance),
      ...(balance.balance.startsWith('-') ? { hint: t('finance.balances.advance') } : {}),
    },
    { label: t('finance.balances.openInvoices'), value: String(balance.openInvoices) },
    {
      label: t('finance.fields.overdue'),
      value: formatTugrik(balance.overdueAmount),
      danger: balance.overdueAmount !== '0.00',
      ...(balance.oldestDueDate
        ? { hint: `${t('finance.balances.oldestDue')}: ${balance.oldestDueDate}` }
        : {}),
    },
    {
      label: t('partners.settlement.day'),
      value: settlement.dueDate,
      hint: t('partners.settlement.dayHint', {
        group: t(`partners.settlement.groups.${balance.settlementGroup}`),
        amount: formatTugrik(settlement.amountDue.toFixed(2)),
        n: settlement.daysLeft,
      }),
    },
    ...(compact
      ? []
      : [
          {
            label: t('finance.balances.creditLimit'),
            value:
              balance.creditLimit === null
                ? t('finance.balances.noLimit')
                : formatTugrik(balance.creditLimit),
          },
        ]),
  ];
  return (
    <Card role="region" aria-labelledby={titleId}>
      <CardHeader>
        <CardTitle id={titleId}>{t('finance.balances.card')}</CardTitle>
        {action ? <CardAction>{action}</CardAction> : null}
      </CardHeader>
      <CardContent className="@container flex flex-col gap-3">
        <dl className={cn('grid grid-cols-2 gap-2', !compact && '@2xl:grid-cols-4')}>
          {tiles.map((tile) => (
            <div key={tile.label} className="min-w-0 rounded-lg border border-border px-3 py-2">
              <dt className="text-xs text-muted-foreground">{tile.label}</dt>
              <dd
                className={cn(
                  'truncate font-mono text-[0.9375rem] font-semibold',
                  tile.danger && 'text-destructive',
                )}
              >
                {tile.value}
              </dd>
              {tile.hint ? <dd className="text-xs text-muted-foreground">{tile.hint}</dd> : null}
            </div>
          ))}
        </dl>
        {compact ? null : (
          <div role="group" className="flex flex-col gap-1.5" aria-labelledby={`${titleId}-aging`}>
            <h3
              id={`${titleId}-aging`}
              className="text-xs font-semibold tracking-wide text-muted-foreground uppercase"
            >
              {t('finance.balances.aging')}
            </h3>
            <dl className="grid grid-cols-2 gap-2 @lg:grid-cols-3 @3xl:grid-cols-5">
              {AGING_BUCKETS.map((bucket) => (
                <div key={bucket} className="min-w-0 rounded-lg bg-fill/60 px-3 py-1.5">
                  <dt className="text-xs text-muted-foreground">{t(`finance.aging.${bucket}`)}</dt>
                  <dd className="truncate font-mono text-sm">
                    {formatTugrik(balance.aging[bucket])}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/**
 * «Эхний үлдэгдэл», «Дебит», «Кредит», «Эцсийн үлдэгдэл» of the chosen range (ADR-0216): a strip
 * of four figures over the ledger, the end cut to today as the server says.
 */
function StatementTotals({
  data,
  problem,
  onRetry,
}: {
  data:
    | {
        from: string;
        to: string;
        opening: string;
        totalDebit: string;
        totalCredit: string;
        closing: string;
      }
    | undefined;
  problem: ReturnType<typeof problemFromError>;
  onRetry: () => unknown;
}) {
  const { t } = useTranslation();
  if (problem) return <ProblemAlert problem={problem} onRetry={onRetry} />;
  const cells = [
    { label: t('finance.statementTotals.opening'), value: data?.opening },
    { label: t('finance.fields.debit'), value: data?.totalDebit },
    { label: t('finance.fields.credit'), value: data?.totalCredit },
    { label: t('finance.statementTotals.closing'), value: data?.closing, strong: true },
  ];
  return (
    <section aria-label={t('finance.statementTotals.label')} className="@container">
      <dl className="grid grid-cols-2 gap-2 @2xl:grid-cols-4">
        {cells.map((cell) => (
          <div
            key={cell.label}
            className="min-w-0 rounded-lg border border-border bg-card px-3 py-2 shadow-card"
          >
            <dt className="text-xs text-muted-foreground">{cell.label}</dt>
            <dd
              className={cn(
                'truncate font-mono text-[0.9375rem]',
                cell.strong ? 'font-semibold' : 'font-medium',
              )}
            >
              {cell.value === undefined ? '…' : formatMnt(cell.value)}
            </dd>
          </div>
        ))}
      </dl>
      {data ? (
        <p className="mt-1 text-xs text-muted-foreground">
          {t('finance.statementTotals.range', { from: data.from, to: data.to })}
        </p>
      ) : null}
    </section>
  );
}

/** A document's number; a click opens it over the ledger (2026-11-16, the owner). */
function DocumentLink({
  entry,
  onOpen,
}: {
  entry: LedgerEntry;
  onOpen: (peek: RecordPeek) => void;
}) {
  const peek: RecordPeek | null =
    entry.docType === 'INVOICE'
      ? { kind: 'invoice', id: entry.docId }
      : entry.docType === 'PAYMENT'
        ? { kind: 'payment', id: entry.docId }
        : entry.docType === 'JOURNAL'
          ? { kind: 'entry', id: entry.docId }
          : // «Буцаалт» (ADR-0364): the goods that came back, by the credit note.
            entry.docType === 'CREDIT_NOTE'
            ? { kind: 'creditNote', id: entry.docId }
            : null;
  return peek ? (
    <PeekLink peek={peek} onOpen={onOpen}>
      {entry.docNumber}
    </PeekLink>
  ) : (
    <span>{entry.docNumber}</span>
  );
}
