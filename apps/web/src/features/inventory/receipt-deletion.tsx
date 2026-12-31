import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { ProblemAlert } from '@/components/problem-alert';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { formatQty } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { cn } from '@/lib/utils';
import type { ReceiptDeletion, useReceiptDeletion } from './api';

type Product = ReceiptDeletion['products'][number];
const negative = (qty: string) => qty.startsWith('-');
const zero = (qty: string) => Number.parseFloat(qty) === 0;
const toLookAt = (row: Product) => row.used || negative(row.onHandAfter) || !zero(row.corrected);

/**
 * What deleting a posted receipt does to the stock (ADR-0434): the products already sold or moved
 * on, below zero afterwards or corrected since, each with its stock now and after, and the tick
 * that allows it. Nothing used: one line says the stock falls by the receipt.
 */
export function ReceiptDeletionPreview({
  deletion,
  allowed,
  onAllow,
  disabled,
}: {
  deletion: ReturnType<typeof useReceiptDeletion>;
  allowed: boolean;
  onAllow: (allowed: boolean) => void;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const box = useId();
  if (deletion.isError)
    return <ProblemAlert problem={problemFromError(deletion.error)} onRetry={deletion.refetch} />;
  if (!deletion.data)
    return (
      <p className="text-sm text-muted-foreground">{t('inventory.revision.deletion.loading')}</p>
    );
  if (!deletion.data.goodsUsed)
    return <p className="text-sm text-muted-foreground">{t('inventory.revision.deletion.safe')}</p>;
  const shown = deletion.data.products.filter(toLookAt);
  const others = deletion.data.products.length - shown.length;
  return (
    <section
      aria-labelledby={`${box}-title`}
      className="flex flex-col gap-3 rounded-xl border border-border p-3"
    >
      <div className="flex flex-col gap-1">
        <h3 id={`${box}-title`} className="text-sm font-semibold">
          {t('inventory.revision.deletion.title')}
        </h3>
        <p className="text-sm text-muted-foreground">{t('inventory.revision.deletion.hint')}</p>
      </div>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t('inventory.product')}</TableHead>
            <TableHead className="text-right">{t('inventory.revision.deletion.brought')}</TableHead>
            <TableHead className="text-right">{t('inventory.revision.deletion.onHand')}</TableHead>
            <TableHead className="text-right">{t('inventory.revision.deletion.after')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {shown.map((row) => (
            <TableRow key={`${row.productId}:${row.warehouseId}`}>
              <TableCell className="whitespace-normal">
                <span className="font-medium">{row.productName}</span>
                <span className="block text-xs text-muted-foreground">
                  {row.productSku} · {row.warehouseName}
                </span>
                {zero(row.corrected) ? null : (
                  <span className="block text-xs text-warning">
                    {t('inventory.revision.deletion.corrected', {
                      qty: `${negative(row.corrected) ? '' : '+'}${formatQty(row.corrected)} ${row.unitName}`,
                    })}
                  </span>
                )}
              </TableCell>
              <TableCell className="text-right tabular-nums">{formatQty(row.qty)}</TableCell>
              <TableCell className="text-right tabular-nums">{formatQty(row.onHand)}</TableCell>
              <TableCell
                className={cn(
                  'text-right font-medium tabular-nums',
                  negative(row.onHandAfter) && 'text-destructive',
                )}
              >
                {formatQty(row.onHandAfter)} {row.unitName}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {others > 0 ? (
        <p className="text-sm text-muted-foreground">
          {t('inventory.revision.deletion.others', { count: others })}
        </p>
      ) : null}
      <label htmlFor={box} className="flex items-center gap-2 text-sm font-medium touch:min-h-11">
        <Checkbox
          id={box}
          checked={allowed}
          disabled={disabled}
          onCheckedChange={(value) => onAllow(value === true)}
        />
        {t('inventory.revision.deletion.allow')}
      </label>
    </section>
  );
}
