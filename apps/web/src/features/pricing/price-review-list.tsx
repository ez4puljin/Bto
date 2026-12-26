import { ChevronRight, SquareArrowOutUpRight } from 'lucide-react';
import { Fragment, type MouseEvent, type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { ListTable, SkeletonRows } from '@/components/list';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { type ColumnSpec } from '@/lib/column-layout';
import { formatUbDateTime } from '@/lib/dayjs';
import { formatTugrik, markupPercent } from '@/lib/money';
import { useMediaQuery } from '@/lib/use-media-query';
import { cn } from '@/lib/utils';
import { receiptDeleted, type ReviewGroup, type ReviewItem } from './price-review-groups';

/** Which prices are ticked, and how a tick changes them. */
export interface ReviewPicks {
  picked: ReadonlySet<number>;
  set: (eventIds: readonly number[], on: boolean) => void;
}

/** What a person decides about one waiting price. */
export interface ReviewDecisions {
  accept: (row: ReviewItem) => void;
  change: (row: ReviewItem) => void;
  keep: (row: ReviewItem) => void;
}

/**
 * How the waiting prices lie in the window: `wide` a column for everything, `compact` (a till PC, a
 * small laptop) the reason under the name and the markup under the price, `narrow` (a tablet
 * upright) the answers under the name too, so that they are never off the card's edge.
 */
export type ReviewLayout = 'wide' | 'compact' | 'narrow';
const BELOW_WIDE = '(max-width: 1439px)';
const BELOW_TILL_PC = '(max-width: 1023px)';

/** The percent a price stands above the receipt's price; a price at or under it reads as a warning. */
export function MarkupPercent(props: { cost: string | null; price: string | null }) {
  const percent = markupPercent(props.cost, props.price);
  if (percent === null) return null;
  return (
    <span className={percent.startsWith('+') ? 'text-muted-foreground' : 'text-warning'}>
      {percent}
    </span>
  );
}

/** One waiting price: its tick, product, prices and the three answers; `receipt` and `supplier` are columns of the list by product. */
export function ReviewRow(props: {
  row: ReviewItem;
  picks: ReviewPicks;
  decisions: ReviewDecisions;
  showPurchase: boolean;
  layout: ReviewLayout;
  receipt?: ReactNode;
  supplier?: ReactNode;
}) {
  const { t } = useTranslation();
  const { row, picks, decisions, showPurchase, layout } = props;
  const wide = layout === 'wide';
  const reason = (
    <Badge variant={row.reason === 'PRICE_DECREASE' ? 'warning' : 'outline'}>
      {t(`pricing.reviews.reasons.${row.reason}`)}
    </Badge>
  );
  const markup = <MarkupPercent cost={row.purchasePrice} price={row.currentPrice} />;
  const answers = (
    <div className={cn('flex gap-1', layout === 'narrow' && 'mt-1.5 flex-wrap')}>
      {row.proposedPrice !== null ? (
        <Button size="sm" onClick={() => decisions.accept(row)}>
          {t('pricing.reviews.accept')}
        </Button>
      ) : null}
      <Button size="sm" variant="outline" onClick={() => decisions.change(row)}>
        {t('pricing.reviews.set')}
      </Button>
      <Button size="sm" variant="ghost" onClick={() => decisions.keep(row)}>
        {t('pricing.reviews.keep')}
      </Button>
    </div>
  );
  return (
    <TableRow>
      <TableCell className="w-10">
        <Checkbox
          aria-label={t('common.selectRow', { name: row.sku })}
          checked={picks.picked.has(row.eventId)}
          onCheckedChange={(on) => picks.set([row.eventId], on === true)}
        />
      </TableCell>
      <TableCell className={cn('whitespace-normal', wide ? 'min-w-56' : 'min-w-44')}>
        <Link
          to={`/catalog/products/${row.productId}`}
          className="font-medium underline-offset-4 hover:underline"
        >
          <span className="font-mono text-muted-foreground">{row.sku}</span> {row.name}
        </Link>
        {wide ? null : <div className="mt-1">{reason}</div>}
        {layout === 'narrow' ? answers : null}
      </TableCell>
      {props.receipt}
      {wide ? <TableCell>{reason}</TableCell> : null}
      {props.supplier}
      {showPurchase ? (
        <TableCell className="text-right font-mono">
          {row.purchasePrice === null ? '' : formatTugrik(row.purchasePrice)}
        </TableCell>
      ) : null}
      <TableCell className="text-right font-mono">
        {row.currentPrice === null ? '' : formatTugrik(row.currentPrice)}
        {showPurchase && !wide ? <span className="block text-xs">{markup}</span> : null}
      </TableCell>
      {showPurchase && wide ? (
        <TableCell className="text-right font-mono">{markup}</TableCell>
      ) : null}
      <TableCell className="text-right font-mono font-semibold">
        {row.proposedPrice === null ? '' : formatTugrik(row.proposedPrice)}
        {showPurchase && row.proposedPrice !== null ? (
          <span className="block text-xs font-normal">
            <MarkupPercent cost={row.purchasePrice} price={row.proposedPrice} />
          </span>
        ) : null}
      </TableCell>
      {layout === 'narrow' ? null : <TableCell>{answers}</TableCell>}
    </TableRow>
  );
}

/** The receipt and the moment its price began to wait, for the list by product. */
export function ReceiptCell(props: { row: ReviewItem }) {
  const { t } = useTranslation();
  const { row } = props;
  const number = row.receiptNumber ?? `#${row.receiptId}`;
  const deleted = receiptDeleted(row);
  return (
    <TableCell className="whitespace-nowrap">
      {row.receiptId === null ? null : deleted ? (
        <span className="font-mono font-medium">{number}</span>
      ) : (
        <Link
          to={`/inventory/receipts/${row.receiptId}`}
          className="font-mono font-medium text-primary underline-offset-4 hover:underline"
        >
          {number}
        </Link>
      )}
      <span className="block text-xs text-muted-foreground">
        {deleted
          ? t('pricing.reviews.receipts.deleted')
          : formatUbDateTime(Date.parse(row.createdAt))}
      </span>
    </TableCell>
  );
}

const RECEIPT: ColumnSpec = { key: 'receipt', kind: 'number', width: 11.25 };
const COLUMNS: Record<ReviewLayout, readonly ColumnSpec[]> = {
  wide: [
    { key: 'check', kind: 'check' },
    RECEIPT,
    { key: 'date', kind: 'date' },
    { key: 'supplier', kind: 'text', weight: 3, min: 9 },
    { key: 'receivers', kind: 'text', weight: 2, min: 8 },
    { key: 'warehouses', kind: 'text', weight: 2, min: 7 },
    { key: 'products', kind: 'count', width: 7 },
  ],
  // The date stands under the number and the places under the people.
  compact: [
    { key: 'check', kind: 'check' },
    RECEIPT,
    { key: 'supplier', kind: 'text', weight: 3, min: 8 },
    { key: 'receivers', kind: 'text', weight: 3, min: 8 },
    { key: 'products', kind: 'count', width: 7 },
  ],
  narrow: [
    { key: 'check', kind: 'check' },
    RECEIPT,
    { key: 'supplier', kind: 'text', weight: 3, min: 7 },
    { key: 'receivers', kind: 'text', weight: 3, min: 7 },
    { key: 'products', kind: 'count', width: 4.5 },
  ],
};
const MARKUP: Record<ReviewLayout, ColumnSpec> = {
  wide: { key: 'markup', kind: 'percent', width: 9.5 },
  compact: { key: 'markup', kind: 'percent', width: 9 },
  narrow: { key: 'markup', kind: 'percent', width: 8.25 },
};
/** One array per layout: `ListTable` measures again when it is given another. */
const COLUMNS_WITH_MARKUP: Record<ReviewLayout, readonly ColumnSpec[]> = {
  wide: [...COLUMNS.wide, MARKUP.wide],
  compact: [...COLUMNS.compact, MARKUP.compact],
  narrow: [...COLUMNS.narrow, MARKUP.narrow],
};

/** A click on what a row holds (its box, a link, a button) is that thing's, not the row's; nor is
 * the end of a drag over a text to copy it. */
const onRow = (event: MouseEvent) =>
  !(
    event.target instanceof Element &&
    event.target.closest('a, button, input, label, [role="checkbox"]')
  ) && !window.getSelection()?.toString();

/**
 * The waiting prices by receipt (owner 2026-12-26): a receipt a row, with who took the goods in; a
 * click opens its products under it. A receipt's tick ticks all of its products shown. The only
 * receipt of a whole list (`settled`: nothing more is on its way) stands open.
 */
export function ReviewsByReceipt(props: {
  groups: readonly ReviewGroup[];
  picks: ReviewPicks;
  decisions: ReviewDecisions;
  showPurchase: boolean;
  pending: boolean;
  settled: boolean;
}) {
  const { t } = useTranslation();
  const { groups, picks, showPurchase } = props;
  const belowWide = useMediaQuery(BELOW_WIDE);
  const belowTillPc = useMediaQuery(BELOW_TILL_PC);
  const layout: ReviewLayout = belowTillPc ? 'narrow' : belowWide ? 'compact' : 'wide';
  const wide = layout === 'wide';
  const [toggled, setToggled] = useState<ReadonlyMap<string, boolean>>(new Map());
  const columns = (showPurchase ? COLUMNS_WITH_MARKUP : COLUMNS)[layout];
  const alone = props.settled && groups.length === 1;
  const every = groups.flatMap((group) => group.rows.map((row) => row.eventId));
  const tickOf = (ids: readonly number[]) => {
    const count = ids.filter((id) => picks.picked.has(id)).length;
    return count === 0 ? false : count === ids.length ? true : 'indeterminate';
  };
  return (
    <ListTable columns={columns}>
      <TableHeader>
        <TableRow>
          <TableHead>
            <Checkbox
              aria-label={t('common.selectAll')}
              checked={tickOf(every)}
              onCheckedChange={(on) => picks.set(every, on === true)}
            />
          </TableHead>
          <TableHead>{t('pricing.reviews.fields.receipt')}</TableHead>
          {wide ? <TableHead>{t('pricing.reviews.fields.date')}</TableHead> : null}
          <TableHead>{t('pricing.reviews.fields.supplier')}</TableHead>
          <TableHead>{t('pricing.reviews.receipts.receivers')}</TableHead>
          {wide ? <TableHead>{t('pricing.reviews.receipts.warehouses')}</TableHead> : null}
          <TableHead className="text-right">
            {layout === 'narrow'
              ? t('pricing.reviews.fields.product')
              : t('pricing.reviews.receipts.products')}
          </TableHead>
          {showPurchase ? (
            <TableHead className="text-right">{t('pricing.reviews.fields.markup')}</TableHead>
          ) : null}
        </TableRow>
      </TableHeader>
      <TableBody>
        {props.pending ? <SkeletonRows columns={columns.length} /> : null}
        {groups.map((group) => {
          const open = toggled.get(group.key) ?? alone;
          const flip = () => setToggled((before) => new Map(before).set(group.key, !open));
          const ids = group.rows.map((row) => row.eventId);
          const number =
            group.receiptNumber ??
            (group.receiptId === null ? t('pricing.reviews.receipts.none') : `#${group.receiptId}`);
          const date = group.deleted ? t('pricing.reviews.receipts.deleted') : group.receiptDate;
          return (
            <Fragment key={group.key}>
              <TableRow
                className="cursor-pointer"
                onClick={(event) => {
                  if (onRow(event)) flip();
                }}
              >
                <TableCell className="p-0 first:pl-0">
                  {/* The whole cell ticks the receipt: a click beside the box does not open it. */}
                  <label className="flex min-h-10 cursor-pointer items-center pl-5 touch:min-h-11">
                    <Checkbox
                      aria-label={t('pricing.reviews.receipts.selectReceipt', { number })}
                      checked={tickOf(ids)}
                      onCheckedChange={(on) => picks.set(ids, on === true)}
                    />
                  </label>
                </TableCell>
                <TableCell>
                  <button
                    type="button"
                    aria-expanded={open}
                    className="inline-flex items-center gap-1 rounded align-middle font-mono font-medium text-primary outline-none focus-visible:ring-2 focus-visible:ring-ring touch:min-h-11"
                    onClick={flip}
                  >
                    <ChevronRight
                      aria-hidden
                      className={cn(
                        'size-4 shrink-0 text-muted-foreground transition-transform',
                        open && 'rotate-90',
                      )}
                    />
                    {number}
                  </button>
                  {wide ? null : (
                    <span className="block pl-5 text-xs text-muted-foreground">{date}</span>
                  )}
                </TableCell>
                {wide ? (
                  <TableCell className={group.deleted ? 'text-muted-foreground' : undefined}>
                    {date}
                  </TableCell>
                ) : null}
                <TableCell className="whitespace-normal">{group.supplierName}</TableCell>
                <TableCell className="whitespace-normal">
                  {group.receivers.join(', ')}
                  {wide ? null : (
                    <span className="block text-xs text-muted-foreground">
                      {group.warehouses.join(', ')}
                    </span>
                  )}
                </TableCell>
                {wide ? (
                  <TableCell className="whitespace-normal">{group.warehouses.join(', ')}</TableCell>
                ) : null}
                <TableCell className="text-right font-medium">{group.rows.length}</TableCell>
                {showPurchase ? (
                  <TableCell className="text-right font-mono">
                    <MarkupRange group={group} />
                  </TableCell>
                ) : null}
              </TableRow>
              {open ? (
                <TableRow className="bg-accent/40 hover:bg-accent/40">
                  <TableCell colSpan={columns.length} className="p-0 first:pl-0 last:pr-0">
                    <ReceiptProducts
                      group={group}
                      picks={picks}
                      decisions={props.decisions}
                      showPurchase={showPurchase}
                      layout={layout}
                    />
                  </TableCell>
                </TableRow>
              ) : null}
            </Fragment>
          );
        })}
      </TableBody>
    </ListTable>
  );
}

/** «-3% … +20%»: a receipt's lowest and highest markup, one number when they are the same. */
function MarkupRange(props: { group: ReviewGroup }) {
  const { lowest, highest } = props.group;
  if (!lowest || !highest) return null;
  const low = markupPercent(lowest.purchasePrice, lowest.currentPrice);
  const high = markupPercent(highest.purchasePrice, highest.currentPrice);
  return (
    <>
      <MarkupPercent cost={lowest.purchasePrice} price={lowest.currentPrice} />
      {low !== high ? (
        <>
          <span className="text-muted-foreground"> … </span>
          <MarkupPercent cost={highest.purchasePrice} price={highest.currentPrice} />
        </>
      ) : null}
    </>
  );
}

const SUB_HEAD = 'px-3 pt-2 pb-1 text-left text-xs font-medium text-muted-foreground';

/** An opened receipt's products. Its heads are plain cells: only the list's own head sticks. */
function ReceiptProducts(props: {
  group: ReviewGroup;
  picks: ReviewPicks;
  decisions: ReviewDecisions;
  showPurchase: boolean;
  layout: ReviewLayout;
}) {
  const { t } = useTranslation();
  const { group, showPurchase, layout } = props;
  const wide = layout === 'wide';
  return (
    // As wide as the row above and never wider: its content does not stretch the list's columns.
    <div className={cn('w-0 min-w-full overflow-x-auto pb-2', layout !== 'narrow' && 'pl-6')}>
      {/* On a wide monitor the prices stay near the names they belong to. */}
      <table className="w-full max-w-[84rem] text-sm">
        <thead>
          <tr>
            <th className="w-10" />
            <th className={cn(SUB_HEAD, 'w-full whitespace-normal')}>
              <span className="flex flex-wrap items-center gap-x-3">
                {t('pricing.reviews.fields.product')}
                {group.receiptId !== null && !group.deleted ? (
                  <Link
                    to={`/inventory/receipts/${group.receiptId}`}
                    className="inline-flex items-center gap-1 text-primary underline-offset-4 hover:underline touch:min-h-11"
                  >
                    <SquareArrowOutUpRight aria-hidden className="size-3.5" />
                    {t('pricing.reviews.receipts.open')}
                  </Link>
                ) : null}
              </span>
            </th>
            {wide ? <th className={SUB_HEAD}>{t('pricing.reviews.fields.reason')}</th> : null}
            {showPurchase ? (
              <th className={cn(SUB_HEAD, 'text-right whitespace-nowrap')}>
                {t('pricing.reviews.fields.purchase')}
              </th>
            ) : null}
            <th className={cn(SUB_HEAD, 'text-right whitespace-nowrap')}>
              {t('pricing.reviews.fields.current')}
            </th>
            {showPurchase && wide ? (
              <th className={cn(SUB_HEAD, 'text-right whitespace-nowrap')}>
                {t('pricing.reviews.fields.markup')}
              </th>
            ) : null}
            <th className={cn(SUB_HEAD, 'text-right whitespace-nowrap')}>
              {t('pricing.reviews.fields.proposed')}
            </th>
            {layout === 'narrow' ? null : (
              <th className={SUB_HEAD}>{t('pricing.reviews.fields.actions')}</th>
            )}
          </tr>
        </thead>
        <tbody>
          {group.rows.map((row) => (
            <ReviewRow
              key={row.eventId}
              row={row}
              picks={props.picks}
              decisions={props.decisions}
              showPurchase={showPurchase}
              layout={layout}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}
