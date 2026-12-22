import { addDays, businessDate, businessDateTime } from '@tugeel/shared/time';
import { ChevronDown, FileDown, History, ListChecks, PackageOpen, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import {
  EmptyState,
  FilterBar,
  FilterChip,
  ListCard,
  SegmentedControl,
  SkeletonRows,
} from '@/components/list';
import { NativeSelect } from '@/components/native-select';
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
import { Table, TableBody } from '@/components/ui/table';
import { useCompanyName } from '@/features/company/api';
import { DateRangeFilter } from '@/features/finance/date-range-filter';
import { saveBlob } from '@/lib/download';
import { problemFromError } from '@/lib/problem';
import { useSetParam } from '@/lib/search-params';
import { toast } from '@/lib/toast';
import { useDebounced } from '@/lib/use-debounced';
import {
  type ReceivedPdf,
  type ReceivedReceipt,
  useReceivedProducts,
  useReceivedReceipts,
  useRecordReceivedPdf,
} from './api';
import { useBookOptions } from './books/book-api';
import { idParamOf, idsParam } from './books/book-state';
import logoUrl from './orgil-logo.png';
import { ReceivedProductsHistory } from './received-products-history';
import { receivedProductsPdf } from './received-products-pdf';
import { ReceivedProductsTable } from './received-products-table';
import { ReceivedReceiptsTable } from './received-receipts-table';

const L = 'reports.receivedProducts' as const;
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

const PRICE_FILTERS = ['all', 'reviewed', 'open'] as const;
type PriceFilter = (typeof PRICE_FILTERS)[number];
const VIEWS = ['receipts', 'products'] as const;
type View = (typeof VIEWS)[number];

const inPriceFilter = (receipt: ReceivedReceipt, filter: PriceFilter) =>
  filter === 'all' || (receipt.priceStatus === 'REVIEWED') === (filter === 'reviewed');

/** Everyone who received something in the list, by name. */
function receiversOf(receipts: readonly ReceivedReceipt[]) {
  const names = new Map<number, string>();
  for (const receipt of receipts) {
    for (const receiver of receipt.receivers) names.set(receiver.id, receiver.name);
  }
  return [...names].sort((a, b) => a[1].localeCompare(b[1], 'mn'));
}

/**
 * «Тайлан → Агуулахад буусан бараа» (owner 2026-12-21, 2026-12-23): the receipts of a period, the
 * last 30 days by default, with who received them and where their prices stand; the ticked ones'
 * products, by category with picture, code and warehouse price, become the phone-sized PDF sent
 * to customers. Making it shows its percent and can be stopped; every download is kept.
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
  const priceParam = search.get('price');
  const price = PRICE_FILTERS.find((value) => value === priceParam) ?? 'all';
  const view: View = search.get('view') === 'products' ? 'products' : 'receipts';
  const options = useBookOptions();
  const locations = options.data?.warehouses ?? [];
  const chosen = warehouseIds.map((id) => ({
    id,
    name: locations.find((warehouse) => warehouse.id === id)?.name ?? String(id),
  }));

  const list = useReceivedReceipts(valid ? { from, to, warehouseIds } : null);
  const receipts = useMemo(() => list.data?.receipts ?? [], [list.data]);
  const receivers = useMemo(() => receiversOf(receipts), [receipts]);
  // A person with no receipt in the chosen period leaves the filter, as the select shows.
  const byParam = idParamOf(search, 'by');
  const receiverId = receivers.some(([id]) => id === byParam) ? byParam : undefined;
  const ofReceiver = receipts.filter(
    (receipt) =>
      receiverId === undefined || receipt.receivers.some((item) => item.id === receiverId),
  );
  const shown = ofReceiver.filter((receipt) => inPriceFilter(receipt, price));

  // What is ticked and in sight goes into the PDF: a row a filter hides is left out of it.
  const [ticked, setTicked] = useState<ReadonlySet<number>>(new Set());
  const receiptIds = shown.filter((receipt) => ticked.has(receipt.id)).map((item) => item.id);
  const idsText = receiptIds.join(',');
  const settledIds = useDebounced(idsText, 300);
  const products = useReceivedProducts(
    valid && settledIds ? { from, to, warehouseIds, receiptIds: settledIds } : null,
  );
  const data = idsText && settledIds ? products.data : undefined;
  const ready =
    data !== undefined &&
    settledIds === idsText &&
    !products.isPlaceholderData &&
    !list.isPlaceholderData;

  const company = useCompanyName();
  const [contact, setContact] = useState(readContact);
  const [historyOpen, setHistoryOpen] = useState(false);
  const recordPdf = useRecordReceivedPdf();
  const [percent, setPercent] = useState<number | null>(null);
  const making = useRef<AbortController | null>(null);
  useEffect(() => () => making.current?.abort(), []);

  const tick = (ids: number[], on: boolean) =>
    setTicked((previous) => {
      const next = new Set(previous);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });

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

  const changeContact = (next: { phone: string; name: string }) => {
    setContact(next);
    try {
      localStorage.setItem(CONTACT_KEY, JSON.stringify(next));
    } catch {
      // Storage full or off: the values still serve this list.
    }
  };

  /** The receipts of an earlier PDF, ticked again under its period and locations. */
  const reopen = (pdf: ReceivedPdf) => {
    const next = new URLSearchParams({ from: pdf.from, to: pdf.to });
    for (const warehouse of pdf.warehouses) next.append('w', String(warehouse.id));
    setSearch(next);
    setTicked(new Set(pdf.receipts.map((receipt) => receipt.id)));
    setHistoryOpen(false);
  };

  const download = async () => {
    if (!data || !ready) return;
    const controller = new AbortController();
    making.current = controller;
    setPercent(0);
    try {
      const phone = contact.phone.trim();
      const stamp = businessDateTime(new Date());
      const blob = await receivedProductsPdf({
        report: data,
        logoUrl,
        signal: controller.signal,
        onProgress: setPercent,
        texts: {
          company,
          title: t(`${L}.pdf.title`),
          period: t(`${L}.pdf.period`, { from: dotted(data.from), to: dotted(data.to) }),
          locations: chosen.length
            ? t(`${L}.pdf.locations`, { names: chosen.map((item) => item.name).join(', ') })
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
      controller.signal.throwIfAborted();
      // Into the history first: a file nobody can find there is never handed out.
      await recordPdf.mutateAsync({
        from: data.from,
        to: data.to,
        receiptIds,
        ...(warehouseIds.length ? { warehouseIds } : {}),
        ...(receiverId === undefined ? {} : { receiverId }),
        ...(price === 'all' ? {} : { price }),
      });
      saveBlob(blob, t(`${L}.pdf.fileName`, { from: data.from, to: data.to }));
    } catch {
      if (!controller.signal.aborted) toast.warning(t(`${L}.failed`));
    } finally {
      making.current = null;
      setPercent(null);
    }
  };

  const stop = () => {
    making.current?.abort();
    toast.success(t(`${L}.stopped`));
  };

  const loading = valid && list.isPending;
  return (
    <div>
      <PageHeader
        title={t(`${L}.title`)}
        description={t(`${L}.description`)}
        actions={
          <>
            <Button type="button" variant="outline" onClick={() => setHistoryOpen(true)}>
              <History aria-hidden />
              {t(`${L}.history.open`)}
            </Button>
            <Button
              type="button"
              disabled={!ready || data.products.length === 0 || percent !== null}
              onClick={() => void download()}
            >
              <FileDown aria-hidden />
              {receiptIds.length
                ? t(`${L}.downloadCount`, { count: receiptIds.length })
                : t(`${L}.download`)}
            </Button>
          </>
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
            <Button variant="outline" size="sm" className="rounded-full">
              {chosen.length
                ? t(`${L}.locationsButton`, { count: chosen.length })
                : t(`${L}.allLocations`)}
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
        <NativeSelect
          variant="filter"
          aria-label={t(`${L}.receiver`)}
          value={receiverId ?? ''}
          onChange={(event) => setParam('by', event.target.value)}
        >
          <option value="">{t(`${L}.allReceivers`)}</option>
          {receivers.map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </NativeSelect>
        <SegmentedControl
          name={t(`${L}.priceFilter.label`)}
          options={PRICE_FILTERS}
          value={price}
          label={(value) => {
            const count = ofReceiver.filter((receipt) => inPriceFilter(receipt, value)).length;
            return `${t(`${L}.priceFilter.${value}`)} ${count}`;
          }}
          onChange={(value) => setParam('price', value === 'all' ? '' : value)}
        />
      </FilterBar>
      {chosen.length ? (
        <div className="-mt-1 mb-3 flex flex-wrap items-center gap-2">
          <span className="text-[0.8125rem] text-muted-foreground">
            {t(`${L}.chosenLocations`, { count: chosen.length })}
          </span>
          {chosen.map(({ id, name }) => (
            <FilterChip
              key={id}
              clearLabel={t(`${L}.removeLocation`, { name })}
              onClear={() => setLocations(warehouseIds.filter((item) => item !== id))}
            >
              {name}
            </FilterChip>
          ))}
          {chosen.length > 1 ? (
            <Button variant="ghost" size="sm" onClick={() => setLocations([])}>
              {t(`${L}.clearLocations`)}
            </Button>
          ) : null}
        </div>
      ) : null}
      <section className="mb-3 rounded-xl bg-card px-3 py-2 shadow-card ring-1 ring-black/[0.06]">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <SegmentedControl
            name={t(`${L}.views.label`)}
            options={VIEWS}
            value={view}
            label={(value) =>
              value === 'receipts'
                ? t(`${L}.views.receipts`, { count: shown.length })
                : data
                  ? t(`${L}.views.products`, { count: data.products.length })
                  : t(`${L}.views.productsNone`)
            }
            onChange={(value) => setParam('view', value === 'receipts' ? '' : value)}
          />
          <div className="min-w-44 flex-1">
            <p className="text-sm font-semibold">
              {receiptIds.length
                ? t(`${L}.selected`, { count: receiptIds.length })
                : t(`${L}.nothingSelected`)}
            </p>
            <p className="text-[0.8125rem] text-muted-foreground">
              {receiptIds.length === 0
                ? t(`${L}.nothingSelectedHint`)
                : data
                  ? t(`${L}.summary`, {
                      products: data.products.length,
                      categories: data.categories.length,
                    })
                  : t('common.loading')}
            </p>
          </div>
          <label className="flex items-center gap-2 text-[0.8125rem] text-muted-foreground">
            {t(`${L}.phone`)}
            <Input
              className="h-8.5 w-36 touch:h-11"
              inputMode="tel"
              value={contact.phone}
              maxLength={40}
              onChange={(event) => changeContact({ ...contact, phone: event.target.value })}
            />
          </label>
          <label className="flex items-center gap-2 text-[0.8125rem] text-muted-foreground">
            {t(`${L}.contactName`)}
            <Input
              className="h-8.5 w-56 touch:h-11"
              placeholder={t(`${L}.contactPlaceholder`)}
              value={contact.name}
              maxLength={80}
              onChange={(event) => changeContact({ ...contact, name: event.target.value })}
            />
          </label>
        </div>
        {percent === null ? null : (
          <div className="mt-2 flex items-center gap-3 border-t border-border pt-2">
            <span className="text-[0.8125rem] whitespace-nowrap">{t(`${L}.making`)}</span>
            <div
              role="progressbar"
              aria-label={t(`${L}.making`)}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
              className="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-fill"
            >
              <div
                className="h-full rounded-full bg-primary transition-[width] duration-200"
                style={{ width: `${percent}%` }}
              />
            </div>
            <span className="w-11 text-right font-semibold tabular-nums">{`${percent}%`}</span>
            <Button type="button" variant="outline" size="sm" onClick={stop}>
              <X aria-hidden />
              {t(`${L}.stop`)}
            </Button>
          </div>
        )}
      </section>
      <ProblemAlert problem={problemFromError(list.error)} onRetry={list.refetch} />
      <ProblemAlert problem={problemFromError(products.error)} onRetry={products.refetch} />
      {list.data?.truncated ? (
        <p className="mb-2 text-[0.8125rem] text-warning">{t(`${L}.receiptsTruncated`)}</p>
      ) : null}
      {data?.truncated ? (
        <p className="mb-2 text-[0.8125rem] text-warning">{t(`${L}.truncated`)}</p>
      ) : null}
      <ListCard scroll>
        {loading || (view === 'products' && idsText !== '' && products.isPending) ? (
          <Table>
            <TableBody>
              <SkeletonRows columns={7} />
            </TableBody>
          </Table>
        ) : view === 'products' ? (
          data && data.products.length > 0 ? (
            <ReceivedProductsTable report={data} />
          ) : (
            <EmptyState icon={ListChecks} title={t(`${L}.nothingSelectedHint`)} />
          )
        ) : shown.length > 0 ? (
          <ReceivedReceiptsTable receipts={shown} ticked={ticked} onTick={tick} />
        ) : (
          <EmptyState
            icon={PackageOpen}
            title={receipts.length ? t(`${L}.emptyFiltered`) : t(`${L}.empty`)}
          />
        )}
      </ListCard>
      <ReceivedProductsHistory open={historyOpen} onOpenChange={setHistoryOpen} onReopen={reopen} />
    </div>
  );
}
