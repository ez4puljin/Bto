import { Decimal } from '@tugeel/shared/money';
import type { EdgeCustomer } from '@tugeel/shared/pos';
import { cn } from 'cn';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { formatTugrik } from '@/lib/money';
import { excessOf, leftOf } from '../credit';
import { keepFocus } from '../keys';

/**
 * ADR-0408 (owner 2026-12-26 «Лимиттэй харилцагч боломжит зээлийн дүнг касс дээр харагддаг
 * болгоно»): what the chosen customer may still take on credit, and what it is made of.
 */
export function CreditStanding(props: { customer: EdgeCustomer }) {
  const { t } = useTranslation();
  const { creditHold, creditLimit, available, live } = props.customer;
  if (creditHold) {
    return (
      <p className="rounded-xl bg-danger-soft px-3 py-2 font-semibold text-destructive">
        {t('posKiosk.pay.credit.blocked.HOLD')}
      </p>
    );
  }
  if (creditLimit === null || available === null) {
    return <p className="text-sm text-muted-foreground">{t('posKiosk.pay.credit.unlimited')}</p>;
  }
  const none = !new Decimal(available).gt(0);
  return (
    <div
      data-testid="credit-standing"
      className={cn(
        'rounded-xl px-3 py-2',
        none ? 'bg-danger-soft text-destructive' : 'bg-success-soft text-success',
      )}
    >
      <p className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="text-[0.9375rem] font-medium">{t('posKiosk.pay.credit.left')}</span>
        <span className="font-mono text-2xl font-semibold tracking-tight">
          {formatTugrik(leftOf(available))}
        </span>
      </p>
      <p className="text-[0.8125rem]">
        {t('posKiosk.pay.credit.made', {
          limit: formatTugrik(creditLimit),
          balance: formatTugrik(new Decimal(creditLimit).minus(available).toFixed(2)),
        })}
      </p>
      {live === false ? (
        <p className="text-[0.8125rem]">{t('posKiosk.pay.credit.offline')}</p>
      ) : null}
    </div>
  );
}

/**
 * Beside the cart while goods are taken off it for a credit customer: how much more has to come
 * off, or that what is left now fits.
 */
export function CreditTarget(props: {
  customer: EdgeCustomer;
  /** The cart's total to put on credit; null while it is being priced. */
  total: string | null;
  onClear: () => void;
}) {
  const { t } = useTranslation();
  const { customer, total } = props;
  const excess = total === null ? null : excessOf(customer, new Decimal(total));
  return (
    <section
      aria-label={t('posKiosk.pay.credit.targetTitle')}
      className="space-y-2 rounded-xl bg-card p-3 shadow-card ring-1 ring-black/[0.06]"
    >
      <div className="flex items-start justify-between gap-2">
        <p className="min-w-0">
          <span className="block text-[0.8125rem] text-muted-foreground">
            {t('posKiosk.pay.credit.targetTitle')}
          </span>
          <span className="block truncate font-semibold">{customer.name}</span>
        </p>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="size-11 shrink-0"
          aria-label={t('posKiosk.pay.credit.targetClear')}
          title={t('posKiosk.pay.credit.targetClear')}
          onMouseDown={keepFocus}
          onClick={props.onClear}
        >
          <X />
        </Button>
      </div>
      <CreditStanding customer={customer} />
      {total === null ? null : (
        <p
          role="status"
          className={cn(
            'text-[0.9375rem] font-semibold',
            excess ? 'text-destructive' : 'text-success',
          )}
        >
          {excess
            ? t('posKiosk.pay.credit.targetOver', { excess: formatTugrik(excess.toFixed(2)) })
            : t('posKiosk.pay.credit.targetFits')}
        </p>
      )}
    </section>
  );
}
