import type { ProblemDetails } from '@tugeel/api-client';
import { isFinished, type PipelineKind, type PrintKind, SOLD_STATUSES } from '@tugeel/shared/sales';
import { businessDate } from '@tugeel/shared/time';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApiClient } from '@/app/api-client-context';
import { useHasPermission } from '@/app/auth-context';
import { formatTugrik } from '@/lib/money';
import { usePrintFormat } from '@/lib/print-format';
import { problemFromError, problemOf, unwrap } from '@/lib/problem';
import { toast } from '@/lib/toast';
import { reportWork } from '@/lib/unfinished-work';
import type { SalesOrder } from './api';
import { ordererOf } from './orderer';
import {
  type EbarimtBuyerFound,
  type MoveResult,
  type OrderCard,
  type SalesStage,
  useCardMoves,
} from './pipelines-api';
import { atPrepared } from './prepared';
import { printOrders } from './print-jobs';
import { canTakeBack, issuesStock, isVatSale, type MovingOrder } from './stage-moves';

/** An order a move is about, as its card or its panel shows it. */
export interface MovedOrder extends MovingOrder {
  id: number;
  number: string | null;
  /** Whose it is, as its board names it. */
  orderer: string;
  /** What the sale would bill now; null for a draft without prices. */
  amount: string | null;
}

/** A card, as a move takes it off a board of that kind. */
export const orderOfCard = (card: OrderCard, kind: PipelineKind): MovedOrder => ({
  ...card,
  orderer: ordererOf(card, kind),
  amount: card.preparedTotal ?? card.total,
});

/** The order open in its panel, as a move takes it. */
export const orderOfDetail = (order: SalesOrder, kind: PipelineKind): MovedOrder => ({
  ...order,
  orderer: ordererOf(order, kind),
  amount: atPrepared(order).total,
});

export interface MoveRequest {
  /** One order, or the cards ticked on a stage (ADR-0404). */
  orders: readonly MovedOrder[];
  to: SalesStage;
  /** The stage this screen shows them on (ADR-0399); null: another pipeline's. */
  from: SalesStage | null;
  /** The live stages of their pipeline: whether the move may be taken back. */
  live: readonly SalesStage[];
  /**
   * The «дараагийн шат» button (ADR-0404): what the stage prints goes to the printer at once, and
   * because one press is easily a wrong one, a sale or a transfer asks first.
   */
  oneStep?: boolean;
  /** How many of the ticked cards stay: their warehouses are not done, so they can't be sold yet. */
  staying?: number;
}

/** An order that did not move, and why. */
export interface MoveFailure {
  order: MovedOrder;
  problem: ProblemDetails;
}

/** What is asked before the cards move. */
export type MoveQuestion = 'REASON' | 'ORGANIZATION' | 'SELL';

/** ADR-0302: a stage whose sale issues an organisation's VAT receipt. */
export const asksOrganization = (stage: SalesStage) =>
  isVatSale(stage) && stage.ebarimtBuyer === 'ORGANIZATION';

/**
 * Whether several cards may go into the stage together: a cancellation's reason and an
 * organisation's register number are asked for one order at a time.
 */
export const takesMany = (stage: SalesStage) =>
  stage.action !== 'CANCEL' && !asksOrganization(stage);

/** Those the move would sell or transfer now; one sold before only moves. */
export const unsold = <T extends MovingOrder>(orders: readonly T[]) =>
  orders.filter((order) => !SOLD_STATUSES.includes(order.status));

function questionOf({ orders, to, oneStep }: MoveRequest): MoveQuestion | null {
  if (to.action === 'CANCEL') return 'REASON';
  if (unsold(orders).length === 0) return null;
  if (asksOrganization(to)) return 'ORGANIZATION';
  return oneStep && issuesStock(to) ? 'SELL' : null;
}

/** The documents a move prints: the stage's own; a VAT sale's receipt is on the sales document. */
function printsOf(result: MoveResult, to: SalesStage): PrintKind[] {
  return isVatSale(to) && result.order.number && !result.print.includes('DELIVERY_NOTE')
    ? [...result.print, 'DELIVERY_NOTE']
    : result.print;
}

/**
 * Requests of one press on their way together: stock is reserved and issued one order at a time,
 * and a draft may be reserved on its way to any stage.
 */
const atOnce = (to: SalesStage, orders: readonly MovedOrder[]) =>
  (to.action === 'NONE' || to.action === 'PICK') &&
  orders.every((order) => order.status !== 'DRAFT')
    ? 3
    : 1;

/** Presses whose cards are on their way: their papers print after the last one. */
let running = 0;
reportWork(() => running > 0);

/** Works through the items in their order, `limit` at a time. */
async function each<T>(items: readonly T[], limit: number, work: (item: T) => Promise<void>) {
  const rest = items.values();
  running += 1;
  try {
    await Promise.all(
      Array.from({ length: limit }, async () => {
        for (const item of rest) await work(item);
      }),
    );
  } finally {
    running -= 1;
  }
}

/** An order that moved: as it was before, and the server's answer. */
interface Moved {
  before: MovedOrder;
  result: MoveResult;
}

/** The move priced the order and reserved its goods: on the stage that does it, or on the way past. */
const wasConfirmed = ({ before, result }: Moved, to: SalesStage) =>
  to.action === 'CONFIRM' ||
  (before.status === 'DRAFT' && ['CONFIRMED', 'PICKING'].includes(result.order.status));

/** Toasts about moves take each other's place: quick presses never stack a pile of them. */
export const MOVE_TOASTS = 'sales-moves';

/**
 * Moving cards (ADR-0056 #3), on the board or from the order panel (ADR-0059): each order's
 * request with its own key, a question first where the stage asks one, then the documents the
 * stage prints — offered in a dialog after a drag or the menu, printed at once after the
 * «дараагийн шат» button (ADR-0404) — and, after a sale on a stage with «e-Barimt гаргах», the
 * order's e-Barimt receipt (ADR-0185). Several presses may be on their way at once; a press for
 * many cards shows how far it has come and may be stopped. A move that changed only the card's
 * place is taken back from its toast. A confirmation of a customer with an overdue debt goes
 * through and reminds in red (ADR-0101).
 */
export function useMover() {
  const { t } = useTranslation();
  const cards = useCardMoves();
  const moveAny = useHasPermission('sales.orders.moveAny');
  const [format] = usePrintFormat();
  const [pending, setPending] = useState<MoveRequest | null>(null);
  const [reason, setReason] = useState('');
  const [print, setPrint] = useState<{
    orderId: number;
    kinds: PrintKind[];
    /** The order's number when its sale prepared an e-Barimt receipt to print. */
    ebarimtOrder: string | null;
  } | null>(null);
  // Until the user closes them, or the order moves after all: the next card's press must not hide
  // why this one stayed.
  const [failures, setFailures] = useState<readonly MoveFailure[]>([]);
  const onTheWay = useRef(new Set<number>());
  const [moving, setMoving] = useState<ReadonlySet<number>>(new Set());
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const stopped = useRef(false);
  // ADR-0302: the organisation of a VAT receipt, typed and checked before the move.
  const api = useApiClient();
  const [buyerNo, setBuyerNoState] = useState('');
  const [buyer, setBuyer] = useState<EbarimtBuyerFound | null>(null);
  const [checking, setChecking] = useState(false);
  const [buyerProblem, setBuyerProblem] = useState<ProblemDetails | null>(null);

  const isAbout = (orders: readonly MovedOrder[]) => (failure: MoveFailure) =>
    orders.some((order) => order.id === failure.order.id);
  const forget = (orders: readonly MovedOrder[]) => {
    const theirs = isAbout(orders);
    setFailures((list) => list.filter((failure) => !theirs(failure)));
  };
  const clearAnswers = () => {
    setReason('');
    setBuyerNoState('');
    setBuyer(null);
    setBuyerProblem(null);
  };

  /** Owner 2026-12-08: what is unusual about a move is a reminder, never a refusal. */
  const remind = (moved: readonly Moved[], to: SalesStage) => {
    const orders = moved.map(({ result }) => result.order);
    const [late, ...later] = orders.filter(
      (order) =>
        order.fulfilment === 'DELIVERY' &&
        order.deliveryDate < businessDate() &&
        !isFinished(order.status),
    );
    if (late) {
      toast.warning(
        later.length > 0
          ? t('sales.boards.movedPastDeliveryMany', { count: later.length + 1 })
          : t('sales.boards.movedPastDelivery', { date: late.deliveryDate }),
      );
    }
    if (to.action === 'CANCEL' && orders.some((order) => SOLD_STATUSES.includes(order.status))) {
      toast.warning(t('sales.boards.movedSoldToCancel'));
    }
    const [debt, ...debts] = moved
      .filter((entry) => wasConfirmed(entry, to))
      .flatMap(({ result }) => result.order.customerOverdue ?? []);
    if (debt) {
      toast.warning(
        debts.length > 0
          ? t('sales.overdue.confirmedMany', { count: debts.length + 1 })
          : t('sales.overdue.confirmed', { amount: formatTugrik(debt.amount) }),
      );
    }
  };

  const documents = (moved: readonly MoveResult[], { to, oneStep }: MoveRequest) => {
    if (oneStep) {
      const byKind = new Map<PrintKind, number[]>();
      for (const result of moved) {
        for (const kind of printsOf(result, to)) {
          byKind.set(kind, [...(byKind.get(kind) ?? []), result.order.id]);
        }
      }
      for (const [kind, orderIds] of byKind) printOrders(kind, orderIds, format);
      return;
    }
    const [result] = moved;
    const kinds = result ? printsOf(result, to) : [];
    if (!result || kinds.length === 0) return;
    setPrint({
      orderId: result.order.id,
      kinds,
      ebarimtOrder: isVatSale(to) ? result.order.number : null,
    });
  };

  const run = async (
    request: MoveRequest,
    answer: { reason?: string; ebarimtBuyerNo?: string } = {},
    takingBack = false,
  ) => {
    const { to, from, live } = request;
    // A second press on a card that is on its way already does nothing.
    const orders = request.orders.filter((order) => !onTheWay.current.has(order.id));
    if (orders.length === 0) return;
    const many = orders.length > 1;
    for (const order of orders) onTheWay.current.add(order.id);
    setMoving(new Set(onTheWay.current));
    forget(orders);
    if (many) {
      stopped.current = false;
      setProgress({ done: 0, total: orders.length });
      setPending((current) => (current === request ? null : current));
    }
    const results = new Map<number, MoveResult>();
    await each(orders, many ? atOnce(to, orders) : 1, async (order) => {
      try {
        if (many && stopped.current) return;
        const result = await cards.send({
          orderId: order.id,
          stageId: to.id,
          fromStageId: from?.id,
          ...answer,
        });
        results.set(order.id, result);
        cards.place({
          orderIds: [order.id],
          pipelineId: result.order.pipelineId,
          stageId: to.id,
          changed: {
            status: result.order.status,
            stageEnteredAt: result.order.stageEnteredAt ?? result.order.updatedAt,
          },
        });
      } catch (error) {
        const problem = problemFromError(error) ?? problemOf(error);
        setFailures((list) => [...list, { order, problem }]);
      } finally {
        onTheWay.current.delete(order.id);
        setMoving(new Set(onTheWay.current));
        if (many) setProgress((now) => now && { ...now, done: now.done + 1 });
      }
    });
    if (many) setProgress(null);
    // Refused too: the card may stand elsewhere by now (ADR-0399).
    void cards.refresh();

    // In the order they stood on the board, whichever was answered first.
    const moved = orders.flatMap((before): Moved[] => {
      const result = results.get(before.id);
      return result ? [{ before, result }] : [];
    });
    const [first] = moved;
    if (!first) return;
    // Only its own question closes: another card's may be open by now.
    setPending((current) => (current === request ? null : current));
    const back = from
      ? {
          orders: moved.map(({ before, result }) => ({ ...before, status: result.order.status })),
          to: from,
          from: to,
          live,
        }
      : null;
    const reversible =
      !takingBack &&
      back !== null &&
      moved.every(({ before }) => canTakeBack(live, back.to, to, moveAny, before));
    const said = {
      number: first.result.order.number ?? t('sales.order.draftNo', { id: first.before.id }),
      count: moved.length,
      stage: to.name,
    };
    const one = moved.length === 1;
    toast.success(
      takingBack
        ? t(one ? 'sales.boards.movedBack' : 'sales.boards.movedBackMany', said)
        : t(one ? 'sales.boards.moved' : 'sales.boards.movedMany', said),
      {
        group: MOVE_TOASTS,
        ...(reversible && back
          ? {
              action: { label: t('sales.boards.takeBack'), run: () => void run(back, {}, true) },
            }
          : {}),
      },
    );
    if (takingBack) return;
    remind(moved, to);
    documents(
      moved.map(({ result }) => result),
      request,
    );
  };

  return {
    pending,
    question: pending ? questionOf(pending) : null,
    reason,
    setReason,
    print,
    /** What the open question's own move ran into. */
    problem: pending ? (failures.find(isAbout(pending.orders))?.problem ?? null) : null,
    /** The moves refused with no question open for them, the latest last. */
    failures: pending ? failures.filter((failure) => !isAbout(pending.orders)(failure)) : failures,
    dismissFailures: () => setFailures([]),
    /** The orders whose move is on its way. */
    moving,
    busy: moving.size > 0,
    /** How far a press for many cards has come; null: none is running. */
    progress,
    /** Those not on their way yet stay where they are. */
    stop: () => {
      stopped.current = true;
    },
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
    start(request: MoveRequest) {
      if (questionOf(request) === null) {
        void run(request);
        return;
      }
      clearAnswers();
      forget(request.orders);
      setPending(request);
    },
    /** The question is answered. */
    confirm: () => {
      if (!pending) return;
      switch (questionOf(pending)) {
        case 'ORGANIZATION':
          if (buyer) void run(pending, { ebarimtBuyerNo: buyerNo.trim() });
          return;
        case 'REASON':
          void run(pending, { reason: reason.trim() });
          return;
        default:
          void run(pending);
      }
    },
    cancel: () => {
      if (pending) forget(pending.orders);
      setPending(null);
      clearAnswers();
    },
    closePrint: () => setPrint(null),
  };
}

export type Mover = ReturnType<typeof useMover>;
