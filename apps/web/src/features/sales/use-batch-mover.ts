import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useHasPermission } from '@/app/auth-context';
import { usePrintFormat } from '@/lib/print-format';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { randomUuid } from '@/lib/uuid';
import { useBatchMutations } from './batches-api';
import { type SalesStage, useCardMoves } from './pipelines-api';
import { printOrders } from './print-jobs';
import { canTakeBack, issuesStock, type MovingOrder } from './stage-moves';
import { type MovedOrder, MOVE_TOASTS, unsold } from './use-mover';

export interface BatchMoveRequest {
  id: number;
  /** Those of its orders this screen shows. */
  orders: readonly MovedOrder[];
  /** Its others, which a filter leaves out: the batch moves whole. */
  rest: readonly MovingOrder[];
  to: SalesStage;
  /** The stage this screen shows it on (ADR-0399). */
  from: SalesStage;
  /** The live stages of its pipeline: whether the move may be taken back. */
  live: readonly SalesStage[];
  /** The «дараагийн шат» button (ADR-0404): a sale or a transfer asks first. */
  oneStep?: boolean;
}

function questionOf({ orders, rest, to, oneStep }: BatchMoveRequest): 'REASON' | 'SELL' | null {
  if (to.action === 'CANCEL') return 'REASON';
  return oneStep && issuesStock(to) && unsold([...orders, ...rest]).length > 0 ? 'SELL' : null;
}

/**
 * Moving a batch (ADR-0280): the request with its key; a CANCEL stage asks the reason first and a
 * one-press sale a yes (ADR-0404); then the stage's documents of every order moved, printed over
 * the board. A refusal names the order that stopped it.
 */
export function useBatchMover() {
  const { t } = useTranslation();
  const mutations = useBatchMutations();
  const cards = useCardMoves();
  const moveAny = useHasPermission('sales.orders.moveAny');
  const action = useAction();
  const [format] = usePrintFormat();
  const [pending, setPending] = useState<BatchMoveRequest | null>(null);
  const [reason, setReason] = useState('');
  // A step keeps its key until it went through (`useCardMoves`).
  const keys = useRef(new Map<string, string>());
  const run = (request: BatchMoveRequest, why?: string, takingBack = false) =>
    void action.run(async () => {
      const { id, orders, rest, to, from, live } = request;
      const step = `${id}:${from.id}:${to.id}`;
      const key = keys.current.get(step) ?? randomUuid();
      keys.current.set(step, key);
      const result = await mutations.move.mutateAsync({
        id,
        key,
        stageId: to.id,
        fromStageId: from.id,
        reason: why,
      });
      keys.current.delete(step);
      cards.place({
        orderIds: result.orderIds,
        pipelineId: to.pipelineId,
        stageId: to.id,
        changed: { stageEnteredAt: new Date().toISOString() },
      });
      setPending(null);
      setReason('');
      const reversible =
        !takingBack &&
        [...orders, ...rest].every((order) => canTakeBack(live, from, to, moveAny, order));
      toast.success(t('sales.batch.moved', { id, count: result.orderIds.length, stage: to.name }), {
        group: MOVE_TOASTS,
        ...(reversible
          ? {
              action: {
                label: t('sales.boards.takeBack'),
                run: () => run({ ...request, to: from, from: to }, undefined, true),
              },
            }
          : {}),
      });
      if (takingBack) return;
      for (const kind of result.print) printOrders(kind, result.orderIds, format);
    });
  const busy = mutations.move.isPending;
  return {
    pending,
    question: pending ? questionOf(pending) : null,
    reason,
    setReason,
    problem: action.problem,
    busy,
    /** The batch whose move is on its way. */
    movingId: busy ? (mutations.move.variables?.id ?? null) : null,
    start(request: BatchMoveRequest) {
      if (busy) return;
      action.clear();
      if (questionOf(request) === null) run(request);
      else setPending(request);
    },
    /** The question is answered. */
    confirm: () => {
      if (pending) run(pending, reason.trim() || undefined);
    },
    cancel: () => {
      setPending(null);
      setReason('');
      action.clear();
    },
  };
}

export type BatchMover = ReturnType<typeof useBatchMover>;
