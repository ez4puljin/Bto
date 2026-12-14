import {
  EXPIRY_CHANNELS,
  EXPIRY_MARKDOWN_STATES,
  type ExpiryMarkdownListRow,
  type ExpiryMarkdownState,
} from '@tugeel/shared/expiry';
import { CalendarClock } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { useHasPermission } from '@/app/auth-context';
import { FilterChoices, FilterSection } from '@/components/filter-panel';
import {
  ChevronHead,
  EmptyState,
  FilterBar,
  LinkRow,
  ListCard,
  ListTable,
  LoadMore,
  SearchField,
  SkeletonRows,
  TruncateCell,
} from '@/components/list';
import { ProblemAlert } from '@/components/problem-alert';
import { Badge } from '@/components/ui/badge';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { FilterHead, FilterRail, FilterSheet } from '@/features/pricing/list-filters';
import type { ColumnSpec } from '@/lib/column-layout';
import { formatUbDateTime } from '@/lib/dayjs';
import { formatQty, formatTugrik } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { type ExpiryMarkdownFilter, useExpiryMarkdowns } from './commerce-api';

const STATE_VARIANT: Record<ExpiryMarkdownState, 'success' | 'secondary' | 'outline'> = {
  ACTIVE: 'success',
  SOLD_OUT: 'secondary',
  STOPPED: 'outline',
};

const inList = <T extends string>(options: readonly T[], value: string | null): T | undefined =>
  options.find((option) => option === value);

/** The record of an approval: the register's own panel, where it is changed or stopped. */
const recordOf = (row: ExpiryMarkdownListRow) => `/inventory/expiry?item=${row.itemId}`;

/**
 * «Хугацаанаас үүссэн» (ADR-0358 #1): the markdowns the expiry register approved, beside the
 * discount programs and read only. A row opens its record, where the approval is changed or
 * stopped. The loss shows only with inventory.costs.manage, the people only with
 * expiry.liability.manage; the api leaves both out otherwise.
 */
export function ExpiryMarkdownsTab() {
  const { t } = useTranslation();
  const costs = useHasPermission('inventory.costs.manage');
  const liability = useHasPermission('expiry.liability.manage');
  const [params, setParams] = useSearchParams();
  const state = inList(EXPIRY_MARKDOWN_STATES, params.get('state'));
  const channel = inList(EXPIRY_CHANNELS, params.get('channel'));
  const q = params.get('q') ?? '';
  const [search, setSearch] = useState(q);
  const filter: ExpiryMarkdownFilter = {
    ...(q ? { q } : {}),
    ...(state ? { state } : {}),
    ...(channel ? { channel } : {}),
  };
  const markdowns = useExpiryMarkdowns(filter);
  const rows = markdowns.data?.pages.flatMap((page) => page.data) ?? [];
  const setParam = (key: string, value: string | null) =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (value) next.set(key, value);
        else next.delete(key);
        return next;
      },
      { replace: true },
    );
  const filtered = Object.keys(filter).length > 0;
  const clear = () => {
    setSearch('');
    setParams({ tab: 'expiry' }, { replace: true });
  };
  const columns: ColumnSpec[] = [
    { key: 'product', kind: 'text', weight: 3, min: 10.5 },
    { key: 'state', kind: 'status', width: 6.5 },
    { key: 'place', kind: 'text', weight: 2, min: 7 },
    { key: 'price', kind: 'text', weight: 1, min: 7 },
    { key: 'sold', kind: 'text', weight: 1, min: 7 },
    { key: 'left', kind: 'qty' },
    ...(costs ? [{ key: 'loss', kind: 'money' } as const] : []),
    ...(liability ? [{ key: 'people', kind: 'text', weight: 1, min: 6, drop: 1 } as const] : []),
    { key: 'started', kind: 'date', drop: 2 },
    { key: 'chevron', kind: 'chevron' },
  ];
  const head = (className?: string) => (
    <FilterHead
      title={t('expiry.markdowns.panel.title')}
      clearLabel={t('expiry.markdowns.panel.clear')}
      filtered={filtered}
      onClear={clear}
      {...(className ? { className } : {})}
    />
  );
  const sections = (
    <>
      <FilterSection title={t('expiry.markdowns.columns.state')} defaultOpen active={!!state}>
        <FilterChoices
          options={EXPIRY_MARKDOWN_STATES}
          label={(value) => t(`expiry.markdowns.states.${value}`)}
          value={state ?? null}
          onChange={(value) => setParam('state', value)}
        />
      </FilterSection>
      <FilterSection title={t('expiry.markdowns.channel')} defaultOpen active={!!channel}>
        <FilterChoices
          options={EXPIRY_CHANNELS}
          label={(value) => t(`expiry.commerce.channels.${value}`)}
          value={channel ?? null}
          onChange={(value) => setParam('channel', value)}
        />
      </FilterSection>
    </>
  );

  return (
    <div className="flex items-start gap-3">
      <FilterRail label={t('expiry.markdowns.panel.label')}>
        {head()}
        {sections}
      </FilterRail>
      <div className="min-w-0 flex-1">
        <p className="mb-2 text-sm text-muted-foreground">{t('expiry.markdowns.intro')}</p>
        <FilterBar>
          <SearchField
            className="sm:w-60"
            aria-label={t('common.search')}
            placeholder={t('expiry.markdowns.search')}
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setParam('q', event.target.value.trim() || null);
            }}
          />
          <FilterSheet
            label={t('expiry.markdowns.panel.label')}
            title={t('expiry.markdowns.panel.title')}
            count={[state, channel].filter(Boolean).length}
          >
            {/* The sheet's ✕ stands at the head's end. */}
            {head('pr-12')}
            {sections}
          </FilterSheet>
        </FilterBar>
        <ProblemAlert problem={problemFromError(markdowns.error)} onRetry={markdowns.refetch} />
        <ListCard scroll beside>
          <ListTable columns={columns}>
            <TableHeader>
              <TableRow>
                <TableHead>{t('expiry.markdowns.columns.product')}</TableHead>
                <TableHead>{t('expiry.markdowns.columns.state')}</TableHead>
                <TableHead>{t('expiry.markdowns.columns.place')}</TableHead>
                <TableHead>{t('expiry.markdowns.columns.price')}</TableHead>
                <TableHead>{t('expiry.markdowns.columns.sold')}</TableHead>
                <TableHead>{t('expiry.markdowns.columns.left')}</TableHead>
                {costs ? <TableHead>{t('expiry.markdowns.columns.loss')}</TableHead> : null}
                {liability ? <TableHead>{t('expiry.markdowns.columns.people')}</TableHead> : null}
                <TableHead>{t('expiry.markdowns.columns.started')}</TableHead>
                <ChevronHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {markdowns.isPending ? <SkeletonRows columns={columns.length} /> : null}
              {rows.map((row) => (
                <MarkdownRow key={row.id} row={row} costs={costs} liability={liability} />
              ))}
            </TableBody>
          </ListTable>
          {!markdowns.isPending && rows.length === 0 ? (
            <EmptyState
              icon={CalendarClock}
              title={t('expiry.markdowns.empty')}
              {...(filtered ? { onClearFilters: clear } : {})}
            />
          ) : null}
          <LoadMore query={markdowns} />
        </ListCard>
      </div>
    </div>
  );
}

function MarkdownRow(props: { row: ExpiryMarkdownListRow; costs: boolean; liability: boolean }) {
  const { t } = useTranslation();
  const { row } = props;
  const price =
    row.priceMode === 'ORDINARY' ? t('expiry.buyGet.ordinaryPrice') : formatTugrik(row.unitPrice);
  const bonus =
    row.buyQty && row.freeQty
      ? t('expiry.buyGet.rule', { buy: formatQty(row.buyQty), free: formatQty(row.freeQty) })
      : null;
  const place = row.contextName ?? t(`expiry.commerce.channels.${row.channel}`);
  const people = row.chargeEmployees
    ? row.liableUsers.map((user) => user.fullName).join(', ')
    : row.chargeEmployees === false
      ? t('expiry.markdowns.noCharge')
      : t('common.none');
  return (
    <LinkRow to={recordOf(row)}>
      <TruncateCell text={`${row.product.name} · ${row.product.sku}`}>
        <div className="flex min-w-0 flex-col">
          <Link
            to={recordOf(row)}
            className="truncate font-medium underline-offset-4 hover:underline"
          >
            {row.product.name}
          </Link>
          <span className="truncate text-xs text-muted-foreground">
            {t('expiry.markdowns.expires', { date: row.expiryDate })} · {row.product.sku}
          </span>
        </div>
      </TruncateCell>
      <TableCell>
        <Badge variant={STATE_VARIANT[row.state]}>
          {t(`expiry.markdowns.states.${row.state}`)}
        </Badge>
      </TableCell>
      <TruncateCell
        text={`${place} · ${t(`expiry.commerce.channels.${row.channel}`)}${
          row.warehouseName ? ` · ${row.warehouseName}` : ''
        }`}
      />
      <TableCell>
        <div className="flex flex-col whitespace-nowrap">
          <span>
            {price}
            {row.discountPercent != null ? ` (−${row.discountPercent}%)` : ''}
          </span>
          {bonus ? <span className="text-xs text-muted-foreground">{bonus}</span> : null}
        </div>
      </TableCell>
      <TableCell className="font-mono whitespace-nowrap">
        {formatQty(row.qtySold)} / {formatQty(row.qtyBudget)}
      </TableCell>
      <TableCell className="font-mono">{formatQty(row.qtyAvailable)}</TableCell>
      {props.costs ? (
        <TableCell className="font-mono">
          <div className="flex flex-col whitespace-nowrap">
            <span>{row.lossAmount === null ? t('common.none') : formatTugrik(row.lossAmount)}</span>
            {row.lossUnitPrice ? (
              <span className="text-xs text-muted-foreground">
                {t('expiry.loss.tabUnitPrice', { price: formatTugrik(row.lossUnitPrice) })}
              </span>
            ) : null}
          </div>
        </TableCell>
      ) : null}
      {props.liability ? <TruncateCell text={people} /> : null}
      <TableCell className="font-mono text-xs" title={formatUbDateTime(Date.parse(row.startsAt))}>
        {formatUbDateTime(Date.parse(row.startsAt)).slice(0, 10)}
      </TableCell>
    </LinkRow>
  );
}
