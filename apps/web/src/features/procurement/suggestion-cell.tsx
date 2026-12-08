import { Decimal } from '@tugeel/shared/money';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { formatQty } from '@/lib/money';
import { cn } from '@/lib/utils';
import type { GridRow } from './api';
import { boxesText } from './order-format';

/** A chart number from a NUMERIC string: geometry only, never arithmetic. */
const plotted = (value: string): number => new Decimal(value).toNumber();

/**
 * «Санал болгох тоо» on the order grid (ADR-0308): the reorder window's suggestion for the product
 * over every location, in its purchase unit. The number opens the figures it stands on: the four
 * sales columns it replaces, the twelve months as a chart, and the basis of the suggestion; with
 * the right to type, «Захиалгад оруулах» puts it in the order cell.
 */
export function SuggestionCell(props: {
  row: GridRow;
  /** The order cell's unit factor: the sales are shown in it, like the stock. */
  factor: string;
  canApply: boolean;
  onApply: (unitId: number, qty: string) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const { row } = props;
  const suggestion = row.suggestion;
  const qty = suggestion ? new Decimal(suggestion.qty) : new Decimal(0);
  const label =
    suggestion === null || qty.isZero()
      ? t('common.none')
      : `${formatQty(suggestion.qty)} ${suggestion.unitName ?? ''}`.trim();
  return (
    <>
      <button
        type="button"
        className={cn(
          'inline-flex min-h-8 items-center justify-end rounded-md px-1.5 font-mono underline decoration-dotted underline-offset-4 hover:bg-accent touch:min-h-11',
          suggestion?.status === 'OUT' && 'font-semibold text-destructive',
          suggestion?.status === 'LOW' && 'font-semibold text-warning',
          (suggestion === null || qty.isZero()) && 'text-muted-foreground',
        )}
        aria-label={t('procurement.suggest.open', { product: row.name, value: label })}
        onClick={() => setOpen(true)}
      >
        {label}
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        {open ? (
          <SuggestionDialog
            row={row}
            factor={props.factor}
            canApply={props.canApply}
            onApply={(unitId, value) => {
              props.onApply(unitId, value);
              setOpen(false);
            }}
            onClose={() => setOpen(false)}
          />
        ) : null}
      </Dialog>
    </>
  );
}

function SuggestionDialog(props: {
  row: GridRow;
  factor: string;
  canApply: boolean;
  onApply: (unitId: number, qty: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { row, factor } = props;
  const suggestion = row.suggestion;
  const unitName = row.units.find((unit) => unit.factor === factor && !unit.isBase)?.name;
  const avg12 = plotted(row.sales.avg12);
  const points = row.months.map((month) => ({
    month: month.month.slice(2).replace('-', '.'),
    qty: plotted(month.qty),
  }));
  const tiles: [string, string][] = [
    [t('procurement.detail.columns.avg12'), boxesText(row.sales.avg12, factor)],
    [t('procurement.detail.columns.avg3'), boxesText(row.sales.avg3, factor)],
    [t('procurement.detail.columns.lastMonth'), boxesText(row.sales.lastMonth, factor)],
    [
      t('procurement.detail.columns.sameMonthLastYear'),
      boxesText(row.sales.sameMonthLastYear, factor),
    ],
  ];
  const basis: [string, string][] = suggestion
    ? [
        [t('procurement.suggest.daily'), formatQty(suggestion.daily)],
        [t('procurement.suggest.available'), formatQty(suggestion.available)],
        [t('procurement.suggest.onTheWay'), formatQty(suggestion.onTheWay)],
        [
          t('procurement.suggest.daysLeft'),
          suggestion.daysLeft === null ? t('common.none') : formatQty(suggestion.daysLeft),
        ],
        [t('procurement.suggest.targetDays'), formatQty(String(suggestion.targetDays))],
      ]
    : [];
  const qty = suggestion ? new Decimal(suggestion.qty) : new Decimal(0);
  return (
    <DialogContent size="lg" closeLabel={t('common.close')}>
      <DialogHeader>
        <DialogTitle>{row.name}</DialogTitle>
        <DialogDescription>
          {t('procurement.suggest.hint', {
            unit: unitName ?? t('procurement.suggest.pieces'),
          })}
        </DialogDescription>
      </DialogHeader>
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
        {tiles.map(([label, value]) => (
          <div key={label} className="rounded-lg bg-fill/60 px-3 py-2">
            <p className="text-[0.75rem] text-muted-foreground">{label}</p>
            <p className="font-mono text-[0.9375rem] font-semibold">{value}</p>
          </div>
        ))}
      </div>
      <figure aria-label={t('procurement.suggest.chart')} className="m-0">
        <div aria-hidden className="h-48 w-full">
          <ResponsiveContainer
            width="100%"
            height={192}
            initialDimension={{ width: 560, height: 192 }}
          >
            <BarChart data={points} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
              <CartesianGrid vertical={false} stroke="var(--border)" />
              <XAxis
                dataKey="month"
                tick={{ fill: 'var(--muted-foreground)', fontSize: 12 }}
                tickLine={false}
                axisLine={false}
              />
              <YAxis
                width={40}
                tick={{ fill: 'var(--muted-foreground)', fontSize: 12 }}
                tickLine={false}
                axisLine={false}
              />
              <Tooltip
                cursor={{ fill: 'var(--accent)' }}
                formatter={(value) => [String(value), t('procurement.suggest.outflow')]}
              />
              <ReferenceLine y={avg12} stroke="var(--warning)" strokeDasharray="4 4" />
              <Bar dataKey="qty" fill="var(--primary)" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
        <figcaption className="text-[0.75rem] text-muted-foreground">
          {t('procurement.suggest.chartCaption')}
        </figcaption>
        <ul className="sr-only">
          {row.months.map((month) => (
            <li key={month.month}>
              {month.month}: {formatQty(month.qty)}
            </li>
          ))}
        </ul>
      </figure>
      {suggestion ? (
        <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-[0.8125rem]">
          {basis.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="text-right font-mono">{value}</dd>
            </div>
          ))}
          <dt className="font-semibold">{t('procurement.suggest.result')}</dt>
          <dd className="text-right font-mono font-semibold">
            {qty.isZero()
              ? t('procurement.suggest.nothing')
              : `${formatQty(suggestion.qty)} ${suggestion.unitName ?? ''}`.trim()}
          </dd>
        </dl>
      ) : (
        <p className="text-sm text-muted-foreground">{t('procurement.suggest.none')}</p>
      )}
      <DialogFooter>
        <Button variant="outline" onClick={props.onClose}>
          {t('common.close')}
        </Button>
        {props.canApply && suggestion && suggestion.unitId !== null && !qty.isZero() ? (
          <Button onClick={() => props.onApply(suggestion.unitId ?? 0, suggestion.qty)}>
            {t('procurement.suggest.apply')}
          </Button>
        ) : null}
      </DialogFooter>
    </DialogContent>
  );
}
