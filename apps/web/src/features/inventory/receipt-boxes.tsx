import { Decimal } from '@tugeel/shared/money';
import { useTranslation } from 'react-i18next';
import type { ReceiptLine } from './api';
import { formatQty } from '@/lib/money';

/**
 * A receipt line's quantity in boxes, under its product's name (owner 2026-12-17 «нэрний ард эсвэл
 * доор хайрцагны тоо»): whole boxes, the pieces left over, and how many pieces one box holds. Only
 * for a product with a box unit; nothing for a quantity that is not a number yet.
 */
export function BoxCount(props: {
  box: ReceiptLine['box'];
  /** The line's quantity in base units. */
  qtyBase: string;
}) {
  const { t } = useTranslation();
  const { box } = props;
  if (!box) return null;
  let base: Decimal;
  try {
    base = new Decimal(props.qtyBase);
  } catch {
    return null;
  }
  const factor = new Decimal(box.factor);
  if (!base.isFinite() || base.lte(0) || factor.lte(1)) return null;
  const whole = base.dividedToIntegerBy(factor);
  const rest = base.minus(whole.times(factor));
  const unit = box.baseUnitName;
  const per = t('inventory.receipt.boxes.per', { factor: formatQty(box.factor), unit });
  return (
    <span className="block text-[0.8125rem] text-muted-foreground">
      {whole.isZero()
        ? per
        : `${
            rest.isZero()
              ? t('inventory.receipt.boxes.count', { n: whole.toFixed() })
              : t('inventory.receipt.boxes.countRest', {
                  n: whole.toFixed(),
                  rest: formatQty(rest.toString()),
                  unit,
                })
          } · ${per}`}
    </span>
  );
}
