import { useTranslation } from 'react-i18next';
import { ListTable } from '@/components/list';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { ColumnSpec } from '@/lib/column-layout';
import { formatTugrik } from '@/lib/money';
import type { ReceivedProductsReport } from './api';

const L = 'reports.receivedProducts' as const;

type ColumnKey = 'picture' | 'code' | 'name' | 'unit' | 'received' | 'price';

const COLUMNS: readonly (ColumnSpec & { key: ColumnKey })[] = [
  { key: 'picture', kind: 'image' },
  { key: 'code', kind: 'code' },
  { key: 'name', kind: 'text', weight: 3, min: 14 },
  { key: 'unit', kind: 'status', drop: 1 },
  { key: 'received', kind: 'date', drop: 2 },
  { key: 'price', kind: 'money' },
];

/** The products that go into the PDF, by category as they stand in it. */
export function ReceivedProductsTable(props: { report: ReceivedProductsReport }) {
  const { t } = useTranslation();
  let offset = 0;
  return (
    <ListTable columns={COLUMNS}>
      <TableHeader>
        <TableRow>
          {COLUMNS.map((column) => (
            <TableHead key={column.key} className={column.kind === 'money' ? 'text-right' : ''}>
              {column.key === 'picture' ? (
                <span className="sr-only">{t(`${L}.columns.picture`)}</span>
              ) : (
                t(`${L}.columns.${column.key}`)
              )}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {props.report.categories.map((category) => {
          const rows = props.report.products.slice(offset, offset + category.count);
          offset += category.count;
          return [
            <TableRow key={`c-${category.id ?? 'none'}`} className="bg-muted/50 font-semibold">
              <TableCell colSpan={COLUMNS.length}>
                {category.name ?? t(`${L}.noCategory`)}
                <span className="ml-2 font-normal text-muted-foreground">
                  {t(`${L}.count`, { count: category.count })}
                </span>
              </TableCell>
            </TableRow>,
            ...rows.map((row) => (
              <TableRow key={row.productId}>
                <TableCell>
                  {row.thumbUrl ? (
                    <img
                      src={row.thumbUrl}
                      alt=""
                      loading="lazy"
                      className="size-8 rounded-md object-contain"
                    />
                  ) : null}
                </TableCell>
                <TableCell className="font-mono">{row.sku}</TableCell>
                <TableCell>{row.name}</TableCell>
                <TableCell>{row.unit ?? ''}</TableCell>
                <TableCell className="font-mono">{row.receivedOn}</TableCell>
                <TableCell className="text-right font-mono whitespace-nowrap">
                  {row.price ? formatTugrik(row.price) : ''}
                </TableCell>
              </TableRow>
            )),
          ];
        })}
      </TableBody>
    </ListTable>
  );
}
