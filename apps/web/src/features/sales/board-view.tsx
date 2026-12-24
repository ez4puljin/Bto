import { Decimal } from '@tugeel/shared/money';
import {
  BOARD_LIMITS,
  CARD_SORTS,
  LINE_EDIT_STATUSES,
  type CardSort,
  isFinished,
  PRINT_KINDS,
  type PrintKind,
} from '@tugeel/shared/sales';
import {
  AlertTriangle,
  ArrowRightLeft,
  Bot,
  Layers,
  CalendarDays,
  ChevronsRightLeft,
  Clock,
  Ellipsis,
  MessageSquareText,
  Minus,
  Pencil,
  Plus,
  Printer,
  Truck,
} from 'lucide-react';
import {
  type DragEvent,
  type MouseEvent,
  type RefObject,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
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
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Label } from '@/components/ui/label';
import { formatUbMinute, formatUbTime } from '@/lib/dayjs';
import { businessDate } from '@tugeel/shared/time';
import { formatTugrik } from '@/lib/money';
import { usePrintFormat } from '@/lib/print-format';
import { problemFromError } from '@/lib/problem';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { cn } from '@/lib/utils';
import { BatchCard, BatchMoveDialogs, BatchPickDialog, BatchProblem } from './batch-card';
import { BatchEditDialog } from './batch-edit-dialog';
import { BATCH_DRAG_TYPE, columnItems } from './batch-items';
import { useBatchMover } from './use-batch-mover';
import { useBatchMutations } from './batches-api';
import { LineEditDialog } from './line-edit-dialog';
import { MoveDialogs } from './move-dialogs';
import { OrderStatusBadge, PaymentLabel, StockLabel } from './order-badges';
import { PICK_TONES } from './pick-tones';
import {
  batchPrintPath,
  type FilterQuery,
  openPrint,
  type OrderCard,
  type SalesPipeline,
  type SalesStage,
  type StageCards,
  useBoardTree,
  usePipeline,
  useSalesMutations,
  useStageCards,
} from './pipelines-api';
import { canMoveTo } from './stage-moves';
import { StageMark } from './stage-mark';
import { PLAIN_COLUMN, STAGE_TONES } from './stage-tones';
import { useMover } from './use-mover';
import { useStageFolds } from './use-stage-folds';

const DRAG_TYPE = 'application/x-tugeel-order';
/** Space kept under the board, in rem as the page's bottom padding is (`pb-10`). */
const BELOW_BOARD_REM = 2.5;
/** The least a fitted board takes: a stage's head and about two cards (the floor is 600px high). */
const MIN_BOARD = 280;
const INTERACTIVE = 'a, button, input, select, textarea, label, [role="menuitem"]';
/** The orders whose parts are still worked on; afterwards the card drops them. */
const PICKING_STATUSES: readonly OrderCard['status'][] = ['CONFIRMED', 'PICKING', 'PACKED'];
/** The orders a batch takes (ADR-0280, `BATCH_STATUSES`): before the main transaction. */
const BATCH_JOINABLE: readonly OrderCard['status'][] = ['DRAFT', ...PICKING_STATUSES];

/**
 * «Самбараар» (ADR-0056 #8, ADR-0057 #7): the pipeline's visible stages as columns in their own
 * sort, the cards dragged (or moved through a menu) from stage to stage; a stage header holds its
 * count and total, «+» (a new order in a stage without an action) and the stage's «⋯» menu. The
 * board fits the window (ADR-0066; a tablet too, ADR-0201): each column scrolls its own cards under
 * its header and the sideways scrollbar stays in view. A pipeline has about eleven stages and
 * orders in one to four of them, so a stage without orders folds into a narrow strip and the others
 * share the width (owner 2026-12-23, screens of 1920 and less); `useStageFolds` keeps the choices.
 */
export function BoardView({
  pipeline,
  filters,
  canCreate,
  onOpen,
  onNew,
  onShowStage,
}: {
  pipeline: SalesPipeline;
  filters: FilterQuery;
  canCreate: boolean;
  onOpen: (orderId: number) => void;
  /** «+» on a stage: a new order landing there (ADR-0059: the create dialog). */
  onNew: (stageId: number) => void;
  /** «Дахин N карт жагсаалтад»: the list view narrowed to that stage. */
  onShowStage: (stageId: number) => void;
}) {
  const { t } = useTranslation();
  const cards = useStageCards(pipeline.id, filters);
  // The «Засвар» of a card (ADR-0175): a keeper's own warehouse's lines, the office every line.
  const picks = useHasPermission('sales.orders.pick');
  const manages = useHasPermission('sales.orders.manage');
  const canEditLines = picks || manages;
  // Owner 2026-12-07: the warehouse lead edits on any stage, everyone else on a picking stage.
  const editsAnywhere = useHasPermission('sales.orders.pickLead');
  const [editing, setEditing] = useState<number | null>(null);
  const mover = useMover();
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
  const allows = (fromStageId: number, to: SalesStage) => {
    const from = live.find((entry) => entry.id === fromStageId);
    return from ? canMoveTo(live, from, to, moveAny) : false;
  };
  const [dragging, setDragging] = useState<{
    orderId: number;
    stageId: number;
    /** «Ачилтаар бэлдэх» (ADR-0280): a batch dragged as one. */
    batchId?: number;
  } | null>(null);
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
    orderId: number;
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

  const dropOn = (stage: SalesStage) => (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    setOver(null);
    const batchId = Number.parseInt(event.dataTransfer.getData(BATCH_DRAG_TYPE), 10);
    if (batchId && dragging?.batchId === batchId && allows(dragging.stageId, stage)) {
      batchMover.start(batchId, stage, dragging.stageId);
      setDragging(null);
      return;
    }
    const orderId = Number.parseInt(event.dataTransfer.getData(DRAG_TYPE), 10);
    if (orderId && dragging?.orderId === orderId && allows(dragging.stageId, stage)) {
      mover.start(orderId, stage, dragging.stageId);
    }
    setDragging(null);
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
      <div
        ref={board}
        style={height === null ? undefined : { height }}
        className="flex gap-3 overflow-x-auto overscroll-x-contain pb-3"
      >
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
          const dropRefused =
            dragging !== null &&
            dragging.stageId !== stage.id &&
            !(stage.canMove && allows(dragging.stageId, stage));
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
                if (!stage.canMove || !dragging || !allows(dragging.stageId, stage)) return;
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
              onDrop={stage.canMove ? dropOn(stage) : undefined}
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
                    {columnItems(column?.cards ?? []).map((item) => {
                      if (item.kind === 'batch') {
                        return (
                          <BatchCard
                            key={`batch-${item.id}`}
                            id={item.id}
                            cards={item.cards}
                            targets={stages.filter((target) =>
                              canMoveTo(live, stage, target, moveAny),
                            )}
                            canAdd={stage.canMove}
                            onOpen={onOpen}
                            onMove={(target) => batchMover.start(item.id, target)}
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
                              picks && item.cards.some((card) => card.status === 'PICKING')
                                ? () => setEditingBatch(item.id)
                                : null
                            }
                            onDragStart={() =>
                              setDragging({
                                orderId: item.cards[0]?.id ?? 0,
                                stageId: stage.id,
                                batchId: item.id,
                              })
                            }
                            onDragEnd={() => setDragging(null)}
                          />
                        );
                      }
                      const card = item.card;
                      return (
                        <Card
                          key={card.id}
                          card={card}
                          targets={stages.filter((target) =>
                            canMoveTo(live, stage, target, moveAny),
                          )}
                          elsewhere={elsewhere}
                          onOpen={() => onOpen(card.id)}
                          onEdit={
                            canEditLines &&
                            LINE_EDIT_STATUSES.includes(card.status) &&
                            (editsAnywhere || stage.action === 'PICK')
                              ? () => setEditing(card.id)
                              : null
                          }
                          onMove={(target) => mover.start(card.id, target, stage.id)}
                          onMoveElsewhere={(pipelineId) =>
                            setElsewhereTarget({ orderId: card.id, pipelineId })
                          }
                          onDragStart={() => setDragging({ orderId: card.id, stageId: stage.id })}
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
      <MoveDialogs mover={mover} />
      <BatchMoveDialogs mover={batchMover} />
      <BatchEditDialog id={editingBatch} onClose={() => setEditingBatch(null)} />
      <BatchPickDialog target={picking} onClose={() => setPicking(null)} />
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
      <LineEditDialog orderId={editing} onClose={() => setEditing(null)} />
      <ElsewhereDialog
        target={elsewhereTarget}
        onClose={() => setElsewhereTarget(null)}
        onMove={(orderId, stage) => mover.start(orderId, stage)}
      />
      <StagePrintDialog printing={printing} onClose={() => setPrinting(null)} />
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

/** «2026-12-21 14:33» as «12-21 14:33» within this year: the whole date is on hover. */
function withoutThisYear(text: string): string {
  const year = businessDate().slice(0, 5);
  return text.startsWith(year) ? text.slice(year.length) : text;
}

/** A plain left click on the card itself, not on its controls or its menu, with no text selected. */
function opensCard(event: MouseEvent<HTMLElement>): boolean {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
    return false;
  }
  if (event.target instanceof Element && event.target.closest(INTERACTIVE)) return false;
  return !window.getSelection()?.toString();
}

/**
 * A card: a click anywhere opens the order (its number stays the keyboard's button), the «Зөөх»
 * menu moves it without dragging — to its neighbours, or anywhere for the holder of
 * sales.orders.moveAny, whose menu also lists the other pipelines (ADR-0129).
 */
function Card({
  card,
  targets,
  elsewhere,
  onOpen,
  onEdit,
  onMove,
  onMoveElsewhere,
  onDragStart,
  onDragEnd,
}: {
  card: OrderCard;
  /** The stages this card may move into. */
  targets: SalesStage[];
  /** The other pipelines, for the holder of the right; empty otherwise. */
  elsewhere: { id: number; name: string }[];
  onOpen: () => void;
  /** «Засвар» (ADR-0175); null when the user may not change this order's lines. */
  onEdit: (() => void) | null;
  onMove: (stage: SalesStage) => void;
  onMoveElsewhere: (pipelineId: number) => void;
  onDragStart: () => void;
  onDragEnd: () => void;
}) {
  const { t } = useTranslation();
  const title = card.number ?? t('sales.order.draftNo', { id: card.id });
  const lines = t('sales.boards.card.lines', { count: card.lineCount });
  // Owner 2026-12-08: a past delivery day is a reminder in orange, never a refusal.
  const pastDelivery =
    card.fulfilment === 'DELIVERY' &&
    card.deliveryDate < businessDate() &&
    !isFinished(card.status);
  return (
    <article
      draggable={targets.length > 0}
      aria-label={title}
      // `relative`: the card's screen-reader-only texts are placed inside it, so the column's and
      // the board's scrollers hold them; unplaced, they widened the page itself (ADR-0201).
      className="relative shrink-0 cursor-pointer rounded-lg border border-border bg-card p-2.5 text-sm shadow-card transition-shadow hover:shadow-popover has-[button:focus-visible]:ring-2 has-[button:focus-visible]:ring-ring"
      onClick={(event) => {
        if (opensCard(event)) onOpen();
      }}
      onDragStart={(event) => {
        event.dataTransfer.setData(DRAG_TYPE, String(card.id));
        event.dataTransfer.effectAllowed = 'move';
        onDragStart();
      }}
      onDragEnd={onDragEnd}
    >
      <div className="flex items-start justify-between gap-2">
        <button
          type="button"
          className="min-w-0 text-left font-medium underline-offset-4 outline-none hover:underline"
          onClick={onOpen}
        >
          {title}
        </button>
        <div className="-mt-1 -mr-1 flex shrink-0 items-center">
          {onEdit ? (
            <Button
              variant="ghost"
              size="sm"
              className={cn(
                'relative h-7 gap-1 px-1.5 text-xs text-muted-foreground',
                card.excluded.count > 0 && 'text-destructive',
              )}
              title={
                card.excluded.count > 0
                  ? t('sales.lineEdit.buttonTitleExcluded', { count: card.excluded.count })
                  : t('sales.lineEdit.buttonTitle')
              }
              aria-label={`${t('sales.lineEdit.buttonTitle')}: ${title}`}
              onClick={onEdit}
            >
              <Pencil className="size-3.5" />
              {t('sales.lineEdit.button')}
              {card.excluded.count > 0 ? (
                <span className="rounded-full bg-danger-soft px-1.5 font-semibold text-destructive">
                  {card.excluded.count}
                </span>
              ) : null}
            </Button>
          ) : null}
          {targets.length > 0 || elsewhere.length > 0 ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="-mt-1 -mr-1 size-7 text-muted-foreground"
                  aria-label={`${t('sales.boards.move')}: ${title}`}
                  title={`${t('sales.boards.move')}: ${title}`}
                >
                  <ArrowRightLeft />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {targets.map((target) => (
                  <DropdownMenuItem key={target.id} onSelect={() => onMove(target)}>
                    {target.name}
                  </DropdownMenuItem>
                ))}
                {elsewhere.length > 0 ? (
                  <>
                    {targets.length > 0 ? <DropdownMenuSeparator /> : null}
                    <DropdownMenuSub>
                      <DropdownMenuSubTrigger>
                        {t('sales.boards.moveElsewhere')}
                      </DropdownMenuSubTrigger>
                      <DropdownMenuSubContent className="max-h-80 overflow-y-auto">
                        {elsewhere.map((entry) => (
                          <DropdownMenuItem
                            key={entry.id}
                            onSelect={() => onMoveElsewhere(entry.id)}
                          >
                            {entry.name}
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuSubContent>
                    </DropdownMenuSub>
                  </>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>
      </div>
      {/* The customer's whole name: it wraps rather than being cut. */}
      <div className="mt-0.5 flex items-start gap-1">
        <span className="min-w-0 font-semibold leading-snug break-words">{card.customerName}</span>
        {card.customerOverdue ? (
          // ADR-0101: the customer's overdue debt, a red reminder that never blocks.
          <span
            role="img"
            className="mt-0.5 shrink-0 text-destructive"
            aria-label={t('sales.overdue.amount', {
              amount: formatTugrik(card.customerOverdue.amount),
            })}
            title={t('sales.overdue.amount', {
              amount: formatTugrik(card.customerOverdue.amount),
            })}
          >
            <AlertTriangle className="size-3.5" aria-hidden />
          </span>
        ) : null}
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-1">
        <PaymentLabel method={card.paymentMethod} />
        <OrderStatusBadge status={card.status} />
        {card.status !== 'DRAFT' || card.stock !== 'NONE' ? (
          <StockLabel stock={card.stock} />
        ) : null}
      </div>
      {card.note ? (
        // Owner 2026-12-11: the note typed when the order was sent, on the card itself; two lines
        // at most, the whole text on hover and in the order.
        <div
          className="mt-1.5 flex items-start gap-1.5 rounded-sm bg-warning-soft px-1.5 py-1 text-xs text-foreground"
          title={card.note}
        >
          <MessageSquareText className="mt-px size-3.5 shrink-0 text-warning" aria-hidden />
          <span className="sr-only">{t('sales.boards.card.note')}</span>
          <span className="line-clamp-2 min-w-0 break-words whitespace-pre-line">{card.note}</span>
        </div>
      ) : null}
      {card.excluded.count > 0 ? <ExcludedBlock excluded={card.excluded} /> : null}
      {PICKING_STATUSES.includes(card.status) && card.picks.length > 0 ? (
        <PickParts picks={card.picks} />
      ) : null}
      <CardMoney card={card} lines={lines} />
      {/* The delivery day and when the order was sent (owner 2026-12-08), on one line. */}
      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
        <span
          className={cn(
            'inline-flex items-center gap-1 font-mono',
            pastDelivery && 'font-semibold text-warning',
          )}
          title={`${t(pastDelivery ? 'sales.boards.card.pastDelivery' : 'sales.order.deliveryDate')}: ${card.deliveryDate}`}
        >
          <CalendarDays className="size-3.5" aria-hidden />
          <span className="sr-only">{t('sales.order.deliveryDate')}</span>
          {withoutThisYear(card.deliveryDate)}
        </span>
        {card.total === null ? <span>{lines}</span> : null}
        <span
          className="inline-flex items-center gap-1"
          title={`${t('sales.boards.card.sentTitle')}: ${formatUbMinute(card.createdAt)}`}
        >
          <Clock className="size-3.5" aria-hidden />
          {t('sales.boards.card.sent', { at: withoutThisYear(formatUbMinute(card.createdAt)) })}
        </span>
      </div>
      {card.autoReason ? (
        <div
          className="mt-1 inline-flex items-center gap-1 rounded-sm bg-info-soft px-1.5 py-0.5 text-xs font-medium text-link"
          title={t(`sales.boards.card.autoHint.${card.autoReason}`)}
        >
          <Bot className="size-3.5" aria-hidden />
          <span>{t(`sales.boards.card.auto.${card.autoReason}`)}</span>
        </div>
      ) : null}
      <div className="mt-1 flex flex-wrap items-center gap-x-1 text-xs text-muted-foreground">
        {card.createdByName ? (
          <span className="text-foreground">
            {t('sales.work.cardCreatedBy', { name: card.createdByName })}
          </span>
        ) : null}
        <span>
          {card.createdByName ? '· ' : ''}
          {t(`sales.channels.${card.channel}`)}
        </span>
      </div>
      {card.loading ? (
        <div
          className="mt-1 flex items-center gap-1 text-xs font-medium text-success"
          title={t('sales.boards.card.loadedTitle', {
            name: card.loading.driverName ?? '',
            at: formatUbMinute(card.loading.loadedAt),
          })}
        >
          <Truck className="size-3.5" aria-hidden />
          <span className="truncate">
            {t('sales.boards.card.loaded', {
              time: formatUbTime(card.loading.loadedAt),
              name: card.loading.driverName ?? '',
            })}
          </span>
        </div>
      ) : null}
    </article>
  );
}

/**
 * The warehouses' parts of the picking (ADR-0126 #2): how many of them are picked, and behind the
 * + button one row per warehouse with its tone and the picker under the name. Each card starts
 * folded, so a column keeps its cards in view (owner, 2026-11-07).
 */
function PickParts({ picks }: { picks: OrderCard['picks'] }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const done = picks.filter((part) => part.status === 'DONE').length;
  const toggle = t(open ? 'sales.pick.cardCollapse' : 'sales.pick.cardExpand');
  return (
    <section
      className="mt-2 overflow-hidden rounded-md border border-border/70"
      aria-label={t('sales.pick.cardParts')}
    >
      <button
        type="button"
        className="block w-full px-2 pt-1 pb-1 text-left text-xs text-muted-foreground outline-none hover:text-foreground"
        aria-expanded={open}
        title={toggle}
        onClick={() => setOpen((shown) => !shown)}
      >
        <span className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate">{t('sales.pick.cardParts')}</span>
          <span className={cn('shrink-0 font-medium', done === picks.length && 'text-success')}>
            {t('sales.pick.cardProgress', { done, count: picks.length })}
          </span>
          {open ? (
            <Minus className="size-3.5 shrink-0" aria-hidden />
          ) : (
            <Plus className="size-3.5 shrink-0" aria-hidden />
          )}
          <span className="sr-only">{toggle}</span>
        </span>
        <span className="mt-1 block h-1 overflow-hidden rounded-full bg-fill" aria-hidden>
          <span
            className="block h-full rounded-full bg-success transition-[width]"
            style={{
              width: `${picks.length === 0 ? 0 : Math.round((done / picks.length) * 100)}%`,
            }}
          />
        </span>
      </button>
      {open ? (
        <ul className="divide-y divide-border/60">
          {picks.map((part) => {
            const tone = PICK_TONES[part.status];
            return (
              <li
                key={part.warehouseId}
                className={cn('flex items-center gap-1.5 px-2 py-1 text-xs', tone.row)}
                title={t(`sales.pick.status.${part.status}`, { name: part.pickerName ?? '' })}
              >
                <span className={cn('size-2 shrink-0 rounded-full', tone.dot)} aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{part.warehouseName}</span>
                  {part.pickerName ? (
                    <span className="block truncate text-muted-foreground">{part.pickerName}</span>
                  ) : null}
                </span>
                <span className={cn('shrink-0 font-medium', tone.text)}>
                  {t(`sales.pick.card.${part.status}`)}
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}

/**
 * The lines taken off the order (ADR-0175 #2), in red under the customer: only their count and
 * sum; the lines themselves are read in «Засвар» (owner 2026-11-10).
 */
function ExcludedBlock({ excluded }: { excluded: OrderCard['excluded'] }) {
  const { t } = useTranslation();
  return (
    <section
      className="mt-2 flex items-center justify-between gap-2 rounded-md border-l-[3px] border-destructive bg-danger-soft px-2 py-1 text-xs font-semibold text-destructive"
      aria-label={t('sales.lineEdit.card.title', { count: excluded.count })}
    >
      <span>{t('sales.lineEdit.card.title', { count: excluded.count })}</span>
      <span className="font-mono">{`−${formatTugrik(excluded.total)}`}</span>
    </section>
  );
}

/**
 * The money of a card: the total in bold; when a discount was taken, the sum before it and the
 * discount above the total, and how many products it is for. A draft without prices shows nothing.
 */
function CardMoney({ card, lines }: { card: OrderCard; lines: string }) {
  const { t } = useTranslation();
  if (card.total === null) return null;
  const discount = card.discountTotal === null ? null : new Decimal(card.discountTotal);
  const discounted = discount !== null && discount.gt(0);
  // Owner 2026-12-10: goods cut (or added) while preparing show by how much the total moved.
  const change =
    card.preparedTotal === null ? null : new Decimal(card.preparedTotal).minus(card.total);
  return (
    <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
      {discounted && card.subtotal !== null ? (
        <>
          <dt className="text-muted-foreground">{t('sales.boards.card.subtotal')}</dt>
          <dd className="text-right font-mono text-muted-foreground">
            {formatTugrik(card.subtotal)}
          </dd>
          <dt className="text-muted-foreground">{t('sales.boards.card.discount')}</dt>
          <dd className="text-right font-mono text-destructive">{`−${formatTugrik(card.discountTotal ?? '0')}`}</dd>
        </>
      ) : null}
      {change !== null && !change.isZero() ? (
        <>
          <dt className="text-muted-foreground">{t('sales.boards.card.ordered')}</dt>
          <dd className="text-right font-mono text-muted-foreground">{formatTugrik(card.total)}</dd>
          <dt className={cn('font-semibold', change.lt(0) ? 'text-destructive' : 'text-success')}>
            {t(change.lt(0) ? 'sales.boards.card.cut' : 'sales.boards.card.added')}
          </dt>
          <dd
            className={cn(
              'text-right font-mono font-semibold',
              change.lt(0) ? 'text-destructive' : 'text-success',
            )}
          >
            {`${change.lt(0) ? '−' : '+'}${formatTugrik(change.abs().toFixed(0))}`}
          </dd>
        </>
      ) : null}
      <dt className="self-end text-muted-foreground">
        {t('sales.boards.card.total')}
        <span>{` · ${lines}`}</span>
      </dt>
      <dd className="text-right font-mono text-sm font-semibold text-foreground">
        {formatTugrik(card.preparedTotal ?? card.total)}
      </dd>
    </dl>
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
  target: { orderId: number; pipelineId: number } | null;
  onClose: () => void;
  onMove: (orderId: number, stage: SalesStage) => void;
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
                if (target) onMove(target.orderId, stage);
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
  onClose,
}: {
  printing: { stage: SalesStage; column: StageCards } | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog open={printing !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      {printing ? (
        <StagePrintForm key={printing.stage.id} printing={printing} onClose={onClose} />
      ) : (
        <DialogContent closeLabel={t('common.close')} />
      )}
    </Dialog>
  );
}

function StagePrintForm({
  printing,
  onClose,
}: {
  printing: { stage: SalesStage; column: StageCards };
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
                <span className="truncate text-muted-foreground"> · {card.customerName}</span>
              </Label>
            </div>
          );
        })}
      </fieldset>
      <DialogFooter closeLabel={t('common.cancel')}>
        <Button
          disabled={chosen.length === 0}
          onClick={() => {
            openPrint(
              batchPrintPath(
                kind,
                chosen.map((card) => card.id),
                format,
              ),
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
