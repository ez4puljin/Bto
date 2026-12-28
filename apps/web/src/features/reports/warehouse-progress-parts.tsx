import { Decimal } from '@tugeel/shared/money';
import { ChevronDown, TrendingDown, TrendingUp, X } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { formatCount, formatTugrik } from '@/lib/money';
import { cn } from '@/lib/utils';
import type {
  WarehouseProgress,
  WarehouseProgressCategory,
  WarehouseProgressFigure as Figure,
  WarehouseProgressWarehouse,
} from './warehouse-progress-api';
import { WarehouseSalesChart } from './warehouse-progress-chart';
import {
  bySize,
  type CategoryGroup,
  categoryGroups,
  changeOf,
  fallen,
  grown,
  progressReportHref,
  type ProgressParams,
  slotColor,
} from './warehouse-progress-logic';
import { NONE, percentChange } from './report-helpers';

const L = 'reports.warehouseProgress' as const;
/** A list shows this many rows before «Бүгдийг харуулах». */
const SHORT_LIST = 10;
/** The categories a warehouse's card lists before the rest fold. */
const CARD_CATEGORIES = 6;

const dotted = (date: string) => date.replaceAll('-', '.');
const rangeText = (from: string, to: string) =>
  from === to ? dotted(from) : `${dotted(from)} – ${dotted(to)}`;

/** A part of `whole` within 0–100, for a bar's width. */
const widthOf = (part: string | Decimal, whole: string | Decimal): string => {
  const all = new Decimal(whole);
  if (all.lte(0)) return '0%';
  return `${Decimal.min(100, Decimal.max(0, new Decimal(part).times(100).div(all))).toFixed(1)}%`;
};

/** «▲ 12.5%», «▼ 4%», «Шинэ» from nothing: never by colour alone. Nothing when Bto cannot compare. */
export function Change({ row, className }: { row: Figure; className?: string }) {
  const { t } = useTranslation();
  const change = changeOf(row);
  if (change === null) return null;
  const base = cn('inline-flex items-baseline gap-1 whitespace-nowrap', className);
  if (change.isZero()) return <span className={cn(base, 'text-muted-foreground')}>{NONE}</span>;
  const up = change.gt(0);
  const percent = percentChange(row.comparable, row.previous);
  const Icon = up ? TrendingUp : TrendingDown;
  return (
    <span className={cn(base, 'font-medium', up ? 'text-success' : 'text-destructive')}>
      <Icon aria-hidden className="size-3.5 self-center" />
      {percent === null ? (
        t(up ? `${L}.new` : 'reports.common.down')
      ) : (
        <>
          <span className="font-mono">{`${percent.abs().toFixed()}%`}</span>
          <span className="sr-only">{t(`reports.common.${up ? 'up' : 'down'}`)}</span>
        </>
      )}
    </span>
  );
}

/** Which days stand against which, or why nothing does. */
export function ComparisonNote({ view }: { view: WarehouseProgress }) {
  const { t } = useTranslation();
  const { comparison, since } = view;
  if (since === null) return null;
  let text: string;
  if (!comparison) text = t(`${L}.noComparison`, { since: dotted(since) });
  else {
    const current = rangeText(comparison.currentFrom, view.to);
    const previous = rangeText(comparison.from, comparison.to);
    if (comparison.currentFrom !== view.from) {
      text = t(`${L}.comparedFrom`, { since: dotted(since), current, previous });
    } else if (comparison.until) {
      text = t(`${L}.comparedUntil`, { current, previous, time: comparison.until });
    } else text = t(`${L}.compared`, { current, previous });
  }
  return <p className="px-1 text-[0.8125rem] text-muted-foreground">{text}</p>;
}

/** The chosen warehouses' total against the days before, and the chart under it. */
export function Headline(props: {
  view: WarehouseProgress;
  shown: readonly WarehouseProgressWarehouse[];
  slots: Map<number, number>;
}) {
  const { t } = useTranslation();
  const { view } = props;
  const { totals } = view;
  const change = changeOf(totals);
  const fulfilled =
    totals.previous !== null && totals.comparable !== null && new Decimal(totals.previous).gt(0)
      ? new Decimal(totals.comparable).times(100).div(totals.previous).toDecimalPlaces(1)
      : null;
  const known = view.suppliers.filter((row) => row.id !== null);
  return (
    <Card>
      <CardContent className="flex flex-col gap-5">
        <dl className="flex flex-wrap items-end gap-x-8 gap-y-4">
          <div>
            <dt className="text-xs text-muted-foreground">{t(`${L}.sales`)}</dt>
            <dd className="flex items-baseline gap-3 font-mono text-[1.75rem] leading-tight font-semibold tracking-tight">
              {formatTugrik(totals.sales)}
              <Change row={totals} className="text-sm" />
            </dd>
          </div>
          {totals.previous !== null && change !== null ? (
            <>
              <Fact label={t(`${L}.previous`)}>{formatTugrik(totals.previous)}</Fact>
              <Fact label={t(`${L}.difference`)}>{signed(change)}</Fact>
            </>
          ) : null}
          {fulfilled !== null ? (
            <Fact label={t(`${L}.fulfilment`)}>
              <span className="flex items-center gap-2">
                {`${fulfilled.toFixed()}%`}
                <span aria-hidden className="h-2 w-24 overflow-hidden rounded-full bg-fill">
                  <span
                    className={cn(
                      'block h-full rounded-full',
                      fulfilled.gte(100) ? 'bg-success' : 'bg-warning',
                    )}
                    style={{ width: widthOf(fulfilled, '100') }}
                  />
                </span>
              </span>
            </Fact>
          ) : null}
          <Fact label={t(`${L}.orders`)}>{formatCount(totals.orders)}</Fact>
          <Fact label={t(`${L}.customersCount`)}>{formatCount(totals.customers)}</Fact>
          {view.comparison && known.length > 1 ? (
            <Fact label={t(`${L}.suppliersMoved`)}>
              <span className="font-sans">
                {t(`${L}.upDown`, { up: grown(known).length, down: fallen(known).length })}
              </span>
            </Fact>
          ) : null}
        </dl>
        {props.shown.length > 0 ? <WarehouseSalesChart {...props} /> : null}
      </CardContent>
    </Card>
  );
}

function Fact(props: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{props.label}</dt>
      <dd className="font-mono text-base font-semibold">{props.children}</dd>
    </div>
  );
}

const signed = (value: Decimal): string =>
  `${value.gt(0) ? '+' : ''}${formatTugrik(value.toFixed(2))}`;

/** One card per warehouse: its sales, the change and its categories; the name chooses it. */
export function WarehouseCards(props: {
  view: WarehouseProgress;
  slots: Map<number, number>;
  params: ProgressParams;
  chosen: number | undefined;
  onChoose: (id: number | undefined) => void;
}) {
  const { t } = useTranslation();
  const { view, chosen } = props;
  const all = view.warehouses.reduce((sum, row) => sum.plus(row.sales), new Decimal(0));
  if (view.warehouses.length === 0) return null;
  return (
    <section aria-label={t(`${L}.warehouses`)} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2 px-1">
        <div>
          <h2 className="text-lg font-semibold">{t(`${L}.warehouses`)}</h2>
          <p className="text-[0.8125rem] text-muted-foreground">{t(`${L}.warehouseHint`)}</p>
        </div>
        {chosen === undefined ? null : (
          <Button variant="outline" size="sm" onClick={() => props.onChoose(undefined)}>
            <X />
            {t(`${L}.clearWarehouse`)}
          </Button>
        )}
      </div>
      <div className="grid items-start gap-4 md:grid-cols-2 xl:grid-cols-3">
        {view.warehouses.map((row) => (
          <WarehouseCard
            key={row.id}
            row={row}
            all={all}
            color={slotColor(props.slots.get(row.id))}
            params={props.params}
            chosen={row.id === chosen}
            faded={chosen !== undefined && row.id !== chosen}
            onChoose={() => props.onChoose(row.id === chosen ? undefined : row.id)}
          />
        ))}
      </div>
    </section>
  );
}

function WarehouseCard(props: {
  row: WarehouseProgressWarehouse;
  all: Decimal;
  color: string;
  params: ProgressParams;
  chosen: boolean;
  faded: boolean;
  onChoose: () => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const { row } = props;
  const categories = bySize(row.categories);
  const shown = open ? categories : categories.slice(0, CARD_CATEGORIES);
  return (
    <Card className={cn(props.chosen && 'ring-2 ring-primary', props.faded && 'opacity-60')}>
      <CardHeader>
        <CardTitle>
          <button
            type="button"
            aria-pressed={props.chosen}
            title={t(`${L}.chooseWarehouse`, { name: row.name })}
            onClick={props.onChoose}
            className="flex items-center gap-2 text-left underline-offset-4 hover:underline touch:min-h-11"
          >
            <span
              aria-hidden
              className="size-2.5 shrink-0 rounded-[3px]"
              style={{ background: props.color }}
            />
            {row.name}
          </button>
        </CardTitle>
        <CardAction>
          <Change row={row} className="text-sm" />
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div>
          <p className="flex items-baseline justify-between gap-3 font-mono">
            <span className="text-xl font-semibold tracking-tight">{formatTugrik(row.sales)}</span>
            <span className="text-sm text-muted-foreground">{widthOf(row.sales, props.all)}</span>
          </p>
          <p className="text-xs text-muted-foreground">
            {t(`${L}.counts`, {
              orders: formatCount(row.orders),
              customers: formatCount(row.customers),
            })}
          </p>
        </div>
        <ul aria-label={`${row.name}: ${t(`${L}.categories`)}`} className="flex flex-col gap-2">
          {shown.map((category) => (
            <li key={category.id ?? 0} className="flex flex-col gap-1">
              <span className="flex items-baseline justify-between gap-2 text-[0.8125rem]">
                <CategoryName category={category} params={{ ...props.params, warehouse: row.id }} />
                <span className="flex shrink-0 items-baseline gap-2">
                  <span className="font-mono">{formatTugrik(category.sales)}</span>
                  <Change row={category} className="w-16 justify-end text-xs" />
                </span>
              </span>
              <Bar width={widthOf(category.sales, row.sales)} color={props.color} />
            </li>
          ))}
        </ul>
        {categories.length > CARD_CATEGORIES ? (
          <Button
            variant="ghost"
            size="sm"
            className="self-start text-link"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            {open ? t(`${L}.less`) : t(`${L}.allCategories`, { count: categories.length })}
          </Button>
        ) : null}
      </CardContent>
    </Card>
  );
}

function Bar(props: { width: string; color?: string }) {
  return (
    <span aria-hidden className="h-1 overflow-hidden rounded-full bg-fill">
      <span
        className="block h-full rounded-full bg-primary/70"
        style={{ width: props.width, ...(props.color ? { background: props.color } : {}) }}
      />
    </span>
  );
}

function CategoryName(props: {
  category: Pick<WarehouseProgressCategory, 'id' | 'name'>;
  params: ProgressParams;
}) {
  const { t } = useTranslation();
  const { id, name } = props.category;
  if (id === null) return <span className="min-w-0 truncate">{t(`${L}.noCategory`)}</span>;
  return (
    <Link
      to={progressReportHref({ ...props.params, category: id })}
      title={name ?? undefined}
      className="min-w-0 truncate underline-offset-4 hover:underline"
    >
      {name}
    </Link>
  );
}

/** Every category group with its change; a group opens to the categories below it. */
export function CategoryCard({
  view,
  params,
}: {
  view: WarehouseProgress;
  params: ProgressParams;
}) {
  const { t } = useTranslation();
  const groups = categoryGroups(view.categories);
  if (groups.length === 0) return null;
  const top = Decimal.max(0, ...groups.map((group) => group.sales));
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t(`${L}.categories`)}</CardTitle>
        <CardDescription>{t(`${L}.byAmount`)}</CardDescription>
      </CardHeader>
      <CardContent>
        <ul aria-label={t(`${L}.categories`)} className="flex flex-col divide-y">
          {groups.map((group) => (
            <GroupRow
              key={group.id ?? 0}
              group={group}
              top={top}
              total={view.totals.sales}
              params={params}
            />
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

function GroupRow(props: {
  group: CategoryGroup;
  top: Decimal;
  total: string;
  params: ProgressParams;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const { group } = props;
  const name = group.name ?? t(`${L}.noCategory`);
  return (
    <li className="py-2 first:pt-0 last:pb-0">
      <div className="flex items-center gap-2">
        {group.children.length > 0 ? (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-expanded={open}
            aria-label={t(`${L}.openGroup`, { name })}
            onClick={() => setOpen(!open)}
          >
            <ChevronDown className={cn('transition-transform', !open && '-rotate-90')} />
          </Button>
        ) : (
          <span aria-hidden className="w-6 shrink-0" />
        )}
        <span className="flex min-w-0 flex-1 flex-col gap-1.5">
          <Amounts row={group} total={props.total}>
            <CategoryName category={group} params={props.params} />
          </Amounts>
          <Bar width={widthOf(group.sales, props.top)} />
        </span>
      </div>
      {open ? (
        <ul className="mt-2 flex flex-col gap-1.5 pl-8">
          {group.children.map((child) => (
            <li key={child.id ?? 0}>
              <Amounts row={child} total={props.total} light>
                <CategoryName category={child} params={props.params} />
              </Amounts>
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}

/** A name with its amount, its share of the whole and its change, in columns that line up. */
function Amounts(props: { row: Figure; total: string; light?: boolean; children: ReactNode }) {
  return (
    <span className="flex items-baseline justify-between gap-3 text-sm">
      <span className={cn('flex min-w-0', !props.light && 'font-medium')}>{props.children}</span>
      <span className="flex shrink-0 items-baseline gap-3 font-mono">
        <span className={cn(!props.light && 'font-semibold')}>{formatTugrik(props.row.sales)}</span>
        <span className="w-12 text-right text-xs text-muted-foreground">
          {widthOf(props.row.sales, props.total)}
        </span>
        <Change row={props.row} className="w-18 justify-end text-xs" />
      </span>
    </span>
  );
}

export interface RankRow extends Figure {
  key: string;
  name: string;
  to?: string | undefined;
  /** A second line under the name (a position, a code, a count). */
  note?: string | undefined;
}

/**
 * A ranked list. `by="amount"` reads the sales with their change; `by="change"` reads how much was
 * gained or lost first, the sales under it.
 */
export function RankCard(props: {
  title: string;
  rows: readonly RankRow[];
  by: 'amount' | 'change';
  empty: string;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const byChange = props.by === 'change';
  const size = (row: RankRow) => (byChange ? (changeOf(row) ?? new Decimal(0)).abs() : row.sales);
  const top = props.rows[0] ? size(props.rows[0]) : '0';
  const shown = open ? props.rows : props.rows.slice(0, SHORT_LIST);
  return (
    <Card>
      <CardHeader>
        <CardTitle>{props.title}</CardTitle>
        <CardDescription>{t(`${L}.${byChange ? 'byDifference' : 'byAmount'}`)}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {props.rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">{props.empty}</p>
        ) : (
          <ol aria-label={props.title} className="flex flex-col divide-y">
            {shown.map((row, index) => (
              <li key={row.key} className="flex items-center gap-3 py-2 first:pt-0 last:pb-0">
                <span className="w-6 shrink-0 text-right font-mono text-sm text-muted-foreground">
                  {index + 1}
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-1">
                  {row.to ? (
                    <Link
                      to={row.to}
                      title={row.name}
                      className="truncate text-sm font-medium underline-offset-4 hover:underline"
                    >
                      {row.name}
                    </Link>
                  ) : (
                    <span className="truncate text-sm font-medium">{row.name}</span>
                  )}
                  {row.note ? (
                    <span className="truncate text-xs text-muted-foreground">{row.note}</span>
                  ) : null}
                  <Bar width={widthOf(size(row), top)} />
                </span>
                <span className="flex shrink-0 flex-col items-end">
                  <span className="font-mono text-sm font-semibold">
                    {byChange ? signed(changeOf(row) ?? new Decimal(0)) : formatTugrik(row.sales)}
                  </span>
                  <span className="flex items-baseline gap-2 text-xs">
                    {byChange ? (
                      <span className="font-mono text-muted-foreground">
                        {new Decimal(row.sales).isZero()
                          ? t(`${L}.stopped`)
                          : formatTugrik(row.sales)}
                      </span>
                    ) : null}
                    <Change row={row} />
                  </span>
                </span>
              </li>
            ))}
          </ol>
        )}
        {props.rows.length > SHORT_LIST ? (
          <Button
            variant="ghost"
            size="sm"
            className="self-start text-link"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            {open ? t(`${L}.less`) : t(`${L}.more`, { count: props.rows.length })}
          </Button>
        ) : null}
      </CardContent>
    </Card>
  );
}
