import { isCancellable, isFinished, type PrintKind } from '@tugeel/shared/sales';
import {
  Archive,
  ArchiveRestore,
  ChevronRight,
  Ellipsis,
  Printer,
  Send,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useHasPermission } from '@/app/auth-context';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { FormField } from '@/components/form';
import { ProblemAlert } from '@/components/problem-alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { problemFromError } from '@/lib/problem';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { randomUuid } from '@/lib/uuid';
import { type SalesOrder, useSalesOrder, useSalesOrderMutations } from './api';
import { MoveFailures } from './move-dialogs';
import { OrderActivity } from './order-activity';
import { OrderStatusBadge, PaymentLabel } from './order-badges';
import { OrderOverview } from './order-overview';
import { PANEL_TABS, type PanelTab } from './order-panel-tabs';
import { OrderProducts } from './order-products';
import { OrderProperties } from './order-properties';
import { placeName, usePipeline, useSalesMutations } from './pipelines-api';
import { printOrders, reprintOrder } from './print-jobs';
import { usePrintFormat } from '@/lib/print-format';
import { PrintFormatToggle } from '@/components/print-format-toggle';
import type { Mover } from './use-mover';

const MANAGE = 'sales.orders.manage';
const REPRINT = 'sales.orders.reprint';

/**
 * The order (ADR-0059, erxes's deal view): a wide panel from the right with the order's number,
 * badges, printing and actions on top, and its sections on the left — «Ерөнхий», «Мэдээлэл»,
 * «Бараа», «Бэлтгэх» for pickers, «Түүх». The editing sections stay mounted (`forceMount`, hidden
 * while another is open), so edits survive a change of section; closing with edits unsaved asks.
 */
export function OrderPanel({
  orderId,
  mover,
  tab,
  onTab,
  onClose,
  onShown,
}: {
  orderId: number | null;
  /** The page's, which holds its `MoveDialogs`: a move goes on when the panel is closed. */
  mover: Mover;
  tab: PanelTab;
  onTab: (tab: PanelTab) => void;
  onClose: () => void;
  /** The order is loaded: the page names it in the URL. */
  onShown?: (order: SalesOrder) => void;
}) {
  const { t } = useTranslation();
  const [dirty, setDirty] = useState({ properties: false, products: false });
  const [leaving, setLeaving] = useState(false);
  const unsaved = dirty.properties || dirty.products;
  const close = () => {
    if (unsaved) setLeaving(true);
    else onClose();
  };
  const onDirtyProperties = useCallback(
    (value: boolean) => setDirty((current) => ({ ...current, properties: value })),
    [],
  );
  const onDirtyProducts = useCallback(
    (value: boolean) => setDirty((current) => ({ ...current, products: value })),
    [],
  );

  return (
    <>
      <Sheet open={orderId !== null} onOpenChange={(open) => (open ? undefined : close())}>
        <SheetContent
          closeLabel={t('common.close')}
          className="gap-0 overflow-hidden p-0 sm:max-w-[min(80rem,94vw)]"
          // Escape in a search box with text clears the search; the panel stays.
          onEscapeKeyDown={(event) => {
            const target = event.target;
            if (target instanceof HTMLInputElement && target.type === 'search' && target.value) {
              event.preventDefault();
            }
          }}
        >
          {orderId !== null ? (
            <PanelBody
              key={orderId}
              orderId={orderId}
              mover={mover}
              tab={tab}
              onTab={onTab}
              unsaved={unsaved}
              onDirtyProperties={onDirtyProperties}
              onDirtyProducts={onDirtyProducts}
              onShown={onShown}
            />
          ) : null}
        </SheetContent>
      </Sheet>
      <ConfirmDialog
        open={leaving}
        title={t('sales.panel.leaveTitle')}
        description={t('sales.panel.leaveDescription')}
        confirmLabel={t('sales.panel.leave')}
        onConfirm={() => {
          setLeaving(false);
          setDirty({ properties: false, products: false });
          onClose();
        }}
        onClose={() => setLeaving(false)}
      />
    </>
  );
}

/**
 * Where the order is — the board and pipeline, the stage — as links: the pipeline's board, the
 * stage's orders as a list (where «Excel татах» takes them). Plain text while edits are unsaved.
 */
function OrderPlace({ order, unsaved }: { order: SalesOrder; unsaved: boolean }) {
  const { t } = useTranslation();
  if (order.pipelineId === null || !order.pipelineName) return null;
  const pipelineName = placeName(order.boardName, order.pipelineName);
  const base = `/sales/boards?pipeline=${order.pipelineId}`;
  const link = 'text-link underline-offset-4 hover:underline';
  return (
    <nav
      aria-label={t('sales.panel.stage')}
      className="mt-1 flex flex-wrap items-center gap-1.5 text-[0.8125rem] text-muted-foreground"
    >
      {unsaved ? (
        <span>{pipelineName}</span>
      ) : (
        <Link
          to={`${base}&view=board`}
          className={link}
          title={t('sales.panel.openPipeline', { name: pipelineName })}
        >
          {pipelineName}
        </Link>
      )}
      {order.stageId !== null && order.stageName ? (
        <>
          <ChevronRight aria-hidden className="size-3.5" />
          {unsaved ? (
            <span>{order.stageName}</span>
          ) : (
            <Link
              to={`${base}&view=list&lstage=${order.stageId}`}
              className={link}
              title={t('sales.panel.openStage', { name: order.stageName })}
            >
              {order.stageName}
            </Link>
          )}
        </>
      ) : null}
    </nav>
  );
}

function PanelBody({
  orderId,
  mover,
  tab,
  onTab,
  unsaved,
  onDirtyProperties,
  onDirtyProducts,
  onShown,
}: {
  orderId: number;
  mover: Mover;
  tab: PanelTab;
  onTab: (tab: PanelTab) => void;
  unsaved: boolean;
  onDirtyProperties: (dirty: boolean) => void;
  onDirtyProducts: (dirty: boolean) => void;
  onShown?: (order: SalesOrder) => void;
}) {
  const { t } = useTranslation();
  const order = useSalesOrder(orderId);
  const detail = order.data;
  useEffect(() => {
    if (detail) onShown?.(detail);
  }, [detail, onShown]);
  const pipeline = usePipeline(detail?.pipelineId ?? null);
  const tabs = PANEL_TABS;
  const current = tabs.includes(tab) ? tab : 'overview';
  const title = detail ? (detail.number ?? t('sales.order.draftNo', { id: detail.id })) : '';

  return (
    // `@container/panel`: the sections' tabs (and the lines' unit field) stand by the panel's own
    // width, not the window's.
    <div className="@container/panel flex h-full min-h-0 flex-col">
      <SheetHeader className="gap-2 border-b border-border px-5 py-3 pr-14">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            {/* The badges on the number's line: a row less above the lines (ADR-0201). */}
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <SheetTitle className="text-lg">{title}</SheetTitle>
              {detail ? (
                <>
                  <OrderStatusBadge status={detail.status} />
                  <PaymentLabel method={detail.paymentMethod} />
                  {detail.archivedAt ? (
                    <Badge variant="outline">{t('sales.work.archivedBadge')}</Badge>
                  ) : null}
                  {detail.batchId !== null ? (
                    <Badge variant="outline" title={t('sales.batch.inBatchHint')}>
                      {t('sales.batch.inBatch', { id: detail.batchId })}
                    </Badge>
                  ) : null}
                </>
              ) : null}
            </div>
            <SheetDescription>{detail?.customerName ?? ''}</SheetDescription>
            {detail ? <OrderPlace order={detail} unsaved={unsaved} /> : null}
          </div>
          {detail ? <PanelActions order={detail} /> : null}
        </div>
      </SheetHeader>
      <ProblemAlert problem={problemFromError(order.error)} onRetry={order.refetch} />
      {detail ? (
        // The tabs are a left column where the panel is 72rem wide (a 1366px laptop's is 75);
        // narrower (a till PC's 57rem, a tablet) they are a row on top and the lines get the width
        // (ADR-0201).
        <Tabs
          value={current}
          onValueChange={(value) => onTab(tabs.find((entry) => entry === value) ?? 'overview')}
          orientation="vertical"
          className="min-h-0 flex-1 gap-0 @[72rem]/panel:flex-row"
        >
          <TabsList
            aria-label={t('sales.panel.sections')}
            className="w-full shrink-0 overflow-x-auto px-3 @[72rem]/panel:w-52 @[72rem]/panel:flex-col @[72rem]/panel:items-stretch @[72rem]/panel:gap-1 @[72rem]/panel:overflow-visible @[72rem]/panel:border-r @[72rem]/panel:border-b-0 @[72rem]/panel:py-4"
          >
            {tabs.map((entry) => (
              <TabsTrigger
                key={entry}
                value={entry}
                className="@[72rem]/panel:-mb-0 @[72rem]/panel:justify-start @[72rem]/panel:rounded-lg @[72rem]/panel:border-b-0 @[72rem]/panel:px-3 @[72rem]/panel:data-[state=active]:bg-secondary @[72rem]/panel:data-[state=active]:text-secondary-foreground"
              >
                {t(`sales.panel.tabs.${entry}`)}
              </TabsTrigger>
            ))}
          </TabsList>
          <div className="min-h-0 flex-1 overflow-y-auto p-5">
            <TabsContent value="overview" forceMount hidden={current !== 'overview'}>
              <OrderOverview
                order={detail}
                pipeline={pipeline.data}
                mover={mover}
                blocked={unsaved}
                onTab={onTab}
                properties={<OrderProperties order={detail} onDirty={onDirtyProperties} />}
              />
            </TabsContent>
            <TabsContent value="products" forceMount hidden={current !== 'products'}>
              <OrderProducts order={detail} onDirty={onDirtyProducts} />
            </TabsContent>
            <TabsContent value="activity">
              <OrderActivity order={detail} />
            </TabsContent>
          </div>
        </Tabs>
      ) : null}
      {mover.failures.length > 0 ? (
        <div className="px-5 pb-3">
          <MoveFailures mover={mover} />
        </div>
      ) : null}
    </div>
  );
}

/**
 * The header's actions: the paper and the documents (ADR-0058), then «⋯» with what the order
 * allows — submitting a draft outside every pipeline, archiving or restoring, cancelling.
 */
function PanelActions({ order }: { order: SalesOrder }) {
  const { t } = useTranslation();
  const canManage = useHasPermission(MANAGE);
  const canReprint = useHasPermission(REPRINT);
  const [format, setFormat] = usePrintFormat();
  const mutations = useSalesMutations();
  const orderMutations = useSalesOrderMutations();
  const action = useAction();
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState('');
  const [submitKey] = useState(randomUuid);
  const [cancelKey] = useState(randomUuid);
  const print = (kind: PrintKind) => printOrders(kind, [order.id], format);
  const canSubmit = canManage && order.status === 'DRAFT' && order.pipelineId === null;
  const canArchive = order.canEdit && isFinished(order.status) && !order.archivedAt;
  const canRestore = order.canEdit && order.archivedAt !== null;
  const canCancel = canManage && isCancellable(order.status);
  const run = (work: () => Promise<unknown>, done: string) =>
    void action.run(async () => {
      await work();
      toast.success(done);
    });

  return (
    <div className="flex flex-wrap items-center gap-2">
      <PrintFormatToggle value={format} onChange={setFormat} />
      <Button variant="outline" onClick={() => print('PICK_LIST')}>
        <Printer />
        {t('sales.printKinds.PICK_LIST')}
      </Button>
      {order.total !== null ? (
        <Button variant="outline" onClick={() => print('DELIVERY_NOTE')}>
          <Printer />
          {t('sales.printKinds.DELIVERY_NOTE')}
        </Button>
      ) : null}
      {canReprint ? (
        <Button variant="outline" onClick={() => reprintOrder(order.id, format)}>
          <Printer />
          {t('sales.print.reprint')}
        </Button>
      ) : null}
      {canSubmit || canArchive || canRestore || canCancel ? (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="icon" aria-label={t('sales.panel.more')}>
              <Ellipsis />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {canSubmit ? (
              <DropdownMenuItem
                onSelect={() =>
                  run(
                    () => orderMutations.submit.mutateAsync({ id: order.id, key: submitKey }),
                    t('sales.order.confirmed', { number: order.number ?? '' }),
                  )
                }
              >
                <Send />
                {t('sales.order.submit')}
              </DropdownMenuItem>
            ) : null}
            {canArchive ? (
              <DropdownMenuItem
                onSelect={() =>
                  run(
                    () => mutations.archiveOrder.mutateAsync(order.id),
                    t('sales.work.archivedOrder'),
                  )
                }
              >
                <Archive />
                {t('sales.work.archive')}
              </DropdownMenuItem>
            ) : null}
            {canRestore ? (
              <DropdownMenuItem
                onSelect={() =>
                  run(
                    () => mutations.unarchiveOrder.mutateAsync(order.id),
                    t('sales.work.unarchivedOrder'),
                  )
                }
              >
                <ArchiveRestore />
                {t('sales.work.unarchive')}
              </DropdownMenuItem>
            ) : null}
            {canCancel ? (
              <DropdownMenuItem variant="destructive" onSelect={() => setCancelling(true)}>
                <XCircle />
                {t('sales.order.cancel')}
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      <div className="basis-full">
        <ProblemAlert problem={cancelling ? null : action.problem} />
      </div>
      <ConfirmDialog
        open={cancelling}
        title={t('sales.order.cancelTitle')}
        description={t('sales.order.cancelDescription')}
        confirmLabel={t('sales.order.cancel')}
        disabled={!reason.trim()}
        pending={orderMutations.cancel.isPending}
        problem={action.problem}
        onConfirm={() =>
          void action.run(async () => {
            await orderMutations.cancel.mutateAsync({
              id: order.id,
              key: cancelKey,
              reason: reason.trim(),
            });
            setCancelling(false);
            setReason('');
            toast.success(t('sales.order.cancelled'));
          })
        }
        onClose={() => {
          setCancelling(false);
          action.clear();
        }}
      >
        <FormField label={t('sales.order.cancelReason')} htmlFor="panel-cancel-reason">
          <Textarea
            id="panel-cancel-reason"
            rows={2}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </FormField>
      </ConfirmDialog>
    </div>
  );
}
