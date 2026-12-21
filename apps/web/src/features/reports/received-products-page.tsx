import { addDays, businessDate, businessDateTime } from '@tugeel/shared/time';
import { ChevronDown, FileDown, PackageOpen } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { EmptyState, FilterBar, ListCard, ListTable, SkeletonRows } from '@/components/list';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useCompanyName } from '@/features/company/api';
import { DateRangeFilter } from '@/features/finance/date-range-filter';
import type { ColumnSpec } from '@/lib/column-layout';
import { saveBlob } from '@/lib/download';
import { formatTugrik } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { useSetParam } from '@/lib/search-params';
import { toast } from '@/lib/toast';
import { type ReceivedProductsReport, useReceivedProducts } from './api';
import logoUrl from './orgil-logo.png';
import { receivedProductsPdf } from './received-products-pdf';
import { useBookOptions } from './books/book-api';
import { idsParam } from './books/book-state';

const L = 'reports.receivedProducts';
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** The order phone and its person, kept on this PC for the next list. */
const CONTACT_KEY = 'bto.receivedProducts.contact';

function readContact(): { phone: string; name: string } {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(CONTACT_KEY) ?? '{}');
    if (value && typeof value === 'object') {
      const record = value as Record<string, unknown>;
      return {
        phone: typeof record.phone === 'string' ? record.phone : '',
        name: typeof record.name === 'string' ? record.name : '',
      };
    }
  } catch {
    // An unreadable value: start empty.
  }
  return { phone: '', name: '' };
}

const dotted = (date: string) => date.replaceAll('-', '.');

type ColumnKey = 'picture' | 'code' | 'name' | 'unit' | 'received' | 'price';

const COLUMNS: readonly (ColumnSpec & { key: ColumnKey })[] = [
  { key: 'picture', kind: 'image' },
  { key: 'code', kind: 'code' },
  { key: 'name', kind: 'text', weight: 3, min: 14 },
  { key: 'unit', kind: 'status', drop: 1 },
  { key: 'received', kind: 'date', drop: 2 },
  { key: 'price', kind: 'money' },
];

function ProductsTable(props: { report: ReceivedProductsReport }) {
  const { t } = useTranslation();
  let offset = 0;
  return (
    <ListTable columns={COLUMNS}>
      <TableHeader>
        <TableRow>
          {COLUMNS.map((column) => (
            <TableHead key={column.key} className={column.kind === 'money' ? 'text-right' : ''}>
              {t(`${L}.columns.${column.key}`)}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {props.report.categories.map((category) => {
          const rows = props.report.products.slice(offset, offset + category.count);
          offset += category.count;
          return [
            <TableRow key={`c-${category.id ?? 'none'}`} className="bg-muted/50 font-semibold">
              <TableCell colSpan={COLUMNS.length}>
                {category.name ?? t(`${L}.noCategory`)}
                <span className="ml-2 font-normal text-muted-foreground">
                  {t(`${L}.count`, { count: category.count })}
                </span>
              </TableCell>
            </TableRow>,
            ...rows.map((row) => (
              <TableRow key={row.productId}>
                <TableCell>
                  {row.thumbUrl ? (
                    <img
                      src={row.thumbUrl}
                      alt=""
                      loading="lazy"
                      className="size-8 rounded-md object-contain"
                    />
                  ) : null}
                </TableCell>
                <TableCell className="font-mono">{row.sku}</TableCell>
                <TableCell>{row.name}</TableCell>
                <TableCell>{row.unit ?? ''}</TableCell>
                <TableCell className="font-mono">{row.receivedOn}</TableCell>
                <TableCell className="text-right font-mono whitespace-nowrap">
                  {row.price ? formatTugrik(row.price) : ''}
                </TableCell>
              </TableRow>
            )),
          ];
        })}
      </TableBody>
    </ListTable>
  );
}

/**
 * «Тайлан → Агуулахад буусан бараа» (owner 2026-12-21: «сүүлд авсан орлогоны жагсаалтыг зурагтай
 * үнэ кодтой хамт pdf файл гаргадаг болго», with a sample): the products received in a period by
 * category, with picture, code and warehouse price, and «PDF татах» for the phone-sized list sent
 * to customers with the order phone on its cover. The last 30 days by default.
 */
export function ReceivedProductsPage() {
  const { t } = useTranslation();
  const [search, setSearch] = useSearchParams();
  const setParam = useSetParam();
  const today = businessDate();
  const from = search.get('from') ?? addDays(today, -29);
  const to = search.get('to') ?? today;
  const valid = DATE.test(from) && DATE.test(to) && from <= to;
  const warehouseIds = idsParam(search, 'w');
  const options = useBookOptions();
  const locations = options.data?.warehouses ?? [];
  const chosenNames = warehouseIds.map(
    (id) => locations.find((warehouse) => warehouse.id === id)?.name ?? String(id),
  );
  const report = useReceivedProducts(valid ? { from, to, warehouseIds } : null);
  const setLocations = (ids: number[]) =>
    setSearch(
      (previous) => {
        const next = new URLSearchParams(previous);
        next.delete('w');
        for (const id of ids) next.append('w', String(id));
        return next;
      },
      { replace: true },
    );
  const company = useCompanyName();
  const [contact, setContact] = useState(readContact);
  const [progress, setProgress] = useState<string | null>(null);
  const data = report.data;

  const changeContact = (next: { phone: string; name: string }) => {
    setContact(next);
    try {
      localStorage.setItem(CONTACT_KEY, JSON.stringify(next));
    } catch {
      // Storage full or off: the values still serve this list.
    }
  };

  const download = async () => {
    if (!data) return;
    setProgress(t(`${L}.preparing`));
    try {
      const phone = contact.phone.trim();
      const stamp = businessDateTime(new Date());
      const blob = await receivedProductsPdf({
        report: data,
        logoUrl,
        onProgress: (done, total) => setProgress(t(`${L}.loadingPictures`, { done, total })),
        texts: {
          company,
          title: t(`${L}.pdf.title`),
          period: t(`${L}.pdf.period`, { from: dotted(data.from), to: dotted(data.to) }),
          locations: chosenNames.length
            ? t(`${L}.pdf.locations`, { names: chosenNames.join(', ') })
            : '',
          phoneLabel: t(`${L}.pdf.phoneLabel`),
          phone,
          contact: contact.name.trim(),
          summary: t(`${L}.pdf.summary`, {
            products: data.products.length,
            categories: data.categories.length,
          }),
          noCategory: t(`${L}.noCategory`),
          count: (count) => t(`${L}.count`, { count }),
          continued: (name) => t(`${L}.pdf.continued`, { name }),
          code: (sku) => t(`${L}.pdf.code`, { sku }),
          noPrice: t(`${L}.pdf.noPrice`),
          footer: [company, phone ? t(`${L}.pdf.footerPhone`, { phone }) : '', dotted(stamp)]
            .filter(Boolean)
            .join(' · '),
        },
      });
      saveBlob(blob, t(`${L}.pdf.fileName`, { from: data.from, to: data.to }));
    } catch {
      toast.warning(t(`${L}.failed`));
    } finally {
      setProgress(null);
    }
  };

  return (
    <div>
      <PageHeader
        title={t(`${L}.title`)}
        description={t(`${L}.description`)}
        actions={
          <Button
            type="button"
            disabled={!data || data.products.length === 0 || progress !== null}
            onClick={() => void download()}
          >
            <FileDown aria-hidden />
            {progress ?? t(`${L}.download`)}
          </Button>
        }
      />
      <FilterBar>
        <DateRangeFilter
          label={t('reports.common.period')}
          fromLabel={t('reports.common.from')}
          toLabel={t('reports.common.to')}
          from={from}
          to={to}
          onFrom={(value) => setParam('from', value)}
          onTo={(value) => setParam('to', value)}
        />
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm" className="max-w-80">
              <span className="truncate">
                {chosenNames.length
                  ? t(`${L}.pdf.locations`, { names: chosenNames.join(', ') })
                  : t(`${L}.allLocations`)}
              </span>
              <ChevronDown aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-h-96 w-72 overflow-y-auto">
            <DropdownMenuItem onSelect={() => setLocations([])}>
              {t(`${L}.allLocations`)}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            {locations.map((warehouse) => (
              <DropdownMenuCheckboxItem
                key={warehouse.id}
                checked={warehouseIds.includes(warehouse.id)}
                onSelect={(event) => event.preventDefault()}
                onCheckedChange={(checked) =>
                  setLocations(
                    checked
                      ? [...warehouseIds, warehouse.id]
                      : warehouseIds.filter((id) => id !== warehouse.id),
                  )
                }
              >
                {warehouse.name}
              </DropdownMenuCheckboxItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <Input
          className="w-40"
          inputMode="tel"
          aria-label={t(`${L}.phone`)}
          placeholder={t(`${L}.phone`)}
          value={contact.phone}
          maxLength={40}
          onChange={(event) => changeContact({ ...contact, phone: event.target.value })}
        />
        <Input
          className="w-64"
          aria-label={t(`${L}.contactName`)}
          placeholder={t(`${L}.contactName`)}
          value={contact.name}
          maxLength={80}
          onChange={(event) => changeContact({ ...contact, name: event.target.value })}
        />
      </FilterBar>
      <p className="mb-3 text-[0.8125rem] text-muted-foreground">
        {data
          ? t(`${L}.summary`, {
              products: data.products.length,
              categories: data.categories.length,
            })
          : t(`${L}.hint`)}
      </p>
      <ProblemAlert problem={problemFromError(report.error)} onRetry={report.refetch} />
      {data?.truncated ? (
        <p className="mb-2 text-[0.8125rem] text-warning">{t(`${L}.truncated`)}</p>
      ) : null}
      <ListCard scroll>
        {report.isPending && valid ? (
          <Table>
            <TableBody>
              <SkeletonRows columns={6} />
            </TableBody>
          </Table>
        ) : data && data.products.length > 0 ? (
          <ProductsTable report={data} />
        ) : (
          <EmptyState icon={PackageOpen} title={t(`${L}.empty`)} />
        )}
      </ListCard>
    </div>
  );
}
