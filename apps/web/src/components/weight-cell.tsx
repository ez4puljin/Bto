import { Decimal } from '@tugeel/shared/money';
import { TableCell } from '@/components/ui/table';
import { formatQty } from '@/lib/money';

/**
 * A list's total weight in kg (owner 2026-12-14: receipts and purchase orders), bold, two decimals
 * at most; under it, muted, how many lines have a product without a weight, which the total leaves
 * out. `unweighted` is the already translated «N жингүй».
 */
export function WeightCell(props: { kg: string; missing: number; unweighted: string }) {
  return (
    <TableCell className="text-right font-mono">
      <span className="font-semibold">
        {formatQty(new Decimal(props.kg).toDecimalPlaces(2).toString())}
      </span>
      {props.missing > 0 ? (
        <span className="block text-xs font-normal text-muted-foreground">{props.unweighted}</span>
      ) : null}
    </TableCell>
  );
}
