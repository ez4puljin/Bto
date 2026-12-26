import { type components } from '@tugeel/api-client';
import { Decimal } from '@tugeel/shared/money';
import {
  defaultWholeUomId,
  PRICE_REVIEW_REASONS,
  type PriceReviewReason,
} from '@tugeel/shared/pricing';
import { matchesQuery, queryTerms, searchKeys } from '@tugeel/shared/text';
import {
  type InfiniteData,
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { ScanSearch, X } from 'lucide-react';
import { type FormEvent, type ReactNode, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { useApiClient } from '@/app/api-client-context';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { DialogFormFooter, FormField } from '@/components/form';
import {
  EmptyState,
  FilterBar,
  FilterChip,
  ListCard,
  LoadMore,
  SearchField,
  SegmentedControl,
} from '@/components/list';
import { NativeSelect } from '@/components/native-select';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { SelectionBar } from '@/components/selection-bar';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { formatTugrik, markupPercent, priceFromMarkup } from '@/lib/money';
import { problemFromError, unwrap } from '@/lib/problem';
import { useSetParam } from '@/lib/search-params';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { cn } from '@/lib/utils';
import {
  type PriceProfile,
  type ProductPriceView,
  usePriceProfileChoices,
  useProductPrices,
} from './api';
import {
  byMarkup,
  groupReviews,
  REVIEW_SORTS,
  type ReviewItem,
  type ReviewSort,
  sortReviews,
} from './price-review-groups';
import {
  MarkupPercent,
  ReceiptCell,
  type ReviewDecisions,
  type ReviewPicks,
  ReviewRow,
  ReviewsByReceipt,
} from './price-review-list';
import { previewTable, useProfileSummary, useUnitLabel } from './price-views';

const KEY = ['price-reviews'] as const;
const LIST = [...KEY, 'list'] as const;

const isReason = (value: string | null): value is PriceReviewReason =>
  PRICE_REVIEW_REASONS.some((entry) => entry === value);

/** The columns a person narrows the list by, each kept in the URL as `c_<column>`. */
const COLUMN_FILTERS = ['product', 'receipt', 'supplier', 'markup'] as const;
type ColumnFilter = (typeof COLUMN_FILTERS)[number];
const columnParam = (key: ColumnFilter) => `c_${key}`;
const MARKUP_FILTERS = ['loss', 'gain'] as const;
const VIEWS = ['receipts', 'products'] as const;
/** The most prices one «Хэвээр үлдээх» call takes; more go in several calls. */
const KEEP_BATCH = 200;
/** Keeping more than this at once asks first: a kept price leaves the list for good. */
const ASK_ABOVE = 50;
/** How many rows of the list by product are drawn at a time. */
const DRAWN_ROWS = 200;

/** Names are found the way the rest of Bto finds them; codes and numbers as typed. */
const wordsOk = (keys: ReturnType<typeof searchKeys>, filter: string) =>
  !filter.trim() || matchesQuery(keys, queryTerms(filter));
const textOk = (value: string, filter: string) =>
  !filter.trim() || value.toLowerCase().includes(filter.trim().toLowerCase());
/** «loss»: the price stands at or under what the supplier charged; «gain»: above it. */
const markupOk = (row: ReviewItem, filter: string) => {
  if (!filter) return true;
  const percent = markupPercent(row.purchasePrice, row.currentPrice);
  if (percent === null) return false;
  return filter === 'gain' ? percent.startsWith('+') : !percent.startsWith('+');
};

function useReviews(reason: PriceReviewReason | undefined) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: [...LIST, reason ?? null],
    initialPageParam: undefined as number | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/pricing/reviews', {
          params: { query: { reason, cursor: pageParam, limit: 200 } },
          signal,
        }),
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });
}

function usePriceReviewCount(enabled = true) {
  const api = useApiClient();
  return useQuery({
    queryKey: [...KEY, 'count'],
    enabled,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/pricing/reviews/count', { signal })),
    staleTime: 60_000,
  });
}

function useReviewMutations() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  /**
   * An answered price never waits again, so its row leaves the pages already read: reading every
   * page anew after each answer would hold the list for seconds. A page on its way is dropped
   * first (it would bring the old pages back) and asked for again by the list.
   */
  const answered = async (eventIds: readonly number[]) => {
    const gone = new Set(eventIds);
    await queryClient.cancelQueries({
      queryKey: LIST,
      predicate: (query) => query.state.data !== undefined,
    });
    queryClient.setQueriesData<InfiniteData<components['schemas']['PriceReviewPage']>>(
      { queryKey: LIST },
      (list) =>
        list && {
          ...list,
          pages: list.pages.map((page) => ({
            ...page,
            data: page.data.filter((row) => !gone.has(row.eventId)),
          })),
        },
    );
    void queryClient.invalidateQueries({ queryKey: LIST, refetchType: 'none' });
    // The count, the receipts' own statuses and the receiving days' progress are read again.
    void queryClient.invalidateQueries({
      queryKey: KEY,
      predicate: (query) => query.queryKey[1] !== LIST[1],
    });
  };
  /** Refused or cut short: someone else may have answered, so everything is read again. */
  const refused = () => void queryClient.invalidateQueries({ queryKey: KEY });
  return {
    answer: useMutation({
      mutationFn: async ({
        eventId,
        body,
      }: {
        eventId: number;
        body: components['schemas']['PriceReviewAnswerDto'];
      }) => {
        unwrap(
          await api.POST('/api/v1/pricing/reviews/{eventId}', {
            params: { path: { eventId } },
            body,
          }),
        );
      },
      onSuccess: (_, { eventId }) => answered([eventId]),
      onError: refused,
    }),
    keep: useMutation({
      mutationFn: async (eventIds: number[]) => {
        let kept = 0;
        for (let at = 0; at < eventIds.length; at += KEEP_BATCH) {
          const body = { eventIds: eventIds.slice(at, at + KEEP_BATCH) };
          kept += unwrap(await api.POST('/api/v1/pricing/reviews/keep', { body })).kept;
        }
        return { kept };
      },
      onSuccess: (_, eventIds) => answered(eventIds),
      onError: refused,
    }),
  };
}

/**
 * «Үнэ хянах» (ADR-0307): receipt prices that wait for a person — a lower price the supplier's
 * rule proposes, or a product whose supplier has no rule. The clerk takes the proposal, keeps
 * today's price (one or many at once) or sets another warehouse price. They stand by receipt, with
 * who took the goods in, or one product a row (owner 2026-12-26).
 */
export function PriceReviewsPage() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const setParam = useSetParam();
  const reasonParam = params.get('reason');
  const reason = isReason(reasonParam) ? reasonParam : undefined;
  const list = useReviews(reason);
  const count = usePriceReviewCount();
  const rows = useMemo(() => list.data?.pages.flatMap((page) => page.data) ?? [], [list.data]);
  const filters = Object.fromEntries(
    COLUMN_FILTERS.map((key) => [key, params.get(columnParam(key)) ?? '']),
  ) as Record<ColumnFilter, string>;
  const view = params.get('view') === 'products' ? 'products' : 'receipts';
  const byReceipt = view === 'receipts';
  const query = byReceipt ? (params.get('q') ?? '') : '';
  const receiver = byReceipt ? (params.get('receiver') ?? '') : '';
  const sort: ReviewSort = REVIEW_SORTS.find((value) => value === params.get('sort')) ?? 'newest';
  const hasColumnFilters = COLUMN_FILTERS.some((key) => filters[key] !== '');
  const hasFilters = hasColumnFilters || query.trim() !== '' || receiver !== '';
  const searchIndex = useMemo(
    () =>
      new Map(
        rows.map((row) => [
          row.eventId,
          {
            product: searchKeys(row.name, [row.sku]),
            supplier: searchKeys(row.supplierName ?? ''),
            any: searchKeys(`${row.name} ${row.supplierName ?? ''}`, [
              row.sku,
              ...(row.receiptNumber === null ? [] : [row.receiptNumber]),
            ]),
          },
        ]),
      ),
    [rows],
  );
  const matching = rows.filter((row) => {
    const keys = searchIndex.get(row.eventId);
    return (
      keys !== undefined &&
      wordsOk(keys.product, filters.product) &&
      textOk(row.receiptNumber ?? '', filters.receipt) &&
      wordsOk(keys.supplier, filters.supplier) &&
      markupOk(row, filters.markup) &&
      (wordsOk(keys.any, query) || textOk(row.receiptNumber ?? '', query)) &&
      (!receiver || row.receivers.includes(receiver))
    );
  });
  const shown = sortReviews(matching, sort);
  const groups = byReceipt ? groupReviews(shown, sort) : [];
  const receivers = [...new Set(rows.flatMap((row) => row.receivers))].sort((a, b) =>
    a.localeCompare(b, 'mn'),
  );
  // Receipts, filters and orders look through every waiting price, not only the first page.
  const needsAll = byReceipt || hasFilters || sort !== 'newest';
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = list;
  useEffect(() => {
    if (needsAll && hasNextPage && !isFetchingNextPage && !isFetchNextPageError) {
      void fetchNextPage();
    }
  }, [needsAll, hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);
  const mutations = useReviewMutations();
  const action = useAction();
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  const [setting, setSetting] = useState<ReviewItem | null>(null);
  const [asking, setAsking] = useState(false);
  const [drawn, setDrawn] = useState(DRAWN_ROWS);
  const showPurchase = rows.some((row) => row.purchasePrice !== null);
  const shownIds = new Set(shown.map((row) => row.eventId));
  const pickedShown = [...picked].filter((id) => shownIds.has(id));
  const picks: ReviewPicks = {
    picked,
    set: (eventIds, on) =>
      setPicked((previous) => {
        const next = new Set(previous);
        for (const id of eventIds) {
          if (on) next.add(id);
          else next.delete(id);
        }
        return next;
      }),
  };

  const accept = (row: ReviewItem) =>
    void action.run(async () => {
      await mutations.answer.mutateAsync({ eventId: row.eventId, body: { action: 'ACCEPTED' } });
      toast.success(t('pricing.reviews.accepted', { product: row.name }));
    });
  const keep = (eventIds: number[]) =>
    void action.run(async () => {
      const done = await mutations.keep.mutateAsync(eventIds);
      toast.success(t('pricing.reviews.kept', { count: done.kept }));
      picks.set(eventIds, false);
    });
  const decisions: ReviewDecisions = {
    accept,
    change: setSetting,
    keep: (row) => keep([row.eventId]),
  };
  // Every price is read by itself above; the list by product draws them a part at a time.
  const more = {
    hasNextPage:
      (!byReceipt && shown.length > drawn) || (hasNextPage && (!needsAll || isFetchNextPageError)),
    isFetchingNextPage,
    fetchNextPage: () => {
      setDrawn((rowsDrawn) => rowsDrawn + DRAWN_ROWS);
      if (hasNextPage) void fetchNextPage();
    },
  };
  // The other view has its own filters: none may stay behind unseen.
  const changeView = (next: (typeof VIEWS)[number]) => {
    for (const key of ['q', 'receiver', ...COLUMN_FILTERS.map(columnParam)]) {
      if (key !== columnParam('markup')) setParam(key, null);
    }
    setParam('view', next === 'products' ? next : null);
  };

  return (
    <div>
      <PageHeader
        title={t('pricing.reviews.title')}
        description={t('pricing.reviews.description')}
        meta={
          count.data && count.data.total > 0 ? (
            <span className="font-medium text-warning">
              {t('pricing.reviews.waiting', { count: count.data.total })}
            </span>
          ) : undefined
        }
      />
      <FilterBar>
        <SegmentedControl
          options={VIEWS}
          value={view}
          name={t('pricing.reviews.view.name')}
          label={(value) => t(`pricing.reviews.view.${value}`)}
          onChange={changeView}
        />
        {byReceipt ? (
          <SearchField
            aria-label={t('pricing.reviews.receipts.search')}
            placeholder={t('pricing.reviews.receipts.search')}
            value={query}
            onChange={(event) => setParam('q', event.target.value)}
          />
        ) : null}
        <NativeSelect
          variant="filter"
          aria-label={t('pricing.reviews.fields.reason')}
          value={reason ?? ''}
          onChange={(event) => setParam('reason', event.target.value)}
        >
          <option value="">{t('pricing.reviews.allReasons')}</option>
          {PRICE_REVIEW_REASONS.map((value) => (
            <option key={value} value={value}>
              {t(`pricing.reviews.reasons.${value}`)}
            </option>
          ))}
        </NativeSelect>
        {byReceipt ? (
          <>
            <NativeSelect
              variant="filter"
              aria-label={t('pricing.reviews.receipts.receivers')}
              value={receiver}
              onChange={(event) => setParam('receiver', event.target.value)}
            >
              <option value="">{t('pricing.reviews.receipts.allReceivers')}</option>
              {receivers.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </NativeSelect>
            {showPurchase ? (
              <NativeSelect
                variant="filter"
                aria-label={t('pricing.reviews.fields.markup')}
                value={filters.markup}
                onChange={(event) => setParam(columnParam('markup'), event.target.value)}
              >
                <option value="">{t('pricing.reviews.receipts.allMarkups')}</option>
                {MARKUP_FILTERS.map((value) => (
                  <option key={value} value={value}>
                    {t(`pricing.reviews.filters.markup.${value}`)}
                  </option>
                ))}
              </NativeSelect>
            ) : null}
          </>
        ) : null}
        <NativeSelect
          variant="filter"
          aria-label={t('pricing.reviews.sort.label')}
          active={sort !== 'newest'}
          value={sort}
          onChange={(event) =>
            setParam('sort', event.target.value === 'newest' ? null : event.target.value)
          }
        >
          {REVIEW_SORTS.filter((value) => showPurchase || !byMarkup(value)).map((value) => (
            <option key={value} value={value}>
              {t(`pricing.reviews.sort.${value}`)}
            </option>
          ))}
        </NativeSelect>
        {byReceipt
          ? (['receipt', 'product', 'supplier'] as const).map((key) =>
              filters[key] ? (
                <FilterChip
                  key={key}
                  clearLabel={t('common.clearFilters')}
                  onClear={() => setParam(columnParam(key), null)}
                >
                  {key === 'receipt'
                    ? t('pricing.reviews.receipts.chip', { number: filters.receipt })
                    : filters[key]}
                </FilterChip>
              ) : null,
            )
          : null}
        {hasFilters || byReceipt ? (
          <span className="text-sm text-muted-foreground">
            {hasNextPage
              ? t('pricing.reviews.filters.loading')
              : byReceipt
                ? t('pricing.reviews.receipts.shown', {
                    receipts: groups.length,
                    products: shown.length,
                  })
                : t('pricing.reviews.filters.shown', { shown: shown.length, total: rows.length })}
          </span>
        ) : null}
      </FilterBar>
      <ProblemAlert problem={action.problem ?? problemFromError(list.error)} />
      <ListCard scroll>
        {byReceipt ? (
          list.isPending || groups.length > 0 ? (
            <ReviewsByReceipt
              groups={groups}
              picks={picks}
              decisions={decisions}
              showPurchase={showPurchase}
              pending={list.isPending}
              settled={!hasNextPage}
            />
          ) : null
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-10">
                  <Checkbox
                    aria-label={t('common.selectAll')}
                    checked={shown.length > 0 && pickedShown.length === shown.length}
                    onCheckedChange={(on) =>
                      picks.set(
                        shown.map((row) => row.eventId),
                        on === true,
                      )
                    }
                  />
                </TableHead>
                <TableHead className="w-full">{t('pricing.reviews.fields.product')}</TableHead>
                <TableHead>{t('pricing.reviews.fields.receipt')}</TableHead>
                <TableHead>{t('pricing.reviews.fields.reason')}</TableHead>
                <TableHead>{t('pricing.reviews.fields.supplier')}</TableHead>
                {showPurchase ? (
                  <TableHead className="text-right">
                    {t('pricing.reviews.fields.purchase')}
                  </TableHead>
                ) : null}
                <TableHead className="text-right">{t('pricing.reviews.fields.current')}</TableHead>
                {showPurchase ? (
                  <TableHead className="text-right">{t('pricing.reviews.fields.markup')}</TableHead>
                ) : null}
                <TableHead className="text-right">{t('pricing.reviews.fields.proposed')}</TableHead>
                <TableHead>{t('pricing.reviews.fields.actions')}</TableHead>
              </TableRow>
              <TableRow>
                <FilterHead>
                  {hasColumnFilters ? (
                    <button
                      type="button"
                      aria-label={t('common.clearFilters')}
                      title={t('common.clearFilters')}
                      className="relative grid size-5 place-items-center rounded-full bg-danger-soft text-destructive touch:after:absolute touch:after:-inset-4"
                      onClick={() => {
                        for (const key of COLUMN_FILTERS) setParam(columnParam(key), null);
                      }}
                    >
                      <X className="size-3" />
                    </button>
                  ) : null}
                </FilterHead>
                <TextFilter
                  label={t('pricing.reviews.fields.product')}
                  value={filters.product}
                  onChange={(value) => setParam(columnParam('product'), value)}
                />
                <TextFilter
                  label={t('pricing.reviews.fields.receipt')}
                  value={filters.receipt}
                  onChange={(value) => setParam(columnParam('receipt'), value)}
                />
                <FilterHead />
                <TextFilter
                  label={t('pricing.reviews.fields.supplier')}
                  value={filters.supplier}
                  onChange={(value) => setParam(columnParam('supplier'), value)}
                />
                {showPurchase ? <FilterHead /> : null}
                <FilterHead />
                {showPurchase ? (
                  <FilterHead>
                    <NativeSelect
                      variant="filter"
                      className="h-7 w-full pl-2 text-xs touch:h-11"
                      aria-label={t('pricing.reviews.filters.column', {
                        column: t('pricing.reviews.fields.markup'),
                      })}
                      value={filters.markup}
                      onChange={(event) => setParam(columnParam('markup'), event.target.value)}
                    >
                      <option value="">{t('common.all')}</option>
                      {MARKUP_FILTERS.map((value) => (
                        <option key={value} value={value}>
                          {t(`pricing.reviews.filters.markup.${value}`)}
                        </option>
                      ))}
                    </NativeSelect>
                  </FilterHead>
                ) : null}
                <FilterHead />
                <FilterHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.slice(0, drawn).map((row) => (
                <ReviewRow
                  key={row.eventId}
                  row={row}
                  picks={picks}
                  decisions={decisions}
                  showPurchase={showPurchase}
                  layout="wide"
                  receipt={<ReceiptCell row={row} />}
                  supplier={
                    <TableCell className="min-w-32 whitespace-normal">
                      {row.supplierName ?? ''}
                    </TableCell>
                  }
                />
              ))}
            </TableBody>
          </Table>
        )}
        {!list.isPending && rows.length === 0 ? (
          <EmptyState
            icon={ScanSearch}
            title={t('pricing.reviews.empty')}
            action={
              <p className="text-sm text-muted-foreground">{t('pricing.reviews.emptyHint')}</p>
            }
          />
        ) : null}
        {rows.length > 0 && shown.length === 0 && !hasNextPage ? (
          <EmptyState icon={ScanSearch} title={t('pricing.reviews.filters.none')} />
        ) : null}
        <LoadMore query={more} />
      </ListCard>
      <SelectionBar count={pickedShown.length} onClear={() => setPicked(new Set())}>
        <Button
          size="sm"
          pending={mutations.keep.isPending}
          onClick={() => (pickedShown.length > ASK_ABOVE ? setAsking(true) : keep(pickedShown))}
        >
          {t('pricing.reviews.keepSelected', { count: pickedShown.length })}
        </Button>
      </SelectionBar>
      <ConfirmDialog
        open={asking}
        variant="default"
        title={t('pricing.reviews.keepMany.title', { count: pickedShown.length })}
        description={t('pricing.reviews.keepMany.description')}
        confirmLabel={t('pricing.reviews.keep')}
        onConfirm={() => {
          setAsking(false);
          keep(pickedShown);
        }}
        onClose={() => setAsking(false)}
      />
      <Dialog open={setting !== null} onOpenChange={(open) => !open && setSetting(null)}>
        {setting ? <SetPriceDialog row={setting} onClose={() => setSetting(null)} /> : null}
      </Dialog>
    </div>
  );
}

/** The second header row: each column's own filter, under the column's name. */
function FilterHead(props: { children?: ReactNode }) {
  return (
    <TableHead className="top-10! h-9 py-1 font-normal normal-case">{props.children}</TableHead>
  );
}

function TextFilter(props: { label: string; value: string; onChange: (value: string) => void }) {
  const { t } = useTranslation();
  return (
    <FilterHead>
      <Input
        aria-label={t('pricing.reviews.filters.column', { column: props.label })}
        placeholder={t('pricing.reviews.filters.placeholder')}
        value={props.value}
        className={cn(
          'h-7 min-w-24 px-1.5 text-xs md:text-xs touch:h-11',
          props.value && 'border-transparent bg-secondary',
        )}
        onChange={(event) => props.onChange(event.target.value)}
      />
    </FilterHead>
  );
}

/** A neutral «BASE» profile is made by a receipt for a product nobody priced: not a real choice. */
const NEUTRAL_PROFILE = /^BASE( \d+)?$/;

/**
 * «Өөр үнэ»: the clerk types the warehouse price by hand (owner 2026-12-10, it is never filled
 * in for them) and chooses the price profile in the same step (owner 2026-12-17): a product
 * without one (no terms, or only the neutral profile a receipt made) cannot be saved until one is
 * chosen. Beside it, with the cost right: the receipt's price and today's price, a percent
 * calculator, and the percent the typed price stands above the receipt's price; on the right,
 * every unit's warehouse and supermarket prices today and with the typed price and profile.
 */
function SetPriceDialog(props: { row: ReviewItem; onClose: () => void }) {
  const { t } = useTranslation();
  const prices = useProductPrices(props.row.productId);
  const profiles = usePriceProfileChoices();
  const loadProblem = problemFromError(prices.error) ?? problemFromError(profiles.error);
  return (
    <DialogContent size="lg" closeLabel={t('common.close')}>
      <DialogHeader>
        <DialogTitle>{t('pricing.reviews.setTitle', { product: props.row.name })}</DialogTitle>
      </DialogHeader>
      <ProblemAlert problem={loadProblem} />
      {prices.data && profiles.data ? (
        <SetPriceForm
          row={props.row}
          view={prices.data}
          profiles={profiles.data.filter(
            (profile) =>
              profile.status !== 'ARCHIVED' &&
              profile.current !== null &&
              !NEUTRAL_PROFILE.test(profile.name),
          )}
          onClose={props.onClose}
        />
      ) : loadProblem ? null : (
        <p className="text-sm text-muted-foreground">{t('common.loading')}</p>
      )}
    </DialogContent>
  );
}

export function SetPriceForm(props: {
  row: ReviewItem;
  view: ProductPriceView;
  profiles: readonly PriceProfile[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const mutations = useReviewMutations();
  const action = useAction();
  const { row, view, profiles } = props;
  const unitLabel = useUnitLabel(view.units);
  const summary = useProfileSummary();
  const current = view.current;
  const hasProfile = current !== null && profiles.some((p) => p.id === current.profileId);
  const [price, setPrice] = useState('');
  const [percent, setPercent] = useState('');
  const [profileId, setProfileId] = useState<number | undefined>(
    hasProfile ? current.profileId : undefined,
  );
  const chosen = profiles.find((profile) => profile.id === profileId);
  const perUnit = t('pricing.reviews.perUnit', { unit: row.baseUomName });
  const cost = row.purchasePrice;
  const fromPercent = priceFromMarkup(cost, percent);
  const typedValid = /^[1-9]\d*$/.test(price);
  // The pack counted as whole, as the server keeps or picks it when it writes the price.
  const whole =
    current?.wholeUomId ??
    defaultWholeUomId(view.units) ??
    view.units.find((unit) => !unit.isBase)?.uomId ??
    null;
  const after = previewTable(view.units, price, chosen?.current ?? null, whole);
  const before = new Map(view.table.map((entry) => [entry.productUnitId, entry]));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!typedValid || profileId === undefined) return;
    void action.run(async () => {
      await mutations.answer.mutateAsync({
        eventId: row.eventId,
        body: { action: 'SET', price: price.trim(), profileId },
      });
      toast.success(t('pricing.reviews.setDone', { product: row.name }));
      props.onClose();
    });
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <p className="text-sm text-muted-foreground">{t('pricing.reviews.setHint')}</p>
      <ProblemAlert problem={action.problem} />
      <div className="grid gap-5 md:grid-cols-[minmax(0,1fr)_18rem] md:items-start">
        <div className="flex min-w-0 flex-col gap-4">
          <dl className="grid grid-cols-2 gap-3 rounded-lg border bg-muted/40 p-3 text-sm">
            {cost !== null ? (
              <div>
                <dt className="text-xs text-muted-foreground">
                  {t('pricing.reviews.fields.purchase')}
                </dt>
                <dd className="font-mono font-medium">
                  {formatTugrik(cost)}
                  <span className="text-xs text-muted-foreground">{perUnit}</span>
                </dd>
              </div>
            ) : null}
            <div>
              <dt className="text-xs text-muted-foreground">
                {t('pricing.reviews.fields.current')}
              </dt>
              <dd className="font-mono font-medium">
                {row.currentPrice === null ? '' : formatTugrik(row.currentPrice)}{' '}
                <span className="text-xs">
                  <MarkupPercent cost={cost} price={row.currentPrice} />
                </span>
              </dd>
            </div>
          </dl>
          {cost !== null ? (
            <div className="grid grid-cols-2 items-end gap-3">
              <FormField label={t('pricing.reviews.calc.percent')} htmlFor="review-percent">
                <Input
                  id="review-percent"
                  inputMode="decimal"
                  value={percent}
                  placeholder="0"
                  onChange={(event) => setPercent(event.target.value.replace(/[^\d.]/g, ''))}
                />
              </FormField>
              <div className="pb-2 text-sm">
                <span className="block text-xs text-muted-foreground">
                  {t('pricing.reviews.calc.result')}
                </span>
                <span className="font-mono font-semibold">
                  {fromPercent === null ? '—' : formatTugrik(fromPercent)}
                </span>
                {fromPercent !== null && row.currentPrice !== null ? (
                  <span className="ml-2 text-xs text-muted-foreground">
                    {t('pricing.reviews.calc.versusCurrent', {
                      price: formatTugrik(row.currentPrice),
                    })}
                  </span>
                ) : null}
              </div>
            </div>
          ) : null}
          <FormField
            label={`${t('pricing.reviews.price')}${perUnit}`}
            htmlFor="review-price"
            hint={
              cost !== null && typedValid ? (
                <span>
                  {t('pricing.reviews.calc.typedMarkup')}{' '}
                  <MarkupPercent cost={cost} price={price} />
                </span>
              ) : undefined
            }
          >
            <Input
              id="review-price"
              inputMode="numeric"
              value={price}
              autoFocus
              onChange={(event) => setPrice(event.target.value.replace(/\D/g, ''))}
            />
          </FormField>
          <FormField
            label={t('pricing.reviews.profile.label')}
            htmlFor="review-profile"
            hint={chosen?.current ? summary(chosen.current) : undefined}
          >
            {profiles.length === 0 ? (
              <p className="text-sm text-warning">{t('pricing.reviews.profile.none')}</p>
            ) : (
              <NativeSelect
                id="review-profile"
                value={profileId === undefined ? '' : String(profileId)}
                aria-invalid={profileId === undefined}
                onChange={(event) => {
                  const id = Number.parseInt(event.target.value, 10);
                  setProfileId(Number.isSafeInteger(id) ? id : undefined);
                }}
              >
                <option value="">{t('pricing.reviews.profile.pick')}</option>
                {profiles.map((profile) => (
                  <option key={profile.id} value={String(profile.id)}>
                    {profile.name}
                  </option>
                ))}
              </NativeSelect>
            )}
          </FormField>
          {!hasProfile ? (
            <p role="alert" className="text-sm text-warning">
              {t('pricing.reviews.profile.missing')}
            </p>
          ) : null}
        </div>
        <section
          aria-label={t('pricing.reviews.change.title')}
          className="flex flex-col gap-2 rounded-xl bg-muted/70 p-3"
        >
          <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
            {t('pricing.reviews.change.title')}
          </h3>
          {current ? (
            <p className="text-xs text-muted-foreground">
              {t('pricing.reviews.profile.now', { name: current.profileName })}
            </p>
          ) : null}
          {after ? (
            <ul className="flex flex-col gap-2">
              {after.map((entry) => {
                const unit = view.units.find((u) => u.productUnitId === entry.unitId);
                const old = before.get(entry.unitId);
                return (
                  <li
                    key={entry.unitId}
                    className="rounded-lg bg-background px-3 py-2 shadow-control ring-1 ring-black/[0.04]"
                  >
                    <div className="text-[0.8125rem] font-medium">
                      {unit ? unitLabel(unit) : null}
                    </div>
                    <dl className="mt-1 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 text-[0.8125rem]">
                      <ChangeRow
                        label={t('pricing.reviews.change.warehouse')}
                        from={old?.wholesale ?? null}
                        to={entry.wholesale.toFixed(0)}
                      />
                      <ChangeRow
                        label={t('pricing.reviews.change.retail')}
                        from={old?.retail ?? null}
                        to={entry.retail.toFixed(0)}
                      />
                      {entry.retailBulk || old?.retailBulk ? (
                        <ChangeRow
                          label={t('pricing.reviews.change.retailBulk')}
                          from={old?.retailBulk ?? null}
                          to={entry.retailBulk?.toFixed(0) ?? null}
                        />
                      ) : null}
                    </dl>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="text-[0.8125rem] text-muted-foreground">
              {t('pricing.reviews.change.empty')}
            </p>
          )}
        </section>
      </div>
      {typedValid && profileId === undefined && profiles.length > 0 ? (
        <p role="alert" className="text-sm text-destructive">
          {t('pricing.reviews.profile.required')}
        </p>
      ) : null}
      <DialogFormFooter
        pending={mutations.answer.isPending}
        disabled={!typedValid || profileId === undefined}
        submitLabel={t('common.save')}
        onCancel={props.onClose}
      />
    </form>
  );
}

/** One price today → with the typed price; a rise or a fall is marked. */
function ChangeRow(props: { label: string; from: string | null; to: string | null }) {
  const from = props.from === null ? null : new Decimal(props.from);
  const to = props.to === null ? null : new Decimal(props.to);
  const tone = from && to ? (to.gt(from) ? 'text-success' : to.lt(from) ? 'text-warning' : '') : '';
  return (
    <>
      <dt className="text-muted-foreground">{props.label}</dt>
      <dd className="text-right font-mono whitespace-nowrap">
        {from ? (
          <span className="text-muted-foreground">{formatTugrik(from.toFixed(0))} → </span>
        ) : null}
        <span className={cn('font-semibold', tone)}>{to ? formatTugrik(to.toFixed(0)) : '—'}</span>
      </dd>
    </>
  );
}
