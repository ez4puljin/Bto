import { AlertTriangle, ArchiveRestore, Check } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useHasPermission } from '@/app/auth-context';
import { NativeSelect } from '@/components/native-select';
import { FactChips } from '@/components/record-sheet';
import { ProblemAlert } from '@/components/problem-alert';
import { Button } from '@/components/ui/button';
import { useOrderInvoice } from '@/features/finance/api';
import { SettlementBadge } from '@/features/finance/badges';
import { ErxesOrderSection } from '@/features/erxes/erxes-order-section';
import { useErxesCreatorName } from '@/features/erxes/erxes-texts';
import { useBranches } from '@/features/identity/api';
import { formatUbDateTime, formatUbMinute } from '@/lib/dayjs';
import { formatTugrik } from '@/lib/money';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { cn } from '@/lib/utils';
import { PREPARED_FOR_STATUSES } from '@tugeel/shared/sales';
import type { SalesOrder } from './api';
import { OrderActivity } from './order-activity';
import type { PanelTab } from './order-panel-tabs';
import {
  placeName,
  type SalesPipeline,
  type SalesStage,
  useBoardTree,
  useSalesMutations,
} from './pipelines-api';
import { promiseText, useSetsPriority } from './priority';
import { PriorityMenu, UrgentBadge } from './priority-menu';
import { canMoveTo } from './stage-moves';
import { type Mover, orderOfDetail } from './use-mover';

/**
 * The customer's overdue debt in red (ADR-0101): a reminder only, the order still goes on.
 */
export function CustomerOverdueNote({ overdue }: { overdue: SalesOrder['customerOverdue'] }) {
  const { t } = useTranslation();
  if (!overdue) return null;
  return (
    <p
      role="status"
      className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-danger-soft px-3 py-2 text-sm text-destructive"
    >
      <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span>
        {overdue.oldestDueDate
          ? t('sales.overdue.since', {
              amount: formatTugrik(overdue.amount),
              date: overdue.oldestDueDate,
            })
          : t('sales.overdue.amount', { amount: formatTugrik(overdue.amount) })}
      </span>
    </p>
  );
}

/**
 * «Ерөнхий» (ADR-0059, erxes's Overview): where the order stands among its pipeline's stages and
 * where it may go next, the facts of the order as labelled chips, its note and the latest activity.
 */
export function OrderOverview({
  order,
  pipeline,
  mover,
  blocked,
  onTab,
  properties,
}: {
  order: SalesOrder;
  pipeline: SalesPipeline | undefined;
  mover: Mover;
  /** Unsaved edits: the stage waits until they are saved. */
  blocked: boolean;
  onTab: (tab: PanelTab) => void;
  /** «Мэдээлэл», edited here since the owner's request of 2026-12-08. */
  properties: ReactNode;
}) {
  const { t } = useTranslation();
  const tree = useBoardTree();
  const branches = useBranches();
  const branchId = tree.data?.find((board) => board.id === order.boardId)?.branchId ?? null;
  const branch =
    branchId === null
      ? null
      : (branches.data?.find((entry) => entry.id === branchId)?.name ?? null);
  const invoiced = order.status === 'INVOICED' || order.status === 'CLOSED';
  const invoice = useOrderInvoice(order.id, invoiced);
  // A copied erxes deal whose creator is no Bto user shows the erxes name (ADR-0218 #5).
  const erxesCreator = useErxesCreatorName(order.id);
  // The customer, the way the goods are taken, the day and the payment stand in the editable
  // cards below (owner 2026-12-08), not among these chips.
  const setsPriority = useSetsPriority();
  const prepared = PREPARED_FOR_STATUSES.includes(order.status);
  const facts: { label: string; value: ReactNode }[] = [
    // Its place in the work (ADR-0409), set here as on the card.
    ...(prepared && (setsPriority || order.urgent || order.promisedAt !== null)
      ? [
          {
            label: t('sales.priority.place'),
            value: (
              <span className="flex flex-wrap items-center gap-2">
                <UrgentBadge order={order} />
                {order.promisedAt === null
                  ? t('sales.priority.none')
                  : t('sales.priority.promisedAt', { at: promiseText(order.promisedAt) })}
                <PriorityMenu
                  order={order}
                  title={order.number ?? String(order.id)}
                  className="-my-1"
                />
              </span>
            ),
          },
        ]
      : []),
    ...(branch ? [{ label: t('sales.panel.branch'), value: branch }] : []),
    ...(order.pipelineName
      ? [
          {
            label: t('sales.order.place'),
            value: placeName(order.boardName, order.pipelineName),
          },
        ]
      : []),
    {
      label: t('sales.order.createdBy'),
      value: t('sales.panel.createdAt', {
        name: order.createdByName ?? erxesCreator ?? t('sales.panel.activity.someone'),
        at: formatUbDateTime(Date.parse(order.createdAt)),
      }),
    },
    ...(order.loading
      ? [
          {
            label: t('sales.order.loaded'),
            value: t('sales.order.loadedValue', {
              name: order.loading.driverName ?? t('sales.panel.activity.someone'),
              at: formatUbMinute(order.loading.loadedAt),
            }),
          },
        ]
      : []),
    ...(invoiced
      ? [
          {
            label: t('sales.order.invoice'),
            value: invoice.data ? (
              <span className="flex flex-wrap items-center gap-2">
                <Link
                  className="font-mono text-link underline-offset-2 hover:underline"
                  to={`/finance/invoices?invoice=${invoice.data.id}`}
                >
                  {invoice.data.number}
                </Link>
                <SettlementBadge
                  settlement={invoice.data.settlement}
                  status={invoice.data.status}
                  overdue={invoice.data.overdue}
                />
              </span>
            ) : (
              t('sales.order.noInvoice')
            ),
          },
        ]
      : []),
    ...(order.subtotal !== null && order.discountTotal !== null && order.discountTotal !== '0'
      ? [
          { label: t('sales.order.subtotal'), value: formatTugrik(order.subtotal) },
          { label: t('sales.order.discount'), value: `−${formatTugrik(order.discountTotal)}` },
        ]
      : []),
    {
      label: t('sales.order.total'),
      value: order.total === null ? t('sales.panel.totalLater') : formatTugrik(order.total),
    },
  ];

  return (
    <div className="flex flex-col gap-5">
      {pipeline && order.stageId !== null ? (
        <StageProgress order={order} pipeline={pipeline} mover={mover} blocked={blocked} />
      ) : null}
      <CustomerOverdueNote overdue={order.customerOverdue} />
      {order.archivedAt ? <ArchivedNote order={order} /> : null}
      {properties}
      <FactChips facts={facts} />
      <ErxesOrderSection order={order} />
      <section>
        <div className="mb-1 flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">{t('sales.panel.recent')}</h3>
          <Button variant="link" size="sm" onClick={() => onTab('activity')}>
            {t('sales.panel.allActivity')}
          </Button>
        </div>
        <OrderActivity order={order} limit={5} />
      </section>
    </div>
  );
}

/**
 * An archived order (owner 2026-12-08): said at the top of «Ерөнхий», with «Самбар руу буцаах»
 * putting its card back on the stage it was archived from.
 */
function ArchivedNote({ order }: { order: SalesOrder }) {
  const { t } = useTranslation();
  const mutations = useSalesMutations();
  const action = useAction();
  return (
    <section
      role="status"
      className="flex flex-col gap-2 rounded-lg border border-warning/40 bg-warning-soft px-3 py-2 text-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>{t('sales.finder.archivedNote', { stage: order.stageName ?? '' })}</span>
        {order.canEdit ? (
          <Button
            size="sm"
            variant="outline"
            disabled={mutations.unarchiveOrder.isPending}
            onClick={() =>
              void action.run(async () => {
                await mutations.unarchiveOrder.mutateAsync(order.id);
                toast.success(t('sales.work.unarchivedOrder'));
              })
            }
          >
            <ArchiveRestore />
            {t('sales.finder.backToBoard')}
          </Button>
        ) : null}
      </div>
      <ProblemAlert problem={action.problem} />
    </section>
  );
}

/**
 * The pipeline's stages as steps (erxes): those behind the order ticked, its own one marked, each
 * one the user may move into a button; the select beside them moves too. A CANCEL stage asks its
 * reason first and a stage's documents are offered after the move (the mover's dialogs).
 */
function StageProgress({
  order,
  pipeline,
  mover,
  blocked,
}: {
  order: SalesOrder;
  pipeline: SalesPipeline;
  mover: Mover;
  blocked: boolean;
}) {
  const { t } = useTranslation();
  const stages = pipeline.stages.filter((stage) => stage.archivedAt === null && stage.canView);
  const current = stages.findIndex((stage) => stage.id === order.stageId);
  // ADR-0129: the neighbours only, unless the user holds the right to jump stages.
  const moveAny = useHasPermission('sales.orders.moveAny');
  const live = pipeline.stages.filter((stage) => stage.archivedAt === null);
  const at = live.find((stage) => stage.id === order.stageId);
  const may = (stage: SalesStage) => (at ? canMoveTo(live, at, stage, moveAny) : stage.canMove);
  const move = (stage: SalesStage) => {
    if (stage.id === order.stageId) return;
    mover.start({
      orders: [orderOfDetail(order, pipeline.kind)],
      to: stage,
      from: pipeline.stages.find((entry) => entry.id === order.stageId) ?? null,
      live,
    });
  };
  const busy = blocked || mover.moving.has(order.id);

  return (
    <section aria-label={t('sales.panel.stageSteps')} className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <NativeSelect
          aria-label={t('sales.panel.stage')}
          className="w-56"
          value={order.stageId ?? ''}
          disabled={busy}
          onChange={(event) => {
            const stage = stages.find(
              (entry) => entry.id === Number.parseInt(event.target.value, 10),
            );
            if (stage) move(stage);
          }}
        >
          {stages.map((stage) => (
            <option
              key={stage.id}
              value={stage.id}
              disabled={stage.id !== order.stageId && !may(stage)}
            >
              {stage.name}
            </option>
          ))}
        </NativeSelect>
        {/*
          A finger moves through the select: the steps are named only on hover and stand too close
          to press one, and a tap moved the order at once (ADR-0201); there they are a picture.
        */}
        <ol className="flex min-w-0 flex-1 items-center overflow-x-auto py-1 touch:pointer-events-none">
          {stages.map((stage, index) => {
            const done = current >= 0 && index < current;
            const here = index === current;
            return (
              <li key={stage.id} className="flex min-w-0 flex-1 items-center last:flex-none">
                <button
                  type="button"
                  title={stage.name}
                  aria-label={here ? stage.name : t('sales.panel.moveTo', { name: stage.name })}
                  aria-current={here ? 'step' : undefined}
                  disabled={here || !may(stage) || busy}
                  onClick={() => move(stage)}
                  className={cn(
                    'flex size-8 shrink-0 items-center justify-center rounded-full border-2 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-default',
                    done || here
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'border-border bg-background text-muted-foreground enabled:hover:border-primary/60',
                    here && 'ring-4 ring-primary/20',
                  )}
                >
                  {done || here ? <Check className="size-4" /> : null}
                </button>
                {index < stages.length - 1 ? (
                  <span
                    aria-hidden
                    className={cn(
                      'h-0.5 min-w-4 flex-1',
                      index < current ? 'bg-primary' : 'bg-border',
                    )}
                  />
                ) : null}
              </li>
            );
          })}
        </ol>
      </div>
      {blocked ? (
        <p className="text-[0.8125rem] text-warning">{t('sales.panel.saveFirst')}</p>
      ) : null}
    </section>
  );
}
