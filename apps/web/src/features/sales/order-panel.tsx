import { isCancellable, isFinished, type PipelineKind, type PrintKind } from '@tugeel/shared/sales';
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
import { ordererOf } from './orderer';
import { OrderOverview } from './order-overview';
import { PANEL_TABS, type PanelTab } from './order-panel-tabs';
import { OrderProducts } from './order-products';
import { OrderProperties } from './order-properties';
import { OrderNeighbours, OrderNextStage } from './order-steps';
import { MakeUrgentButton, UrgentBadge } from './priority-menu';
import { takesPayment } from './pipeline-kinds';
import { placeName, usePipeline, useSalesMutations } from './pipelines-api';
import { printOrders, reprintOrder } from './print-jobs';
import { usePrintFormat } from '@/lib/print-format';
import { PrintFormatToggle } from '@/components/print-format-toggle';
import type { Mover } from './use-mover';

const MANAGE = 'sales.orders.manage';
const REPRINT = 'sales.orders.reprint';

/** Nothing typed that the sections have not saved. */
const CLEAN = { properties: false, products: false, counts: false };

/**
 * The order (ADR-0059, erxes's deal view): a wide panel from the right with the order's number,
 * badges, printing and actions on top, its next stage and the orders beside it one press away
 * (ADR-0404), and its sections on the left — «Ерөнхий», «Мэдээлэл», «Бараа», «Бэлтгэх» for
 * pickers, «Түүх». The editing sections stay mounted (`forceMount`, hidden while another is open),
 * so edits survive a change of section; closing or stepping on with edits unsaved asks.
 */
export function OrderPanel({
  orderId,
  around = [],
  mover,
  tab,
  onTab,
  onStep,
  onClose,
  onShown,
}: {
  orderId: number | null;
  /** The orders of the column or the list it was opened from; without them there is no stepping. */
  around?: readonly number[];
  /** The page's, which holds its `MoveDialogs`: a move goes on when the panel is closed. */
  mover: Mover;
  tab: PanelTab;
  onTab: (tab: PanelTab) => void;
  /** Another of `around` is opened in its place. */
  onStep?: (orderId: number) => void;
  onClose: () => void;
  /** The order is loaded: the page names it in the URL. */
  onShown?: (order: SalesOrder) => void;
}) {
  const { t } = useTranslation();
  const [dirty, setDirty] = useState(CLEAN);
  // Edits hold the order's stage until they are saved; a keeper's typed counts, confirmed with
  // their own button, are only asked about before they would be lost.
  const unsaved = dirty.properties || dirty.products;
  // Asked before leaving: for the order `to`, or (null) to close the panel.
  const [leaving, setLeaving] = useState<{ to: number | null } | null>(null);
  const go = (to: number | null) => (to === null ? onClose() : onStep?.(to));
  const leave = (to: number | null) => {
    if (unsaved || dirty.counts) setLeaving({ to });
    else go(to);
  };
  const onDirtyProperties = useCallback(
    (value: boolean) => setDirty((current) => ({ ...current, properties: value })),
    [],
  );
  const onDirtyProducts = useCallback(
    (value: boolean) => setDirty((current) => ({ ...current, products: value })),
    [],
  );
  const onTypedCounts = useCallback(
    (value: boolean) => setDirty((current) => ({ ...current, counts: value })),
    [],
  );

  return (
    <>
      <Sheet open={orderId !== null} onOpenChange={(open) => (open ? undefined : leave(null))}>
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
              orderId={orderId}
              around={around}
              mover={mover}
              tab={tab}
              onTab={onTab}
              onStep={leave}
              unsaved={unsaved}
              onDirtyProperties={onDirtyProperties}
              onDirtyProducts={onDirtyProducts}
              onTypedCounts={onTypedCounts}
              onShown={onShown}
            />
          ) : null}
        </SheetContent>
      </Sheet>
      <ConfirmDialog
        open={leaving !== null}
        title={t('sales.panel.leaveTitle')}
        description={t(
          leaving?.to ? 'sales.panel.neighbours.leaveDescription' : 'sales.panel.leaveDescription',
        )}
        confirmLabel={t(leaving?.to ? 'sales.panel.neighbours.leave' : 'sales.panel.leave')}
        onConfirm={() => {
          setLeaving(null);
          setDirty(CLEAN);
          go(leaving?.to ?? null);
        }}
        onClose={() => setLeaving(null)}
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
  around,
  mover,
  tab,
  onTab,
  onStep,
  unsaved,
  onDirtyProperties,
  onDirtyProducts,
  onTypedCounts,
  onShown,
}: {
  orderId: number;
  around: readonly number[];
  mover: Mover;
  tab: PanelTab;
  onTab: (tab: PanelTab) => void;
  onStep: (orderId: number) => void;
  unsaved: boolean;
  onDirtyProperties: (dirty: boolean) => void;
  onDirtyProducts: (dirty: boolean) => void;
  onTypedCounts: (typed: boolean) => void;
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
  // Its board's, once that is known (an order of no board reads as a sale's): the order is named as
  // on its card there, and says how it is paid only on a board that takes payment.
  const kind: PipelineKind | null =
    detail && (detail.pipelineId === null || !pipeline.isPending)
      ? (pipeline.data?.kind ?? 'SALES')
      : null;
  const showsPayment = kind !== null && takesPayment(kind);

  return (
    // `@container/panel`: the sections' tabs (and the lines' unit field) stand by the panel's own
    // width, not the window's.
    <div className="@container/panel flex h-full min-h-0 flex-col">
      <SheetHeader className="gap-2 border-b border-border px-5 py-3 pr-14">
        {/*
          The next stage and the neighbours take the room beside the order's name; the documents
          stand above them, or in a panel under 72rem wide in a row of their own.
        */}
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-2">
          <div className="min-w-0 @[72rem]/panel:row-span-2">
            {/* The badges on the number's line: a row less above the lines (ADR-0201). */}
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <SheetTitle className="text-lg">{title}</SheetTitle>
              {detail ? (
                <>
                  <OrderStatusBadge status={detail.status} />
                  {kind === 'TRANSFER' ? <UrgentBadge order={detail} /> : null}
                  {showsPayment ? <PaymentLabel method={detail.paymentMethod} /> : null}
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
            <SheetDescription>{detail && kind ? ordererOf(detail, kind) : ''}</SheetDescription>
            {detail ? <OrderPlace order={detail} unsaved={unsaved} /> : null}
          </div>
          <div className="flex flex-col items-end gap-1.5 touch:gap-3.5 @[72rem]/panel:col-start-2 @[72rem]/panel:row-start-2 @[72rem]/panel:flex-row @[72rem]/panel:items-center @[72rem]/panel:justify-self-end">
            {/* Not in the order's own part of the panel: a press on it keeps the focus. */}
            <OrderNeighbours orderId={orderId} around={around} onStep={onStep} />
            {detail && kind === 'TRANSFER' ? (
              <MakeUrgentButton key={detail.id} order={detail} disabled={unsaved} />
            ) : null}
            {detail ? (
              <OrderNextStage
                order={detail}
                pipeline={pipeline.data}
                mover={mover}
                blocked={unsaved}
              />
            ) : null}
          </div>
          {detail ? (
            <div className="col-span-2 @[72rem]/panel:col-span-1 @[72rem]/panel:col-start-2 @[72rem]/panel:row-start-1 @[72rem]/panel:justify-self-end">
              <PanelActions key={detail.id} order={detail} />
            </div>
          ) : null}
        </div>
      </SheetHeader>
      <ProblemAlert problem={problemFromError(order.error)} onRetry={order.refetch} />
      {detail ? (
        // The tabs are a left column where the panel is 72rem wide (a 1366px laptop's is 75);
        // narrower (a till PC's 57rem, a tablet) they are a row on top and the lines get the width
        // (ADR-0201).
        <Tabs
          // Another order starts its sections anew: their edits and typed counts are its own.
          key={detail.id}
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
          {/* A field reached with Tab or Enter stops clear of the sticky part header and footer. */}
          <div className="min-h-0 flex-1 scroll-pt-16 scroll-pb-20 overflow-y-auto p-5">
            <TabsContent value="overview" forceMount hidden={current !== 'overview'}>
              <OrderOverview
                order={detail}
                pipeline={pipeline.data}
                mover={mover}
                blocked={unsaved}
                onTab={onTab}
                properties={
                  <OrderProperties
                    order={detail}
                    showsPayment={showsPayment}
                    onDirty={onDirtyProperties}
                  />
                }
              />
            </TabsContent>
            <TabsContent value="products" forceMount hidden={current !== 'products'}>
              <OrderProducts
                order={detail}
                onDirty={onDirtyProducts}
                onTypedCounts={onTypedCounts}
              />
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
      {action.problem && !cancelling ? (
        <div className="basis-full">
          <ProblemAlert problem={action.problem} />
        </div>
      ) : null}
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
