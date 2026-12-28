import { SALES_PROGRESS_PERIODS } from '@tugeel/shared/pos';
import { ShoppingBasket } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { EmptyState, SegmentedControl } from '@/components/list';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { Card } from '@/components/ui/card';
import { formatUbTime } from '@/lib/dayjs';
import { problemFromError } from '@/lib/problem';
import { useSetParam } from '@/lib/search-params';
import { cn } from '@/lib/utils';
import { type WarehouseProgress, useWarehouseProgress } from './warehouse-progress-api';
import { ProgressLists } from './warehouse-progress-lists';
import {
  DEFAULT_PERIOD,
  progressParams,
  type ProgressParams,
  warehouseSlots,
} from './warehouse-progress-logic';
import { CategoryCard, ComparisonNote, Headline, WarehouseCards } from './warehouse-progress-parts';

const L = 'reports.warehouseProgress' as const;

/**
 * «Агуулахын борлуулалтын биелэлт» (ADR-0427): the wholesale sales against the same days before,
 * by warehouse and category, the suppliers that grew and fell, the reps and the customers. Every
 * row opens the report behind it.
 */
export function WarehouseProgressPage() {
  const { t } = useTranslation();
  const [search] = useSearchParams();
  const { period, warehouse } = progressParams(search);
  const params: ProgressParams = { period, warehouse };
  const progress = useWarehouseProgress({
    period,
    ...(warehouse === undefined ? {} : { warehouseId: warehouse }),
  });
  return (
    <div>
      <PageHeader
        title={t(`${L}.title`)}
        description={t(`${L}.description`)}
        meta={<ReadAt view={progress.data} />}
        actions={<PeriodPicker value={period} />}
      />
      <ProgressBody query={progress} params={params} />
    </div>
  );
}

export function ReadAt({ view }: { view: WarehouseProgress | undefined }): ReactNode {
  const { t } = useTranslation();
  return view ? (
    <span className="text-sm text-muted-foreground">
      {t(`${L}.at`, { time: formatUbTime(view.at) })}
    </span>
  ) : null;
}

export function PeriodPicker({ value }: { value: ProgressParams['period'] }) {
  const { t } = useTranslation();
  const setParam = useSetParam();
  return (
    <SegmentedControl
      name={t('pos.progress.period')}
      options={SALES_PROGRESS_PERIODS}
      value={value}
      label={(option) => t(`pos.progress.periods.${option}`)}
      onChange={(option) => setParam('period', option === DEFAULT_PERIOD ? '' : option)}
    />
  );
}

/** What the page and the report share: the total, the warehouses, the categories, the lists. */
export function ProgressBody(props: {
  query: ReturnType<typeof useWarehouseProgress>;
  params: ProgressParams;
}) {
  const { t } = useTranslation();
  const setParam = useSetParam();
  const { query, params } = props;
  const view = query.data;
  const nothing = view !== undefined && view.warehouses.length === 0 && view.suppliers.length === 0;
  const slots = warehouseSlots(view?.warehouses ?? []);
  const shown = (view?.warehouses ?? []).filter(
    (row) => params.warehouse === undefined || row.id === params.warehouse,
  );
  return (
    <div className="flex flex-col gap-4">
      <ProblemAlert problem={problemFromError(query.error)} onRetry={query.refetch} />
      {view ? (
        <div
          aria-busy={query.isPlaceholderData}
          className={cn(
            'flex flex-col gap-4 transition-opacity',
            query.isPlaceholderData && 'opacity-60',
          )}
        >
          <ComparisonNote view={view} />
          {nothing ? (
            <Card>
              <EmptyState icon={ShoppingBasket} title={t(`${L}.noSales`)} />
            </Card>
          ) : (
            <>
              <Headline view={view} shown={shown} slots={slots} />
              <WarehouseCards
                view={view}
                slots={slots}
                params={params}
                chosen={params.warehouse}
                onChoose={(id) => setParam('w', id === undefined ? '' : String(id))}
              />
              <CategoryCard view={view} params={params} />
              <ProgressLists view={view} params={params} />
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
