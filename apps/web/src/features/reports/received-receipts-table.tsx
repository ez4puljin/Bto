import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { ListTable, TruncateCell } from '@/components/list';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { ColumnSpec } from '@/lib/column-layout';
import type { ReceivedReceipt } from './api';

const L = 'reports.receivedProducts' as const;

type ColumnKey = 'number' | 'date' | 'supplier' | 'warehouses' | 'receivers' | 'products' | 'price';

const COLUMNS: readonly (ColumnSpec & { key: ColumnKey })[] = [
  { key: 'number', kind: 'number' },
  { key: 'date', kind: 'date', drop: 2 },
  { key: 'supplier', kind: 'text', weight: 2, min: 8 },
  { key: 'warehouses', kind: 'text', weight: 2, min: 8, drop: 1 },
  { key: 'receivers', kind: 'text', weight: 1, min: 8 },
  { key: 'products', kind: 'count', drop: 1 },
  { key: 'price', kind: 'status', width: 10.5 },
];
const SPECS: readonly ColumnSpec[] = [{ key: 'check', kind: 'check' }, ...COLUMNS];

function PriceStatus({ receipt }: { receipt: ReceivedReceipt }) {
  const { t } = useTranslation();
  return (
    <Badge
      variant={
        receipt.priceStatus === 'REVIEWED'
          ? 'success'
          : receipt.priceStatus === 'REVIEWING'
            ? 'warning'
            : 'secondary'
      }
    >
      {t(`${L}.priceStatus.${receipt.priceStatus}`, { count: receipt.waitingPrices })}
    </Badge>
  );
}

/**
 * The receipts to tick for the PDF (owner 2026-12-23 «Баримтыг check хийж байгаад pdf татах»): a
 * click anywhere on a row ticks it, its number opens the receipt.
 */
export function ReceivedReceiptsTable(props: {
  receipts: readonly ReceivedReceipt[];
  ticked: ReadonlySet<number>;
  onTick: (ids: number[], on: boolean) => void;
}) {
  const { t } = useTranslation();
  const { receipts, ticked, onTick } = props;
  const count = receipts.filter((receipt) => ticked.has(receipt.id)).length;
  return (
    <ListTable columns={SPECS}>
      <TableHeader>
        <TableRow>
          <TableHead>
            <Checkbox
              aria-label={t(`${L}.selectAll`)}
              checked={count > 0 && (count === receipts.length || 'indeterminate')}
              onCheckedChange={(on) =>
                onTick(
                  receipts.map((receipt) => receipt.id),
                  on === true,
                )
              }
            />
          </TableHead>
          {COLUMNS.map((column) => (
            <TableHead key={column.key} className={column.kind === 'count' ? 'text-right' : ''}>
              {t(`${L}.receiptColumns.${column.key}`)}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {receipts.map((receipt) => {
          const on = ticked.has(receipt.id);
          const number = receipt.number ?? String(receipt.id);
          return (
            <TableRow
              key={receipt.id}
              data-state={on ? 'selected' : undefined}
              className="cursor-pointer"
              onClick={(event) => {
                if (event.target instanceof Element && event.target.closest('a,button')) return;
                if (window.getSelection()?.toString()) return;
                onTick([receipt.id], !on);
              }}
            >
              <TableCell>
                <Checkbox
                  aria-label={t(`${L}.selectOne`, { number })}
                  checked={on}
                  onCheckedChange={(next) => onTick([receipt.id], next === true)}
                />
              </TableCell>
              <TableCell className="font-mono whitespace-nowrap">
                <Link
                  to={`/inventory/receipts/${receipt.id}`}
                  className="text-link underline-offset-2 hover:underline"
                >
                  {number}
                </Link>
              </TableCell>
              <TableCell className="font-mono whitespace-nowrap">{receipt.date}</TableCell>
              <TruncateCell text={receipt.supplierName ?? ''} />
              <TruncateCell text={receipt.warehouses.map((item) => item.name).join(', ')} />
              <TruncateCell text={receipt.receivers.map((item) => item.name).join(', ')} />
              <TableCell className="text-right font-mono">{receipt.products}</TableCell>
              <TableCell>
                <PriceStatus receipt={receipt} />
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </ListTable>
  );
}
