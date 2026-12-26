import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useHasPermission } from '@/app/auth-context';
import { Button } from '@/components/ui/button';
import { type SalesOrder, usePrefetchOrders } from './api';
import { NextStageButtons } from './next-stage-buttons';
import type { SalesPipeline } from './pipelines-api';
import { nextStages } from './stage-moves';
import { type Mover, orderOfDetail } from './use-mover';

/**
 * «‹ 3 / 12 ›» (ADR-0404): the orders before and after the open one, in the column or the list it
 * was opened from, without closing the panel. While the pointer is here its neighbours are read
 * ahead, so the next one opens at once.
 */
export function OrderNeighbours({
  orderId,
  around,
  onStep,
}: {
  orderId: number;
  /** The orders of the column or the list, as they stood when one of them was opened. */
  around: readonly number[];
  onStep: (orderId: number) => void;
}) {
  const { t } = useTranslation();
  const prefetch = usePrefetchOrders();
  const [near, setNear] = useState(false);
  const at = around.indexOf(orderId);
  const before = at > 0 ? around[at - 1] : undefined;
  const after = at >= 0 ? around[at + 1] : undefined;
  useEffect(() => {
    if (near) prefetch([before, after].filter((id) => id !== undefined));
  }, [near, before, after, prefetch]);
  if (at < 0 || around.length < 2) return null;
  const step = (id: number | undefined, label: string, Icon: typeof ChevronLeft) => (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      disabled={id === undefined}
      aria-label={label}
      title={label}
      onClick={() => {
        if (id !== undefined) onStep(id);
      }}
    >
      <Icon />
    </Button>
  );
  return (
    <div
      role="group"
      aria-label={t('sales.panel.neighbours.group')}
      className="flex items-center gap-0.5 touch:gap-2"
      onPointerEnter={() => setNear(true)}
      onPointerLeave={() => setNear(false)}
      onFocus={() => setNear(true)}
      onBlur={() => setNear(false)}
    >
      {step(before, t('sales.panel.neighbours.previous'), ChevronLeft)}
      <span className="min-w-12 text-center font-mono text-[0.8125rem] whitespace-nowrap text-muted-foreground">
        {t('sales.panel.neighbours.position', { at: at + 1, count: around.length })}
      </span>
      {step(after, t('sales.panel.neighbours.next'), ChevronRight)}
    </div>
  );
}

/**
 * The card's own «дараагийн шат» button for the open order (ADR-0404). None for an order of a
 * batch, which goes on with the others, nor for an archived one, which is off the board.
 */
export function OrderNextStage({
  order,
  pipeline,
  mover,
  blocked,
}: {
  order: SalesOrder;
  pipeline: SalesPipeline | undefined;
  mover: Mover;
  /** Unsaved edits: the stage waits until they are saved. */
  blocked: boolean;
}) {
  const { t } = useTranslation();
  const moveAny = useHasPermission('sales.orders.moveAny');
  if (!pipeline || order.batchId !== null || order.archivedAt !== null) return null;
  const live = pipeline.stages.filter((stage) => stage.archivedAt === null);
  const from = live.find((stage) => stage.id === order.stageId);
  if (!from) return null;
  return (
    <NextStageButtons
      className="[&_button]:min-h-9 [&_button]:px-3.5"
      name={order.number ?? t('sales.order.draftNo', { id: order.id })}
      orders={[order]}
      from={from}
      stages={nextStages(live, from, moveAny, order.status === 'DRAFT')}
      disabled={blocked || mover.moving.has(order.id)}
      onMove={(to) =>
        mover.start({
          orders: [orderOfDetail(order, pipeline.kind)],
          to,
          from,
          live,
          oneStep: true,
        })
      }
    />
  );
}
