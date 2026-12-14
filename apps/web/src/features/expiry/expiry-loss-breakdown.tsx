import {
  type ExpiryUnitPriceLoss,
  expiryPercentPrice,
  expiryUnitPriceLoss,
} from '@tugeel/shared/expiry';
import type { Decimal } from '@tugeel/shared/money';
import { roundHalfUp } from '@tugeel/shared/money';
import { useTranslation } from 'react-i18next';
import { formatMnt, formatQty } from '@/lib/money';

/** ADR-0358 #4-#5: the inputs of one loss calculation, shown in full so nobody types a loss. */
export interface LossBreakdownInput {
  /** The catalogue's unit price, the loss basis. */
  unitPrice: Decimal;
  /** What one paid unit is sold for. */
  charged: Decimal;
  qty: Decimal;
  buyQty?: Decimal | null;
  freeQty?: Decimal | null;
  /** The till's ordinary price and the percent taken off it, when a percent set the price. */
  ordinary?: Decimal | null;
  percent?: number | null;
  /** How many people share the loss; 0 when nobody is charged. */
  people: number;
}

function lossOf(input: LossBreakdownInput): ExpiryUnitPriceLoss {
  return expiryUnitPriceLoss({
    qty: input.qty,
    unitPrice: input.unitPrice,
    charged: input.charged,
    buyQty: input.buyQty ?? null,
    freeQty: input.freeQty ?? null,
  });
}

/** Every step from the unit price to the loss and each person's share, read-only. */
export function LossBreakdown(props: LossBreakdownInput & { unit: string; title: string }) {
  const { t } = useTranslation();
  const loss = lossOf(props);
  const share =
    props.people > 0 && loss.total.gt(0) ? roundHalfUp(loss.total.div(props.people), 2) : null;
  const rows: { label: string; value: string; strong?: boolean }[] = [
    ...(props.percent != null && props.ordinary
      ? [
          {
            label: t('expiry.loss.ordinary', { unit: props.unit }),
            value: `${formatMnt(props.ordinary.toFixed())}₮`,
          },
          { label: t('expiry.loss.percent'), value: `${props.percent}%` },
        ]
      : []),
    {
      label: t('expiry.loss.charged', { unit: props.unit }),
      value: `${formatMnt(props.charged.toFixed())}₮`,
    },
    {
      label: t('expiry.loss.unitPrice', { unit: props.unit }),
      value: `${formatMnt(props.unitPrice.toFixed())}₮`,
    },
    {
      label: t('expiry.loss.perUnit', { unit: props.unit }),
      value: t('expiry.loss.perUnitValue', {
        unitPrice: formatMnt(props.unitPrice.toFixed()),
        charged: formatMnt(props.charged.toFixed()),
        loss: formatMnt(loss.perPaidUnit.toFixed()),
      }),
    },
    {
      label: t('expiry.loss.qty'),
      value: loss.free.gt(0)
        ? t('expiry.loss.qtyWithFree', {
            paid: formatQty(loss.paid.toFixed()),
            free: formatQty(loss.free.toFixed()),
          })
        : formatQty(loss.paid.toFixed()),
    },
    {
      label: t('expiry.loss.total'),
      value: loss.free.gt(0)
        ? t('expiry.loss.totalWithFree', {
            paid: formatQty(loss.paid.toFixed()),
            perUnit: formatMnt(loss.perPaidUnit.toFixed()),
            free: formatQty(loss.free.toFixed()),
            unitPrice: formatMnt(props.unitPrice.toFixed()),
            total: formatMnt(loss.total.toFixed()),
          })
        : t('expiry.loss.totalValue', {
            paid: formatQty(loss.paid.toFixed()),
            perUnit: formatMnt(loss.perPaidUnit.toFixed()),
            total: formatMnt(loss.total.toFixed()),
          }),
      strong: true,
    },
    ...(share
      ? [
          {
            label: t('expiry.loss.share', { n: props.people }),
            value: `${formatMnt(share.toFixed())}₮`,
          },
        ]
      : []),
  ];
  return (
    <section
      aria-label={props.title}
      className="flex flex-col gap-1 rounded-lg bg-muted p-3 text-sm"
    >
      <p className="font-medium">{props.title}</p>
      <dl className="flex flex-col gap-1">
        {rows.map((row) => (
          <div key={row.label} className="flex justify-between gap-3">
            <dt className="text-muted-foreground">{row.label}</dt>
            <dd
              className={row.strong ? 'text-right font-mono font-semibold' : 'text-right font-mono'}
            >
              {row.value}
            </dd>
          </div>
        ))}
      </dl>
      {loss.total.isZero() ? (
        <p className="text-xs text-muted-foreground">{t('expiry.loss.none')}</p>
      ) : null}
    </section>
  );
}

/** The usual 10-50 % steps side by side: the price each sets and the loss it would make. */
export function PercentComparison(props: {
  ordinary: Decimal;
  unitPrice: Decimal;
  qty: Decimal;
  selected: number | null;
  onPick: (percent: number) => void;
  steps: readonly number[];
}) {
  const { t } = useTranslation();
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm" aria-label={t('expiry.loss.compare')}>
        <thead>
          <tr className="text-xs text-muted-foreground">
            <th className="py-1 text-left font-normal">{t('expiry.loss.compareDiscount')}</th>
            <th className="py-1 text-right font-normal">{t('expiry.loss.comparePrice')}</th>
            <th className="py-1 text-right font-normal">{t('expiry.loss.compareLoss')}</th>
          </tr>
        </thead>
        <tbody>
          {props.steps.map((percent) => {
            const price = expiryPercentPrice(props.ordinary, percent);
            const loss = expiryUnitPriceLoss({
              qty: props.qty,
              unitPrice: props.unitPrice,
              charged: price,
            }).total;
            const chosen = props.selected === percent;
            return (
              <tr key={percent} className={chosen ? 'bg-fill font-medium' : undefined}>
                <td className="py-1">
                  <button
                    type="button"
                    className="underline-offset-2 hover:underline"
                    aria-pressed={chosen}
                    onClick={() => props.onPick(percent)}
                  >
                    {percent}%
                  </button>
                </td>
                <td className="py-1 text-right font-mono">{formatMnt(price.toFixed())}₮</td>
                <td className="py-1 text-right font-mono">{formatMnt(loss.toFixed())}₮</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
