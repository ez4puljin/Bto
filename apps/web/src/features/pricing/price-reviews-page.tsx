import { type components } from '@tugeel/api-client';
import { PRICE_REVIEW_REASONS, type PriceReviewReason } from '@tugeel/shared/pricing';
import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { ScanSearch } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { useApiClient } from '@/app/api-client-context';
import { DialogFormFooter, FormField } from '@/components/form';
import { EmptyState, FilterBar, ListCard, LoadMore } from '@/components/list';
import { NativeSelect } from '@/components/native-select';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { Badge } from '@/components/ui/badge';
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
import { formatUbDateTime } from '@/lib/dayjs';
import { formatTugrik, markupPercent, priceFromMarkup } from '@/lib/money';
import { problemFromError, unwrap } from '@/lib/problem';
import { useSetParam } from '@/lib/search-params';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';

type ReviewItem = components['schemas']['PriceReviewItem'];
const KEY = ['price-reviews'] as const;

const isReason = (value: string | null): value is PriceReviewReason =>
  PRICE_REVIEW_REASONS.some((entry) => entry === value);

function useReviews(reason: PriceReviewReason | undefined) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: [...KEY, 'list', reason ?? null],
    initialPageParam: undefined as number | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await api.GET('/api/v1/pricing/reviews', {
          params: { query: { reason, cursor: pageParam, limit: 100 } },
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
  const done = () => queryClient.invalidateQueries({ queryKey: KEY });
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
      onSuccess: done,
    }),
    keep: useMutation({
      mutationFn: async (eventIds: number[]) =>
        unwrap(await api.POST('/api/v1/pricing/reviews/keep', { body: { eventIds } })),
      onSuccess: done,
    }),
  };
}

/**
 * «Үнэ хянах» (ADR-0307): receipt prices that wait for a person — a lower price the supplier's
 * rule proposes, or a product whose supplier has no rule. The clerk takes the proposal, keeps
 * today's price (one or many at once) or sets another warehouse price.
 */
export function PriceReviewsPage() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const setParam = useSetParam();
  const reasonParam = params.get('reason');
  const reason = isReason(reasonParam) ? reasonParam : undefined;
  const list = useReviews(reason);
  const count = usePriceReviewCount();
  const rows = list.data?.pages.flatMap((page) => page.data) ?? [];
  const mutations = useReviewMutations();
  const action = useAction();
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  const [setting, setSetting] = useState<ReviewItem | null>(null);
  const showPurchase = rows.some((row) => row.purchasePrice !== null);
  const toggle = (eventId: number) =>
    setPicked((previous) => {
      const next = new Set(previous);
      if (next.has(eventId)) next.delete(eventId);
      else next.add(eventId);
      return next;
    });

  const accept = (row: ReviewItem) =>
    void action.run(async () => {
      await mutations.answer.mutateAsync({ eventId: row.eventId, body: { action: 'ACCEPTED' } });
      toast.success(t('pricing.reviews.accepted', { product: row.name }));
    });
  const keep = (eventIds: number[]) =>
    void action.run(async () => {
      const done = await mutations.keep.mutateAsync(eventIds);
      toast.success(t('pricing.reviews.kept', { count: done.kept }));
      setPicked(new Set());
    });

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
        {picked.size > 0 ? (
          <Button className="ml-auto" variant="outline" onClick={() => keep([...picked])}>
            {t('pricing.reviews.keepSelected', { count: picked.size })}
          </Button>
        ) : null}
      </FilterBar>
      <ProblemAlert problem={action.problem ?? problemFromError(list.error)} />
      <ListCard scroll>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-10">
                <Checkbox
                  aria-label={t('common.selectAll')}
                  checked={rows.length > 0 && picked.size === rows.length}
                  onCheckedChange={(on) =>
                    setPicked(on ? new Set(rows.map((row) => row.eventId)) : new Set())
                  }
                />
              </TableHead>
              <TableHead className="w-full">{t('pricing.reviews.fields.product')}</TableHead>
              <TableHead>{t('pricing.reviews.fields.reason')}</TableHead>
              <TableHead>{t('pricing.reviews.fields.supplier')}</TableHead>
              {showPurchase ? (
                <TableHead className="text-right">{t('pricing.reviews.fields.purchase')}</TableHead>
              ) : null}
              <TableHead className="text-right">{t('pricing.reviews.fields.current')}</TableHead>
              {showPurchase ? (
                <TableHead className="text-right">{t('pricing.reviews.fields.markup')}</TableHead>
              ) : null}
              <TableHead className="text-right">{t('pricing.reviews.fields.proposed')}</TableHead>
              <TableHead>{t('pricing.reviews.fields.actions')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.eventId}>
                <TableCell>
                  <Checkbox
                    aria-label={t('common.selectRow')}
                    checked={picked.has(row.eventId)}
                    onCheckedChange={() => toggle(row.eventId)}
                  />
                </TableCell>
                <TableCell className="min-w-56 whitespace-normal">
                  <Link
                    to={`/catalog/products/${row.productId}`}
                    className="font-medium underline-offset-4 hover:underline"
                  >
                    <span className="font-mono text-muted-foreground">{row.sku}</span> {row.name}
                  </Link>
                  <span className="block text-xs text-muted-foreground">
                    {[row.receiptNumber, formatUbDateTime(Date.parse(row.createdAt))]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </TableCell>
                <TableCell>
                  <Badge variant={row.reason === 'PRICE_DECREASE' ? 'warning' : 'outline'}>
                    {t(`pricing.reviews.reasons.${row.reason}`)}
                  </Badge>
                </TableCell>
                <TableCell className="min-w-32 whitespace-normal">
                  {row.supplierName ?? ''}
                </TableCell>
                {showPurchase ? (
                  <TableCell className="text-right font-mono">
                    {row.purchasePrice === null ? '' : formatTugrik(row.purchasePrice)}
                  </TableCell>
                ) : null}
                <TableCell className="text-right font-mono">
                  {row.currentPrice === null ? '' : formatTugrik(row.currentPrice)}
                </TableCell>
                {showPurchase ? (
                  <TableCell className="text-right font-mono">
                    <MarkupPercent cost={row.purchasePrice} price={row.currentPrice} />
                  </TableCell>
                ) : null}
                <TableCell className="text-right font-mono font-semibold">
                  {row.proposedPrice === null ? '' : formatTugrik(row.proposedPrice)}
                  {showPurchase && row.proposedPrice !== null ? (
                    <span className="block text-xs font-normal">
                      <MarkupPercent cost={row.purchasePrice} price={row.proposedPrice} />
                    </span>
                  ) : null}
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  <div className="flex gap-1">
                    {row.proposedPrice !== null ? (
                      <Button size="sm" onClick={() => accept(row)}>
                        {t('pricing.reviews.accept')}
                      </Button>
                    ) : null}
                    <Button size="sm" variant="outline" onClick={() => setSetting(row)}>
                      {t('pricing.reviews.set')}
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => keep([row.eventId])}>
                      {t('pricing.reviews.keep')}
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {!list.isPending && rows.length === 0 ? (
          <EmptyState
            icon={ScanSearch}
            title={t('pricing.reviews.empty')}
            action={
              <p className="text-sm text-muted-foreground">{t('pricing.reviews.emptyHint')}</p>
            }
          />
        ) : null}
        <LoadMore query={list} />
      </ListCard>
      <Dialog open={setting !== null} onOpenChange={(open) => !open && setSetting(null)}>
        {setting ? <SetPriceDialog row={setting} onClose={() => setSetting(null)} /> : null}
      </Dialog>
    </div>
  );
}

/** The percent a price stands above the receipt's price; a price at or under it reads as a warning. */
function MarkupPercent(props: { cost: string | null; price: string | null }) {
  const percent = markupPercent(props.cost, props.price);
  if (percent === null) return null;
  return (
    <span className={percent.startsWith('+') ? 'text-muted-foreground' : 'text-warning'}>
      {percent}
    </span>
  );
}

/**
 * «Өөр үнэ»: the clerk types the warehouse price by hand (owner 2026-12-10, it is never filled
 * in for them). Beside it, with the cost right: the receipt's price and today's price, a percent
 * calculator (receipt price + N % = what it comes to, next to today's price), and the percent the
 * typed price stands above the receipt's price.
 */
function SetPriceDialog(props: { row: ReviewItem; onClose: () => void }) {
  const { t } = useTranslation();
  const mutations = useReviewMutations();
  const action = useAction();
  const { row } = props;
  const [price, setPrice] = useState('');
  const [percent, setPercent] = useState('');
  const perUnit = t('pricing.reviews.perUnit', { unit: row.baseUomName });
  const cost = row.purchasePrice;
  const fromPercent = priceFromMarkup(cost, percent);
  const typedValid = /^[1-9]\d*$/.test(price);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void action.run(async () => {
      await mutations.answer.mutateAsync({
        eventId: row.eventId,
        body: { action: 'SET', price: price.trim() },
      });
      toast.success(t('pricing.reviews.setDone', { product: row.name }));
      props.onClose();
    });
  };
  return (
    <DialogContent size="sm" closeLabel={t('common.close')}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <DialogHeader>
          <DialogTitle>{t('pricing.reviews.setTitle', { product: row.name })}</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">{t('pricing.reviews.setHint')}</p>
        <ProblemAlert problem={action.problem} />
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
            <dt className="text-xs text-muted-foreground">{t('pricing.reviews.fields.current')}</dt>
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
                {t('pricing.reviews.calc.typedMarkup')} <MarkupPercent cost={cost} price={price} />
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
        <DialogFormFooter
          pending={mutations.answer.isPending}
          disabled={!typedValid}
          submitLabel={t('common.save')}
          onCancel={props.onClose}
        />
      </form>
    </DialogContent>
  );
}
