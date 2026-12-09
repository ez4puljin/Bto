import { BINS_SOON } from '@/lib/features';
import { Decimal } from '@tugeel/shared/money';
import { Check, Lock } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { ListTable } from '@/components/list';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { ColumnSpec } from '@/lib/column-layout';
import { formatUbDateTime } from '@/lib/dayjs';
import { formatTugrik } from '@/lib/money';
import { useMediaQuery } from '@/lib/use-media-query';
import { cn } from '@/lib/utils';
import type { IssueDetail, IssueLine } from './api';
import { BELOW_LAPTOP, BELOW_TILL_PC } from './helpers';
import { hasCosts, hasReturnPrices, isDamageCharge, postedWarehouses } from './issue-helpers';

/**
 * The lines table: №, product, warehouse, unit, shelf, quantity, the sale price and charge of a
 * «Хүнд тооцох» issue, then the costs when the API sent them. In the work window (`entry`, ADR-0157)
 * the code has its own column, the rows keep one height and the entry stands under the heads.
 */
export function LinesTable(props: {
  detail: IssueDetail | null;
  lines: readonly IssueLine[];
  actions: boolean;
  /** The entry under the column heads, with its name; `before` and `after` place «Тоо». */
  entry?: { label: string; rows: (span: { before: number; after: number }) => ReactNode };
  /** The line just added: it flashes where it landed. */
  landedId?: number | null;
  /** The line being removed: dimmed until the server answers. */
  removingId?: number | null;
  cells: (
    line: IssueLine,
    name: string,
  ) => { warehouse?: ReactNode; qty: ReactNode; returnPrice?: ReactNode; actions?: ReactNode };
}) {
  const { t } = useTranslation();
  const none = t('common.none');
  const frozen = postedWarehouses(props.detail);
  const { entry } = props;
  // The work window's table has the entry's cells spanning its columns, so no column can leave by
  // itself (`drop`): the window decides (ADR-0201). Below a laptop's width it shows no per-line
  // prices or costs, which a line has only once its warehouse's part is posted and the foot sums;
  // a tablet upright also gives the code's column up. `max-width`: a test sees a laptop's table.
  const compact = useMediaQuery(BELOW_LAPTOP) && entry !== undefined;
  const tablet = useMediaQuery(BELOW_TILL_PC) && entry !== undefined;
  // A supplier return shows the price the supplier credits in place of the costs (owner 2026-12-08).
  const returning = hasReturnPrices(props.detail) && !compact;
  const costs = hasCosts(props.detail) && !compact && !returning;
  const sale = isDamageCharge(props.detail) && !compact;
  const code = entry !== undefined && !tablet;
  // One entry per cell, under the same conditions as the header cells (ADR-0119). While the lines
  // are edited the warehouse is a select and the quantity a box. The work window: 48.25rem (17
  // more for each pair of money columns on a laptop), what a till PC leaves (about 55.5); 39.75 on
  // a tablet upright (about 40.5). A posted issue read on a narrow window lets its number go
  // first, then the warehouse, then the unit cost and the unit price: their amounts stay.
  const columns: ColumnSpec[] = [
    {
      key: 'lineNo',
      kind: 'count',
      width: entry && !tablet ? 3.5 : 3,
      drop: entry ? undefined : 1,
    },
    ...(code ? [{ key: 'sku', kind: 'code', width: 5 } as const] : []),
    { key: 'product', kind: 'text', weight: 3, min: entry ? (tablet ? 12 : 13) : 14 },
    {
      key: 'warehouse',
      kind: 'text',
      weight: 1,
      min: props.actions ? (tablet ? 9.5 : 10.5) : 8,
      drop: entry ? undefined : 2,
    },
    entry
      ? ({ key: 'unit', kind: 'code', width: tablet ? 4.5 : 5 } as const)
      : ({ key: 'unit', kind: 'text', weight: 1, min: 4 } as const),
    // The shelf, or «Нярав батлахад тогтоно» until the keeper confirms.
    ...(BINS_SOON ? [] : [{ key: 'bin', kind: 'code', width: 11 } as const]),
    { key: 'qty', kind: 'qty', width: props.actions ? (tablet ? 7.5 : 8) : 6.5 },
    ...(sale
      ? [
          { key: 'salePrice', kind: 'money', drop: entry ? undefined : 4 } as const,
          { key: 'saleAmount', kind: 'money' } as const,
        ]
      : []),
    ...(returning
      ? [
          {
            key: 'returnPrice',
            kind: 'money',
            width: props.actions ? 9 : undefined,
            drop: entry ? undefined : 3,
          } as const,
          { key: 'returnAmount', kind: 'money' } as const,
        ]
      : []),
    ...(costs
      ? [
          { key: 'unitCost', kind: 'money', drop: entry ? undefined : 3 } as const,
          { key: 'amount', kind: 'money' } as const,
        ]
      : []),
    ...(props.actions ? [{ key: 'actions', kind: 'actions', actions: 1 } as const] : []),
  ];
  // The columns on either side of «Тоо», for the entry's cells.
  const before = (code ? 5 : 4) + (BINS_SOON ? 0 : 1);
  const after = (sale ? 2 : 0) + (returning ? 2 : 0) + (costs ? 2 : 0) + (props.actions ? 1 : 0);
  return (
    <ListTable columns={columns}>
      <TableHeader
        aria-label={entry?.label}
        className={
          entry ? 'sticky top-0 z-10 bg-card shadow-[0_1px_0_var(--color-border)]' : undefined
        }
      >
        <TableRow>
          <TableHead className="text-right">{t('inventory.receipt.form.lineNo')}</TableHead>
          {code ? <TableHead>{t('inventory.sku')}</TableHead> : null}
          <TableHead>{t('inventory.product')}</TableHead>
          <TableHead>{t('inventory.issues.lineWarehouse')}</TableHead>
          <TableHead>{t('inventory.unit')}</TableHead>
          {BINS_SOON ? null : <TableHead>{t('inventory.bin')}</TableHead>}
          <TableHead className="text-right">{t('inventory.qty')}</TableHead>
          {sale ? (
            <>
              <TableHead className="text-right">{t('inventory.issues.salePrice')}</TableHead>
              <TableHead className="text-right">{t('inventory.issues.saleAmount')}</TableHead>
            </>
          ) : null}
          {returning ? (
            <>
              <TableHead className="text-right">{t('inventory.issues.returnPrice')}</TableHead>
              <TableHead className="text-right">{t('inventory.issues.returnAmount')}</TableHead>
            </>
          ) : null}
          {costs ? (
            <>
              <TableHead className="text-right">{t('inventory.issues.unitCost')}</TableHead>
              <TableHead className="text-right">{t('inventory.issues.amount')}</TableHead>
            </>
          ) : null}
          {props.actions ? (
            <TableHead>
              <span className="sr-only">{t('common.actions')}</span>
            </TableHead>
          ) : null}
        </TableRow>
        {entry?.rows({ before, after })}
      </TableHeader>
      <TableBody>
        {props.lines.map((line, index) => {
          const cells = props.cells(
            line,
            t('inventory.productUnit', { product: line.productName, unit: line.unitName }),
          );
          const locked = frozen.has(line.warehouseId);
          return (
            <TableRow
              key={line.id}
              data-state={locked ? 'locked' : undefined}
              className={cn(
                props.landedId === line.id && 'row-landed motion-reduce:animate-none',
                props.removingId === line.id && 'opacity-50',
              )}
            >
              <TableCell className="text-right font-mono text-muted-foreground">
                {index + 1}
              </TableCell>
              {entry ? (
                <>
                  {code ? (
                    <TableCell className="font-mono text-[0.8125rem]">{line.productSku}</TableCell>
                  ) : null}
                  {/* The rows keep one height: the whole name on hover, with its code where the
                      code has no column. */}
                  <TableCell
                    title={code ? line.productName : `${line.productSku} ${line.productName}`}
                  >
                    {line.productName}
                  </TableCell>
                </>
              ) : (
                <TableCell className="whitespace-normal">
                  {line.productName}{' '}
                  <span className="font-mono text-[0.8125rem] text-muted-foreground">
                    {line.productSku}
                  </span>
                </TableCell>
              )}
              <TableCell>
                {cells.warehouse ?? (
                  <span className="flex items-center gap-1">
                    {line.warehouseName}
                    {locked && props.actions ? (
                      <Lock
                        className="size-3.5 text-muted-foreground"
                        aria-label={t('inventory.issues.lockedLine')}
                      />
                    ) : null}
                  </span>
                )}
              </TableCell>
              <TableCell>{line.unitName}</TableCell>
              {BINS_SOON ? null : (
                <TableCell>
                  {line.binCode ? (
                    <span className="font-mono">{line.binCode}</span>
                  ) : (
                    <span className="text-[0.8125rem] text-muted-foreground">
                      {t('inventory.issues.binPending')}
                    </span>
                  )}
                </TableCell>
              )}
              <TableCell className="text-right">{cells.qty}</TableCell>
              {sale ? (
                <>
                  <TableCell className="text-right font-mono">
                    {line.saleUnitPrice ? formatTugrik(line.saleUnitPrice) : none}
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    {line.saleAmount ? formatTugrik(line.saleAmount) : none}
                  </TableCell>
                </>
              ) : null}
              {returning ? (
                <>
                  <TableCell className="text-right">
                    {cells.returnPrice ?? (
                      <span className="font-mono">
                        {line.returnUnitPrice ? formatTugrik(line.returnUnitPrice) : none}
                      </span>
                    )}
                    <LastReceiptHint line={line} />
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    {line.returnAmount ? formatTugrik(line.returnAmount) : none}
                  </TableCell>
                </>
              ) : null}
              {costs ? (
                <>
                  <TableCell className="text-right font-mono">
                    {line.unitCost ? formatTugrik(line.unitCost) : none}
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    {line.amount ? formatTugrik(line.amount) : none}
                  </TableCell>
                </>
              ) : null}
              {props.actions ? cells.actions : null}
            </TableRow>
          );
        })}
      </TableBody>
    </ListTable>
  );
}

/**
 * Under a supplier return's price: the supplier's last receipt price, when the line's price is not
 * that one (owner 2026-12-08), or when the line has none yet.
 */
function LastReceiptHint({ line }: { line: IssueLine }) {
  const { t } = useTranslation();
  const last = line.lastReceiptPrice;
  if (!last) return null;
  const same =
    line.returnUnitPrice !== null &&
    line.returnUnitPrice !== undefined &&
    new Decimal(line.returnUnitPrice).eq(last);
  if (same) return null;
  return (
    <span className="block text-xs leading-tight whitespace-nowrap text-muted-foreground">
      {t('inventory.issues.lastReceiptPrice', { price: formatTugrik(last) })}
    </span>
  );
}

/** «Нийт өртөг» for cost holders once a part left; «Нийт тооцох дүн» for a «Хүнд тооцох» issue. */
export function IssueTotals({ detail, inline }: { detail: IssueDetail; inline?: boolean }) {
  const { t } = useTranslation();
  const sale = isDamageCharge(detail);
  return (
    <div
      className={
        inline
          ? 'flex flex-wrap items-center gap-x-4 gap-y-1'
          : 'flex flex-col items-end gap-1 text-sm'
      }
    >
      {sale ? (
        detail.saleTotal ? (
          <p>
            {t('inventory.issues.saleTotal')}:{' '}
            <span className="font-mono font-medium">{formatTugrik(detail.saleTotal)}</span>
          </p>
        ) : (
          <p className="text-[0.8125rem] text-muted-foreground">
            {t('inventory.issues.salePending')}
          </p>
        )
      ) : null}
      {hasReturnPrices(detail) ? (
        <p>
          {t('inventory.issues.returnTotal')}:{' '}
          <span className="font-mono font-medium">
            {formatTugrik(
              detail.lines
                .reduce((sum, line) => sum.plus(line.returnAmount ?? 0), new Decimal(0))
                .toString(),
            )}
          </span>
        </p>
      ) : null}
      {hasCosts(detail) ? (
        detail.total ? (
          <p>
            {t('inventory.issues.total')}:{' '}
            <span className="font-mono font-medium">{formatTugrik(detail.total)}</span>
          </p>
        ) : (
          <p className="text-[0.8125rem] text-muted-foreground">{t('inventory.issues.costHint')}</p>
        )
      ) : null}
    </div>
  );
}

/**
 * Each warehouse's part (ADR-0117 #2): confirmed by whom and when, how many lines its keeper ticked
 * while the issue is sent, or left unchanged by a correction. Nothing is withdrawn.
 */
export function IssueConfirmations({ detail }: { detail: IssueDetail }) {
  const { t } = useTranslation();
  if (detail.warehouses.length === 0) return null;
  if (detail.status === 'DRAFT' && detail.confirmations.length === 0) return null;
  const rows = new Map(detail.confirmations.map((row) => [row.warehouseId, row]));
  return (
    <ul
      className="flex flex-wrap gap-2 text-[0.8125rem]"
      aria-label={t('inventory.issues.confirmations.title')}
    >
      {detail.warehouses.map((warehouse) => {
        const row = rows.get(warehouse.warehouseId);
        if (row?.unchanged) {
          return (
            <li key={warehouse.warehouseId}>
              <Badge variant="outline">
                {t('inventory.issues.confirmations.unchanged', {
                  warehouse: warehouse.warehouseName,
                })}
              </Badge>
            </li>
          );
        }
        if (row) {
          return (
            <li key={warehouse.warehouseId}>
              <Badge variant="success" title={formatUbDateTime(Date.parse(row.confirmedAt))}>
                <Check />
                {t('inventory.issues.confirmations.done', {
                  warehouse: warehouse.warehouseName,
                  by: row.confirmedBy ?? '',
                })}
              </Badge>
            </li>
          );
        }
        return (
          <li key={warehouse.warehouseId}>
            <Badge variant="secondary">
              {detail.status === 'SENT'
                ? t('inventory.issues.confirmations.checked', {
                    warehouse: warehouse.warehouseName,
                    checked: warehouse.checkedCount,
                    total: warehouse.lineCount,
                  })
                : t('inventory.issues.confirmations.waiting', {
                    warehouse: warehouse.warehouseName,
                  })}
            </Badge>
          </li>
        );
      })}
    </ul>
  );
}

/** The keeper's note on an issue sent back (ADR-0117 #1). */
export function ReturnedBanner({ detail }: { detail: IssueDetail }) {
  const { t } = useTranslation();
  if (detail.status !== 'RETURNED' || !detail.returnNote) return null;
  return (
    <Alert className="border-transparent bg-warning-soft text-warning">
      <AlertTitle>{t('inventory.issues.returnedTitle')}</AlertTitle>
      <AlertDescription>
        {t('inventory.issues.returnedBanner', {
          by: detail.returnedBy ?? '',
          note: detail.returnNote,
        })}
      </AlertDescription>
    </Alert>
  );
}

/** The links between a correction and the issue it corrects (ADR-0117 #5). */
export function CorrectionLinks({ detail }: { detail: IssueDetail }) {
  const { t } = useTranslation();
  if (detail.correctsIssueId === null && detail.correctedByIssueId === null) return null;
  return (
    <p className="text-sm">
      {detail.correctsIssueId !== null ? (
        <Link
          className="text-link underline-offset-4 hover:underline"
          to={`/inventory/issues/${detail.correctsIssueId}`}
        >
          {t('inventory.issues.correctsOf', { number: detail.correctsIssueNumber ?? '' })}
        </Link>
      ) : null}
      {detail.correctedByIssueId !== null ? (
        <Link
          className="text-link underline-offset-4 hover:underline"
          to={`/inventory/issues/${detail.correctedByIssueId}`}
        >
          {t('inventory.issues.correctedBy', { number: detail.correctedByIssueNumber ?? '' })}
        </Link>
      ) : null}
    </p>
  );
}
