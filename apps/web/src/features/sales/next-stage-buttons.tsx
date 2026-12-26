import { ArrowRight, Printer, Undo2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { SalesStage } from './pipelines-api';
import { issuesStock, type MovingOrder, printsOnArrival, unfinishedFor } from './stage-moves';

/**
 * «Дараагийн шат» (ADR-0404): the order goes on with one press, the button named after the stage
 * it goes to, with a printer when that stage prints and green where the goods leave. Two VAT
 * stages side by side are two buttons. A sale waits, grey, until every warehouse is done; the hint
 * names those still preparing. A draft that came there unconfirmed is sent back to the stage that
 * does it, with an arrow the other way.
 */
export function NextStageButtons({
  name,
  orders,
  from,
  stages,
  disabled = false,
  onMove,
  className,
}: {
  /** What moves, for a screen reader: the order's number or the batch. */
  name: string;
  /** The order, or the orders of a batch. */
  orders: readonly MovingOrder[];
  /** The stage they stand on. */
  from: SalesStage;
  /** Its `nextStages`. */
  stages: readonly SalesStage[];
  disabled?: boolean;
  onMove: (stage: SalesStage) => void;
  className?: string;
}) {
  const { t } = useTranslation();
  if (stages.length === 0) return null;
  return (
    <div className={cn('flex gap-1.5', className)}>
      {stages.map((stage) => {
        const waiting = orders
          .map((order) => unfinishedFor(stage, order))
          .filter((names) => names !== null);
        const names = [...new Set(waiting.flat())].join(', ');
        const back = stage.position < from.position;
        const label = t('sales.boards.next.label', { stage: stage.name, name });
        const hint = back
          ? t('sales.boards.next.unconfirmed', { stage: stage.name })
          : waiting.length === 0
            ? label
            : names
              ? t('sales.boards.next.waits', { names })
              : t('sales.boards.next.notPrepared');
        return (
          // The hint stands on the wrapper: a disabled button answers no pointer.
          <span key={stage.id} className="flex min-w-0 flex-1" title={hint}>
            <Button
              variant="outline"
              size="sm"
              disabled={disabled || waiting.length > 0}
              aria-label={hint === label ? label : `${label}. ${hint}`}
              className={cn(
                'h-auto min-h-7 w-full justify-between gap-1.5 rounded-xl px-2.5 py-0.5 text-left leading-tight whitespace-normal',
                issuesStock(stage) &&
                  'border-success/40 bg-success-soft text-success hover:bg-success-soft hover:border-success',
              )}
              onClick={() => onMove(stage)}
            >
              <span className="flex min-w-0 items-center gap-1.5">
                {back ? <Undo2 aria-hidden /> : null}
                {printsOnArrival(stage) && !back ? <Printer aria-hidden /> : null}
                <span className="line-clamp-2 min-w-0 break-words">{stage.name}</span>
              </span>
              {back ? null : <ArrowRight aria-hidden className="opacity-70" />}
            </Button>
          </span>
        );
      })}
    </div>
  );
}
