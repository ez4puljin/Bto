import { Send } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ListCard, SegmentedControl } from '@/components/list';
import { ProblemAlert } from '@/components/problem-alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import type { WarehousePrinter } from '@/features/printing/printing-api';
import { usePrintFormat } from '@/lib/print-format';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { cn } from '@/lib/utils';
import { randomUuid } from '@/lib/uuid';
import { promiseText } from './priority';
import {
  type TransferHall,
  type TransferTarget,
  type TransferWaiting,
  useDispatchTransfers,
} from './transfer-board-api';
import { useAutoPapers, usePrintSentLists } from './transfer-papers-api';
import type { TransferWindow } from './transfer-rows';

const TARGETS: readonly TransferTarget[] = ['WAREHOUSE', 'LEAD'];
/** Where the lead's pick lists come out belongs to the PC, so this browser keeps it. */
const STORAGE_KEY = 'tugeel.transferTarget.v1';

function readTarget(): TransferTarget {
  try {
    return TARGETS.find((one) => one === window.localStorage.getItem(STORAGE_KEY)) ?? 'WAREHOUSE';
  } catch {
    return 'WAREHOUSE';
  }
}

/**
 * «Үндсэн ачилт хүлээж буй» (ADR-0413): the orders no warehouse has yet, all of them ticked, where
 * their pick lists come out, and the one button that makes them a batch a hall and prints. Printing
 * on the lead's own PC is offered to those who oversee the papers.
 */
export function TransferWaitingPanel({
  className,
  window: transferWindow,
  left,
  onLeft,
  waiting,
  halls,
  hallOf,
  printers,
  oversees,
  onOpen,
}: {
  className?: string;
  /** The main load, or urgent orders not sent yet: those go each alone, always to the warehouses. */
  window: TransferWindow;
  /** What was unticked: an order that comes in meanwhile goes with the load. */
  left: ReadonlySet<number>;
  onLeft: (left: ReadonlySet<number>) => void;
  waiting: readonly TransferWaiting[];
  halls: readonly TransferHall[];
  /** The hall's name when the table holds several. */
  hallOf: (pipelineId: number) => string | null;
  printers: readonly WarehousePrinter[];
  oversees: boolean;
  onOpen: (orderId: number) => void;
}) {
  const { t } = useTranslation();
  const titleId = useId();
  const [chosen, setChosen] = useState(readTarget);
  const [key, setKey] = useState(randomUuid);
  const [format] = usePrintFormat();
  const [auto] = useAutoPapers();
  const dispatch = useDispatchTransfers();
  const printSent = usePrintSentLists(format);
  const action = useAction();
  const urgent = transferWindow === 'URGENT';
  const target = oversees && !urgent ? chosen : 'WAREHOUSE';
  const sends = new Set(halls.filter((hall) => hall.canSend).map((hall) => hall.pipelineId));
  const mine = waiting.filter((order) => sends.has(order.pipelineId));
  const ticked = mine.filter((order) => !left.has(order.orderId));
  const out = new Set(ticked.flatMap((order) => order.warehouseIds));
  const notReady = printers.filter(
    (printer) => out.has(printer.warehouseId) && printer.health !== 'ok',
  );
  const tick = (ids: readonly number[], on: boolean) => {
    const next = new Set(left);
    for (const id of ids) {
      if (on) next.delete(id);
      else next.add(id);
    }
    onLeft(next);
  };
  const choose = (next: TransferTarget) => {
    setChosen(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Storage blocked: the choice lasts until the page is closed.
    }
  };
  const send = () =>
    void action.run(async () => {
      const orderIds = ticked.map((order) => order.orderId);
      const sent = await dispatch.mutateAsync({ orderIds, target, key });
      setKey(randomUuid());
      onLeft(new Set());
      toast.success(t('sales.transferBoard.waiting.sent', { count: orderIds.length }));
      // The PC that prints by itself takes them on its own.
      if (target === 'WAREHOUSE' || auto) return;
      await printSent(sent).catch(() => toast.warning(t('sales.transferBoard.waiting.notPrinted')));
    });

  return (
    <ListCard {...(className ? { className } : {})}>
      <section aria-labelledby={titleId}>
        <header className="flex items-center gap-2 border-b border-border px-3 py-2">
          {mine.length > 0 ? (
            <Checkbox
              aria-label={t('sales.transferBoard.waiting.all')}
              checked={
                ticked.length === mine.length ? true : ticked.length === 0 ? false : 'indeterminate'
              }
              onCheckedChange={(on) =>
                tick(
                  mine.map((order) => order.orderId),
                  on === true,
                )
              }
            />
          ) : null}
          <h2 id={titleId} className="text-sm font-semibold">
            {t(
              urgent
                ? 'sales.transferBoard.waiting.urgentTitle'
                : 'sales.transferBoard.waiting.title',
            )}
          </h2>
          {waiting.length > 0 ? <Badge variant="secondary">{waiting.length}</Badge> : null}
        </header>
        {waiting.length === 0 ? (
          <p className="px-3 py-3 text-sm text-muted-foreground">
            {t('sales.transferBoard.waiting.empty')}
          </p>
        ) : (
          <ul className="grid max-h-60 grid-cols-[repeat(auto-fill,minmax(min(16rem,100%),1fr))] overflow-y-auto @5xl:max-h-[calc(100dvh-27rem)] @5xl:min-h-32">
            {waiting.map((order) => (
              <WaitingOrder
                key={order.orderId}
                order={order}
                hall={hallOf(order.pipelineId)}
                ticked={!left.has(order.orderId)}
                canTick={sends.has(order.pipelineId)}
                onTick={(on) => tick([order.orderId], on)}
                onOpen={() => onOpen(order.orderId)}
              />
            ))}
          </ul>
        )}
        {waiting.length === 0 ? null : mine.length === 0 ? (
          <p className="border-t border-border px-3 py-2 text-xs text-muted-foreground">
            {t('sales.transferBoard.waiting.notAllowed')}
          </p>
        ) : (
          <footer className="flex flex-wrap items-center gap-2 border-t border-border px-3 py-2.5">
            {oversees && !urgent ? (
              <SegmentedControl
                name={t('sales.transferBoard.waiting.where')}
                options={TARGETS}
                value={target}
                label={(one) => t(`sales.transferBoard.waiting.targets.${one}`)}
                onChange={choose}
              />
            ) : null}
            <Button
              className="@5xl:w-full"
              disabled={ticked.length === 0}
              pending={dispatch.isPending}
              onClick={send}
            >
              <Send />
              {t(
                urgent
                  ? 'sales.transferBoard.waiting.sendUrgent'
                  : 'sales.transferBoard.waiting.send',
                { count: ticked.length },
              )}
            </Button>
            {target === 'WAREHOUSE' && notReady.length > 0 ? (
              <p className="w-full text-xs text-warning">
                {t('sales.transferBoard.waiting.notReady', {
                  warehouses: notReady.map((printer) => printer.warehouseName).join(', '),
                })}
              </p>
            ) : null}
            <ProblemAlert problem={action.problem} />
          </footer>
        )}
      </section>
    </ListCard>
  );
}

function WaitingOrder({
  order,
  hall,
  ticked,
  canTick,
  onTick,
  onOpen,
}: {
  order: TransferWaiting;
  hall: string | null;
  ticked: boolean;
  canTick: boolean;
  onTick: (on: boolean) => void;
  onOpen: () => void;
}) {
  const { t } = useTranslation();
  const number = order.number ?? String(order.orderId);
  return (
    <li className={cn('flex gap-2.5 border-b border-border/60 px-3 py-2', !ticked && 'opacity-60')}>
      {canTick ? (
        <Checkbox
          className="mt-0.5"
          aria-label={t('sales.transferBoard.waiting.tick', { number })}
          checked={ticked}
          onCheckedChange={(on) => onTick(on === true)}
        />
      ) : null}
      <div className="min-w-0 flex-1 text-xs">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="text-sm font-medium">
            {order.createdByName ?? t('sales.movementPaper.nobody')}
          </span>
          {order.urgent ? <Badge variant="destructive">{t('sales.priority.urgent')}</Badge> : null}
          {order.unchosen && !order.urgent ? (
            <Badge variant="warning" title={t('sales.transferBoard.waiting.unchosenHint')}>
              {t('sales.transferBoard.waiting.unchosen')}
            </Badge>
          ) : null}
          {order.late ? <Badge variant="warning">{t('sales.overview.counts.late')}</Badge> : null}
        </p>
        <p className="text-muted-foreground">
          <button
            type="button"
            className="relative font-mono text-link after:absolute after:-inset-x-2 after:-inset-y-3 hover:underline"
            onClick={onOpen}
          >
            {number}
          </button>
          {[
            '',
            hall,
            t('sales.transferBoard.products', { count: order.products }),
            promiseText(order.createdAt),
          ]
            .filter((text) => text !== null)
            .join(' · ')}
        </p>
        {order.note ? <p className="break-words">{order.note}</p> : null}
      </div>
    </li>
  );
}
