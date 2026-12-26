import { Decimal } from '@tugeel/shared/money';
import { type PipelineKind, PRINT_KINDS, type PrintKind } from '@tugeel/shared/sales';
import { ArrowRight, ArrowRightLeft, LoaderCircle, Printer, Undo2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { FloatingBar, SelectionBar } from '@/components/selection-bar';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { formatTugrik } from '@/lib/money';
import { usePrintFormat } from '@/lib/print-format';
import type { OrderCard, SalesStage } from './pipelines-api';
import { printOrders } from './print-jobs';
import { issuesStock, printsOnArrival, unfinishedFor } from './stage-moves';
import { type Mover, orderOfCard, takesMany } from './use-mover';

/**
 * What is done with the ticked cards at once (ADR-0404): the next stage with one press, their
 * documents on one printout, another stage from the menu. A sale takes those whose warehouses are
 * done; the others stay ticked where they are. While the cards are on their way the bar counts
 * them and stops the rest.
 */
export function TickedBar({
  kind,
  from,
  live,
  cards,
  next,
  targets,
  mover,
  onClear,
}: {
  /** The board's. */
  kind: PipelineKind;
  /** The stage the ticked cards stand on; null: nothing is ticked. */
  from: SalesStage | null;
  /** The live stages of the pipeline. */
  live: readonly SalesStage[];
  cards: readonly OrderCard[];
  next: readonly SalesStage[];
  targets: readonly SalesStage[];
  mover: Mover;
  onClear: () => void;
}) {
  const { t } = useTranslation();
  const [format] = usePrintFormat();
  if (mover.progress) {
    return (
      <FloatingBar label={t('common.selection')}>
        <span
          role="status"
          className="flex items-center gap-2 px-1 text-sm font-medium tabular-nums"
        >
          <LoaderCircle aria-hidden className="size-4 animate-spin text-primary" />
          {t('sales.boards.ticked.progress', mover.progress)}
        </span>
        <Button variant="outline" size="sm" onClick={mover.stop}>
          {t('sales.boards.ticked.stop')}
        </Button>
      </FloatingBar>
    );
  }
  if (!from) return null;
  const orders = cards.map((card) => orderOfCard(card, kind));
  const total = orders.reduce((sum, order) => sum.plus(order.amount ?? 0), new Decimal(0));
  const together = (stage: SalesStage) => orders.length === 1 || takesMany(stage);
  const others = targets.filter(
    (stage) => together(stage) && !next.some((entry) => entry.id === stage.id),
  );
  const readyFor = (stage: SalesStage) =>
    orders.filter((order) => unfinishedFor(stage, order) === null);
  const move = (stage: SalesStage) => {
    const ready = readyFor(stage);
    mover.start({
      orders: ready,
      to: stage,
      from,
      live,
      oneStep: true,
      staying: orders.length - ready.length,
    });
  };
  const print = (kind: PrintKind) =>
    printOrders(
      kind,
      cards.map((card) => card.id),
      format,
    );
  // Drafts have no prices: nothing to print a sales document from (ADR-0057 #7).
  const kinds = PRINT_KINDS.filter(
    (kind) => kind === 'PICK_LIST' || cards.some((card) => card.total !== null),
  );
  return (
    <SelectionBar count={cards.length} onClear={onClear}>
      {total.gt(0) ? (
        <span className="mr-1 font-mono text-sm font-semibold">
          {formatTugrik(total.toFixed(0))}
        </span>
      ) : null}
      {next.filter(together).map((stage) => {
        const ready = readyFor(stage).length > 0;
        const back = stage.position < from.position;
        const Icon = back ? Undo2 : printsOnArrival(stage) ? Printer : ArrowRight;
        const hint = back
          ? t('sales.boards.next.unconfirmed', { stage: stage.name })
          : ready
            ? undefined
            : t('sales.boards.ticked.noneReady');
        return (
          // The hint stands on the wrapper: a disabled button answers no pointer.
          <span key={stage.id} title={hint}>
            <Button
              size="sm"
              className={issuesStock(stage) ? 'bg-success hover:bg-success/90' : undefined}
              disabled={!ready}
              onClick={() => move(stage)}
            >
              <Icon />
              {stage.name}
            </Button>
          </span>
        );
      })}
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" size="sm">
            <Printer />
            {t('sales.print.print')}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="center">
          {kinds.map((kind) => (
            <DropdownMenuItem key={kind} onSelect={() => print(kind)}>
              {t(`sales.printKinds.${kind}`)}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      {others.length > 0 ? (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm">
              <ArrowRightLeft />
              {t('sales.boards.ticked.elsewhere')}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="center" className="max-h-80 overflow-y-auto">
            {others.map((stage) => (
              <DropdownMenuItem
                key={stage.id}
                disabled={readyFor(stage).length === 0}
                onSelect={() => move(stage)}
              >
                {stage.name}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </SelectionBar>
  );
}
