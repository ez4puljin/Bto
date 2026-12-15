import { Decimal } from '@tugeel/shared/money';
import { BookCheck, RefreshCw, Scale } from 'lucide-react';
import { useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useHasPermission } from '@/app/auth-context';
import { ConfirmDialog } from '@/components/confirm-dialog';
import {
  EmptyState,
  FilterBar,
  FilterToggle,
  ListCard,
  SearchField,
  ListTable,
  SpacerCell,
  SpacerHead,
  TruncateCell,
} from '@/components/list';
import { ProblemAlert } from '@/components/problem-alert';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { ColumnSpec } from '@/lib/column-layout';
import { formatUbMinute } from '@/lib/dayjs';
import { formatCount, formatMnt } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import {
  type ErkhetOpeningDiff,
  type ErkhetOpeningRun,
  useErkhetOpening,
  useErkhetOpeningSettings,
  useErkhetOpeningStart,
} from './api';

const DIFF_COLUMNS: readonly ColumnSpec[] = [
  { key: 'account', kind: 'text', weight: 2, min: 10 },
  { key: 'party', kind: 'text', weight: 3, min: 12 },
  { key: 'erkhet', kind: 'money' },
  { key: 'bto', kind: 'money' },
  { key: 'diff', kind: 'money' },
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
} as const satisfies Record<NonNullable<ErkhetOpeningRun['failure']>, string>;

const STATE_VARIANT = {
  CORRECTED: 'success',
  FOUND: 'warning',
  NO_PARTY: 'secondary',
  NO_ACCOUNT: 'secondary',
  AGREED: 'outline',
} as const;

/**
 * «Эхний үлдэгдлийн тулгалт» (ADR-0297): Bto's books on the opening day held against Erkhet's
 * closing balances of that day, per account and per customer and supplier. «Шалгах» only looks;
 * «Шалгаад засах» posts what differs dated that day, and the night does the same. Nothing here
 * writes to Erkhet.
 */
export function ErkhetOpeningPanel() {
  const { t } = useTranslation();
  const canSet = useHasPermission('erkhet.settings.manage');
  const overview = useErkhetOpening(true);
  const start = useErkhetOpeningStart();
  const settings = useErkhetOpeningSettings();
  const action = useAction();
  const [confirming, setConfirming] = useState(false);
  // Only the differing rows by default; the agreed ones are a switch away (owner 2026-12-15).
  const [differsOnly, setDiffersOnly] = useState(true);
  const [q, setQ] = useState('');
  const autoId = useId();

  const state = overview.data;
  const latest = state?.latest ?? null;
  const summary = latest?.summary ?? null;
  const date = state?.openingDate ?? state?.defaultDate ?? '';
  const running = Boolean(state?.active) || start.isPending;
  const rows = useMemo(() => {
    const all = summary?.diffs ?? [];
    const needle = q.trim().toLocaleLowerCase('mn');
    return all.filter(
      (diff) =>
        (!differsOnly || diff.state !== 'AGREED') &&
        (!needle ||
          diff.account.includes(needle) ||
          diff.accountName.toLocaleLowerCase('mn').includes(needle) ||
          (diff.partyCode ?? '').includes(needle) ||
          (diff.partyName ?? '').toLocaleLowerCase('mn').includes(needle)),
    );
  }, [summary, differsOnly, q]);
  // A run before agreed rows were kept lists only its differences.
  const listsAgreed = (summary?.diffs ?? []).some((diff) => diff.state === 'AGREED');

  const run = async (correct: boolean): Promise<boolean> =>
    action.run(async () => {
      const result = await start.mutateAsync({ correct });
      if (result.started) toast.success(t('erkhet.opening.started'));
      else if (result.refusal) {
        toast.warning(t(`erkhet.opening.refusal.${REFUSAL_KEY[result.refusal]}`));
      }
    });

  const nightly = !state?.nightly
    ? t('erkhet.opening.nightly.off')
    : state.correct && state.poster
      ? t('erkhet.opening.nightly.onCorrect', { poster: state.poster })
      : t('erkhet.opening.nightly.on');

  return (
    <div className="flex flex-col gap-4">
      <ProblemAlert
        problem={problemFromError(overview.error) ?? action.problem}
        onRetry={overview.error ? overview.refetch : undefined}
      />
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 max-w-3xl text-sm text-muted-foreground">
          <p>{t('erkhet.opening.intro', { date })}</p>
          <p>
            {latest
              ? t('erkhet.opening.last', {
                  at: formatUbMinute(latest.finishedAt ?? latest.createdAt),
                  date: latest.openingDate,
                })
              : state
                ? t('erkhet.opening.never')
                : null}{' '}
            {state?.openingDate ? nightly : null}
          </p>
          <p>{t('erkhet.opening.correctOnly')}</p>
        </div>
        {canSet ? (
          <div className="flex flex-wrap items-center gap-2">
            {state?.openingDate ? (
              <div className="flex items-center gap-2">
                <Switch
                  id={autoId}
                  checked={state.correct}
                  disabled={settings.isPending}
                  onCheckedChange={(checked) =>
                    void action.run(async () => {
                      await settings.mutateAsync({ correct: checked });
                    })
                  }
                />
                <Label htmlFor={autoId}>{t('erkhet.opening.auto.label')}</Label>
              </div>
            ) : null}
            <Button
              variant="outline"
              pending={running}
              disabled={!state?.configured}
              onClick={() => void run(false)}
            >
              <RefreshCw />
              {running ? t('erkhet.opening.running') : t('erkhet.opening.check')}
            </Button>
            <Button disabled={running || !state?.configured} onClick={() => setConfirming(true)}>
              <BookCheck />
              {t('erkhet.opening.correct')}
            </Button>
          </div>
        ) : null}
      </div>

      {state?.failed ? (
        <Alert variant="destructive">
          <AlertDescription>
            {t('erkhet.opening.failed', {
              at: formatUbMinute(state.failed.finishedAt ?? state.failed.createdAt),
              reason: t(
                `erkhet.opening.failure.${FAILURE_KEY[state.failed.failure ?? 'INTERNAL']}`,
                {
                  account: state.failed.failureDetail?.account ?? '',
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
            <Stat label={t('erkhet.opening.stat.compared')} value={summary.compared} />
            <Stat label={t('erkhet.opening.stat.agreed')} value={summary.agreed} />
            <Stat
              label={t('erkhet.opening.stat.corrected')}
              value={summary.states.CORRECTED ?? 0}
            />
            <Stat label={t('erkhet.opening.stat.found')} value={summary.states.FOUND ?? 0} warn />
            <Stat
              label={t('erkhet.opening.stat.noParty')}
              value={summary.states.NO_PARTY ?? 0}
              warn
            />
            <Stat
              label={t('erkhet.opening.stat.noAccount')}
              value={summary.states.NO_ACCOUNT ?? 0}
            />
          </dl>
          {summary.documents.length > 0 ? (
            <p className="text-sm text-muted-foreground">
              {t('erkhet.opening.documents', {
                numbers: summary.documents.join(', '),
                amount: formatMnt(summary.corrected),
              })}
            </p>
          ) : null}
          {new Decimal(summary.erkhetImbalance).isZero() ? null : (
            <p className="text-sm text-muted-foreground">
              {t('erkhet.opening.imbalance', { amount: formatMnt(summary.erkhetImbalance) })}
            </p>
          )}

          <section aria-label={t('erkhet.opening.diffs.title')}>
            <h2 className="mb-1 text-sm font-semibold">{t('erkhet.opening.diffs.title')}</h2>
            <FilterBar>
              <SearchField
                aria-label={t('common.search')}
                placeholder={t('erkhet.opening.filter.search')}
                value={q}
                onChange={(event) => setQ(event.target.value)}
              />
              <FilterToggle
                label={t('erkhet.opening.filter.differsOnly')}
                checked={differsOnly}
                onCheckedChange={setDiffersOnly}
              />
            </FilterBar>
            <p className="mb-2 text-sm text-muted-foreground">
              {t('erkhet.opening.diffs.helpAll', { date: summary.date })}{' '}
              {t('erkhet.opening.diffs.help')}{' '}
              {!differsOnly && !listsAgreed ? t('erkhet.opening.diffs.noAgreedYet') : null}{' '}
              {t('erkhet.opening.filter.shown', {
                shown: formatCount(rows.length),
                total: formatCount(summary.diffs.length),
              })}
            </p>
            {summary.diffs.length === 0 ||
            (differsOnly && summary.diffs.every((diff) => diff.state === 'AGREED')) ? (
              <EmptyState icon={Scale} title={t('erkhet.opening.diffs.none')} />
            ) : rows.length === 0 ? (
              <EmptyState icon={Scale} title={t('erkhet.opening.diffs.noneShown')} />
            ) : (
              <ListCard scroll>
                <ListTable columns={DIFF_COLUMNS}>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t('erkhet.opening.column.account')}</TableHead>
                      <TableHead>{t('erkhet.opening.column.party')}</TableHead>
                      <TableHead className="text-right">
                        {t('erkhet.opening.column.erkhet')}
                      </TableHead>
                      <TableHead className="text-right">{t('erkhet.opening.column.bto')}</TableHead>
                      <TableHead className="text-right">
                        {t('erkhet.opening.column.diff')}
                      </TableHead>
                      <TableHead>{t('erkhet.opening.column.state')}</TableHead>
                      <SpacerHead />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rows.map((diff) => (
                      <DiffRow key={`${diff.account}/${diff.partyCode ?? ''}`} diff={diff} />
                    ))}
                  </TableBody>
                </ListTable>
              </ListCard>
            )}
            {summary.truncated ? (
              <p className="mt-2 text-sm text-muted-foreground">
                {t('erkhet.opening.diffs.truncated', { count: summary.diffs.length })}
              </p>
            ) : null}
          </section>
        </>
      ) : state && !latest ? (
        <EmptyState icon={Scale} title={t('erkhet.opening.never')} />
      ) : null}

      <ConfirmDialog
        open={confirming}
        variant="default"
        title={t('erkhet.opening.confirm.title')}
        description={`${t('erkhet.opening.confirm.body', { date })} ${t('erkhet.opening.confirm.only')}`}
        confirmLabel={t('erkhet.opening.confirm.action')}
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

function DiffRow({ diff }: { diff: ErkhetOpeningDiff }) {
  const { t } = useTranslation();
  const delta = new Decimal(diff.erkhet).minus(diff.bto).toFixed(2);
  return (
    <TableRow>
      <TruncateCell text={`${diff.account} ${diff.accountName}`} />
      <TruncateCell
        text={diff.partyCode === null ? '' : `${diff.partyCode} ${diff.partyName ?? ''}`}
      />
      <TableCell className="text-right font-mono">{formatMnt(diff.erkhet)}</TableCell>
      <TableCell className="text-right font-mono">{formatMnt(diff.bto)}</TableCell>
      <TableCell
        className={
          diff.state === 'AGREED'
            ? 'text-right font-mono text-muted-foreground'
            : 'text-right font-mono font-semibold'
        }
      >
        {formatMnt(delta)}
      </TableCell>
      <TableCell>
        <Badge variant={STATE_VARIANT[diff.state]}>{t(`erkhet.opening.state.${diff.state}`)}</Badge>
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
