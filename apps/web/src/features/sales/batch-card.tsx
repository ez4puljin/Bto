import type { ProblemDetails } from '@tugeel/api-client';
import { Decimal } from '@tugeel/shared/money';
import type { PipelineKind } from '@tugeel/shared/sales';
import { ArrowRightLeft, Layers, PencilLine, Printer, Plus, Unlink, X } from 'lucide-react';
import { memo, type MouseEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { FormField } from '@/components/form';
import { ProblemAlert } from '@/components/problem-alert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { formatTugrik } from '@/lib/money';
import { usePrintFormat } from '@/lib/print-format';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { cn } from '@/lib/utils';
import { randomUuid } from '@/lib/uuid';
import { useBatchMutations } from './batches-api';
import { BATCH_DRAG_TYPE, warehouseProgress } from './batch-items';
import { HiddenOrders, SellDialog } from './move-dialogs';
import { NextStageButtons } from './next-stage-buttons';
import { OrdererNames, OrderStatusBadge } from './order-badges';
import { PICK_TONES } from './pick-tones';
import type { OrderCard, SalesStage } from './pipelines-api';
import { printBatchSheets } from './print-jobs';
import { UrgentBadge } from './priority-menu';
import type { BatchMover } from './use-batch-mover';
import { asksOrganization } from './use-mover';

const INTERACTIVE = 'a, button, input, select, textarea, label, [role="menuitem"]';

/** What a batch asks of its board; the same functions on every render (`useStableActions`). */
export type BatchCardActions = {
  open: (card: OrderCard, stage: SalesStage) => void;
  /** `oneStep`: by the button at its foot, not the menu. */
  move: (
    id: number,
    cards: readonly OrderCard[],
    from: SalesStage,
    to: SalesStage,
    oneStep: boolean,
  ) => void;
  add: (id: number, stage: SalesStage) => void;
  remove: (id: number, orderId: number) => void;
  dissolve: (id: number) => void;
  /** «Бараа засах»: the combined list per warehouse. */
  edit: (id: number) => void;
  dragStart: (id: number, cards: readonly OrderCard[], from: SalesStage) => void;
  dragEnd: () => void;
};

/**
 * «Ачилтаар бэлдэх» on the board (ADR-0280): the batch as one solid card — its number, the orders
 * inside it (each opens its own panel, where it is edited as before), each warehouse's progress
 * over all of them and the total. It goes to the next stage with the button at its foot
 * (ADR-0404), or is dragged or moved through its menu, as one; the menu also prints the A4 sheets,
 * adds orders of the stage, and dissolves it. Under a filter it lists the orders found and says how
 * many others go with them; how far it is stays told by all of them. Memoised, as `BoardCard` is.
 */
export const BatchCard = memo(function BatchCard({
  id,
  kind,
  cards,
  rest,
  stage,
  next,
  targets,
  moving,
  canAdd,
  canEdit,
  actions,
}: {
  id: number;
  /** The board's. */
  kind: PipelineKind;
  /** Those of its orders the board shows. */
  cards: readonly OrderCard[];
  /** Its other orders (`hiddenOrders`). */
  rest: OrderCard['batchRest'];
  /** The stage it stands on. */
  stage: SalesStage;
  /** The stage after its own; the two VAT ones side by side; empty where it may not go on. */
  next: readonly SalesStage[];
  targets: readonly SalesStage[];
  /** Its move is on its way. */
  moving: boolean;
  canAdd: boolean;
  /** The user holds the picking right and there is something to pick: «Бараа засах». */
  canEdit: boolean;
  actions: BatchCardActions;
}) {
  const { t } = useTranslation();
  const [format] = usePrintFormat();
  const title = t('sales.batch.title', { id });
  const total = cards.reduce(
    (sum, card) => (card.total === null ? sum : sum.plus(card.total)),
    new Decimal(0),
  );
  const whole = [...cards, ...rest];
  const parts = warehouseProgress(whole);
  return (
    <article
      draggable={targets.length > 0 && !moving}
      aria-label={title}
      aria-busy={moving || undefined}
      className={cn(
        'offscreen-idle relative shrink-0 rounded-lg border-2 border-primary/40 bg-card p-3 text-sm shadow-card transition-opacity',
        moving && 'pointer-events-none opacity-55',
      )}
      onDragStart={(event) => {
        if (event.target instanceof Element && event.target.closest(INTERACTIVE)) return;
        event.dataTransfer.setData(BATCH_DRAG_TYPE, String(id));
        event.dataTransfer.effectAllowed = 'move';
        actions.dragStart(id, cards, stage);
      }}
      onDragEnd={actions.dragEnd}
    >
      <div className="-my-1 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5 whitespace-nowrap">
          <Layers className="size-4 shrink-0 text-primary" aria-hidden />
          <span className="font-semibold">{title}</span>
          <span className="truncate text-xs text-muted-foreground">
            {t('sales.batch.orders', { count: whole.length })}
          </span>
        </div>
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              className="-mr-1 size-7 text-muted-foreground"
              aria-label={`${t('sales.batch.menu')}: ${title}`}
              title={`${t('sales.batch.menu')}: ${title}`}
            >
              <ArrowRightLeft />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-60">
            {targets.length > 0 ? (
              <>
                <DropdownMenuLabel>{t('sales.boards.move')}</DropdownMenuLabel>
                {targets.map((target) => (
                  <DropdownMenuItem
                    key={target.id}
                    onSelect={() => actions.move(id, cards, stage, target, false)}
                  >
                    {target.name}
                  </DropdownMenuItem>
                ))}
                <DropdownMenuSeparator />
              </>
            ) : null}
            <DropdownMenuItem onSelect={() => printBatchSheets(id, format)}>
              <Printer />
              {t('sales.batch.print')}
            </DropdownMenuItem>
            {canAdd ? (
              <DropdownMenuItem onSelect={() => actions.add(id, stage)}>
                <Plus />
                {t('sales.batch.add')}
              </DropdownMenuItem>
            ) : null}
            {canAdd ? (
              <DropdownMenuItem variant="destructive" onSelect={() => actions.dissolve(id)}>
                <Unlink />
                {t('sales.batch.dissolve')}
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {/* On their own row: beside the name they lay over it in a narrow column. */}
      <div className="-mx-1.5 mt-1 flex flex-wrap items-center">
        {canEdit ? (
          <Button
            variant="ghost"
            size="sm"
            className="h-7 gap-0.5 px-1 text-xs text-muted-foreground"
            title={t('sales.batch.edit.open')}
            aria-label={`${t('sales.batch.edit.open')}: ${title}`}
            onClick={() => actions.edit(id)}
          >
            <PencilLine className="size-3.5" />
            {t('sales.batch.edit.open')}
          </Button>
        ) : null}
        {/* The batch's picking sheet in sight, not only in the menu (owner 2026-12-07). */}
        <Button
          variant="ghost"
          size="sm"
          className="h-7 gap-0.5 px-1 text-xs text-muted-foreground"
          title={t('sales.batch.printSheet')}
          aria-label={`${t('sales.batch.printSheet')}: ${title}`}
          onClick={() => printBatchSheets(id, format)}
        >
          <Printer className="size-3.5" />
          {t('sales.batch.printSheet')}
        </Button>
      </div>
      <ul className="mt-1 divide-y divide-border/60 rounded-md border border-border/70">
        {cards.map((card) => (
          <li key={card.id} className="relative px-2 py-1 text-xs hover:bg-accent/50">
            <div className="flex flex-wrap items-center gap-x-1">
              {/* The number opens the order; the whole row is its reach. */}
              <button
                type="button"
                className="font-mono font-medium underline-offset-4 outline-none after:absolute after:inset-0 hover:underline focus-visible:after:ring-2 focus-visible:after:ring-ring"
                onClick={() => actions.open(card, stage)}
              >
                {card.number ?? t('sales.order.draftNo', { id: card.id })}
              </button>
              <span className="ml-auto flex items-center gap-1">
                {card.total !== null ? (
                  <span className="font-mono">{formatTugrik(card.total)}</span>
                ) : null}
                {canAdd ? (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="relative -my-1 -mr-1 size-6 text-muted-foreground"
                    aria-label={`${t('sales.batch.remove')}: ${card.number ?? card.id}`}
                    title={t('sales.batch.remove')}
                    onClick={() => actions.remove(id, card.id)}
                  >
                    <X className="size-3.5" />
                  </Button>
                ) : null}
              </span>
            </div>
            {/* The names take the row's whole width: beside the total they wrapped line by line. */}
            <p className="leading-snug break-words">
              <span className="mr-1 inline-flex gap-1 align-middle *:data-[slot=badge]:h-4.5 *:data-[slot=badge]:px-1.5">
                <UrgentBadge order={card} />
                <OrderStatusBadge status={card.status} />
              </span>
              <OrdererNames order={card} kind={kind} />
            </p>
          </li>
        ))}
        {rest.length > 0 ? (
          <li className="px-2 py-1 text-xs text-muted-foreground">
            {t('sales.batch.hidden', { count: rest.length })}
          </li>
        ) : null}
      </ul>
      {parts.length > 0 ? (
        <ul className="mt-2 divide-y divide-border/60 overflow-hidden rounded-md border border-border/70">
          {parts.map((part) => {
            const tone = PICK_TONES[part.status];
            const printLabel = t(
              part.status === 'DONE'
                ? 'sales.batch.printWarehouse'
                : 'sales.batch.printWarehouseSheet',
              { warehouse: part.name },
            );
            return (
              <li
                key={part.warehouseId}
                className={cn('flex items-center gap-1.5 px-2 py-1 text-xs', tone.row)}
              >
                <span className={cn('size-2 shrink-0 rounded-full', tone.dot)} aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{part.name}</span>
                  {part.pickers ? (
                    <span className="block truncate text-muted-foreground">{part.pickers}</span>
                  ) : null}
                </span>
                <span className={cn('shrink-0 font-medium', tone.text)}>
                  {t(`sales.pick.card.${part.status}`)}
                </span>
                {/* Each warehouse's own sheet at every stage (owner 2026-12-23): the ordered counts
                    to prepare by, the prepared ones once it is done. */}
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="-my-0.5 size-6 shrink-0 text-muted-foreground touch:size-11"
                  aria-label={printLabel}
                  title={printLabel}
                  onClick={(event: MouseEvent) => {
                    event.stopPropagation();
                    printBatchSheets(id, format, part.warehouseId);
                  }}
                >
                  <Printer className="size-3.5" />
                </Button>
              </li>
            );
          })}
        </ul>
      ) : null}
      {/* Not the batch's total while some of its orders are not shown. */}
      {total.gt(0) && rest.length === 0 ? (
        <div className="mt-2 flex items-center justify-between text-xs">
          <span className="text-muted-foreground">{t('sales.boards.card.total')}</span>
          <span className="font-mono text-sm font-semibold">{formatTugrik(total.toFixed(0))}</span>
        </div>
      ) : null}
      {/* A batch has no one organisation: that VAT stage is not offered (ADR-0302). */}
      <NextStageButtons
        className="mt-2"
        name={title}
        orders={whole}
        from={stage}
        stages={next.filter((entry) => !asksOrganization(entry))}
        disabled={moving}
        onMove={(target) => actions.move(id, cards, stage, target, true)}
      />
    </article>
  );
});

/**
 * «Ачилтаар бэлдэх» / «Захиалга нэмэх»: the stage's single cards with ticks (all ticked to start a
 * batch); a new batch needs two.
 */
export function BatchPickDialog({
  target,
  kind,
  onClose,
}: {
  target: { stage: SalesStage; cards: OrderCard[]; batchId: number | null } | null;
  /** The board's. */
  kind: PipelineKind;
  onClose: () => void;
}) {
  return (
    <Dialog open={target !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      {target ? (
        <BatchPickForm
          key={`${target.stage.id}:${target.batchId}`}
          target={target}
          kind={kind}
          onClose={onClose}
        />
      ) : null}
    </Dialog>
  );
}

function BatchPickForm({
  target,
  kind,
  onClose,
}: {
  target: { stage: SalesStage; cards: OrderCard[]; batchId: number | null };
  kind: PipelineKind;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const mutations = useBatchMutations();
  const action = useAction();
  const [key] = useState(randomUuid);
  const adding = target.batchId !== null;
  const [chosen, setChosen] = useState<Set<number>>(
    () => new Set(adding ? [] : target.cards.map((card) => card.id)),
  );
  const min = adding ? 1 : 2;
  const toggle = (id: number) =>
    setChosen((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const submit = () =>
    void action.run(async () => {
      const orderIds = [...chosen];
      if (target.batchId !== null) {
        await mutations.add.mutateAsync({ id: target.batchId, orderIds });
        toast.success(t('sales.batch.added'));
      } else {
        const batch = await mutations.create.mutateAsync({ orderIds, key });
        toast.success(t('sales.batch.created', { id: batch.id }));
      }
      onClose();
    });
  return (
    <DialogContent size="md">
      <DialogHeader>
        <DialogTitle>
          {adding
            ? t('sales.batch.addTitle', { id: target.batchId })
            : t('sales.batch.createTitle', { stage: target.stage.name })}
        </DialogTitle>
        <DialogDescription>
          {adding ? t('sales.batch.addDescription') : t('sales.batch.createDescription')}
        </DialogDescription>
      </DialogHeader>
      <ProblemAlert problem={action.problem} />
      {target.cards.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('sales.batch.noCards')}</p>
      ) : (
        <div className="flex max-h-[50vh] flex-col gap-1 overflow-y-auto">
          <Label className="flex min-h-9 items-center gap-2 border-b border-border px-1 pb-1 touch:min-h-11">
            <Checkbox
              checked={chosen.size === target.cards.length}
              onCheckedChange={(checked) =>
                setChosen(new Set(checked === true ? target.cards.map((card) => card.id) : []))
              }
            />
            {t('sales.batch.selectAll')}
          </Label>
          {target.cards.map((card) => (
            <Label
              key={card.id}
              className="flex min-h-9 items-center gap-2 rounded-md px-1 font-normal hover:bg-accent touch:min-h-11"
            >
              <Checkbox checked={chosen.has(card.id)} onCheckedChange={() => toggle(card.id)} />
              <span className="font-mono text-xs">
                {card.number ?? t('sales.order.draftNo', { id: card.id })}
              </span>
              <span className="min-w-0 flex-1 truncate">
                <OrdererNames order={card} kind={kind} />
              </span>
              {card.total !== null ? (
                <span className="shrink-0 font-mono text-xs">{formatTugrik(card.total)}</span>
              ) : null}
            </Label>
          ))}
        </div>
      )}
      <DialogFooter className="items-center">
        <span className="mr-auto text-xs text-muted-foreground">
          {chosen.size < min && !adding
            ? t('sales.batch.minHint')
            : t('sales.batch.selected', { count: chosen.size })}
        </span>
        <Button variant="outline" onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button
          disabled={chosen.size < min || mutations.create.isPending || mutations.add.isPending}
          onClick={submit}
        >
          {adding ? t('sales.batch.add') : t('sales.batch.create')}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}

/** The order a batch's refusal names, above the problem itself. */
export function BatchProblem({ problem }: { problem: ProblemDetails | null }) {
  const { t } = useTranslation();
  if (!problem) return null;
  const number = problem.params?.orderNumber;
  return (
    <div className="flex flex-col gap-1">
      {typeof number === 'string' ? (
        <p className="text-sm font-medium text-destructive">
          {t('sales.batch.failedOrder', { number })}
        </p>
      ) : null}
      <ProblemAlert problem={problem} />
    </div>
  );
}

/** What a batch's move asks: the reason of a CANCEL stage, a yes before a one-press sale. */
export function BatchMoveDialogs({ mover }: { mover: BatchMover }) {
  const { t } = useTranslation();
  const { pending, question } = mover;
  return (
    <>
      <SellDialog
        asked={question === 'SELL' ? pending : null}
        pending={mover.busy}
        problem={mover.problem}
        onConfirm={mover.confirm}
        onClose={mover.cancel}
      />
      <ConfirmDialog
        open={question === 'REASON'}
        title={t('sales.order.cancelTitle')}
        description={t('sales.order.cancelDescription')}
        confirmLabel={t('sales.order.cancel')}
        disabled={!mover.reason.trim()}
        pending={mover.busy}
        problem={mover.problem}
        onConfirm={() => mover.confirm()}
        onClose={() => mover.cancel()}
      >
        <HiddenOrders count={pending?.rest.length ?? 0} />
        <FormField label={t('sales.order.cancelReason')} htmlFor="batch-cancel-reason">
          <Textarea
            id="batch-cancel-reason"
            rows={2}
            value={mover.reason}
            onChange={(event) => mover.setReason(event.target.value)}
          />
        </FormField>
      </ConfirmDialog>
    </>
  );
}
