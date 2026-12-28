import { FileText } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, useSearchParams } from 'react-router';
import { FilterBar, FilterChip } from '@/components/list';
import { PageHeader } from '@/components/page-header';
import { Button } from '@/components/ui/button';
import { useSetParam } from '@/lib/search-params';
import { type WarehouseProgress, useWarehouseProgress } from './warehouse-progress-api';
import { documentsHref, PROGRESS_PATH, progressParams } from './warehouse-progress-logic';
import { PeriodPicker, ProgressBody, ReadAt } from './warehouse-progress-page';

const L = 'reports.warehouseProgress' as const;

/** What a report can be of, the first one present naming it; the address' name of each. */
const SUBJECTS = [
  { key: 'supplier', param: 's' },
  { key: 'rep', param: 'rep' },
  { key: 'customer', param: 'c' },
  { key: 'category', param: 'cat' },
] as const;

/**
 * The report behind a row of «Агуулахын борлуулалтын биелэлт» (ADR-0427): one supplier, rep,
 * customer or category with its products, and every row narrows it further.
 */
export function WarehouseProgressReportPage() {
  const { t } = useTranslation();
  const [search] = useSearchParams();
  const setParam = useSetParam();
  const params = progressParams(search);
  const { period, warehouse, supplier, rep, customer, category } = params;
  const progress = useWarehouseProgress({
    period,
    products: true,
    ...(warehouse === undefined ? {} : { warehouseId: warehouse }),
    ...(supplier === undefined ? {} : { supplierId: supplier }),
    ...(rep === undefined ? {} : { repUserId: rep }),
    ...(customer === undefined ? {} : { customerId: customer }),
    ...(category === undefined ? {} : { categoryId: category }),
  });
  const present = SUBJECTS.filter(({ key }) => params[key] !== undefined);
  const subject = present[0];
  if (!subject) return <Navigate to={PROGRESS_PATH} replace />;
  const view = progress.data;
  const nameOf = (key: keyof WarehouseProgress['filter']) => {
    const named = view?.filter[key];
    return named && named.id === params[key] ? named.name : '…';
  };
  const chips = [
    ...present.slice(1).map(({ key, param }) => ({
      param,
      name: nameOf(key),
      text: t(`${L}.report.${key}Chip`, { name: nameOf(key) }),
    })),
    ...(warehouse === undefined
      ? []
      : [
          {
            param: 'w',
            name: nameOf('warehouse'),
            text: t(`${L}.report.warehouse`, { name: nameOf('warehouse') }),
          },
        ]),
  ];
  return (
    <div>
      <PageHeader
        title={nameOf(subject.key)}
        meta={
          <>
            <span className="text-sm font-medium">{t(`${L}.report.${subject.key}`)}</span>
            <ReadAt view={view} />
          </>
        }
        actions={<PeriodPicker value={period} />}
      />
      <FilterBar
        end={
          view ? (
            <Button asChild variant="outline" title={t(`${L}.report.documentsHint`)}>
              <Link to={documentsHref(view, params)}>
                <FileText />
                {t(`${L}.report.documents`)}
              </Link>
            </Button>
          ) : null
        }
      >
        {chips.map((chip) => (
          <FilterChip
            key={chip.param}
            clearLabel={t(`${L}.report.clear`, { name: chip.name })}
            onClear={() => setParam(chip.param, '')}
          >
            {chip.text}
          </FilterChip>
        ))}
      </FilterBar>
      <ProgressBody query={progress} params={params} />
    </div>
  );
}
