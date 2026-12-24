import { Decimal } from '@tugeel/shared/money';
import {
  SALES_PROGRESS_PERIODS,
  type SalesProgressPeriod,
  type SalesProgressState,
} from '@tugeel/shared/pos';
import { ImageOff, ShoppingBasket, Target } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { EmptyState, SegmentedControl } from '@/components/list';
import { NativeSelect } from '@/components/native-select';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { Badge } from '@/components/ui/badge';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { formatUbTime } from '@/lib/dayjs';
import { formatQty, formatTugrik } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { useSetParam } from '@/lib/search-params';
import { cn } from '@/lib/utils';
import {
  type SalesProgress,
  type SalesProgressEntry,
  type SalesProgressPlace,
  type SalesProgressProduct,
  useSalesProgress,
  useSalesProgressProducts,
} from './progress-api';
import { CashierRanking } from './progress-cashiers';
import { TillSalesChart } from './progress-chart';
import { shareOf } from './progress-format';

const dotted = (date: string) => date.replaceAll('-', '.');
const percentText = (value: string) => `${new Decimal(value).toFixed()}%`;

const STATE_BADGE = {
  MET: 'success',
  MISSED: 'destructive',
  WAITING: 'outline',
  ON_TRACK: 'success',
  BEHIND: 'warning',
} as const satisfies Record<SalesProgressState, string>;
const STATE_BAR = {
  MET: 'bg-success',
  MISSED: 'bg-destructive',
  WAITING: 'bg-primary',
  ON_TRACK: 'bg-primary',
  BEHIND: 'bg-warning',
} as const satisfies Record<SalesProgressState, string>;
const STATE_TEXT = {
  MET: 'text-success',
  MISSED: 'text-destructive',
  WAITING: '',
  ON_TRACK: '',
  BEHIND: 'text-warning',
} as const satisfies Record<SalesProgressState, string>;

/**
 * «Борлуулалтын биелэлт» (ADR-0394): how far each hall's approved plan got, what the tills sell and
 * the goods in demand by money and by count, for everyone who signs in.
 */
export function SalesProgressPage() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const setParam = useSetParam();
  const period: SalesProgressPeriod =
    SALES_PROGRESS_PERIODS.find((value) => value === params.get('period')) ?? 'TODAY';
  const progress = useSalesProgress(period);
  const view = progress.data;
  return (
    <div>
      <PageHeader
        title={t('pos.progress.title')}
        description={t('pos.progress.description')}
        meta={
          view ? (
            <span className="text-sm text-muted-foreground">
              {t('pos.progress.at', { time: formatUbTime(view.at) })}
            </span>
          ) : null
        }
        actions={
          <SegmentedControl
            name={t('pos.progress.period')}
            options={SALES_PROGRESS_PERIODS}
            value={period}
            label={(value) => t(`pos.progress.periods.${value}`)}
            onChange={(value) => setParam('period', value === 'TODAY' ? '' : value)}
          />
        }
      />
      <div className="flex flex-col gap-4">
        <ProblemAlert problem={problemFromError(progress.error)} onRetry={progress.refetch} />
        {view ? (
          <>
            <Plans view={view} />
            <ChartCard view={view} />
            <CashierRanking view={view} />
          </>
        ) : null}
        <Products period={period} tills={view?.tills ?? []} />
      </div>
    </div>
  );
}

function Plans({ view }: { view: SalesProgress }) {
  const { t } = useTranslation();
  if (view.places.length === 0) {
    return (
      <Card>
        <EmptyState icon={Target} title={t('pos.progress.noPlaces')} />
      </Card>
    );
  }
  return (
    <div className={cn('grid items-start gap-4', view.places.length > 1 && 'lg:grid-cols-2')}>
      {view.places.map((place) => (
        <PlaceCard key={place.tillId} place={place} month={view.month} />
      ))}
    </div>
  );
}

function PlaceCard({ place, month }: { place: SalesProgressPlace; month: string }) {
  const { t } = useTranslation();
  return (
    <Card>
      <CardHeader>
        <CardTitle>{place.name}</CardTitle>
        <CardDescription>{t('pos.progress.planOf', { month: dotted(month) })}</CardDescription>
        {place.total && place.entries.length > 1 ? (
          <CardAction className="text-right">
            <p className="font-mono text-lg font-semibold">{percentText(place.total.percent)}</p>
            <p className="font-mono text-xs text-muted-foreground">
              {t('pos.progress.soldOf', {
                actual: formatTugrik(place.total.actual),
                plan: formatTugrik(place.total.plan),
              })}
            </p>
          </CardAction>
        ) : null}
      </CardHeader>
      <CardContent>
        {place.entries.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('pos.plans.nobody')}</p>
        ) : (
          <ul className="flex flex-col divide-y">
            {place.entries.map((entry) => (
              <li key={entry.userId ?? 0} className="py-4 first:pt-0 last:pb-0">
                <Entry entry={entry} placeName={place.name} />
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

/** One plan: the share sold with a mark where an even pace would stand, and what today must bring. */
function Entry({ entry, placeName }: { entry: SalesProgressEntry; placeName: string }) {
  const { t } = useTranslation();
  const name = entry.name ?? placeName;
  const { plan, percent, state } = entry;
  const head = (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {entry.userId !== null ? <span className="font-medium">{name}</span> : null}
      <span className="text-sm text-muted-foreground">
        {t('pos.plans.days', { from: dotted(entry.from), to: dotted(entry.to) })}
      </span>
      <Badge variant={state ? STATE_BADGE[state] : 'outline'}>
        {t(`pos.progress.states.${state ?? 'NONE'}`)}
      </Badge>
    </div>
  );
  if (plan === null || percent === null || state === null) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        {head}
        <p className="flex items-baseline gap-1.5 text-xs text-muted-foreground">
          {t('pos.plans.actual')}
          <span className="font-mono text-sm font-medium text-foreground">
            {formatTugrik(entry.actual)}
          </span>
        </p>
      </div>
    );
  }
  const filled = Decimal.min(100, percent).toFixed();
  const mark =
    entry.expected === null || new Decimal(entry.expected).lte(0)
      ? null
      : new Decimal(entry.expected).times(100).div(plan).toFixed(2);
  return (
    <div className="@container flex flex-col gap-3">
      {head}
      <div className="flex items-end justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs text-muted-foreground">{t('pos.plans.actual')}</p>
          <p className="font-mono text-2xl leading-tight font-semibold tracking-tight">
            {formatTugrik(entry.actual)}
          </p>
        </div>
        <p
          className={cn(
            'font-mono text-2xl leading-tight font-semibold tracking-tight',
            STATE_TEXT[state],
          )}
        >
          {percentText(percent)}
        </p>
      </div>
      <div className="flex flex-col gap-2">
        <span className="relative">
          <span
            role="progressbar"
            aria-label={t('pos.plans.progressOf', { name })}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={new Decimal(filled).floor().toNumber()}
            className="block h-2.5 overflow-hidden rounded-full bg-fill"
          >
            <span
              className={cn('block h-full rounded-full', STATE_BAR[state])}
              style={{ width: `${filled}%` }}
            />
          </span>
          {mark !== null ? (
            <span
              aria-hidden
              className="absolute -inset-y-1 w-0.5 rounded-full bg-foreground ring-2 ring-card"
              style={{ left: `${mark}%` }}
            />
          ) : null}
        </span>
        <div className="flex flex-wrap justify-between gap-x-4 gap-y-1 text-xs text-muted-foreground">
          {entry.expected !== null ? (
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden className="h-3 w-0.5 rounded-full bg-foreground" />
              {t('pos.progress.expected')}
              <span className="font-mono font-medium text-foreground">
                {formatTugrik(entry.expected)}
              </span>
            </span>
          ) : null}
          <span className="ml-auto inline-flex items-center gap-1.5">
            {t('pos.plans.amount')}
            <span className="font-mono font-medium text-foreground">{formatTugrik(plan)}</span>
          </span>
        </div>
      </div>
      {entry.today !== null || entry.todayNeeded !== null || entry.forecast !== null ? (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 rounded-lg bg-muted/60 px-3 py-2.5 @md:grid-cols-3">
          {entry.today !== null ? (
            <Fact label={t('pos.progress.today')} value={formatTugrik(entry.today)} />
          ) : null}
          {entry.todayNeeded !== null ? (
            <Fact label={t('pos.progress.todayNeeded')} value={formatTugrik(entry.todayNeeded)} />
          ) : null}
          {entry.forecast !== null ? (
            <Fact label={t('pos.plans.forecast')} value={formatTugrik(entry.forecast)} />
          ) : null}
        </dl>
      ) : null}
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 flex-col">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="font-mono text-sm font-medium">{value}</dd>
    </div>
  );
}

function ChartCard({ view }: { view: SalesProgress }) {
  const { t } = useTranslation();
  const title = t('pos.progress.tills');
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>
          {view.from === view.to
            ? t('pos.progress.byHour', { day: dotted(view.from) })
            : t('pos.progress.byDay', { from: dotted(view.from), to: dotted(view.to) })}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {view.tills.length === 0 ? (
          <EmptyState icon={ShoppingBasket} title={t('pos.progress.noSales')} />
        ) : (
          <TillSalesChart view={view} label={title} />
        )}
      </CardContent>
    </Card>
  );
}

/** The goods in demand, by money and by count side by side, at every till or at one. */
function Products(props: { period: SalesProgressPeriod; tills: SalesProgress['tills'] }) {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const setParam = useSetParam();
  const tillId = props.tills.find((till) => String(till.tillId) === params.get('till'))?.tillId;
  const products = useSalesProgressProducts(props.period, tillId ?? null);
  return (
    <section aria-label={t('pos.progress.products')} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2 px-1">
        <h2 className="text-lg font-semibold">{t('pos.progress.products')}</h2>
        {props.tills.length > 1 ? (
          <NativeSelect
            variant="filter"
            aria-label={t('pos.progress.till')}
            value={tillId ?? ''}
            onChange={(event) => setParam('till', event.target.value)}
          >
            <option value="">{t('pos.progress.allTills')}</option>
            {props.tills.map((till) => (
              <option key={till.tillId} value={till.tillId}>
                {till.name}
              </option>
            ))}
          </NativeSelect>
        ) : null}
      </div>
      <ProblemAlert problem={problemFromError(products.error)} onRetry={products.refetch} />
      {products.data ? (
        <div className="grid items-start gap-4 lg:grid-cols-2">
          <ProductCard
            title={t('pos.progress.byAmount')}
            rows={products.data.byAmount}
            measure={(row) => row.net}
            main={(row) => formatTugrik(row.net)}
            second={(row) => `${formatQty(row.qty)} ${row.uomName}`}
          />
          <ProductCard
            title={t('pos.progress.byQty')}
            rows={products.data.byQty}
            measure={(row) => row.qty}
            main={(row) => `${formatQty(row.qty)} ${row.uomName}`}
            second={(row) => formatTugrik(row.net)}
          />
        </div>
      ) : null}
    </section>
  );
}

function ProductCard(props: {
  title: string;
  rows: readonly SalesProgressProduct[];
  /** What the list is ranked by: the bar's length against the first row. */
  measure: (row: SalesProgressProduct) => string;
  main: (row: SalesProgressProduct) => string;
  second: (row: SalesProgressProduct) => string;
}) {
  const { t } = useTranslation();
  const top = props.rows[0] ? props.measure(props.rows[0]) : '0';
  return (
    <Card>
      <CardHeader>
        <CardTitle>{props.title}</CardTitle>
      </CardHeader>
      <CardContent>
        {props.rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('pos.progress.noSales')}</p>
        ) : (
          <ol aria-label={props.title} className="flex flex-col divide-y">
            {props.rows.map((row, index) => (
              <li key={row.productId} className="flex items-center gap-3 py-2 first:pt-0 last:pb-0">
                <span className="w-6 shrink-0 text-right font-mono text-sm text-muted-foreground">
                  {index + 1}
                </span>
                {row.thumbUrl ? (
                  <img
                    src={row.thumbUrl}
                    alt=""
                    loading="lazy"
                    className="size-10 shrink-0 rounded-md object-cover"
                  />
                ) : (
                  <span className="flex size-10 shrink-0 items-center justify-center rounded-md bg-muted">
                    <ImageOff className="size-4 text-muted-foreground" />
                  </span>
                )}
                <span className="min-w-0 flex-1">
                  <span className="line-clamp-2 text-sm font-medium">{row.name}</span>
                  <span className="flex items-center gap-2">
                    <span className="shrink-0 font-mono text-xs text-muted-foreground">
                      {row.sku}
                    </span>
                    <span
                      aria-hidden
                      className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-fill"
                    >
                      <span
                        className="block h-full rounded-full bg-primary/70"
                        style={{ width: shareOf(props.measure(row), top) ?? 0 }}
                      />
                    </span>
                  </span>
                </span>
                <span className="shrink-0 text-right font-mono">
                  <span className="block text-sm font-semibold">{props.main(row)}</span>
                  <span className="block text-xs text-muted-foreground">{props.second(row)}</span>
                </span>
              </li>
            ))}
          </ol>
        )}
      </CardContent>
    </Card>
  );
}
