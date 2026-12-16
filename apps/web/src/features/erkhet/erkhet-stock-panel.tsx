import { ERKHET_STOCK_LOCATIONS } from '@tugeel/shared/erkhet';
import { BookCheck, Boxes, RefreshCw } from 'lucide-react';
import { useDeferredValue, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useHasPermission } from '@/app/auth-context';
import { ConfirmDialog } from '@/components/confirm-dialog';
import {
  EmptyState,
  FilterBar,
  FilterToggle,
  ListCard,
  ListTable,
  LoadMore,
  SearchField,
  SkeletonRows,
  SpacerCell,
  SpacerHead,
  TruncateCell,
} from '@/components/list';
import { NativeSelect } from '@/components/native-select';
import { ProblemAlert } from '@/components/problem-alert';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { ColumnSpec } from '@/lib/column-layout';
import { formatUbMinute } from '@/lib/dayjs';
import { formatCount, formatMnt, formatQty } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import {
  type ErkhetStockRow,
  type ErkhetStockRun,
  useErkhetStock,
  useErkhetStockRows,
  useErkhetStockStart,
} from './api';

const COLUMNS: readonly ColumnSpec[] = [
  { key: 'location', kind: 'text', weight: 1, min: 7 },
  { key: 'item', kind: 'text', weight: 3, min: 14 },
  { key: 'bto', kind: 'text', weight: 2, min: 10 },
  { key: 'erkhet', kind: 'qty' },
  { key: 'btoQty', kind: 'qty' },
  { key: 'diff', kind: 'qty' },
  { key: 'amount', kind: 'money' },
  { key: 'state', kind: 'status' },
  { key: 'spacer', kind: 'spacer' },
];

const REFUSAL_KEY = {
  NOT_CONFIGURED: 'notConfigured',
  RUNNING: 'running',
} as const;

const FAILURE_KEY = {
  NOT_CONFIGURED: 'notConfigured',
  KEY_UNREADABLE: 'keyUnreadable',
  LOGIN_FAILED: 'loginFailed',
  COMPANY_UNREACHABLE: 'companyUnreachable',
  UNREACHABLE: 'unreachable',
  TIMEOUT: 'timeout',
  UNEXPECTED_ANSWER: 'unexpectedAnswer',
  UNEXPECTED_FILE: 'unexpectedAnswer',
  INTERRUPTED: 'interrupted',
  INTERNAL: 'internal',
  UNEXPECTED_REPORT: 'unexpectedReport',
  NO_POSTER: 'noPoster',
  POSTING_REFUSED: 'postingRefused',
} as const satisfies Record<NonNullable<ErkhetStockRun['failure']>, string>;

const STATE_VARIANT = {
  CORRECTED: 'success',
  FOUND: 'warning',
  INEXACT: 'secondary',
  NO_PRODUCT: 'secondary',
  NO_WAREHOUSE: 'secondary',
  BTO_ONLY: 'secondary',
  AGREED: 'outline',
} as const satisfies Record<ErkhetStockRow['state'], string>;

/** The states counted above the list, the ones a person acts on marked. */
const STATS = [
  ['FOUND', true],
  ['CORRECTED', false],
  ['AGREED', false],
  ['NO_PRODUCT', true],
  ['BTO_ONLY', true],
  ['INEXACT', true],
  ['NO_WAREHOUSE', false],
] as const satisfies readonly (readonly [ErkhetStockRow['state'], boolean])[];

/**
 * «Барааны үлдэгдлийн тулгалт» (ADR-0370): Erkhet's closing stock of the opening day, per location,
 * beside Bto's opening stock of the warehouse that holds that location. «Шалгах» only looks;
 * «Шалгаад засах» brings only the differing rows to Erkhet's count with opening adjustments. Nothing
 * here writes to Erkhet.
 */
export function ErkhetStockPanel() {
  const { t } = useTranslation();
  const canSet = useHasPermission('erkhet.settings.manage');
  const overview = useErkhetStock(true);
  const start = useErkhetStockStart();
  const action = useAction();
  const [confirming, setConfirming] = useState(false);
  // Only the differing rows by default, as on the other tie-outs (owner 2026-12-15).
  const [differsOnly, setDiffersOnly] = useState(true);
  const [location, setLocation] = useState('');
  const [q, setQ] = useState('');
  const search = useDeferredValue(q.trim());

  const state = overview.data;
  const latest = state?.latest ?? null;
  const summary = latest?.summary ?? null;
  const date = state?.openingDate ?? '';
  const running = Boolean(state?.active) || start.isPending;
  const rows = useErkhetStockRows(latest?.id ?? null, {
    ...(differsOnly ? { differs: true } : {}),
    ...(location ? { location } : {}),
    ...(search ? { q: search } : {}),
  });
  const shown = rows.data?.pages.flatMap((page) => page.data) ?? [];
  const total = rows.data?.pages[0]?.total ?? 0;
  const differing = summary
    ? Object.entries(summary.states)
        .filter(([key]) => key !== 'AGREED')
        .reduce((sum, [, count]) => sum + (count ?? 0), 0)
    : 0;

  const run = async (correct: boolean): Promise<boolean> =>
    action.run(async () => {
      const result = await start.mutateAsync({ correct });
      if (result.started) toast.success(t('erkhet.stock.started'));
      else if (result.refusal) {
        toast.warning(t(`erkhet.stock.refusal.${REFUSAL_KEY[result.refusal]}`));
      }
    });

  return (
    <div className="flex flex-col gap-4">
      <ProblemAlert
        problem={problemFromError(overview.error ?? rows.error) ?? action.problem}
        onRetry={overview.error ? overview.refetch : undefined}
      />
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 max-w-3xl text-sm text-muted-foreground">
          <p>{t('erkhet.stock.intro', { date })}</p>
          <p>
            {latest
              ? t('erkhet.stock.last', {
                  at: formatUbMinute(latest.finishedAt ?? latest.createdAt),
                  date: latest.openingDate,
                })
              : state
                ? t('erkhet.stock.never')
                : null}
          </p>
          <p>{t('erkhet.stock.correctOnly')}</p>
        </div>
        {canSet ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              pending={running}
              disabled={!state?.configured}
              onClick={() => void run(false)}
            >
              <RefreshCw />
              {running ? t('erkhet.stock.running') : t('erkhet.stock.check')}
            </Button>
            <Button disabled={running || !state?.configured} onClick={() => setConfirming(true)}>
              <BookCheck />
              {t('erkhet.stock.correct')}
            </Button>
          </div>
        ) : null}
      </div>

      {state?.active ? (
        <Alert>
          <AlertDescription>{t('erkhet.stock.runningNote')}</AlertDescription>
        </Alert>
      ) : null}

      {state?.failed ? (
        <Alert variant="destructive">
          <AlertDescription>
            {t('erkhet.stock.failed', {
              at: formatUbMinute(state.failed.finishedAt ?? state.failed.createdAt),
              reason: t(
                `erkhet.opening.failure.${FAILURE_KEY[state.failed.failure ?? 'INTERNAL']}`,
                {
                  account: state.failed.failureDetail?.location ?? '',
                  code: state.failed.failureDetail?.code ?? '',
                },
              ),
            })}
          </AlertDescription>
        </Alert>
      ) : null}

      {summary ? (
        <>
          <dl className="grid grid-cols-2 gap-2 @container sm:grid-cols-4">
            {STATS.map(([key, warn]) => (
              <Stat
                key={key}
                label={t(`erkhet.stock.state.${key}`)}
                value={summary.states[key] ?? 0}
                warn={warn}
              />
            ))}
          </dl>
          {summary.documents.length > 0 ? (
            <p className="text-sm text-muted-foreground">
              {t('erkhet.stock.documents', { numbers: summary.documents.join(', ') })}
            </p>
          ) : null}

          <section aria-label={t('erkhet.stock.rows.title')}>
            <h2 className="mb-1 text-sm font-semibold">{t('erkhet.stock.rows.title')}</h2>
            <FilterBar>
              <SearchField
                aria-label={t('common.search')}
                placeholder={t('erkhet.stock.filter.search')}
                value={q}
                onChange={(event) => setQ(event.target.value)}
              />
              <NativeSelect
                variant="filter"
                aria-label={t('erkhet.stock.filter.location')}
                value={location}
                onChange={(event) => setLocation(event.target.value)}
              >
                <option value="">{t('erkhet.stock.filter.allLocations')}</option>
                {ERKHET_STOCK_LOCATIONS.map((one) => (
                  <option key={one.code} value={one.code}>
                    {t(`erkhet.stock.location.${one.code}`)}
                  </option>
                ))}
              </NativeSelect>
              <FilterToggle
                label={t('erkhet.stock.filter.differsOnly')}
                checked={differsOnly}
                onCheckedChange={setDiffersOnly}
              />
            </FilterBar>
            <p className="mb-2 text-sm text-muted-foreground">
              {t('erkhet.stock.rows.help', { date: summary.date })}{' '}
              {rows.data
                ? t('erkhet.stock.filter.shown', {
                    shown: formatCount(shown.length),
                    total: formatCount(total),
                  })
                : null}
            </p>
            {rows.isPending ? (
              <ListCard>
                <ListTable columns={COLUMNS}>
                  <TableBody>
                    <SkeletonRows columns={COLUMNS.length} />
                  </TableBody>
                </ListTable>
              </ListCard>
            ) : shown.length === 0 ? (
              <EmptyState
                icon={Boxes}
                title={
                  differsOnly && differing === 0 && !location && !search
                    ? t('erkhet.stock.rows.none')
                    : t('erkhet.stock.rows.noneShown')
                }
              />
            ) : (
              <ListCard scroll>
                <ListTable columns={COLUMNS}>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t('erkhet.stock.column.location')}</TableHead>
                      <TableHead>{t('erkhet.stock.column.item')}</TableHead>
                      <TableHead>{t('erkhet.stock.column.product')}</TableHead>
                      <TableHead className="text-right">
                        {t('erkhet.stock.column.erkhet')}
                      </TableHead>
                      <TableHead className="text-right">{t('erkhet.stock.column.bto')}</TableHead>
                      <TableHead className="text-right">{t('erkhet.stock.column.diff')}</TableHead>
                      <TableHead className="text-right">
                        {t('erkhet.stock.column.amount')}
                      </TableHead>
                      <TableHead>{t('erkhet.stock.column.state')}</TableHead>
                      <SpacerHead />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {shown.map((row) => (
                      <StockRow
                        key={`${row.location}/${row.productId ?? ''}/${row.itemCodes.join(',')}`}
                        row={row}
                      />
                    ))}
                  </TableBody>
                </ListTable>
                <LoadMore query={rows} />
              </ListCard>
            )}
            {summary.truncated ? (
              <p className="mt-2 text-sm text-muted-foreground">
                {t('erkhet.stock.rows.truncated')}
              </p>
            ) : null}
          </section>
        </>
      ) : state && !latest && !state.active ? (
        <EmptyState icon={Boxes} title={t('erkhet.stock.never')} />
      ) : null}

      <ConfirmDialog
        open={confirming}
        variant="default"
        title={t('erkhet.stock.confirm.title')}
        description={t('erkhet.stock.confirm.body', { date })}
        confirmLabel={t('erkhet.stock.confirm.action')}
        pending={start.isPending}
        problem={action.problem}
        onConfirm={() =>
          void run(true).then((done) => {
            if (done) setConfirming(false);
          })
        }
        onClose={() => setConfirming(false)}
      />
    </div>
  );
}

function StockRow({ row }: { row: ErkhetStockRow }) {
  const { t } = useTranslation();
  const agreed = row.state === 'AGREED';
  return (
    <TableRow>
      <TruncateCell
        text={t(`erkhet.stock.location.${row.location}`, { defaultValue: row.location })}
      />
      <TruncateCell
        text={row.itemCodes.length > 0 ? `${row.itemCodes.join(', ')} ${row.itemName}` : '—'}
      />
      <TruncateCell text={row.sku === null ? '—' : `${row.sku} ${row.productName ?? ''}`} />
      <TableCell className="text-right font-mono">{formatQty(row.erkhet)}</TableCell>
      <TableCell className="text-right font-mono">{formatQty(row.bto)}</TableCell>
      <TableCell
        className={
          agreed
            ? 'text-right font-mono text-muted-foreground'
            : 'text-right font-mono font-semibold'
        }
      >
        {formatQty(row.diff)}
      </TableCell>
      <TableCell className="text-right font-mono">{formatMnt(row.erkhetAmount)}</TableCell>
      <TableCell>
        <Badge variant={STATE_VARIANT[row.state]}>{t(`erkhet.stock.state.${row.state}`)}</Badge>
      </TableCell>
      <SpacerCell />
    </TableRow>
  );
}

function Stat(props: { label: string; value: number; warn?: boolean }) {
  return (
    <div className="rounded-xl bg-card px-4 py-3 shadow-card ring-1 ring-black/[0.06]">
      <dt className="text-xs text-muted-foreground">{props.label}</dt>
      <dd
        className={
          props.warn && props.value > 0
            ? 'text-xl font-semibold tabular-nums text-warning'
            : 'text-xl font-semibold tabular-nums'
        }
      >
        {formatCount(props.value)}
      </dd>
    </div>
  );
}
