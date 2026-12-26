import { Decimal } from '@tugeel/shared/money';
import {
  BOARD_LIMITS,
  CARD_SORTS,
  LINE_EDIT_STATUSES,
  type CardSort,
  PRINT_KINDS,
  type PrintKind,
} from '@tugeel/shared/sales';
import { ChevronsRightLeft, Ellipsis, Layers, Plus, Printer } from 'lucide-react';
import { type DragEvent, type RefObject, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useHasPermission } from '@/app/auth-context';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { SegmentedControl } from '@/components/list';
import { PrintFormatToggle } from '@/components/print-format-toggle';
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
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Label } from '@/components/ui/label';
import { formatTugrik } from '@/lib/money';
import { usePrintFormat } from '@/lib/print-format';
import { problemFromError } from '@/lib/problem';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { cn } from '@/lib/utils';
import { BatchCard, BatchMoveDialogs, BatchPickDialog, BatchProblem } from './batch-card';
import { BoardCard } from './board-card';
import { BatchEditDialog } from './batch-edit-dialog';
import { columnItems, hiddenOrders } from './batch-items';
import { useBatchMover } from './use-batch-mover';
import { useBatchMutations } from './batches-api';
import { LineEditDialog } from './line-edit-dialog';
import { ordererOf } from './orderer';
import {
  type FilterQuery,
  type OrderCard,
  type SalesPipeline,
  type SalesStage,
  type StageCards,
  useBoardTree,
  usePipeline,
  useSalesMutations,
  useStageCards,
} from './pipelines-api';
import { printOrders } from './print-jobs';
import { canMoveTo, type MovingOrder, nextStages } from './stage-moves';
import { StageMark } from './stage-mark';
import { PLAIN_COLUMN, STAGE_TONES } from './stage-tones';
import { TickedBar } from './ticked-bar';
import { type Mover, orderOfCard, takesMany } from './use-mover';
import { useStageFolds } from './use-stage-folds';
import { useTickedCards } from './use-ticked-cards';

const DRAG_TYPE = 'application/x-tugeel-order';
/** Space kept under the board, in rem: the page's bottom padding (`pb-10`) less the `-mb-7` below. */
const BELOW_BOARD_REM = 0.75;
/** The least a fitted board takes: a stage's head and about two cards (the floor is 600px high). */
const MIN_BOARD = 280;
/** The orders a batch takes (ADR-0280, `BATCH_STATUSES`): before the main transaction. */
const BATCH_JOINABLE: readonly OrderCard['status'][] = ['DRAFT', 'CONFIRMED', 'PICKING', 'PACKED'];

/**
 * «Самбараар» (ADR-0056 #8, ADR-0057 #7): the pipeline's visible stages as columns in their own
 * sort, the cards sent on with the button at their foot, or dragged (or moved through a menu) from
 * stage to stage, one by one or the ticked ones together (ADR-0404); a stage header holds its
 * count and total, «+» (a new order in a stage without an action) and the stage's «⋯» menu. The
 * board fits the window (ADR-0066; a tablet too, ADR-0201): each column scrolls its own cards under
 * its header and the sideways scrollbar stays in view. A pipeline has about eleven stages and
 * orders in one to four of them, so a stage without orders folds into a narrow strip and the others
 * share the width (owner 2026-12-23, screens of 1920 and less); `useStageFolds` keeps the choices.
 */
export function BoardView({
  pipeline,
  filters,
  mover,
  canCreate,
  onOpen,
  onNew,
  onShowStage,
}: {
  pipeline: SalesPipeline;
  filters: FilterQuery;
  /** The page's own, so a move goes on and its refusal stays when another pipeline is opened. */
  mover: Mover;
  canCreate: boolean;
  /** An order opened, with the orders of its column as they stand: the panel steps through them. */
  onOpen: (orderId: number, around: readonly number[]) => void;
  /** «+» on a stage: a new order landing there (ADR-0059: the create dialog). */
  onNew: (stageId: number) => void;
  /** «Дахин N карт жагсаалтад»: the list view narrowed to that stage. */
  onShowStage: (stageId: number) => void;
}) {
  const { t } = useTranslation();
  const { kind } = pipeline;
  const cards = useStageCards(pipeline.id, filters);
  // The «Засвар» of a card (ADR-0175): a keeper's own warehouse's lines, the office every line.
  const picks = useHasPermission('sales.orders.pick');
  const manages = useHasPermission('sales.orders.manage');
  const canEditLines = picks || manages;
  // Owner 2026-12-07: the warehouse lead edits on any stage, everyone else on a picking stage.
  const editsAnywhere = useHasPermission('sales.orders.pickLead');
  const [editing, setEditing] = useState<number | null>(null);
  const stages = pipeline.stages.filter((stage) => stage.archivedAt === null && stage.canView);
  // ADR-0129: neighbours only, unless the user holds the right to jump stages and boards.
  const moveAny = useHasPermission('sales.orders.moveAny');
  const live = pipeline.stages.filter((stage) => stage.archivedAt === null);
  const tree = useBoardTree();
  const elsewhere = moveAny
    ? (tree.data ?? []).flatMap((board) =>
        board.pipelines
          .filter((entry) => entry.id !== pipeline.id && entry.archivedAt === null)
          .map((entry) => ({ id: entry.id, name: `${board.name} · ${entry.name}` })),
      )
    : [];
  const ticked = useTickedCards(cards.data);
  const moved = (card: OrderCard) => orderOfCard(card, kind);
  const [dragging, setDragging] = useState<{
    cards: readonly OrderCard[];
    from: SalesStage;
    /** «Ачилтаар бэлдэх» (ADR-0280): a batch dragged as one. */
    batchId: number | null;
  } | null>(null);
  const [printFormat] = usePrintFormat();
  const batchMover = useBatchMover();
  const batchMutations = useBatchMutations();
  const [picking, setPicking] = useState<{
    stage: SalesStage;
    cards: OrderCard[];
    batchId: number | null;
  } | null>(null);
  const [dissolving, setDissolving] = useState<number | null>(null);
  // «Бараа засах» on a batch (owner 2026-12-07): its combined list, per warehouse.
  const [editingBatch, setEditingBatch] = useState<number | null>(null);
  const batchAction = useAction();
  const [elsewhereTarget, setElsewhereTarget] = useState<{
    card: OrderCard;
    pipelineId: number;
  } | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const folds = useStageFolds();
  const [printing, setPrinting] = useState<{ stage: SalesStage; column: StageCards } | null>(null);
  // Owner 2026-12-08: the board archives a stage's orders; a stage itself only in the settings.
  const [archiving, setArchiving] = useState<{ stage: SalesStage; count: number } | null>(null);
  const mutations = useSalesMutations();
  const action = useAction();
  const board = useRef<HTMLDivElement>(null);
  const height = useBoardHeight(board);

  /** Whether what is dragged may be dropped on the stage. */
  const takes = (stage: SalesStage) =>
    dragging !== null &&
    canMoveTo(live, dragging.from, stage, moveAny) &&
    (dragging.batchId !== null || dragging.cards.length === 1 || takesMany(stage));
  const dropOn = (stage: SalesStage) => (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    setOver(null);
    setDragging(null);
    if (!dragging || !takes(stage)) return;
    const { from, batchId } = dragging;
    const orders = dragging.cards.map(moved);
    if (batchId !== null) {
      const rest = hiddenOrders(dragging.cards);
      batchMover.start({ id: batchId, orders, rest, to: stage, from, live });
      return;
    }
    // Many dropped together go on as from their bar: one question, one printout.
    mover.start({ orders, to: stage, from, live, oneStep: orders.length > 1 });
  };
  const sort = (stage: SalesStage, value: CardSort) =>
    void action.run(async () => {
      await mutations.sortStage.mutateAsync({ id: stage.id, sort: value });
    });
  const archive = () =>
    void action.run(async () => {
      if (!archiving) return;
      const result = await mutations.archiveCards.mutateAsync(archiving.stage.id);
      const left = Math.max(0, archiving.count - result.archived);
      if (left > 0) {
        toast.warning(t('sales.work.archivedAllLeft', { count: result.archived, left }));
      } else {
        toast.success(t('sales.work.archivedCards', { count: result.archived }));
      }
      setArchiving(null);
    });

  const problem =
    problemFromError(cards.error) ??
    (archiving ? null : action.problem) ??
    (dissolving !== null ? null : batchAction.problem);
  const singlesOf = (stage: SalesStage) =>
    (cards.data?.find((entry) => entry.stageId === stage.id)?.cards ?? []).filter(
      (card) => card.batchId === null && BATCH_JOINABLE.includes(card.status),
    );
  const removeFromBatch = (batchId: number, orderId: number) =>
    void batchAction.run(async () => {
      await batchMutations.remove.mutateAsync({ id: batchId, orderId });
      toast.success(t('sales.batch.removed'));
    });
  const dissolve = () =>
    void batchAction.run(async () => {
      if (dissolving === null) return;
      await batchMutations.dissolve.mutateAsync(dissolving);
      toast.success(t('sales.batch.dissolved'));
      setDissolving(null);
    });
  // A search (customer, or the number's last digits) keeps only the stages it found cards in.
  const searching = Boolean(filters.q);
  const shownStages =
    searching && cards.data
      ? stages.filter(
          (stage) => (cards.data.find((entry) => entry.stageId === stage.id)?.count ?? 0) > 0,
        )
      : stages;

  const tickedStage = live.find((stage) => stage.id === ticked.stageId) ?? null;
  const targetsOf = (stage: SalesStage) =>
    stages.filter((target) => canMoveTo(live, stage, target, moveAny));
  const nextOf = (stage: SalesStage, standing: readonly MovingOrder[]) =>
    nextStages(
      live,
      stage,
      moveAny,
      standing.every((card) => card.status === 'DRAFT'),
    );

  return (
    <>
      {problem ? (
        <div className="mb-3">
          <ProblemAlert problem={problem} />
        </div>
      ) : null}
      {batchMover.problem && !batchMover.pending ? (
        <div className="mb-3">
          <BatchProblem problem={batchMover.problem} />
        </div>
      ) : null}
      {/* The bar of the ticked cards takes its room from the columns, never covers their feet. */}
      <div
        ref={board}
        style={height === null ? undefined : { height }}
        className="flex flex-col md:-mb-7"
      >
        <div className="flex min-h-0 flex-1 gap-3 overflow-x-auto overscroll-x-contain pb-2">
          {searching && cards.data && shownStages.length === 0 ? (
            <p className="px-2 py-6 text-sm text-muted-foreground">{t('sales.work.searchEmpty')}</p>
          ) : null}
          {shownStages.map((stage) => {
            const column = cards.data?.find((entry) => entry.stageId === stage.id);
            const more = column ? column.count - column.cards.length : 0;
            // ADR-0129 #3: the columns that hold or move stock are tinted, each action marked.
            const tone = STAGE_TONES[stage.action];
            const count = column?.count ?? 0;
            // Only once the cards have loaded, so the board does not jump while it loads.
            const empty = Boolean(cards.data) && count === 0;
            const folded = folds.isFolded(stage.id, empty);
            const takesDrop = takes(stage);
            const dropRefused = dragging !== null && dragging.from.id !== stage.id && !takesDrop;
            const targets = targetsOf(stage);
            const items = columnItems(column?.cards ?? []);
            const open = (orderId: number) =>
              onOpen(
                orderId,
                items.flatMap((item) =>
                  item.kind === 'batch' ? item.cards.map((card) => card.id) : [item.card.id],
                ),
              );
            const singles = ticked.singles(stage.id);
            const tickedHere = ticked.stageId === stage.id ? ticked.cards.length : 0;
            return (
              <section
                key={stage.id}
                aria-label={stage.name}
                data-over={over === stage.id ? 'true' : undefined}
                data-action={stage.action}
                data-folded={folded ? 'true' : undefined}
                className={cn(
                  'flex min-h-0 flex-col rounded-xl transition-opacity data-[over=true]:ring-2 data-[over=true]:ring-ring/60',
                  folded ? 'w-11 shrink-0' : 'max-w-96 min-w-62 flex-1 p-2',
                  tone?.column || PLAIN_COLUMN,
                  dropRefused && 'opacity-40',
                )}
                onDragOver={(event) => {
                  if (!takesDrop) return;
                  event.preventDefault();
                  if (over !== stage.id) setOver(stage.id);
                }}
                onDragLeave={(event) => {
                  // Moving onto a child of the column is not leaving it.
                  if (
                    event.relatedTarget instanceof Node &&
                    event.currentTarget.contains(event.relatedTarget)
                  ) {
                    return;
                  }
                  setOver((current) => (current === stage.id ? null : current));
                }}
                onDrop={dropOn(stage)}
              >
                {folded ? (
                  <FoldedStage
                    stage={stage}
                    count={count}
                    onOpen={() => folds.setFolded(stage.id, false, empty)}
                    onNew={
                      canCreate && stage.action === 'NONE' && stage.canMove
                        ? () => onNew(stage.id)
                        : null
                    }
                  />
                ) : (
                  <>
                    <header className="shrink-0 px-1.5 pt-0.5 pb-2">
                      <div className="flex items-start gap-1">
                        <h2
                          className={cn(
                            'line-clamp-2 min-w-0 flex-1 pt-0.5 text-sm leading-snug font-semibold break-words',
                            tone?.title,
                          )}
                          title={stage.name}
                        >
                          {stage.name}
                        </h2>
                        {canCreate && stage.action === 'NONE' && stage.canMove ? (
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            aria-label={`${t('sales.work.addHere')}: ${stage.name}`}
                            title={`${t('sales.work.addHere')}: ${stage.name}`}
                            onClick={() => onNew(stage.id)}
                          >
                            <Plus className="size-4" />
                          </Button>
                        ) : null}
                        <StageMenu
                          stage={stage}
                          onFold={() => folds.setFolded(stage.id, true, empty)}
                          onBatch={
                            stage.canMove
                              ? () => {
                                  batchAction.clear();
                                  setPicking({ stage, cards: singlesOf(stage), batchId: null });
                                }
                              : null
                          }
                          onSort={(value) => sort(stage, value)}
                          onPrint={() =>
                            setPrinting({
                              stage,
                              column: column ?? {
                                stageId: stage.id,
                                count: 0,
                                total: '0',
                                cards: [],
                              },
                            })
                          }
                          onArchiveCards={() => {
                            action.clear();
                            setArchiving({ stage, count });
                          }}
                        />
                      </div>
                      {/* The same second line in every column, so the cards start at one height. */}
                      <div className="mt-1 flex min-h-5.5 flex-wrap items-center gap-x-1.5 gap-y-1">
                        {singles > 0 ? (
                          <label className="-m-1.5 grid size-7 shrink-0 cursor-pointer place-items-center touch:-m-3.5 touch:size-11">
                            <Checkbox
                              checked={
                                tickedHere === 0
                                  ? false
                                  : tickedHere === singles
                                    ? true
                                    : 'indeterminate'
                              }
                              aria-label={t('sales.boards.ticked.all', { stage: stage.name })}
                              title={t('sales.boards.ticked.all', { stage: stage.name })}
                              onCheckedChange={(value) => ticked.tickAll(stage.id, value === true)}
                            />
                          </label>
                        ) : null}
                        <StageCount count={count} />
                        <StageMark action={stage.action} />
                        {column && new Decimal(column.total).gt(0) ? (
                          <span className="ml-auto font-mono text-xs font-medium whitespace-nowrap text-muted-foreground">
                            {formatTugrik(column.total)}
                          </span>
                        ) : null}
                      </div>
                    </header>
                    {/* overscroll-y only: shift + wheel chains sideways to the board (ADR-0129 #4). */}
                    <div className="-mx-1 flex min-h-24 flex-1 flex-col gap-2 overflow-y-auto overscroll-y-contain px-1 py-0.5 [scrollbar-width:thin]">
                      {items.map((item) => {
                        if (item.kind === 'batch') {
                          const rest = hiddenOrders(item.cards);
                          const whole = [...item.cards, ...rest];
                          const move = (target: SalesStage, oneStep: boolean) =>
                            batchMover.start({
                              id: item.id,
                              orders: item.cards.map(moved),
                              rest,
                              to: target,
                              from: stage,
                              live,
                              oneStep,
                            });
                          return (
                            <BatchCard
                              key={`batch-${item.id}`}
                              id={item.id}
                              kind={kind}
                              cards={item.cards}
                              rest={rest}
                              stage={stage}
                              targets={targets}
                              next={nextOf(stage, whole)}
                              moving={batchMover.movingId === item.id}
                              canAdd={stage.canMove}
                              onOpen={open}
                              onNext={(target) => move(target, true)}
                              onMove={(target) => move(target, false)}
                              onAdd={() => {
                                batchAction.clear();
                                setPicking({ stage, cards: singlesOf(stage), batchId: item.id });
                              }}
                              onRemove={(orderId) => removeFromBatch(item.id, orderId)}
                              onDissolve={() => {
                                batchAction.clear();
                                setDissolving(item.id);
                              }}
                              onEdit={
                                picks && whole.some((order) => order.status === 'PICKING')
                                  ? () => setEditingBatch(item.id)
                                  : null
                              }
                              onDragStart={() =>
                                setDragging({ cards: item.cards, from: stage, batchId: item.id })
                              }
                              onDragEnd={() => setDragging(null)}
                            />
                          );
                        }
                        const card = item.card;
                        const move = (target: SalesStage, oneStep: boolean) =>
                          mover.start({
                            orders: [moved(card)],
                            to: target,
                            from: stage,
                            live,
                            oneStep,
                          });
                        return (
                          <BoardCard
                            key={card.id}
                            card={card}
                            kind={kind}
                            stage={stage}
                            next={nextOf(stage, [card])}
                            targets={targets}
                            elsewhere={elsewhere}
                            ticked={ticked.has(card.id)}
                            moving={mover.moving.has(card.id)}
                            onTick={(on) => ticked.tick(stage.id, card.id, on)}
                            onOpen={() => open(card.id)}
                            onEdit={
                              canEditLines &&
                              LINE_EDIT_STATUSES.includes(card.status) &&
                              (editsAnywhere || stage.action === 'PICK')
                                ? () => setEditing(card.id)
                                : null
                            }
                            onNext={(target) => move(target, true)}
                            onMove={(target) => move(target, false)}
                            onMoveElsewhere={(pipelineId) =>
                              setElsewhereTarget({ card, pipelineId })
                            }
                            onPrint={(kind) => printOrders(kind, [card.id], printFormat)}
                            onDragStart={(event) => {
                              event.dataTransfer.setData(DRAG_TYPE, String(card.id));
                              event.dataTransfer.effectAllowed = 'move';
                              // One of the ticked cards takes the others with it.
                              setDragging({
                                cards: ticked.has(card.id) ? ticked.cards : [card],
                                from: stage,
                                batchId: null,
                              });
                            }}
                            onDragEnd={() => setDragging(null)}
                          />
                        );
                      })}
                      {more > 0 ? (
                        <Button
                          variant="link"
                          size="sm"
                          className="h-7 shrink-0 self-start px-2"
                          onClick={() => onShowStage(stage.id)}
                        >
                          {t('sales.boards.more', { count: more })}
                        </Button>
                      ) : null}
                    </div>
                  </>
                )}
              </section>
            );
          })}
        </div>
        <TickedBar
          kind={kind}
          from={tickedStage}
          live={live}
          cards={ticked.cards}
          next={tickedStage ? nextOf(tickedStage, ticked.cards) : []}
          targets={tickedStage ? targetsOf(tickedStage) : []}
          mover={mover}
          onClear={ticked.clear}
        />
      </div>
      <BatchMoveDialogs mover={batchMover} />
      <BatchEditDialog id={editingBatch} kind={kind} onClose={() => setEditingBatch(null)} />
      <BatchPickDialog target={picking} kind={kind} onClose={() => setPicking(null)} />
      <ConfirmDialog
        open={dissolving !== null}
        title={t('sales.batch.dissolveTitle', { id: dissolving ?? 0 })}
        description={t('sales.batch.dissolveDescription')}
        confirmLabel={t('sales.batch.dissolve')}
        variant="destructive"
        pending={batchMutations.dissolve.isPending}
        problem={batchAction.problem}
        onConfirm={dissolve}
        onClose={() => {
          setDissolving(null);
          batchAction.clear();
        }}
      />
      <LineEditDialog orderId={editing} kind={kind} onClose={() => setEditing(null)} />
      <ElsewhereDialog
        target={elsewhereTarget}
        onClose={() => setElsewhereTarget(null)}
        onMove={(card, stage) =>
          mover.start({ orders: [moved(card)], to: stage, from: null, live: [] })
        }
      />
      <StagePrintDialog
        printing={printing}
        orderer={(card) => ordererOf(card, kind)}
        onClose={() => setPrinting(null)}
      />
      <ConfirmDialog
        open={archiving !== null}
        title={t('sales.work.archiveAllTitle', { name: archiving?.stage.name ?? '' })}
        description={t('sales.work.archiveAllDescription')}
        confirmLabel={t('sales.boards.archive')}
        pending={mutations.archiveCards.isPending}
        problem={action.problem}
        onConfirm={archive}
        onClose={() => {
          setArchiving(null);
          action.clear();
        }}
      />
    </>
  );
}

/**
 * The board's height: what the window leaves below its top, so the columns scroll their own cards
 * and the board's sideways scrollbar stays above the window's edge — on an upright tablet too
 * (ADR-0201), whose stage heads scrolled away with the page. A phone keeps the board's natural
 * height.
 */
function useBoardHeight(ref: RefObject<HTMLElement | null>): number | null {
  const [height, setHeight] = useState<number | null>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || typeof window.matchMedia !== 'function') return undefined;
    const supported = window.matchMedia('(min-width: 768px)');
    const measure = () => {
      if (!supported.matches) {
        setHeight(null);
        return;
      }
      const top = element.getBoundingClientRect().top + window.scrollY;
      // Read each time: the root font steps at 1600 and 1900px of window (index.css).
      const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      const next = Math.max(
        MIN_BOARD,
        Math.floor(window.innerHeight - top - BELOW_BOARD_REM * rem),
      );
      setHeight((previous) => (previous === next ? previous : next));
    };
    measure();
    window.addEventListener('resize', measure);
    supported.addEventListener('change', measure);
    // Content above the board (an alert, the filter chips wrapping) moves it: the main resizes.
    const main = element.closest('main');
    const observer =
      typeof ResizeObserver === 'undefined' || !main ? null : new ResizeObserver(measure);
    if (observer && main) observer.observe(main);
    return () => {
      window.removeEventListener('resize', measure);
      supported.removeEventListener('change', measure);
      observer?.disconnect();
    };
  }, [ref]);
  return height;
}

/** How many orders the stage holds, as a pill. */
function StageCount({ count }: { count: number }) {
  return (
    <span
      className={cn(
        'inline-flex h-5.5 min-w-5.5 shrink-0 items-center justify-center rounded-full bg-card px-1.5 font-mono text-xs font-semibold',
        count === 0 && 'text-muted-foreground',
      )}
    >
      {count}
    </span>
  );
}

/**
 * A folded stage: a narrow strip with its count, its action's icon and its name read upwards. A
 * press anywhere opens it; a card is dropped onto it as onto an open column.
 */
function FoldedStage({
  stage,
  count,
  onOpen,
  onNew,
}: {
  stage: SalesStage;
  count: number;
  onOpen: () => void;
  /** «+»: a new order in this stage; null where it may not start. */
  onNew: (() => void) | null;
}) {
  const { t } = useTranslation();
  const tone = STAGE_TONES[stage.action];
  const Icon = tone?.icon;
  const open = t('sales.work.unfoldStage', { name: stage.name });
  return (
    <>
      <button
        type="button"
        aria-expanded={false}
        aria-label={`${open} (${count})`}
        title={
          stage.action === 'NONE' ? open : `${open} · ${t(`sales.stageMarks.${stage.action}`)}`
        }
        className="flex min-h-0 w-full flex-1 flex-col items-center gap-2 overflow-hidden rounded-xl pt-2.5 pb-2 outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring"
        onClick={onOpen}
      >
        <StageCount count={count} />
        {tone && Icon ? (
          <span
            className={cn(
              'flex size-5.5 shrink-0 items-center justify-center rounded-full',
              tone.mark,
            )}
          >
            <Icon className="size-3" aria-hidden />
          </span>
        ) : null}
        <span
          className={cn(
            'min-h-0 rotate-180 truncate text-[0.8125rem] font-medium [writing-mode:vertical-rl]',
            tone?.title,
          )}
        >
          {stage.name}
        </span>
      </button>
      {onNew ? (
        <Button
          variant="ghost"
          size="icon-sm"
          className="mx-auto mb-1.5 shrink-0"
          aria-label={`${t('sales.work.addHere')}: ${stage.name}`}
          title={`${t('sales.work.addHere')}: ${stage.name}`}
          onClick={onNew}
        >
          <Plus />
        </Button>
      ) : null}
    </>
  );
}

/**
 * A stage's «⋯»: folding its column, its sort for everyone, printing its cards and archiving its orders. The stage
 * itself is archived only in the board's settings (owner 2026-12-08).
 */
function StageMenu({
  stage,
  onFold,
  onBatch,
  onSort,
  onPrint,
  onArchiveCards,
}: {
  stage: SalesStage;
  onFold: () => void;
  /** «Ачилтаар бэлдэх» (ADR-0280); null when the role may not move cards of the stage. */
  onBatch: (() => void) | null;
  onSort: (sort: CardSort) => void;
  onPrint: () => void;
  onArchiveCards: () => void;
}) {
  const { t } = useTranslation();
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={t('sales.work.stageMenu', { name: stage.name })}
          title={t('sales.work.stageMenu', { name: stage.name })}
        >
          <Ellipsis className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuItem onSelect={onFold}>
          <ChevronsRightLeft />
          {t('sales.work.foldStage')}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>{t('sales.work.sort')}</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={stage.cardSort}
          onValueChange={(value) => {
            const sort = CARD_SORTS.find((entry) => entry === value);
            if (sort) onSort(sort);
          }}
        >
          {CARD_SORTS.map((sort) => (
            <DropdownMenuRadioItem key={sort} value={sort} disabled={!stage.canEdit}>
              {t(`sales.cardSorts.${sort}`)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        {onBatch ? (
          <DropdownMenuItem onSelect={onBatch}>
            <Layers />
            {t('sales.batch.create')}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem onSelect={onPrint}>
          <Printer />
          {t('sales.work.printAll')}
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!stage.canEdit} onSelect={onArchiveCards}>
          {t('sales.work.archiveAll')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * «Өөр дамжлага руу…» (ADR-0129 #2): the chosen pipeline's live stages the role may move into;
 * one click moves the card there (the stage's action runs as on any move).
 */
function ElsewhereDialog({
  target,
  onClose,
  onMove,
}: {
  target: { card: OrderCard; pipelineId: number } | null;
  onClose: () => void;
  onMove: (card: OrderCard, stage: SalesStage) => void;
}) {
  const { t } = useTranslation();
  const pipeline = usePipeline(target?.pipelineId ?? null);
  const stages = (pipeline.data?.stages ?? []).filter(
    (stage) => stage.archivedAt === null && stage.canMove,
  );
  return (
    <Dialog open={target !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent closeLabel={t('common.close')}>
        <DialogHeader>
          <DialogTitle>
            {t('sales.boards.moveElsewhereTitle', { name: pipeline.data?.name ?? '…' })}
          </DialogTitle>
          <DialogDescription>{t('sales.boards.moveElsewhereDescription')}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-1">
          {stages.map((stage) => (
            <Button
              key={stage.id}
              variant="outline"
              className="justify-start"
              onClick={() => {
                if (target) onMove(target.card, stage);
                onClose();
              }}
            >
              {stage.name}
            </Button>
          ))}
          {pipeline.isSuccess && stages.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('sales.boards.moveElsewhereNone')}</p>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * «Баримт хэвлэх» for a whole stage (ADR-0057 #7): the kind, then the stage's cards ticked (at
 * most 100; a delivery note needs prices, so drafts are left out), printed on one page.
 */
function StagePrintDialog({
  printing,
  orderer,
  onClose,
}: {
  printing: { stage: SalesStage; column: StageCards } | null;
  /** Whose order a card is, as the board names it. */
  orderer: (card: OrderCard) => string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog open={printing !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      {printing ? (
        <StagePrintForm
          key={printing.stage.id}
          printing={printing}
          orderer={orderer}
          onClose={onClose}
        />
      ) : (
        <DialogContent closeLabel={t('common.close')} />
      )}
    </Dialog>
  );
}

function StagePrintForm({
  printing,
  orderer,
  onClose,
}: {
  printing: { stage: SalesStage; column: StageCards };
  orderer: (card: OrderCard) => string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [kind, setKind] = useState<PrintKind>('PICK_LIST');
  const [format, setFormat] = usePrintFormat();
  const cards = printing.column.cards.slice(0, BOARD_LIMITS.maxPrint);
  const printable = (card: OrderCard) => kind === 'PICK_LIST' || card.total !== null;
  const [ticked, setTicked] = useState<ReadonlySet<number>>(
    () => new Set(cards.map((card) => card.id)),
  );
  const chosen = cards.filter((card) => ticked.has(card.id) && printable(card));
  const allTicked = cards.filter(printable).every((card) => ticked.has(card.id));
  return (
    <DialogContent closeLabel={t('common.close')} size="md">
      <DialogHeader>
        <DialogTitle>{t('sales.work.printTitle', { name: printing.stage.name })}</DialogTitle>
        <DialogDescription>
          {printing.column.count > cards.length
            ? t('sales.work.printFirst', { count: cards.length })
            : t('sales.work.printDescription')}
        </DialogDescription>
      </DialogHeader>
      <div className="flex flex-wrap items-center gap-2">
        <SegmentedControl
          options={PRINT_KINDS}
          value={kind}
          label={(value) => t(`sales.printKinds.${value}`)}
          onChange={setKind}
        />
        <PrintFormatToggle value={format} onChange={setFormat} />
      </div>
      {kind === 'DELIVERY_NOTE' && cards.some((card) => !printable(card)) ? (
        <p className="text-xs text-muted-foreground">{t('sales.work.printDraftsSkipped')}</p>
      ) : null}
      <fieldset className="flex max-h-72 flex-col gap-1 overflow-y-auto rounded-lg border border-border p-2">
        <legend className="px-1 text-sm font-medium">{t('sales.work.printChoose')}</legend>
        <div className="flex items-center gap-2 py-1">
          <Checkbox
            id="print-all"
            checked={allTicked}
            onCheckedChange={(next) =>
              setTicked(next === true ? new Set(cards.map((card) => card.id)) : new Set())
            }
          />
          <Label htmlFor="print-all" className="font-normal">
            {t('sales.work.printAllTicked')}
          </Label>
        </div>
        {cards.map((card) => {
          const id = `print-card-${card.id}`;
          const title = card.number ?? t('sales.order.draftNo', { id: card.id });
          return (
            <div key={card.id} className="flex items-center gap-2 py-0.5">
              <Checkbox
                id={id}
                disabled={!printable(card)}
                checked={ticked.has(card.id) && printable(card)}
                onCheckedChange={(next) =>
                  setTicked((current) => {
                    const copy = new Set(current);
                    if (next === true) copy.add(card.id);
                    else copy.delete(card.id);
                    return copy;
                  })
                }
              />
              <Label htmlFor={id} className="min-w-0 font-normal">
                <span className="font-mono">{title}</span>
                <span className="truncate text-muted-foreground"> · {orderer(card)}</span>
              </Label>
            </div>
          );
        })}
      </fieldset>
      <DialogFooter closeLabel={t('common.cancel')}>
        <Button
          disabled={chosen.length === 0}
          onClick={() => {
            printOrders(
              kind,
              chosen.map((card) => card.id),
              format,
            );
            onClose();
          }}
        >
          <Printer />
          {t('sales.work.print', { count: chosen.length })}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
