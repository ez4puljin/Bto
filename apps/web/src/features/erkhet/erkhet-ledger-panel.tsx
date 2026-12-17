import { Decimal } from '@tugeel/shared/money';
import { ArrowLeftRight, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useHasPermission } from '@/app/auth-context';
import {
  DateFilter,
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
import { ProblemAlert } from '@/components/problem-alert';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { ColumnSpec } from '@/lib/column-layout';
import { formatUbMinute } from '@/lib/dayjs';
import { formatMnt } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import {
  type ErkhetLedgerParty,
  type ErkhetLedgerRun,
  useErkhetLedger,
  useErkhetLedgerParties,
  useErkhetLedgerStart,
} from './api';

const PARTY_COLUMNS: readonly ColumnSpec[] = [
  { key: 'account', kind: 'code' },
  { key: 'code', kind: 'code' },
  { key: 'name', kind: 'text', weight: 3, min: 12 },
  { key: 'closing', kind: 'money' },
  { key: 'bto', kind: 'money' },
  { key: 'diff', kind: 'money' },
  { key: 'status', kind: 'status' },
  { key: 'spacer', kind: 'spacer' },
];

type Refusal = NonNullable<
  Awaited<ReturnType<ReturnType<typeof useErkhetLedgerStart>['mutateAsync']>>['refusal']
>;

const REFUSAL_KEY = {
  NOT_CONFIGURED: 'notConfigured',
  RUNNING: 'running',
  NOT_CHECKED: 'notChecked',
  CHOICE_REQUIRED: 'choiceRequired',
  NOT_REVERSIBLE: 'notReversible',
  NOTHING_POSTED: 'nothingPosted',
} as const satisfies Record<Refusal, string>;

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
  ACCOUNT_NOT_FOUND: 'accountNotFound',
  UNEXPECTED_PAGE: 'unexpectedPage',
  PERIOD_CLOSED: 'periodClosed',
  CLEARING_MISSING: 'clearingMissing',
  POSTING_REFUSED: 'postingRefused',
} as const satisfies Record<NonNullable<ErkhetLedgerRun['failure']>, string>;

/**
 * «Авлага, өглөгийн гүйлгээ»: Erkhet's closing balance of every receivable and payable party beside
 * Bto's, on the go-live opening day by default (owner 2026-12-16). The ADR-0219 copy's own buttons
 * (post, revert) and its 2026-10-01 scope were taken off this page (owner 2026-12-17): differences are
 * put right by «Эхний үлдэгдлийн тулгалт». «Шалгах» only reads Erkhet again. Nothing writes to Erkhet.
 */
export function ErkhetLedgerPanel() {
  const { t } = useTranslation();
  const canManage = useHasPermission('erkhet.sync.manage');
  const overview = useErkhetLedger(true);
  const start = useErkhetLedgerStart();
  const action = useAction();
  // The owner's question first: where Erkhet and Bto disagree (2026-12-15).
  const [unmatched, setUnmatched] = useState(false);
  const [differs, setDiffers] = useState(true);
  // Both sides at the go-live opening day unless another day is chosen (owner 2026-12-16).
  const [asOf, setAsOf] = useState<string | undefined>(undefined);
  const [q, setQ] = useState('');

  const state = overview.data;
  const latest = state?.latest ?? null;
  const parties = useErkhetLedgerParties({
    runId: latest?.id ?? null,
    unmatched,
    differs,
    asOf,
    q,
  });
  const partyRows = parties.data?.pages.flatMap((page) => page.data) ?? [];
  const shownDay = parties.data?.pages[0]?.asOf ?? asOf ?? '';
  const running = Boolean(state?.active) || start.isPending;

  /** Reads Erkhet afresh; only «Шалгах» is left here, nothing is posted from this page. */
  const run = async (): Promise<boolean> =>
    action.run(async () => {
      const result = await start.mutateAsync({ kind: 'CHECK' });
      if (result.started) toast.success(t('erkhet.ledger.started.CHECK'));
      else if (result.refusal) {
        toast.warning(t(`erkhet.ledger.refusal.${REFUSAL_KEY[result.refusal]}`));
      }
    });

  return (
    <div className="flex flex-col gap-4">
      <ProblemAlert
        problem={problemFromError(overview.error ?? parties.error) ?? action.problem}
        onRetry={overview.error ? overview.refetch : undefined}
      />
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p className="min-w-0 text-sm text-muted-foreground">
          {latest
            ? t('erkhet.ledger.lastRead', {
                at: formatUbMinute(latest.finishedAt ?? latest.createdAt),
              })
            : state
              ? t('erkhet.ledger.neverRead')
              : null}
        </p>
        {canManage ? (
          <Button
            variant="outline"
            pending={running}
            disabled={!state?.configured}
            onClick={() => void run()}
          >
            <RefreshCw />
            {running ? t('erkhet.ledger.running') : t('erkhet.ledger.check')}
          </Button>
        ) : null}
      </div>

      {state?.failed ? (
        <Alert variant="destructive">
          <AlertDescription>
            {t('erkhet.ledger.failed', {
              at: formatUbMinute(state.failed.finishedAt ?? state.failed.createdAt),
              reason: t(
                `erkhet.ledger.failure.${FAILURE_KEY[state.failed.failure ?? 'INTERNAL']}`,
                {
                  month: state.failed.failureDetail?.month ?? '',
                  account: state.failed.failureDetail?.account ?? '',
                  code: state.failed.failureDetail?.code ?? '',
                },
              ),
            })}
          </AlertDescription>
        </Alert>
      ) : null}
      {state && !latest ? (
        <EmptyState icon={ArrowLeftRight} title={t('erkhet.ledger.emptyRead')} />
      ) : null}
      {latest ? (
        <section aria-label={t('erkhet.ledger.parties.title')}>
          <h2 className="mb-1 text-sm font-semibold">{t('erkhet.ledger.parties.title')}</h2>
          <FilterBar>
            <SearchField
              aria-label={t('common.search')}
              placeholder={t('erkhet.ledger.parties.search')}
              value={q}
              onChange={(event) => setQ(event.target.value)}
            />
            <DateFilter
              label={t('erkhet.ledger.parties.asOf')}
              value={asOf ?? (shownDay || undefined)}
              onChange={setAsOf}
            />
            <FilterToggle
              label={t('erkhet.ledger.parties.differsOnly')}
              checked={differs}
              onCheckedChange={setDiffers}
            />
            <FilterToggle
              label={t('erkhet.ledger.parties.unmatchedOnly')}
              checked={unmatched}
              onCheckedChange={setUnmatched}
            />
          </FilterBar>
          <p className="mb-2 text-sm text-muted-foreground">
            {t(
              unmatched
                ? 'erkhet.ledger.parties.helpUnmatchedOpening'
                : differs
                  ? 'erkhet.ledger.parties.helpDiffers'
                  : 'erkhet.ledger.parties.helpAll',
            )}{' '}
            {shownDay ? t('erkhet.ledger.parties.asOfHelp', { date: shownDay }) : null}
          </p>
          <ListCard scroll>
            <ListTable columns={PARTY_COLUMNS}>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('erkhet.ledger.column.accountCode')}</TableHead>
                  <TableHead>{t('erkhet.ledger.column.code')}</TableHead>
                  <TableHead>{t('erkhet.ledger.column.name')}</TableHead>
                  <TableHead className="text-right">
                    {t('erkhet.ledger.column.closingErkhet')}
                  </TableHead>
                  <TableHead className="text-right">{t('erkhet.ledger.column.bto')}</TableHead>
                  <TableHead className="text-right">{t('erkhet.ledger.column.diff')}</TableHead>
                  <TableHead>{t('erkhet.ledger.column.inBto')}</TableHead>
                  <SpacerHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {parties.isPending ? <SkeletonRows columns={PARTY_COLUMNS.length} /> : null}
                {partyRows.map((row) => (
                  <PartyRow key={`${row.account}:${row.code}`} party={row} />
                ))}
              </TableBody>
            </ListTable>
            {!parties.isPending && partyRows.length === 0 ? (
              <EmptyState
                icon={ArrowLeftRight}
                title={t(
                  unmatched
                    ? 'erkhet.ledger.parties.emptyUnmatched'
                    : differs
                      ? 'erkhet.ledger.parties.emptyDiffers'
                      : 'erkhet.ledger.parties.empty',
                )}
              />
            ) : null}
            <LoadMore query={parties} />
          </ListCard>
        </section>
      ) : null}
    </div>
  );
}

function PartyRow({ party }: { party: ErkhetLedgerParty }) {
  const { t } = useTranslation();
  // Erkhet − Bto: what Bto would need to agree with Erkhet.
  const delta = new Decimal(party.closing).minus(party.bto);
  const to =
    party.btoId === null
      ? null
      : party.side === 'RECEIVABLE'
        ? `/finance/customers/${party.btoId}`
        : `/finance/payables/${party.btoId}`;
  return (
    <TableRow>
      <TableCell className="font-mono">{party.account}</TableCell>
      <TableCell className="tabular-nums">
        {party.code || t('erkhet.ledger.parties.noCode')}
      </TableCell>
      <TruncateCell text={party.name || t('erkhet.ledger.parties.btoOnly')}>
        {to ? (
          <Link to={to} className="text-link underline-offset-4 hover:underline">
            {party.name}
          </Link>
        ) : undefined}
      </TruncateCell>
      <TableCell className="text-right font-mono font-semibold">
        {formatMnt(party.closing)}
      </TableCell>
      <TableCell className="text-right font-mono font-semibold">{formatMnt(party.bto)}</TableCell>
      <TableCell
        className={
          delta.isZero()
            ? 'text-right font-mono text-muted-foreground'
            : 'text-right font-mono font-semibold text-warning'
        }
      >
        {formatMnt(delta.toFixed(2))}
      </TableCell>
      <TableCell>
        {party.btoId === null ? (
          <Badge variant="warning">{t('erkhet.ledger.parties.missing')}</Badge>
        ) : null}
      </TableCell>
      <SpacerCell />
    </TableRow>
  );
}
