import type { ProblemDetails } from '@tugeel/api-client';
import {
  type EbarimtBuyer,
  isFinished,
  type OrderStatus,
  type PrintKind,
  type StageAction,
} from '@tugeel/shared/sales';
import { businessDate } from '@tugeel/shared/time';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApiClient } from '@/app/api-client-context';
import { formatTugrik } from '@/lib/money';
import { problemFromError, unwrap } from '@/lib/problem';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { randomUuid } from '@/lib/uuid';
import { type EbarimtBuyerFound, useSalesMutations } from './pipelines-api';

/** An order whose goods have left: a cancel stage only moves it. */
const SOLD: readonly OrderStatus[] = ['DELIVERED', 'INVOICED', 'CLOSED'];

/** What a move needs to know of its target stage. */
export interface MoveTarget {
  id: number;
  action: StageAction;
  /** ADR-0185: a sale on this stage prepares the invoice's e-Barimt receipt. */
  ebarimt?: boolean;
  /** ADR-0302: whose receipt; ORGANIZATION asks for the register number before the move. */
  ebarimtBuyer?: EbarimtBuyer;
}

/** ADR-0302: a stage whose sale issues an organisation's VAT receipt. */
export const asksOrganization = (stage: MoveTarget) =>
  stage.action === 'SALE' && stage.ebarimt === true && stage.ebarimtBuyer === 'ORGANIZATION';

/**
 * Moving a card (ADR-0056 #3), on the board or from the order panel (ADR-0059): the request with
 * its key, a reason first for a CANCEL stage, then the documents the stage prints and, after a
 * sale on a stage with «e-Barimt гаргах», the order's e-Barimt receipt (ADR-0185). A confirmation
 * of a customer with an overdue debt goes through and reminds in red (ADR-0101).
 */
export function useMover() {
  const { t } = useTranslation();
  const mutations = useSalesMutations();
  const action = useAction();
  const [pending, setPending] = useState<{
    orderId: number;
    stage: MoveTarget;
    from?: number;
  } | null>(null);
  const [reason, setReason] = useState('');
  const [print, setPrint] = useState<{
    orderId: number;
    kinds: PrintKind[];
    /** The order's number when its sale prepared an e-Barimt receipt to print. */
    ebarimtOrder: string | null;
  } | null>(null);
  const [key, setKey] = useState(randomUuid);
  // ADR-0302: the organisation of a VAT receipt, typed and checked before the move.
  const api = useApiClient();
  const [buyerNo, setBuyerNoState] = useState('');
  const [buyer, setBuyer] = useState<EbarimtBuyerFound | null>(null);
  const [checking, setChecking] = useState(false);
  const [buyerProblem, setBuyerProblem] = useState<ProblemDetails | null>(null);
  const resetBuyer = () => {
    setBuyerNoState('');
    setBuyer(null);
    setBuyerProblem(null);
  };

  const run = (
    orderId: number,
    stage: MoveTarget,
    from?: number,
    why?: string,
    ebarimtBuyerNo?: string,
  ) =>
    void action.run(async () => {
      const result = await mutations.move.mutateAsync({
        orderId,
        key,
        stageId: stage.id,
        fromStageId: from,
        reason: why,
        ...(ebarimtBuyerNo ? { ebarimtBuyerNo } : {}),
      });
      setKey(randomUuid());
      setPending(null);
      setReason('');
      resetBuyer();
      // Owner 2026-12-08: what is unusual about the move is a reminder, never a refusal.
      const moved = result.order;
      if (
        moved.fulfilment === 'DELIVERY' &&
        moved.deliveryDate < businessDate() &&
        !isFinished(moved.status)
      ) {
        toast.warning(t('sales.boards.movedPastDelivery', { date: moved.deliveryDate }));
      }
      if (stage.action === 'CANCEL' && SOLD.includes(moved.status)) {
        toast.warning(t('sales.boards.movedSoldToCancel'));
      }
      const overdue = result.order.customerOverdue;
      if (stage.action === 'CONFIRM' && overdue) {
        toast.warning(t('sales.overdue.confirmed', { amount: formatTugrik(overdue.amount) }));
      }
      const ebarimtOrder =
        stage.action === 'SALE' && stage.ebarimt === true ? result.order.number : null;
      // The receipt prints on the sales document (ADR-0352): a VAT stage always offers it.
      const kinds: PrintKind[] =
        ebarimtOrder && !result.print.includes('DELIVERY_NOTE')
          ? [...result.print, 'DELIVERY_NOTE']
          : result.print;
      if (kinds.length > 0 || ebarimtOrder) {
        setPrint({ orderId, kinds, ebarimtOrder });
      }
    });
  return {
    pending,
    reason,
    setReason,
    print,
    problem: action.problem,
    busy: mutations.move.isPending,
    /** ADR-0302: the organisation asked for by the stage, typed, checked and found. */
    buyerNo,
    buyer,
    checking,
    buyerProblem,
    setBuyerNo(value: string) {
      setBuyerNoState(value);
      setBuyer(null);
      setBuyerProblem(null);
    },
    async checkBuyer() {
      const no = buyerNo.trim();
      if (!no) return;
      setChecking(true);
      setBuyerProblem(null);
      try {
        setBuyer(
          unwrap(
            await api.GET('/api/v1/sales-orders/ebarimt-buyer', { params: { query: { no } } }),
          ),
        );
      } catch (error) {
        setBuyer(null);
        setBuyerProblem(problemFromError(error));
      } finally {
        setChecking(false);
      }
    },
    /** `from`: the stage this screen shows the card on (ADR-0399). */
    start(orderId: number, stage: MoveTarget, from?: number) {
      action.clear();
      resetBuyer();
      if (stage.action === 'CANCEL' || asksOrganization(stage))
        setPending({ orderId, stage, from });
      else run(orderId, stage, from);
    },
    confirm() {
      if (!pending) return;
      if (asksOrganization(pending.stage)) {
        if (buyer) run(pending.orderId, pending.stage, pending.from, undefined, buyerNo.trim());
      } else run(pending.orderId, pending.stage, pending.from, reason.trim());
    },
    cancel() {
      setPending(null);
      setReason('');
      resetBuyer();
      action.clear();
    },
    closePrint: () => setPrint(null),
  };
}

export type Mover = ReturnType<typeof useMover>;
