import { PRINT_KINDS, type PrintKind } from '@tugeel/shared/sales';
import { useTranslation } from 'react-i18next';
import { useParams, useSearchParams } from 'react-router';
import { useWarehouses } from '@/features/identity/api';
import { useWarehouseName } from '@/features/inventory/helpers';
import { cn } from '@/lib/utils';
import { type SalesOrder, useSalesOrder, useSalesOrderReprint } from './api';
import { useDocumentLayouts } from './document-templates-api';
import { DocumentView } from './document-view';
import { useMovementStages, useOrderBatch, useReportPickListsPrinted } from './pipelines-api';
import { useOrderEbarimt } from './order-ebarimt';
import { atPrepared } from './prepared';
import { PrintFrame as SharedPrintFrame } from '@/components/print-frame';
import { useCompany, useCompanyName } from '@/features/company/api';

const isKind = (value: string | undefined): value is PrintKind =>
  value !== undefined && (PRINT_KINDS as readonly string[]).includes(value);

/**
 * A document of an order on paper (ADR-0056 #7): the pick list (no prices, per warehouse with the
 * shelf) or the delivery note (prices, totals, signatures), rendered without the shell and sent to
 * the browser's print dialog once loaded. Nothing is generated on the server. A delivery note
 * prints every line at its prepared quantity and that quantity's amount, and sums those (owner
 * 2026-12-09); a pick list keeps the ordered quantities. `?reprint=1` on a
 * delivery note asks the server for the document at the prepared quantities (ADR-0313) and marks
 * the sheet as printed again.
 */
export function SalesOrderPrintPage() {
  const params = useParams();
  const [search] = useSearchParams();
  const id = Number.parseInt(params.id ?? '', 10);
  const kind = isKind(params.kind) ? params.kind : 'PICK_LIST';
  const reprint = kind === 'DELIVERY_NOTE' && search.get('reprint') === '1';
  const plain = useSalesOrder(id, { enabled: !reprint });
  const again = useSalesOrderReprint(id, { enabled: reprint });
  const order = reprint ? again : plain;
  return (
    <PrintFrame
      kind={kind}
      reprint={reprint}
      orders={order.data ? [order.data] : undefined}
      error={order.error}
      title={order.data ? (order.data.number ?? String(order.data.id)) : ''}
    />
  );
}

/**
 * Several orders on one printout (ADR-0057 #7, a stage's «Баримт хэвлэх»): `?ids=` names up to 100
 * orders, each on its own sheet; a delivery note leaves out the drafts, which have no prices.
 */
export function SalesBatchPrintPage() {
  const { t } = useTranslation();
  const params = useParams();
  const [search] = useSearchParams();
  const kind = isKind(params.kind) ? params.kind : 'PICK_LIST';
  const ids = (search.get('ids') ?? '')
    .split(',')
    .map((id) => Number.parseInt(id, 10))
    .filter((id) => id > 0);
  const batch = useOrderBatch(ids);
  const orders = batch.data?.filter((order) => kind === 'PICK_LIST' || order.total !== null);
  return (
    <PrintFrame
      kind={kind}
      orders={orders}
      error={batch.error}
      title={t('sales.print.batchTitle', { count: orders?.length ?? 0 })}
    />
  );
}

/**
 * The orders on paper (ADR-0058): the shared frame, ready once the documents, the warehouse names,
 * the company and the templates are in; each order on its own sheet, drawn with its pipeline's
 * template of the kind (ADR-0143).
 */
function PrintFrame({
  kind,
  reprint = false,
  orders,
  error,
  title,
}: {
  kind: PrintKind;
  reprint?: boolean;
  orders: SalesOrder[] | undefined;
  error: unknown;
  title: string;
}) {
  const { t } = useTranslation();
  const warehouses = useWarehouses();
  const warehouseName = useWarehouseName();
  const company = useCompany();
  const companyName = useCompanyName();
  const layouts = useDocumentLayouts((orders ?? []).map((order) => order.pipelineId));
  const movement = useMovementStages((orders ?? []).map((order) => order.pipelineId));
  // A sales document carries its order's e-Barimt receipt and waits a little for it (ADR-0352).
  const ebarimt = useOrderEbarimt(
    (orders ?? []).flatMap((order) => (order.number ? [order.number] : [])),
    kind === 'DELIVERY_NOTE' && orders !== undefined,
  );
  const ready =
    (orders?.length ?? 0) > 0 &&
    !warehouses.isPending &&
    !company.isPending &&
    !layouts.isPending &&
    !movement.isPending &&
    ebarimt.settled;
  const printedAt = Date.now();
  const reportPrinted = useReportPickListsPrinted();
  return (
    <SharedPrintFrame
      ready={ready}
      error={error}
      title={`${title} · ${t(`sales.printKinds.${kind}`)}`}
      printLabel={t('sales.print.print')}
      onPrint={
        kind === 'PICK_LIST'
          ? () => reportPrinted((orders ?? []).map((order) => order.id))
          : undefined
      }
    >
      {(narrow) =>
        (orders ?? [])
          .map((order) => (kind === 'DELIVERY_NOTE' && !reprint ? atPrepared(order) : order))
          .map((order, index, all) => (
            <section
              key={order.id}
              className={
                index < all.length - 1
                  ? cn('break-after-page print:mb-0', narrow ? 'mb-6' : 'mb-10')
                  : undefined
              }
            >
              <DocumentView
                kind={kind}
                reprint={reprint}
                doorCode={order.stageId !== null && movement.stageIds.has(order.stageId)}
                order={order}
                layout={layouts.layoutOf(kind, order.pipelineId)}
                narrow={narrow}
                company={{
                  name: companyName,
                  tin: company.data?.tin ?? null,
                  registerNo: company.data?.registerNo ?? null,
                }}
                printedAt={printedAt}
                warehouseName={warehouseName}
                {...(kind === 'DELIVERY_NOTE' ? { ebarimt: ebarimt.of(order.number) } : {})}
              />
            </section>
          ))
      }
    </SharedPrintFrame>
  );
}
