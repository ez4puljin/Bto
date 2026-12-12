import { useTranslation } from 'react-i18next';
import { TableCell, TableRow } from '@/components/ui/table';
import { isZero, NUM, quantity } from './book-format';

/** Keep the bonus in the same column as its parent, even when costs are hidden. */
export function ReceiptBonusRow(props: {
  freeInQty: string;
  quantityColumn: number;
  columns: number;
}) {
  const { t } = useTranslation();
  if (isZero(props.freeInQty)) return null;
  return (
    <TableRow className="text-xs font-medium text-muted-foreground hover:bg-transparent print:break-before-avoid print:text-foreground">
      <TableCell colSpan={props.quantityColumn - 1} className="h-auto text-right">
        {t('reports.books.columns.freeInQty')}
      </TableCell>
      <TableCell className={NUM}>{quantity(props.freeInQty)}</TableCell>
      <TableCell colSpan={props.columns - props.quantityColumn} className="h-auto" />
    </TableRow>
  );
}
