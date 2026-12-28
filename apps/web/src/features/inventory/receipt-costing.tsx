import { Decimal } from '@tugeel/shared/money';
import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { TableCell } from '@/components/ui/table';
import { formatMnt, formatTugrik } from '@/lib/money';
import { cn } from '@/lib/utils';
import type { ReceiptDetail } from './api';
import { type CostEntry, entryAmount, parseMoney } from './helpers';
import type { PriceColumn } from './receipt-prices';

/**
 * Under a draft line's unit price, when it differs from the receipt posted before: that price and
 * by how many tugriks it went up or down (owner 2026-12-02).
 */
function PreviousUnitPrice(props: { now: Decimal | null; previous: string | null }) {
  const { t } = useTranslation();
  if (props.now === null || props.previous === null) return null;
  const was = new Decimal(props.previous);
  const diff = props.now.minus(was);
  if (diff.isZero()) return null;
  return (
    <span
      className={cn('block text-xs', diff.gt(0) ? 'text-destructive' : 'text-success')}
      title={t('inventory.receipt.form.previousPriceTitle')}
    >
      {t('inventory.receipt.form.previousPrice', {
        price: formatMnt(was.toString()),
        diff: `${diff.gt(0) ? '+' : '-'}${formatMnt(diff.abs().toString())}`,
      })}
    </span>
  );
}

/**
 * Under a posted line's unit price: the product's sale price in Bto for this line's unit and how
 * far it lies above (or below) the price paid (owner 2026-12-28). A price typed for a bag on a line
 * counted in pieces stands out at once: the sale price then lies far below it, in red.
 */
function SystemPrice(props: { paid: Decimal | null; sale: Decimal | null }) {
  const { t } = useTranslation();
  const { paid, sale } = props;
  if (sale === null) return null;
  const percent =
    paid === null || paid.isZero() ? null : sale.minus(paid).dividedBy(paid).times(100);
  return (
    <span
      className="mt-1 flex flex-wrap justify-end gap-x-1.5 font-mono text-xs text-muted-foreground"
      title={t('inventory.receipt.form.systemPriceTitle')}
    >
      <span>{t('inventory.receipt.form.systemPrice', { price: formatMnt(sale.toString()) })}</span>
      {percent === null ? null : (
        <span className={percent.gt(0) ? 'text-success' : 'text-destructive'}>
          {`${percent.gt(0) ? '+' : ''}${percent.toFixed(1)}%`}
        </span>
      )}
    </span>
  );
}

/**
 * The three price cells of a line: «Нэгж үнэ» and «Дүн» (the one typed last is the source, the
 * other shows what it comes to) and «Бонус». Read-only, they show the figures.
 */
export function PriceCells(props: {
  /** «Product (unit)», naming the fields of this line. */
  name: string;
  enteredQty: string;
  entry: CostEntry;
  editable: boolean;
  /** Printed reference is frozen after first costing, even while accounting costs may be revised. */
  referenceEditable?: boolean;
  /** A draft's table lists free goods apart, so it has no «Бонус» cell (ADR-0156). */
  noFreeCell?: boolean;
  /** The price per this line's unit on the receipt posted before (a draft's lines, read-only). */
  previousUnitPrice?: string | null;
  /** The product's sale price in Bto per this line's unit (a posted receipt's lines). */
  salePrice?: Decimal | null;
  onChange?: (patch: Partial<CostEntry>) => void;
  onLeave?: (column: PriceColumn) => void;
  onEnter?: (column: PriceColumn, field: HTMLInputElement) => void;
  onFree?: (free: boolean) => void;
}) {
  const { t } = useTranslation();
  const { entry } = props;
  const amount = entryAmount(entry, props.enteredQty);
  const unitPrice =
    entry.source === 'unitPrice' && amount !== null
      ? new Decimal(parseMoney(entry.value) ?? 0)
      : amount === null || new Decimal(props.enteredQty).isZero()
        ? null
        : amount.dividedBy(props.enteredQty).toDecimalPlaces(2);
  const labels = {
    unitPrice: t('inventory.receipt.form.unitPrice'),
    amount: t('inventory.receipt.form.amount'),
  };
  const none = t('common.none');

  if (!props.editable) {
    return (
      <>
        <TableCell className="text-right font-mono">
          {entry.free ? (
            entry.printedUnitPrice?.trim() ? (
              <span title={t('pricing.settings.printedUnitPrice')}>
                {formatMnt(entry.printedUnitPrice)}
              </span>
            ) : (
              none
            )
          ) : unitPrice === null ? (
            none
          ) : (
            formatMnt(unitPrice.toString())
          )}
          <PreviousUnitPrice
            now={entry.free ? null : unitPrice}
            previous={props.previousUnitPrice ?? null}
          />
          <SystemPrice paid={entry.free ? null : unitPrice} sale={props.salePrice ?? null} />
        </TableCell>
        <TableCell className="text-right font-mono">
          {amount === null ? none : formatMnt(amount.toString())}
        </TableCell>
        {props.noFreeCell ? null : (
          <TableCell>
            {entry.free ? (
              <Badge variant="secondary">{t('inventory.costing.freeGoods')}</Badge>
            ) : null}
          </TableCell>
        )}
      </>
    );
  }

  const field = (column: PriceColumn) => {
    const own = entry.source === column && !entry.free;
    const shown = column === 'amount' ? amount : unitPrice;
    return (
      <Input
        data-cost={column}
        aria-label={`${labels[column]}: ${props.name}`}
        inputMode="decimal"
        autoComplete="off"
        className="ml-auto w-28 text-right font-mono"
        disabled={entry.free}
        value={own ? entry.value : ''}
        placeholder={
          !own && shown !== null && !entry.free ? formatMnt(shown.toString()) : undefined
        }
        onChange={(event) => props.onChange?.({ source: column, value: event.target.value })}
        onBlur={() => props.onLeave?.(column)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter') return;
          event.preventDefault();
          props.onEnter?.(column, event.currentTarget);
        }}
      />
    );
  };
  return (
    <>
      <TableCell className="text-right">
        {entry.free ? (
          <div className="flex flex-col items-end gap-1">
            <Input
              data-cost="unitPrice"
              aria-label={`${t('pricing.settings.printedUnitPrice')}: ${props.name}`}
              inputMode="decimal"
              className="ml-auto w-28 text-right font-mono"
              value={entry.printedUnitPrice ?? ''}
              disabled={!props.referenceEditable}
              onChange={(event) => props.onChange?.({ printedUnitPrice: event.target.value })}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  props.onEnter?.('unitPrice', event.currentTarget);
                }
              }}
            />
            <span className="text-xs text-muted-foreground">
              {t('pricing.settings.printedReferenceShort')}
            </span>
          </div>
        ) : (
          field('unitPrice')
        )}
        <SystemPrice paid={entry.free ? null : unitPrice} sale={props.salePrice ?? null} />
      </TableCell>
      <TableCell className="text-right">
        {field('amount')}
        {/* The line under the unit price, kept free here: the two fields stand level. */}
        {props.salePrice ? <span className="mt-1 block h-4" aria-hidden /> : null}
      </TableCell>
      <TableCell>
        <Switch
          aria-label={`${t('inventory.costing.freeGoods')}: ${props.name}`}
          checked={entry.free}
          onCheckedChange={(checked) => props.onFree?.(checked)}
        />
      </TableCell>
    </>
  );
}

/**
 * The receipt's totals for cost holders, as the server computed them (with the discount and the
 * payable when the note has a discount, ADR-0099 #4). `stacked`: one above the other (a popover).
 */
export function ReceiptTotals({ detail, stacked }: { detail: ReceiptDetail; stacked?: boolean }) {
  const { t } = useTranslation();
  const totals = detail.totals;
  if (!totals || detail.lines.length === 0) return null;
  const discounted = new Decimal(totals.discountTotal).gt(0);
  const rows: [string, string][] = [
    [t('inventory.receipt.form.docTotal'), totals.docTotal],
    ...(discounted
      ? ([
          [t('inventory.receipt.form.discountTotal'), `-${totals.discountTotal}`],
          [t('inventory.receipt.form.netTotal'), totals.netTotal],
        ] as [string, string][])
      : []),
    ...(new Decimal(totals.vatTotal).gt(0)
      ? [[t('inventory.receipt.form.vatTotal'), totals.vatTotal] as [string, string]]
      : []),
    [t('inventory.receipt.form.costTotal'), totals.costTotal],
  ];
  return (
    <div
      className={
        stacked
          ? 'flex flex-col-reverse gap-3'
          : 'flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between'
      }
    >
      <p className="max-w-xl text-[0.8125rem] text-muted-foreground">
        {detail.status === 'DRAFT'
          ? t('inventory.receipt.form.pricedHint', {
              priced: totals.pricedLines,
              count: detail.lines.length,
            })
          : null}
      </p>
      <dl
        aria-label={t('inventory.costing.total')}
        className="grid shrink-0 grid-cols-[auto_auto] gap-x-6 gap-y-1 text-sm"
      >
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="text-right font-mono font-medium">{formatTugrik(value)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
