import { Truck } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams, useSearchParams } from 'react-router';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { EmptyState, LinkRow, ListCard } from '@/components/list';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { FactChips } from '@/components/record-sheet';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { formatUbDateTime } from '@/lib/dayjs';
import { formatCount, formatQty, formatTugrik } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { hrefWithParam, useSetParam } from '@/lib/search-params';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { BatchStatusBadge } from './receiving-days';
import { DayStaffSection } from './receiving-staff';
import { ReceivingPanel } from './receivings-page';
import {
  type StoreReceivingBatchSupplier,
  useStoreReceivingBatch,
  useStoreReceivingBatchMutations,
  useStoreReceivingContext,
} from './receivings-api';

const SUPPLIER_BADGE: Record<
  StoreReceivingBatchSupplier['status'],
  'warning' | 'success' | 'outline'
> = {
  OPEN: 'warning',
  SUBMITTED: 'warning',
  APPROVED: 'success',
  CANCELLED: 'outline',
};

/**
 * One day's receiving (ADR-0307): its suppliers with the sellers' combined goods; the floor
 * organizer opens a supplier (`?receiving=`), checks the totals against the delivery note, fixes a
 * line if needed and marks it «Тулгасан» (the receipt is posted at once), then closes the day.
 */
export function ReceivingDayPage() {
  const { t } = useTranslation();
  const { id: idParam } = useParams();
  const id = Number.parseInt(idParam ?? '', 10);
  const [params] = useSearchParams();
  const setParam = useSetParam();
  const openId = Number.parseInt(params.get('receiving') ?? '', 10);
  const context = useStoreReceivingContext();
  const mayApprove = context.data?.mayApprove ?? false;
  const batch = useStoreReceivingBatch(Number.isFinite(id) ? id : null);
  const mutations = useStoreReceivingBatchMutations();
  const action = useAction();
  const [asking, setAsking] = useState<'close' | 'cancel' | null>(null);
  const day = batch.data;
  const suppliers = (day?.suppliers ?? []).filter(
    // An empty OPEN group (its goods moved away) is not shown.
    (row) => (row.status !== 'CANCELLED' && row.status !== 'OPEN') || row.lineCount > 0,
  );

  const confirm = async () => {
    if (!asking) return;
    const ok = await action.run(async () => {
      await mutations.finish.mutateAsync({ id, step: asking });
      toast.success(
        t(asking === 'close' ? 'pos.receivingDays.closed' : 'pos.receivingDays.cancelledDay'),
      );
    });
    if (ok) setAsking(null);
  };

  return (
    <div>
      <PageHeader
        title={day ? t('pos.receivingDays.dayTitle', { date: day.businessDate }) : ''}
        crumbs={[{ label: t('pos.receivings.title'), to: '/pos/receivings' }]}
        description={day ? [day.warehouseName, day.note].filter(Boolean).join(' · ') : undefined}
        meta={day ? <BatchStatusBadge status={day.status} /> : undefined}
        actions={
          day?.status === 'OPEN' && mayApprove ? (
            <>
              <Button variant="ghost" onClick={() => setAsking('cancel')}>
                {t('pos.receivingDays.cancelDay')}
              </Button>
              <Button onClick={() => setAsking('close')}>{t('pos.receivingDays.close')}</Button>
            </>
          ) : undefined
        }
      />
      <ProblemAlert problem={problemFromError(batch.error)} onRetry={batch.refetch} />
      {day ? (
        <div className="mb-4">
          <FactChips
            facts={[
              { label: t('pos.receivingDays.fields.place'), value: day.warehouseName },
              { label: t('pos.receivingDays.fields.createdBy'), value: day.createdByName ?? '' },
              {
                label: t('pos.receivingDays.fields.matched'),
                value: t('pos.receivingDays.matchedOf', {
                  matched: day.matchedCount,
                  total: day.supplierCount,
                }),
              },
              { label: t('pos.receivingDays.fields.lines'), value: formatCount(day.lineCount) },
              { label: t('pos.receivingDays.fields.total'), value: formatTugrik(day.totalAmount) },
            ]}
          />
        </div>
      ) : null}
      <ListCard scroll>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-full">{t('pos.receivingDays.fields.suppliers')}</TableHead>
              <TableHead className="text-right">{t('pos.receivingDays.fields.lines')}</TableHead>
              <TableHead className="text-right">{t('pos.receivingDays.fields.qty')}</TableHead>
              <TableHead className="text-right">{t('pos.receivingDays.fields.total')}</TableHead>
              <TableHead>{t('pos.receivingDays.fields.enteredBy')}</TableHead>
              <TableHead className="text-right">
                {t('pos.receivingDays.fields.corrections')}
              </TableHead>
              <TableHead>{t('pos.receivingDays.fields.receipt')}</TableHead>
              <TableHead>{t('pos.receivingDays.fields.status')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {suppliers.map((row) => {
              const href = hrefWithParam(params, 'receiving', String(row.receivingId));
              return (
                <LinkRow key={row.receivingId} to={href}>
                  <TableCell className="min-w-48 whitespace-normal">
                    <Link to={href} className="font-medium underline-offset-4 hover:underline">
                      {row.supplierId === null
                        ? t('pos.receivingDays.unassigned')
                        : row.supplierName}
                    </Link>
                    {row.approvedAt ? (
                      <span className="block text-xs text-muted-foreground">
                        {[row.approvedByName, formatUbDateTime(Date.parse(row.approvedAt))]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    ) : null}
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    {formatCount(row.lineCount)}
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    {formatQty(row.totalQtyBase)}
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    {formatTugrik(row.totalAmount)}
                  </TableCell>
                  <TableCell className="min-w-32 whitespace-normal">
                    {row.enteredByNames.join(', ')}
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    {row.corrections > 0 ? formatCount(row.corrections) : ''}
                  </TableCell>
                  <TableCell className="font-mono">
                    {row.receiptId !== null ? (
                      <Link
                        className="text-link underline-offset-2 hover:underline"
                        to={`/inventory/receipts/${row.receiptId}`}
                        onClick={(event) => event.stopPropagation()}
                      >
                        {row.receiptNumber ?? String(row.receiptId)}
                      </Link>
                    ) : null}
                  </TableCell>
                  <TableCell>
                    <Badge variant={SUPPLIER_BADGE[row.status]}>
                      {t(`pos.receivingDays.supplierStatuses.${row.status}`)}
                    </Badge>
                  </TableCell>
                </LinkRow>
              );
            })}
          </TableBody>
        </Table>
        {day && suppliers.length === 0 ? (
          <EmptyState
            icon={Truck}
            title={t('pos.receivingDays.noSuppliers')}
            action={
              <p className="text-sm text-muted-foreground">
                {t('pos.receivingDays.noSuppliersHint')}
              </p>
            }
          />
        ) : null}
      </ListCard>
      {day && (mayApprove || (context.data?.maySeePrices ?? false)) ? (
        <DayStaffSection batchId={day.id} />
      ) : null}
      <ReceivingPanel
        receivingId={openId > 0 ? openId : null}
        mayApprove={mayApprove}
        mayManage={context.data?.mayManage ?? false}
        onClose={() => setParam('receiving', null)}
      />
      <ConfirmDialog
        open={asking !== null}
        title={
          asking === 'close'
            ? t('pos.receivingDays.closeTitle')
            : t('pos.receivingDays.cancelDayTitle')
        }
        description={
          asking === 'close'
            ? t('pos.receivingDays.closeHint')
            : t('pos.receivingDays.cancelDayHint')
        }
        confirmLabel={
          asking === 'close' ? t('pos.receivingDays.close') : t('pos.receivingDays.cancelDay')
        }
        variant={asking === 'cancel' ? 'destructive' : 'default'}
        pending={mutations.finish.isPending}
        problem={asking === null ? null : action.problem}
        onConfirm={() => void confirm()}
        onClose={() => {
          setAsking(null);
          action.clear();
        }}
      />
    </div>
  );
}
