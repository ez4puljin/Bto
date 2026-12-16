import { Decimal } from '@tugeel/shared/money';
import { ArrowLeftRight, BookCheck, RefreshCw, Undo2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useHasPermission } from '@/app/auth-context';
import { ConfirmDialog } from '@/components/confirm-dialog';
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
import { formatCount, formatMnt } from '@/lib/money';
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

const ACCOUNT_COLUMNS: readonly ColumnSpec[] = [
  { key: 'account', kind: 'text', weight: 2, min: 10 },
  { key: 'trs', kind: 'number' },
  { key: 'opening', kind: 'money' },
  { key: 'debit', kind: 'money' },
  { key: 'credit', kind: 'money' },
  { key: 'closing', kind: 'money' },
  { key: 'spacer', kind: 'spacer' },
];

const PARTY_COLUMNS: readonly ColumnSpec[] = [
  { key: 'account', kind: 'code' },
  { key: 'code', kind: 'code' },
  { key: 'name', kind: 'text', weight: 3, min: 12 },
  { key: 'lines', kind: 'number' },
  { key: 'opening', kind: 'money' },
  { key: 'debit', kind: 'money' },
  { key: 'credit', kind: 'money' },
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
 * «Авлага, өглөгийн гүйлгээ» (ADR-0219): Erkhet's receivable and payable transactions copied into
 * Bto's books under each party. «Шалгах» downloads and shows what would be posted; «Bto-д оруулах»
 * posts it and the night keeps up afterwards; «Хуулсныг буцаах» reverses every copy. Nothing here
 * writes to Erkhet.
 */
export function ErkhetLedgerPanel() {
  const { t } = useTranslation();
  const canManage = useHasPermission('erkhet.sync.manage');
  const overview = useErkhetLedger(true);
  const start = useErkhetLedgerStart();
  const action = useAction();
  const [dialog, setDialog] = useState<'post' | 'revert' | null>(null);
  // The owner's question first: where Erkhet and Bto disagree (2026-12-15).
  const [unmatched, setUnmatched] = useState(false);
  const [differs, setDiffers] = useState(true);
  // Both sides at the go-live opening day unless another day is chosen (owner 2026-12-16).
  const [asOf, setAsOf] = useState<string | undefined>(undefined);
  const [q, setQ] = useState('');

  const state = overview.data;
  const latest = state?.latest ?? null;
  const summary = latest?.summary ?? null;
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
  const canPost = Boolean(state?.configured) && (state?.posting || state?.checked);

  /**
   * Bto's own documents on these accounts are Bto's real books since go-live (2026-12-07): they are
   * neither listed here nor reversed from here (owner 2026-12-11), so a post always keeps them.
   */
  const run = async (kind: 'CHECK' | 'POST' | 'REVERT'): Promise<boolean> =>
    action.run(async () => {
      const result = await start.mutateAsync({
        kind,
        ...(kind === 'POST' ? { ownDocuments: 'KEEP' as const } : {}),
      });
      if (result.started) toast.success(t(`erkhet.ledger.started.${kind}`));
      else if (result.refusal) {
        toast.warning(t(`erkhet.ledger.refusal.${REFUSAL_KEY[result.refusal]}`));
      }
    });
  const close = () => setDialog(null);
  const confirm = async () => {
    const done = dialog === 'revert' ? await run('REVERT') : await run('POST');
    if (done) close();
  };

  return (
    <div className="flex flex-col gap-4">
      <ProblemAlert
        problem={problemFromError(overview.error ?? parties.error) ?? action.problem}
        onRetry={overview.error ? overview.refetch : undefined}
      />
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 text-sm text-muted-foreground">
          <p>
            {latest
              ? t(`erkhet.ledger.last.${latest.kind}`, {
                  at: formatUbMinute(latest.finishedAt ?? latest.createdAt),
                })
              : state
                ? t('erkhet.ledger.never')
                : null}
          </p>
          {state ? (
            <p>
              {t('erkhet.ledger.scope', {
                receivable: state.receivableAccount,
                payable: state.payableAccount,
                from: state.startDate,
              })}{' '}
              {t(
                !state.posting
                  ? 'erkhet.ledger.nightly.notYet'
                  : state.nightly
                    ? 'erkhet.ledger.nightly.on'
                    : 'erkhet.ledger.nightly.off',
              )}
            </p>
          ) : null}
        </div>
        {canManage ? (
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              pending={running}
              disabled={!state?.configured}
              onClick={() => void run('CHECK')}
            >
              <RefreshCw />
              {running ? t('erkhet.ledger.running') : t('erkhet.ledger.check')}
            </Button>
            <Button disabled={running || !canPost} onClick={() => setDialog('post')}>
              <BookCheck />
              {t('erkhet.ledger.post')}
            </Button>
            <Button
              variant="outline"
              disabled={running || !state || state.posted === 0}
              onClick={() => setDialog('revert')}
            >
              <Undo2 />
              {t('erkhet.ledger.revert')}
            </Button>
          </div>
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
      {state && state.blocked > 0 ? (
        <Alert>
          <AlertDescription>
            {t('erkhet.ledger.blocked', { count: state.blocked })}
          </AlertDescription>
        </Alert>
      ) : null}

      {summary ? (
        <>
          <dl className="grid grid-cols-2 gap-2 @container sm:grid-cols-4">
            <Stat
              label={t('erkhet.ledger.stat.post')}
              value={summary.trs.post + summary.openings.post}
            />
            <Stat
              label={t('erkhet.ledger.stat.revise')}
              value={summary.trs.revise + summary.openings.revise}
            />
            <Stat
              label={t('erkhet.ledger.stat.reverse')}
              value={summary.trs.reverse + summary.openings.reverse}
            />
            <Stat label={t('erkhet.ledger.stat.unmatched')} value={summary.unmatchedParties} warn />
          </dl>
          {summary.done ? (
            <p className="text-sm text-muted-foreground">
              {t('erkhet.ledger.done', {
                posted: formatCount(summary.done.posted),
                reversed: formatCount(summary.done.reversed),
                blocked: formatCount(summary.done.blocked),
                own: formatCount(summary.done.ownReversed),
              })}
            </p>
          ) : null}

          <section aria-label={t('erkhet.ledger.accounts.title')}>
            <h2 className="mb-1 text-sm font-semibold">{t('erkhet.ledger.accounts.title')}</h2>
            <p className="mb-2 text-sm text-muted-foreground">
              {t('erkhet.ledger.accounts.help')} {t('erkhet.ledger.accounts.nowNote')}
            </p>
            <ListCard scroll>
              <ListTable columns={ACCOUNT_COLUMNS}>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('erkhet.ledger.column.account')}</TableHead>
                    <TableHead className="text-right">{t('erkhet.ledger.column.trs')}</TableHead>
                    <TableHead className="text-right">
                      {t('erkhet.ledger.column.opening')}
                    </TableHead>
                    <TableHead className="text-right">{t('finance.fields.debit')}</TableHead>
                    <TableHead className="text-right">{t('finance.fields.credit')}</TableHead>
                    <TableHead className="text-right">
                      {t('erkhet.ledger.column.closing')}
                    </TableHead>
                    <SpacerHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {summary.accounts.map((account) => (
                    <TableRow key={account.account}>
                      <TableCell>
                        <span className="font-mono">{account.account}</span>{' '}
                        {t(`erkhet.ledger.side.${account.side}`)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {formatCount(account.trs)}
                      </TableCell>
                      <TableCell className="text-right font-mono">
                        {formatMnt(account.opening)}
                      </TableCell>
                      <TableCell className="text-right font-mono">
                        {formatMnt(account.debit)}
                      </TableCell>
                      <TableCell className="text-right font-mono">
                        {formatMnt(account.credit)}
                      </TableCell>
                      <TableCell className="text-right font-mono font-semibold">
                        {formatMnt(account.closing)}
                      </TableCell>
                      <SpacerCell />
                    </TableRow>
                  ))}
                </TableBody>
              </ListTable>
            </ListCard>
          </section>
        </>
      ) : state && !latest ? (
        <EmptyState icon={ArrowLeftRight} title={t('erkhet.ledger.empty')} />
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
                ? 'erkhet.ledger.parties.helpUnmatched'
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
                  <TableHead className="text-right">{t('erkhet.ledger.column.lines')}</TableHead>
                  <TableHead className="text-right">{t('erkhet.ledger.column.opening')}</TableHead>
                  <TableHead className="text-right">{t('finance.fields.debit')}</TableHead>
                  <TableHead className="text-right">{t('finance.fields.credit')}</TableHead>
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

      <ConfirmDialog
        open={dialog === 'post'}
        variant="default"
        initialFocus="confirm"
        title={t('erkhet.ledger.post')}
        description={t(
          state?.posting ? 'erkhet.ledger.postConfirm.again' : 'erkhet.ledger.postConfirm.first',
        )}
        confirmLabel={t('erkhet.ledger.post')}
        pending={start.isPending}
        problem={action.problem}
        onConfirm={() => void confirm()}
        onClose={close}
      />
      <ConfirmDialog
        open={dialog === 'revert'}
        title={t('erkhet.ledger.revert')}
        description={t('erkhet.ledger.revertConfirm')}
        confirmLabel={t('erkhet.ledger.revert')}
        pending={start.isPending}
        problem={action.problem}
        onConfirm={() => void confirm()}
        onClose={close}
      />
    </div>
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
      <TableCell className="text-right tabular-nums">{formatCount(party.lines)}</TableCell>
      <TableCell className="text-right font-mono">{formatMnt(party.opening)}</TableCell>
      <TableCell className="text-right font-mono">{formatMnt(party.debit)}</TableCell>
      <TableCell className="text-right font-mono">{formatMnt(party.credit)}</TableCell>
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
