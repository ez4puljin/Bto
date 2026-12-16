import {
  ERKHET_ISSUES_OF,
  ERKHET_LIMITS,
  ERKHET_SYNC_KINDS,
  erkhetIssueAppliable,
  type ErkhetSyncIssue,
  type ErkhetSyncKind,
} from '@tugeel/shared/erkhet';
import { ArrowLeftRight, CheckCheck, RefreshCw, Settings2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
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
  SegmentedControl,
  SkeletonRows,
  SpacerCell,
  SpacerHead,
  TruncateCell,
} from '@/components/list';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { ColumnSpec } from '@/lib/column-layout';
import { formatUbMinute } from '@/lib/dayjs';
import { formatCount, formatMnt } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import {
  type ErkhetItem,
  type ErkhetListSummary,
  type ErkhetRun,
  useErkhetActions,
  useErkhetItems,
  useErkhetOverview,
} from './api';
import { ErkhetApplyDialog, type ErkhetApplyChosen } from './erkhet-apply-dialog';
import { ErkhetLedgerPanel } from './erkhet-ledger-panel';
import { ErkhetOpeningPanel } from './erkhet-opening-panel';
import { ErkhetStockPanel } from './erkhet-stock-panel';
import { ErkhetSettingsDialog } from './erkhet-settings-dialog';

const CUSTOMER_COLUMNS: readonly ColumnSpec[] = [
  { key: 'erkhetCode', kind: 'code' },
  { key: 'erkhetName', kind: 'text', weight: 3, min: 12 },
  { key: 'erkhetGroup', kind: 'text', weight: 2, min: 9 },
  { key: 'btoCode', kind: 'code' },
  { key: 'btoName', kind: 'text', weight: 3, min: 12 },
  { key: 'status', kind: 'status' },
  { key: 'spacer', kind: 'spacer' },
];

const PRODUCT_COLUMNS: readonly ColumnSpec[] = [
  { key: 'erkhetCode', kind: 'code' },
  { key: 'erkhetName', kind: 'text', weight: 3, min: 12 },
  { key: 'erkhetGroup', kind: 'text', weight: 2, min: 9 },
  { key: 'erkhetBarcodes', kind: 'text', weight: 2, min: 9 },
  { key: 'erkhetPrice', kind: 'money' },
  { key: 'btoCode', kind: 'code' },
  { key: 'btoName', kind: 'text', weight: 3, min: 12 },
  { key: 'btoPrice', kind: 'money' },
  { key: 'status', kind: 'status' },
  { key: 'spacer', kind: 'spacer' },
];

/** The tick column, before the others while rows can be ticked. */
const CHECK_COLUMN: ColumnSpec = { key: 'check', kind: 'check' };

/**
 * The page's parts: the check of customers and items, the copy of the ledgers (ADR-0219), the
 * opening balances' tie-out (ADR-0297) and the opening stock's (ADR-0370).
 */
const PARTS = ['check', 'ledger', 'opening', 'stock'] as const;

const isKind = (value: string | null): value is ErkhetSyncKind =>
  (ERKHET_SYNC_KINDS as readonly string[]).includes(value ?? '');

const summaryOf = (run: ErkhetRun | null, kind: ErkhetSyncKind): ErkhetListSummary | null =>
  run?.summary ? (kind === 'CUSTOMER' ? run.summary.customers : run.summary.products) : null;

const countOf = (summary: ErkhetListSummary | null, issue: ErkhetSyncIssue): number =>
  summary?.issues[issue] ?? 0;

type ApplyAction =
  'addCustomers' | 'renameCustomers' | 'setPrices' | 'addProducts' | 'priceProducts';

/** What «Bto-д тааруулах» does for an issue; null where a person has to settle it. */
function applyAction(kind: ErkhetSyncKind, issue: ErkhetSyncIssue): ApplyAction | null {
  if (!erkhetIssueAppliable(kind, issue)) return null;
  if (kind === 'PRODUCT') {
    if (issue === 'MISSING_IN_BTO') return 'addProducts';
    return issue === 'NO_BTO_PRICE' ? 'priceProducts' : 'setPrices';
  }
  return issue === 'MISSING_IN_BTO' ? 'addCustomers' : 'renameCustomers';
}

/** The actions that ask for a category or a price profile first (ADR-0222). */
const withChoices = (action: ApplyAction | null): action is 'addProducts' | 'priceProducts' =>
  action === 'addProducts' || action === 'priceProducts';

type FailureKey =
  | 'loginFailed'
  | 'companyUnreachable'
  | 'unreachable'
  | 'timeout'
  | 'notConfigured'
  | 'keyUnreadable'
  | 'unexpectedFile'
  | 'interrupted'
  | 'internal'
  | 'unexpectedAnswer';

/** The Bto record a row points at; an ambiguous item points at several, so at none. */
function btoLink(item: ErkhetItem): string | null {
  if (item.btoId === null) return null;
  return item.kind === 'CUSTOMER'
    ? `/partners/customers/${item.btoId}`
    : `/catalog/products/${item.btoId}`;
}

/**
 * «Эрхэт тулгалт» (ADR-0203): Erkhet's customers and items against Bto's while Erkhet is still the
 * books. Customers are matched by code, items by barcode. «Шалгах» starts a check in the
 * background and the page shows the latest finished one; «Bto-д тааруулах» brings Bto to Erkhet
 * for one kind of difference. Nothing here writes to Erkhet.
 */
export function ErkhetSyncPage() {
  const { t } = useTranslation();
  const canManage = useHasPermission('erkhet.sync.manage');
  const canSet = useHasPermission('erkhet.settings.manage');
  const [params, setParams] = useSearchParams();
  const overview = useErkhetOverview();
  const actions = useErkhetActions();
  const action = useAction();
  const [confirming, setConfirming] = useState(false);
  const [confirmingAll, setConfirmingAll] = useState(false);
  const settingsOpen = params.get('settings') === '1' && canSet;
  const asked = params.get('part');
  const part = asked === 'ledger' || asked === 'opening' || asked === 'stock' ? asked : 'check';

  const kindParam = params.get('kind');
  const kind: ErkhetSyncKind = isKind(kindParam) ? kindParam : 'CUSTOMER';
  const issues = ERKHET_ISSUES_OF[kind];
  const issueParam = params.get('issue');
  const issue = issues.find((one) => one === issueParam) ?? issues[0] ?? 'MISSING_IN_BTO';
  const q = params.get('q') ?? '';
  const open = params.get('open') === '1';
  const patch = (changes: Record<string, string | null>) =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        for (const [key, value] of Object.entries(changes)) {
          if (value === null || value === '') next.delete(key);
          else next.set(key, value);
        }
        return next;
      },
      { replace: true },
    );

  const state = overview.data;
  const latest = state?.latest ?? null;
  const summary = summaryOf(latest, kind);
  const items = useErkhetItems({ runId: latest?.id ?? null, kind, issue, q, open });
  const rows = items.data?.pages.flatMap((page) => page.data) ?? [];
  const openRows = rows.filter((row) => row.resolution === null);
  const applying = canManage ? applyAction(kind, issue) : null;
  // Ticks belong to one list: another check, kind or issue starts with none.
  const scope = `${latest?.id ?? 0}:${kind}:${issue}`;
  const [ticks, setTicks] = useState<{ scope: string; ids: ReadonlySet<number> }>({
    scope,
    ids: new Set(),
  });
  const ticked = ticks.scope === scope ? ticks.ids : new Set<number>();
  const chosen = openRows.filter((row) => ticked.has(row.id));
  const allChosen = openRows.length > 0 && chosen.length === openRows.length;
  const setTicked = (ids: ReadonlySet<number>) => setTicks({ scope, ids });
  const toggle = (id: number, on: boolean) => {
    const next = new Set(ticked);
    if (on) next.add(id);
    else next.delete(id);
    setTicked(next);
  };
  // With nothing ticked the button takes every open row of the issue, as many as one request takes.
  const targetCount =
    chosen.length > 0
      ? chosen.length
      : Math.min(
          items.hasNextPage ? countOf(summary, issue) : openRows.length,
          ERKHET_LIMITS.maxApply,
        );
  const baseColumns = kind === 'CUSTOMER' ? CUSTOMER_COLUMNS : PRODUCT_COLUMNS;
  const columns = applying ? [CHECK_COLUMN, ...baseColumns] : baseColumns;
  const running = Boolean(state?.active) || actions.start.isPending || actions.startFull.isPending;

  const start = () =>
    void action.run(async () => {
      await actions.start.mutateAsync();
      toast.success(t('erkhet.started'));
    });
  const apply = async (chosenValues?: ErkhetApplyChosen) => {
    const target = chosen.length > 0 ? { itemIds: chosen.map((row) => row.id) } : { kind, issue };
    const done = await action.run(async () => {
      const result = await actions.apply.mutateAsync({ ...target, ...chosenValues });
      toast.success(t('erkhet.apply.done', { count: result.applied }));
      // ADR-0223: products erxes did not settle took the dialog's category or profile.
      if (result.fallback > 0) toast.info(t('erkhet.apply.fallback', { count: result.fallback }));
      if (result.stale + result.refused > 0) {
        toast.warning(t('erkhet.apply.left', { stale: result.stale, refused: result.refused }));
      }
    });
    if (done) {
      setConfirming(false);
      setTicked(new Set());
    }
  };

  const applyAll = async () => {
    const done = await action.run(async () => {
      await actions.startFull.mutateAsync();
      toast.success(t('erkhet.applyAll.startedFull'));
    });
    if (done) setConfirmingAll(false);
  };
  const auto = latest?.summary?.auto;
  const details = latest?.summary?.details;

  return (
    <div>
      <PageHeader
        title={t('erkhet.title')}
        description={t('erkhet.description')}
        actions={
          <>
            {canSet ? (
              <Button variant="outline" onClick={() => patch({ settings: '1' })}>
                <Settings2 />
                {t('erkhet.settings.open')}
              </Button>
            ) : null}
            {canManage && part === 'check' && latest ? (
              <Button variant="outline" disabled={running} onClick={() => setConfirmingAll(true)}>
                <CheckCheck />
                {t('erkhet.applyAll.button')}
              </Button>
            ) : null}
            {canManage && part === 'check' ? (
              <Button pending={running} disabled={!state?.configured} onClick={start}>
                <RefreshCw />
                {running ? t('erkhet.running') : t('erkhet.start')}
              </Button>
            ) : null}
          </>
        }
      />
      <div className="mb-4">
        <SegmentedControl
          name={t('erkhet.partLabel')}
          options={PARTS}
          value={part}
          label={(value) => t(`erkhet.part.${value}`)}
          onChange={(value) => patch({ part: value === 'check' ? null : value })}
        />
      </div>
      {part === 'check' ? (
        <ProblemAlert
          problem={problemFromError(overview.error ?? items.error) ?? action.problem}
          onRetry={overview.error ? overview.refetch : undefined}
        />
      ) : null}
      {state && !state.configured ? (
        <Alert className="mb-4">
          <AlertDescription>
            {t(canSet ? 'erkhet.notConfigured' : 'erkhet.notConfiguredReader')}
          </AlertDescription>
        </Alert>
      ) : null}
      {part === 'ledger' ? <ErkhetLedgerPanel /> : null}
      {part === 'opening' ? <ErkhetOpeningPanel /> : null}
      {part === 'stock' ? <ErkhetStockPanel /> : null}
      {part === 'check' ? (
        <>
          {state?.failed ? (
            <Alert variant="destructive" className="mb-4">
              <AlertDescription>
                {t('erkhet.failed', {
                  at: formatUbMinute(state.failed.finishedAt ?? state.failed.createdAt),
                  reason: t(`erkhet.failure.${failureKey(state.failed.failure)}`),
                })}
              </AlertDescription>
            </Alert>
          ) : null}

          <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2">
            <SegmentedControl
              name={t('erkhet.kindLabel')}
              options={ERKHET_SYNC_KINDS}
              value={kind}
              label={(value) => t(`erkhet.kind.${value}`)}
              onChange={(value) => patch({ kind: value, issue: null, q: null })}
            />
            <p className="text-sm text-muted-foreground">
              {latest
                ? t(
                    latest.trigger === 'NIGHTLY'
                      ? 'erkhet.checkedNightly'
                      : latest.startedBy
                        ? 'erkhet.checkedBy'
                        : 'erkhet.checkedAt',
                    {
                      at: formatUbMinute(latest.finishedAt ?? latest.createdAt),
                      name: latest.startedBy ?? '',
                    },
                  )
                : state
                  ? t('erkhet.neverChecked')
                  : null}
            </p>
            {auto ? (
              <p className="text-sm text-muted-foreground">
                {auto.failed
                  ? t('erkhet.applyAll.autoFailed')
                  : t('erkhet.applyAll.auto', { applied: auto.applied, left: auto.left })}
              </p>
            ) : null}
            {details ? (
              <p className="text-sm text-muted-foreground">
                {details.failed
                  ? t('erkhet.applyAll.detailsFailed')
                  : t('erkhet.applyAll.details', { ...details })}
              </p>
            ) : null}
          </div>

          {summary ? (
            <dl className="mb-3 grid grid-cols-2 gap-2 @container sm:grid-cols-4">
              <Stat label={t('erkhet.stat.erkhet')} value={summary.erkhet} />
              <Stat label={t(`erkhet.stat.bto.${kind}`)} value={summary.bto} />
              <Stat label={t('erkhet.stat.agreed')} value={summary.agreed} tone="success" />
              <Stat
                label={t('erkhet.stat.differ')}
                value={Object.values(summary.issues).reduce((sum, count) => sum + (count ?? 0), 0)}
                tone="warning"
              />
            </dl>
          ) : null}

          <FilterBar
            end={
              applying && latest ? (
                <Button
                  variant="secondary"
                  disabled={openRows.length === 0 || running}
                  onClick={() => setConfirming(true)}
                >
                  <ArrowLeftRight />
                  {t(`erkhet.apply.button.${applying}`)}
                </Button>
              ) : null
            }
          >
            <SegmentedControl
              name={t('erkhet.issueLabel')}
              options={issues}
              value={issue}
              label={(value) =>
                t('erkhet.issueCount', {
                  issue: t(`erkhet.issue.${value}`),
                  count: formatCount(countOf(summary, value)),
                })
              }
              onChange={(value) => patch({ issue: value })}
            />
            <SearchField
              aria-label={t('common.search')}
              placeholder={t(`erkhet.search.${kind}`)}
              value={q}
              onChange={(event) => patch({ q: event.target.value })}
            />
            <FilterToggle
              label={t('erkhet.openOnly')}
              checked={open}
              onCheckedChange={(checked) => patch({ open: checked ? '1' : null })}
            />
          </FilterBar>
          <p className="mb-2 text-sm text-muted-foreground">{t(`erkhet.issueHelp.${issue}`)}</p>

          <ListCard scroll>
            <ListTable columns={columns}>
              <TableHeader>
                <TableRow>
                  {applying ? (
                    <TableHead>
                      <Checkbox
                        aria-label={t('common.selectAll')}
                        checked={allChosen ? true : chosen.length > 0 ? 'indeterminate' : false}
                        disabled={openRows.length === 0}
                        onCheckedChange={(checked) =>
                          setTicked(
                            checked === true ? new Set(openRows.map((row) => row.id)) : new Set(),
                          )
                        }
                      />
                    </TableHead>
                  ) : null}
                  <TableHead>{t('erkhet.column.erkhetCode')}</TableHead>
                  <TableHead>{t('erkhet.column.erkhetName')}</TableHead>
                  <TableHead>{t('erkhet.column.group')}</TableHead>
                  {kind === 'PRODUCT' ? <TableHead>{t('erkhet.column.barcodes')}</TableHead> : null}
                  {kind === 'PRODUCT' ? (
                    <TableHead className="text-right">{t('erkhet.column.erkhetPrice')}</TableHead>
                  ) : null}
                  <TableHead>{t('erkhet.column.btoCode')}</TableHead>
                  <TableHead>{t('erkhet.column.btoName')}</TableHead>
                  {kind === 'PRODUCT' ? (
                    <TableHead className="text-right">{t('erkhet.column.btoPrice')}</TableHead>
                  ) : null}
                  <TableHead>{t('erkhet.column.status')}</TableHead>
                  <SpacerHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.isPending && latest ? <SkeletonRows columns={columns.length} /> : null}
                {rows.map((row) => (
                  <ItemRow
                    key={row.id}
                    item={row}
                    tick={
                      applying
                        ? {
                            enabled: row.resolution === null,
                            checked: ticked.has(row.id),
                            onChange: (on) => toggle(row.id, on),
                          }
                        : null
                    }
                  />
                ))}
              </TableBody>
            </ListTable>
            {!latest && state ? (
              <EmptyState icon={ArrowLeftRight} title={t('erkhet.emptyNoCheck')} />
            ) : !items.isPending && rows.length === 0 ? (
              <EmptyState
                icon={ArrowLeftRight}
                title={t(q || open ? 'erkhet.emptyFiltered' : 'erkhet.emptyIssue')}
                onClearFilters={q || open ? () => patch({ q: null, open: null }) : undefined}
              />
            ) : null}
            <LoadMore query={items} />
          </ListCard>

          {withChoices(applying) && confirming ? (
            <ErkhetApplyDialog
              action={applying}
              count={targetCount}
              pending={actions.apply.isPending}
              problem={action.problem}
              onSubmit={(values) => void apply(values)}
              onClose={() => setConfirming(false)}
            />
          ) : null}
          {applying && !withChoices(applying) ? (
            <ConfirmDialog
              open={confirming}
              title={t(`erkhet.apply.button.${applying}`)}
              description={t(`erkhet.apply.confirm.${applying}`, { max: ERKHET_LIMITS.maxApply })}
              confirmLabel={t('erkhet.apply.confirmLabel')}
              pending={actions.apply.isPending}
              problem={action.problem}
              onConfirm={() => void apply()}
              onClose={() => setConfirming(false)}
            />
          ) : null}
          <ConfirmDialog
            open={confirmingAll}
            title={t('erkhet.applyAll.button')}
            description={t('erkhet.applyAll.confirmFull')}
            confirmLabel={t('erkhet.apply.confirmLabel')}
            pending={actions.startFull.isPending}
            problem={action.problem}
            onConfirm={() => void applyAll()}
            onClose={() => setConfirmingAll(false)}
          />
        </>
      ) : null}
      {settingsOpen ? <ErkhetSettingsDialog onClose={() => patch({ settings: null })} /> : null}
    </div>
  );
}

function failureKey(failure: ErkhetRun['failure']): FailureKey {
  switch (failure) {
    case 'LOGIN_FAILED':
      return 'loginFailed';
    case 'COMPANY_UNREACHABLE':
      return 'companyUnreachable';
    case 'UNREACHABLE':
      return 'unreachable';
    case 'TIMEOUT':
      return 'timeout';
    case 'NOT_CONFIGURED':
      return 'notConfigured';
    case 'KEY_UNREADABLE':
      return 'keyUnreadable';
    case 'UNEXPECTED_FILE':
      return 'unexpectedFile';
    case 'INTERRUPTED':
      return 'interrupted';
    case 'INTERNAL':
      return 'internal';
    default:
      return 'unexpectedAnswer';
  }
}

function Stat(props: { label: string; value: number; tone?: 'success' | 'warning' }) {
  return (
    <div className="rounded-xl bg-card px-4 py-3 shadow-card ring-1 ring-black/[0.06]">
      <dt className="text-xs text-muted-foreground">{props.label}</dt>
      <dd
        className={
          props.tone === 'success'
            ? 'text-xl font-semibold tabular-nums text-success'
            : props.tone === 'warning' && props.value > 0
              ? 'text-xl font-semibold tabular-nums text-warning'
              : 'text-xl font-semibold tabular-nums'
        }
      >
        {formatCount(props.value)}
      </dd>
    </div>
  );
}

/** A row's tick: only open rows of an issue «Bto-д тааруулах» acts on can be ticked. */
interface RowTick {
  enabled: boolean;
  checked: boolean;
  onChange: (on: boolean) => void;
}

function ItemRow({ item, tick }: { item: ErkhetItem; tick: RowTick | null }) {
  const { t } = useTranslation();
  const link = btoLink(item);
  const product = item.kind === 'PRODUCT';
  return (
    <TableRow data-state={tick?.checked ? 'selected' : undefined}>
      {tick ? (
        <TableCell className="p-0 first:pl-0">
          {/* The whole cell ticks the row (docs/ui.md), in line with the header box. */}
          <label className="flex cursor-pointer items-center py-2.5 pr-3 pl-4">
            <Checkbox
              aria-label={t('common.selectRow', { name: item.erkhetName ?? item.erkhetCode ?? '' })}
              checked={tick.checked}
              disabled={!tick.enabled}
              onCheckedChange={(checked) => tick.onChange(checked === true)}
            />
          </label>
        </TableCell>
      ) : null}
      <TableCell className="tabular-nums">{item.erkhetCode ?? ''}</TableCell>
      <TruncateCell text={item.erkhetName ?? ''} className="font-medium" />
      <TruncateCell text={item.erkhetGroup ?? ''} className="text-muted-foreground" />
      {product ? (
        <TruncateCell text={item.erkhetBarcodes ?? ''} className="text-muted-foreground" />
      ) : null}
      {product ? (
        <TableCell className="text-right tabular-nums">
          {item.erkhetPrice === null ? '' : formatMnt(item.erkhetPrice)}
        </TableCell>
      ) : null}
      <TableCell className="tabular-nums">{item.btoCode ?? ''}</TableCell>
      <TruncateCell text={item.btoName ?? ''}>
        {link && item.btoName ? (
          <Link to={link} className="text-link underline-offset-4 hover:underline">
            {item.btoName}
          </Link>
        ) : undefined}
      </TruncateCell>
      {product ? (
        <TableCell className="text-right tabular-nums">
          {item.btoPrice === null ? '' : formatMnt(item.btoPrice)}
        </TableCell>
      ) : null}
      <TableCell>
        {item.resolution ? (
          <Badge
            variant={
              item.resolution === 'APPLIED'
                ? 'success'
                : item.resolution === 'STALE'
                  ? 'warning'
                  : 'destructive'
            }
          >
            {t(`erkhet.resolution.${item.resolution}`)}
          </Badge>
        ) : null}
      </TableCell>
      <SpacerCell />
    </TableRow>
  );
}
