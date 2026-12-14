import { LINE_EDIT_STATUSES } from '@tugeel/shared/sales';
import { MapPin } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useHasPermission } from '@/app/auth-context';
import { ProblemAlert } from '@/components/problem-alert';
import { Button } from '@/components/ui/button';
import { useWarehouseName } from '@/features/inventory/helpers';
import { problemFromError } from '@/lib/problem';
import { toast } from '@/lib/toast';
import { type SalesOrder, useProductOrderInfo, useSalesOrderMutations } from './api';
import { usePickerSelf } from './use-picker-self';

/**
 * «Шинэ байршлаас бэлдэх» (owner 2026-12-14, ADR-0357): the lines whose product's home warehouse
 * changed after the order came in, and one button that moves them there, quantities and prices as
 * they stand. Shown to the office and a warehouse lead while the order is reserved or picked.
 */
export function RehomeNotice({ order }: { order: SalesOrder }) {
  const { t } = useTranslation();
  const warehouseName = useWarehouseName();
  const manage = useHasPermission('sales.orders.manage');
  const boards = useHasPermission('sales.boards.manage');
  const self = usePickerSelf();
  const allowed = manage || boards || self.lead;
  const open = LINE_EDIT_STATUSES.includes(order.status);
  const info = useProductOrderInfo(
    allowed && open ? order.lines.map((line) => line.productId) : [],
  );
  const { rehome } = useSalesOrderMutations();
  if (!allowed || !open || !info.data) return null;
  const homes = new Map(info.data.map((row) => [row.productId, row.homeWarehouseId]));
  const moving = order.lines.flatMap((line) => {
    const home = homes.get(line.productId);
    return home === undefined || home === null || home === line.warehouseId ? [] : [{ line, home }];
  });
  if (moving.length === 0) return null;
  const touched = new Set(moving.flatMap(({ line, home }) => [line.warehouseId, home]));
  const reopens = order.picks.some(
    (part) => part.status === 'DONE' && touched.has(part.warehouseId),
  );
  const run = () =>
    rehome.mutate(
      { id: order.id, body: { expectedUpdatedAt: order.updatedAt, lineIds: [] } },
      { onSuccess: () => toast.success(t('sales.rehome.done')) },
    );
  return (
    <div
      role="status"
      className="flex flex-col gap-2 rounded-lg bg-warning-soft px-3 py-2 text-sm text-foreground"
    >
      <p className="flex items-center gap-2 font-medium">
        <MapPin className="size-4 shrink-0 text-warning" aria-hidden />
        {t('sales.rehome.title', { count: moving.length })}
      </p>
      <ul className="flex flex-col gap-0.5 pl-6">
        {moving.map(({ line, home }) => (
          <li key={line.id}>
            {t('sales.rehome.line', {
              name: line.productName,
              from: warehouseName(line.warehouseId),
              to: warehouseName(home),
            })}
          </li>
        ))}
      </ul>
      <p className="pl-6 text-muted-foreground">
        {t('sales.rehome.hint')}
        {reopens ? ` ${t('sales.rehome.hintDone')}` : ''}
      </p>
      <div className="pl-6">
        <Button type="button" size="sm" disabled={rehome.isPending} onClick={run}>
          {t('sales.rehome.button')}
        </Button>
      </div>
      <ProblemAlert problem={problemFromError(rehome.error)} />
    </div>
  );
}
