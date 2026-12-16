import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { formatQty, formatTugrik } from '@/lib/money';
import { cn } from '@/lib/utils';

/** What a shelf price label says: one base unit at a till's prices today. */
export interface PriceLabelFace {
  name: string;
  sku: string;
  /** The base unit's name («ш»). */
  unit: string;
  /** One unit's supermarket price, whole MNT. */
  price: string;
  /** From how many base units the bulk price applies, and one unit's price at it. */
  bulk: { qty: string; price: string } | null;
  /**
   * The offer behind the price (owner 2026-12-16): the price before the discount, struck before
   * the price; the whole percent off; the product's N+M. Absent or null: none.
   */
  regularPrice?: string | null;
  percent?: string | null;
  bonus?: { n: string; m: string } | null;
  /** The day it is printed, YYYY-MM-DD. */
  date: string;
}

/**
 * The one shelf price label of Bto (owner 2026-12-12): the design the till prints from «Үнэ
 * шалгах» (owner 2026-12-06) — a solid frame, the name, the big price, the wholesale price with
 * its quantity, then the code and the day under a line. Every size is in `em`, so a sheet scales
 * the whole label by its font size alone; the till prints it at 1rem on its 80 mm roll.
 */
export function PriceLabelCard({
  label,
  className,
  style,
}: {
  label: PriceLabelFace;
  className?: string;
  style?: CSSProperties;
}) {
  const { t } = useTranslation();
  return (
    <article
      data-testid="price-label"
      aria-label={label.name}
      // A solid frame so the label is cut and read as one card on the shelf.
      className={cn(
        'flex w-full flex-col gap-[0.25em] overflow-hidden rounded-[0.375em] border-[0.125em] border-foreground bg-background px-[0.75em] py-[0.625em] text-foreground',
        className,
      )}
      style={style}
    >
      <p className="line-clamp-2 text-[0.9375em] leading-tight font-semibold">{label.name}</p>
      <p className="flex flex-wrap items-baseline gap-x-[0.4em]">
        {label.regularPrice ? (
          <s
            data-testid="price-label-regular"
            className="font-mono text-[1.0625em] leading-none font-semibold"
          >
            {formatTugrik(label.regularPrice)}
          </s>
        ) : null}
        <span className="font-mono text-[2em] leading-none font-bold">
          {formatTugrik(label.price)}
        </span>
      </p>
      {label.percent || label.bonus ? (
        <p
          data-testid="price-label-deal"
          className="flex flex-wrap gap-x-[0.5em] text-[0.875em] leading-snug font-bold"
        >
          {label.percent ? (
            <span>{t('pricing.labels.percent', { percent: label.percent })}</span>
          ) : null}
          {label.bonus ? (
            <span>{t('pricing.labels.bonus', { n: label.bonus.n, m: label.bonus.m })}</span>
          ) : null}
        </p>
      ) : null}
      {label.bulk ? (
        <p className="text-[0.8125em] leading-snug font-medium">
          {t('pricing.labels.bulk', {
            qty: formatQty(label.bulk.qty),
            unit: label.unit,
            price: formatTugrik(label.bulk.price),
          })}
        </p>
      ) : null}
      <p className="mt-auto flex justify-between gap-[0.75em] border-t-[0.09em] border-foreground pt-[0.36em] font-mono text-[0.6875em]">
        <span>{t('pricing.labels.code', { sku: label.sku, unit: label.unit })}</span>
        <span>{label.date}</span>
      </p>
    </article>
  );
}
