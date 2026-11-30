import { BellRing, ChevronDown, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { useHasPermission } from '@/app/auth-context';
import { ProblemAlert } from '@/components/problem-alert';
import { Button } from '@/components/ui/button';
import { useTransferMutations } from '@/features/inventory/api';
import { useCanWrite } from '@/features/inventory/helpers';
import { formatUbMinute } from '@/lib/dayjs';
import { formatCount, formatQty, formatTugrik } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { randomUuid } from '@/lib/uuid';
import { cn } from '@/lib/utils';
import {
  type AlertTransfer,
  PRODUCT_ALERT_KINDS,
  type ProductAlertKind,
  REORDER_ALERT_KINDS,
  type ReorderAlertKind,
  type ReorderAlerts,
  useReorderAlertCount,
  useReorderAlerts,
} from './reorder-api';

const isProductKind = (kind: ReorderAlertKind): kind is ProductAlertKind =>
  PRODUCT_ALERT_KINDS.some((value) => value === kind);

/**
 * «Анхааруулга» (ADR-0260) at the top of «Захиалах барааны хяналт»: one line per alert with its
 * count. A product line filters the window to its products (`active`); «Хоцорсон хүргэлт» and
 * «Төлөвлөгөө хэтэрсэн» open their orders and suppliers under the lines; «Шилжүүлэх боломжтой»
 * does both and offers «Шилжүүлэг үүсгэх» per store. Read every minute; collapsible.
 */
export function ReorderAlertsPanel(props: {
  active: ProductAlertKind | undefined;
  onFilter: (kind: ProductAlertKind | null) => void;
}) {
  const { t } = useTranslation();
  const alerts = useReorderAlerts();
  const [open, setOpen] = useState(true);
  const [detail, setDetail] = useState<'LATE' | 'PLAN' | null>(null);
  const data = alerts.data;
  const kinds = REORDER_ALERT_KINDS.filter((kind) => kind !== 'PLAN' || data?.plan != null);
  const total = data?.total ?? 0;
  const shown: ReorderAlertKind | null = props.active === 'TRANSFER' ? 'TRANSFER' : detail;

  const pick = (kind: ReorderAlertKind) => {
    if (isProductKind(kind)) {
      setDetail(null);
      props.onFilter(props.active === kind ? null : kind);
      return;
    }
    if (kind === 'LATE' || kind === 'PLAN') setDetail(detail === kind ? null : kind);
  };

  return (
    <section
      aria-label={t('procurement.reorder.alerts.title')}
      className="mb-3 rounded-lg border bg-card"
    >
      <button
        type="button"
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm font-medium touch:min-h-11"
        aria-expanded={open}
        aria-label={t(
          open ? 'procurement.reorder.alerts.collapse' : 'procurement.reorder.alerts.expand',
        )}
        onClick={() => setOpen(!open)}
      >
        {open ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
        <BellRing className={cn('size-4', total > 0 ? 'text-warning' : 'text-muted-foreground')} />
        <span>
          {data
            ? t('procurement.reorder.alerts.summary', { count: formatCount(total) })
            : t('procurement.reorder.alerts.title')}
        </span>
      </button>
      {open ? (
        <div className="border-t px-3 py-2">
          <ProblemAlert problem={problemFromError(alerts.error)} onRetry={alerts.refetch} />
          {data && total === 0 ? (
            <p className="text-[0.8125rem] text-muted-foreground">
              {t('procurement.reorder.alerts.none')}
            </p>
          ) : null}
          {data && total > 0 ? (
            <ul className="flex flex-wrap gap-2">
              {kinds.map((kind) => {
                const count = data.counts[kind];
                const selected = props.active === kind || detail === kind;
                return (
                  <li key={kind}>
                    <button
                      type="button"
                      disabled={count === 0 && !selected}
                      aria-pressed={selected}
                      title={t(`procurement.reorder.alerts.hints.${kind}`)}
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[0.8125rem] touch:min-h-11',
                        selected
                          ? 'border-primary bg-primary/10 font-medium'
                          : 'hover:bg-accent disabled:opacity-50 disabled:hover:bg-transparent',
                      )}
                      onClick={() => pick(kind)}
                    >
                      {t('procurement.reorder.alerts.line', {
                        label: t(`procurement.reorder.alerts.kinds.${kind}`),
                        count: formatCount(count),
                      })}
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : null}
          {data && shown === 'LATE' ? <LateList data={data} /> : null}
          {data && shown === 'PLAN' ? <PlanList data={data} /> : null}
          {data && shown === 'TRANSFER' ? <TransferList data={data} /> : null}
        </div>
      ) : null}
    </section>
  );
}

/** «Хоцорсон хүргэлт»: each late supplier with a link to its order. */
function LateList({ data }: { data: ReorderAlerts }) {
  const { t } = useTranslation();
  return (
    <ul className="mt-2 space-y-1 text-[0.8125rem]">
      {data.late.map((row) => (
        <li key={`${row.orderId}:${row.supplierId}`}>
          <Link
            to={`/procurement/orders/${row.orderId}`}
            className="font-mono text-link underline-offset-4 hover:underline"
          >
            {row.orderNumber}
          </Link>{' '}
          {t('procurement.reorder.alerts.lateItem', {
            supplier: row.supplierName,
            at: formatUbMinute(row.expectedAt),
          })}
        </li>
      ))}
    </ul>
  );
}

/** «Төлөвлөгөө хэтэрсэн»: each supplier over its plan, linked to the plan page. */
function PlanList({ data }: { data: ReorderAlerts }) {
  const { t } = useTranslation();
  return (
    <ul className="mt-2 space-y-1 text-[0.8125rem]">
      {(data.plan ?? []).map((row) => (
        <li key={row.supplierId}>
          <Link to="/procurement/plan" className="text-link underline-offset-4 hover:underline">
            {t('procurement.reorder.alerts.planItem', {
              supplier: row.supplierName,
              total: formatTugrik(row.total),
              plan: formatTugrik(row.plan),
            })}
          </Link>
          {row.totalPct === null ? null : (
            <span className="ml-1 text-destructive">
              {t('procurement.reorder.alerts.planPct', { pct: row.totalPct })}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * «Шилжүүлэх боломжтой»: each store short of a product a wholesale location has free, with
 * «Шилжүүлэг үүсгэх» for whoever may ask transfers for that store (the transfer endpoint's own
 * rule): a request draft from that wholesale location, opened to be checked and sent.
 */
function TransferList({ data }: { data: ReorderAlerts }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const mayRequest = useHasPermission('inventory.transfers.manage');
  const canWrite = useCanWrite();
  const mutations = useTransferMutations();
  const action = useAction();
  const [busy, setBusy] = useState<string | null>(null);
  const create = (row: AlertTransfer) =>
    void action.run(async () => {
      const key = `${row.productId}:${row.storeId}`;
      setBusy(key);
      try {
        const transfer = await mutations.create.mutateAsync({
          key: randomUuid(),
          origin: 'REQUEST',
          sourceWarehouseId: row.sourceId,
          destWarehouseId: row.storeId,
          lines: [{ productUnitId: row.baseUnitId, qty: row.qty }],
        });
        toast.success(t('procurement.reorder.alerts.transferCreated'));
        await navigate(`/inventory/transfers/${transfer.id}`);
      } finally {
        setBusy(null);
      }
    });
  const qty = (value: string, unit: string) =>
    t('inventory.qtyWithUnit', { qty: formatQty(value), unit });
  return (
    <div className="mt-2">
      <ProblemAlert problem={action.problem} />
      <div className="overflow-x-auto">
        <table className="w-full text-[0.8125rem]">
          <thead className="text-left text-muted-foreground">
            <tr>
              <th className="py-1 pr-3 font-normal">
                {t('procurement.reorder.alerts.transferProduct')}
              </th>
              <th className="py-1 pr-3 font-normal">
                {t('procurement.reorder.alerts.transferStore')}
              </th>
              <th className="py-1 pr-3 font-normal">
                {t('procurement.reorder.alerts.transferSource')}
              </th>
              <th className="py-1 pr-3 text-right font-normal">
                {t('procurement.reorder.alerts.transferQty')}
              </th>
              <th className="py-1">
                <span className="sr-only">{t('common.actions')}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {data.transfers.map((row) => {
              const key = `${row.productId}:${row.storeId}`;
              return (
                <tr key={key} className="border-t">
                  <td className="py-1 pr-3">
                    <span className="font-mono text-muted-foreground">{row.sku}</span> {row.name}
                  </td>
                  <td className="py-1 pr-3">
                    {[
                      row.storeName,
                      t(`procurement.reorder.statuses.${row.storeStatus}`),
                      qty(row.storeAvailable, row.baseUnitName),
                    ].join(' · ')}
                  </td>
                  <td className="py-1 pr-3">
                    {`${row.sourceName} · ${qty(row.sourceAvailable, row.baseUnitName)}`}
                  </td>
                  <td className="py-1 pr-3 text-right font-mono">
                    {qty(row.qty, row.baseUnitName)}
                  </td>
                  <td className="py-1 text-right">
                    {mayRequest && canWrite(row.storeId) ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy !== null}
                        aria-label={t('procurement.reorder.alerts.transferCreateLabel', {
                          name: row.name,
                        })}
                        onClick={() => create(row)}
                      >
                        {t('procurement.reorder.alerts.transferCreate')}
                      </Button>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** The menu entry's badge (ADR-0260): the alerts' total, read every minute. */
export function ReorderNavBadge() {
  const { t } = useTranslation();
  const count = useReorderAlertCount();
  const total = count.data?.total ?? 0;
  if (total <= 0) return null;
  return (
    <span
      role="status"
      aria-label={t('procurement.reorder.alerts.badge', { count: total })}
      className="ml-auto grid h-4.5 min-w-4.5 place-items-center rounded-full bg-warning px-1 text-[0.6875rem] leading-none font-semibold text-primary-foreground"
    >
      {total > 99 ? '99+' : formatCount(total)}
    </span>
  );
}
