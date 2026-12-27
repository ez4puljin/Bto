import { Decimal } from '@tugeel/shared/money';
import { isFinished, type PipelineKind, PRINT_KINDS, type PrintKind } from '@tugeel/shared/sales';
import {
  AlarmClock,
  AlertTriangle,
  ArrowRightLeft,
  Bot,
  CalendarDays,
  ChevronDown,
  Clock,
  MessageSquareText,
  Pencil,
  Printer,
  Truck,
  UserRound,
} from 'lucide-react';
import { type DragEvent, memo, type MouseEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { formatUbMinute, formatUbTime } from '@/lib/dayjs';
import { formatTugrik } from '@/lib/money';
import { cn } from '@/lib/utils';
import { NextStageButtons } from './next-stage-buttons';
import { OrderStatusBadge, PaymentLabel, StockLabel } from './order-badges';
import { ordererOf } from './orderer';
import { PICK_TONES } from './pick-tones';
import { takesPayment } from './pipeline-kinds';
import type { OrderCard, SalesStage } from './pipelines-api';
import { promiseText } from './priority';
import { PriorityMenu, UrgentBadge } from './priority-menu';

const INTERACTIVE = 'a, button, input, select, textarea, label, [role="menuitem"]';
/** The orders whose parts are still worked on; afterwards the card drops them. */
const PICKING_STATUSES: readonly OrderCard['status'][] = ['CONFIRMED', 'PICKING', 'PACKED'];

/** A plain left click on the card itself, not on its controls or its menu, with no text selected. */
function opensCard(event: MouseEvent<HTMLElement>): boolean {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
    return false;
  }
  if (event.target instanceof Element && event.target.closest(INTERACTIVE)) return false;
  return !window.getSelection()?.toString();
}

/** «2026-12-21» as «12-21» within this year: the whole date is on hover. */
function withoutThisYear(date: string, today: string): string {
  const year = today.slice(0, 5);
  return date.startsWith(year) ? date.slice(year.length) : date;
}

/** «2026-12-21 14:33» as «14:33» on the day itself and «12-21 14:33» later in the year. */
function sentShort(minute: string, today: string): string {
  return minute.startsWith(today) ? minute.slice(today.length + 1) : withoutThisYear(minute, today);
}

/** What a card asks of its board; the same functions on every render (`useStableActions`). */
export type BoardCardActions = {
  tick: (card: OrderCard, stage: SalesStage, ticked: boolean) => void;
  open: (card: OrderCard, stage: SalesStage) => void;
  /** «Засвар» (ADR-0175). */
  edit: (card: OrderCard) => void;
  /** `oneStep`: by the button at its foot, not the menu. */
  move: (card: OrderCard, from: SalesStage, to: SalesStage, oneStep: boolean) => void;
  moveElsewhere: (card: OrderCard, pipelineId: number) => void;
  print: (card: OrderCard, kind: PrintKind) => void;
  dragStart: (card: OrderCard, from: SalesStage, event: DragEvent<HTMLElement>) => void;
  dragEnd: () => void;
};

/**
 * An order's card on the board: a click anywhere opens the order (its number stays the keyboard's
 * button), the button at its foot takes it to the next stage and its tick gathers it with others
 * (ADR-0404). The «Зөөх» menu moves it without dragging — to its neighbours, or anywhere for the
 * holder of sales.orders.moveAny, whose menu also lists the other pipelines (ADR-0129) — and
 * prints its documents again. On a transfer board it names the employee who entered it and says
 * nothing of the customer (owner 2026-12-26) nor of a payment (`takesPayment`).
 *
 * Memoised: a board holds hundreds of them, and a tick, a drag, a typed letter or the half-minute's
 * reading draws only the cards it changes. Hand it nothing made anew on every render.
 */
export const BoardCard = memo(function BoardCard({
  card,
  kind,
  stage,
  next,
  targets,
  elsewhere,
  ticked,
  moving,
  canEdit,
  today,
  actions,
}: {
  card: OrderCard;
  /** The board's. */
  kind: PipelineKind;
  /** The stage it stands on. */
  stage: SalesStage;
  /** Where one press takes it (`nextStages`); empty where it may not go on. */
  next: readonly SalesStage[];
  /** The stages this card may move into. */
  targets: readonly SalesStage[];
  /** The other pipelines, for the holder of the right; empty otherwise. */
  elsewhere: readonly { id: number; name: string }[];
  ticked: boolean;
  /** Its move is on its way. */
  moving: boolean;
  /** The user may change this order's lines: «Засвар» (ADR-0175). */
  canEdit: boolean;
  /** The Ulaanbaatar date: a new day draws the cards again. */
  today: string;
  actions: BoardCardActions;
}) {
  const { t } = useTranslation();
  const title = card.number ?? t('sales.order.draftNo', { id: card.id });
  const lines = t('sales.boards.card.lines', { count: card.lineCount });
  // Owner 2026-12-08: a past delivery day is a reminder in orange, never a refusal.
  const pastDelivery =
    card.fulfilment === 'DELIVERY' && card.deliveryDate < today && !isFinished(card.status);
  const promised =
    card.promisedAt !== null && !isFinished(card.status) ? promiseText(card.promisedAt) : null;
  const sent = formatUbMinute(card.createdAt);
  const channel = t(`sales.channels.${card.channel}`);
  const entered = card.createdByName
    ? `${t('sales.work.cardCreatedBy', { name: card.createdByName })} · ${channel}`
    : channel;
  const transfer = kind === 'TRANSFER';
  const showsPayment = takesPayment(kind);
  return (
    <article
      draggable={targets.length > 0 && !moving}
      aria-label={title}
      aria-busy={moving || undefined}
      // `relative`: the card's screen-reader-only texts are placed inside it, so the column's and
      // the board's scrollers hold them; unplaced, they widened the page itself (ADR-0201).
      // `@container/card`: what a narrow column has no room for goes by the card's own width.
      className={cn(
        '@container/card offscreen-idle relative shrink-0 cursor-pointer rounded-lg border border-border bg-card p-2 text-sm shadow-card transition-[box-shadow,opacity] hover:shadow-popover has-[button:focus-visible]:ring-2 has-[button:focus-visible]:ring-ring',
        ticked && 'border-primary ring-1 ring-primary',
        moving && 'pointer-events-none opacity-55',
      )}
      onClick={(event) => {
        if (opensCard(event)) actions.open(card, stage);
      }}
      onDragStart={(event) => actions.dragStart(card, stage, event)}
      onDragEnd={actions.dragEnd}
    >
      <div className="flex items-center gap-1.5">
        {/* The label is the tick's reach: 28px for a mouse, a finger's 44px (ADR-0201). */}
        <label className="-my-1.5 -ml-1.5 grid size-7 shrink-0 cursor-pointer place-items-center touch:-my-3.5 touch:-ml-3.5 touch:size-11">
          <Checkbox
            checked={ticked}
            aria-label={t('common.selectRow', { name: title })}
            onCheckedChange={(value) => actions.tick(card, stage, value === true)}
          />
        </label>
        <button
          type="button"
          className="min-w-0 truncate text-left font-medium underline-offset-4 outline-none hover:underline"
          onClick={() => actions.open(card, stage)}
        >
          {title}
        </button>
        <div className="-my-1 -mr-1 ml-auto flex shrink-0 items-center">
          {canEdit ? (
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
              onClick={() => actions.edit(card)}
            >
              <Pencil className="size-3.5" />
              <span className="hidden @min-[16rem]/card:inline">{t('sales.lineEdit.button')}</span>
              {card.excluded.count > 0 ? (
                <span className="rounded-full bg-danger-soft px-1.5 font-semibold text-destructive">
                  {card.excluded.count}
                </span>
              ) : null}
            </Button>
          ) : null}
          <CardMenu
            card={card}
            title={title}
            targets={targets}
            elsewhere={elsewhere}
            onMove={(target) => actions.move(card, stage, target, false)}
            onMoveElsewhere={(pipelineId) => actions.moveElsewhere(card, pipelineId)}
            onPrint={(kind) => actions.print(card, kind)}
          />
        </div>
      </div>
      {/* The whole name: it wraps rather than being cut. */}
      <div className="mt-0.5 flex items-start gap-1">
        <span
          className="min-w-0 leading-snug font-semibold break-words"
          title={transfer ? entered : undefined}
        >
          {ordererOf(card, kind)}
        </span>
        {!transfer && card.customerOverdue ? (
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
        {/* Not beside the number: a narrow column would cut its last digits off. */}
        <PriorityMenu
          order={card}
          title={title}
          className="-my-1 -mr-1 ml-auto shrink-0 touch:-my-3"
        />
      </div>
      {/* A draft has no money: how it is paid and its products stand beside its status. */}
      <div className="mt-1 flex flex-wrap items-center gap-1 *:data-[slot=badge]:h-5 *:data-[slot=badge]:px-1.5">
        <UrgentBadge order={card} />
        <OrderStatusBadge status={card.status} />
        {card.status !== 'DRAFT' || card.stock !== 'NONE' ? (
          <StockLabel stock={card.stock} />
        ) : null}
        {card.total === null ? (
          <>
            {showsPayment ? <PaymentLabel method={card.paymentMethod} /> : null}
            <span className="ml-1 text-xs text-muted-foreground">{lines}</span>
          </>
        ) : null}
      </div>
      {card.note ? (
        // Owner 2026-12-11: the note typed when the order was sent, on the card itself; two lines
        // at most, the whole text on hover and in the order.
        <div
          className="mt-1 flex items-start gap-1.5 rounded-sm bg-warning-soft px-1.5 py-0.5 text-xs text-foreground"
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
      <CardMoney card={card} lines={lines} showsPayment={showsPayment} />
      {/*
        On one line: the delivery day, when the order was sent (owner 2026-12-08) and by whom, who
        on a transfer board is its name already.
      */}
      <div className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
        {promised ? (
          // The promised hour stands for the day (ADR-0409): it says more, on the same line.
          <span
            className={cn(
              'inline-flex shrink-0 items-center gap-1 font-semibold',
              card.late ? 'text-destructive' : 'text-foreground',
            )}
            title={`${t(card.late ? 'sales.priority.late' : 'sales.priority.promised')}: ${promised}`}
          >
            <AlarmClock className="size-3.5" aria-hidden />
            <span className="sr-only">
              {t(card.late ? 'sales.priority.late' : 'sales.priority.promised')}
            </span>
            {promised}
          </span>
        ) : (
          <span
            className={cn(
              'inline-flex shrink-0 items-center gap-1',
              (pastDelivery || card.late) && 'font-semibold text-warning',
            )}
            title={`${t(pastDelivery ? 'sales.boards.card.pastDelivery' : 'sales.order.deliveryDate')}: ${card.deliveryDate}${card.late ? `. ${t('sales.priority.lateWaiting')}` : ''}`}
          >
            <CalendarDays className="size-3.5" aria-hidden />
            <span className="sr-only">{t('sales.order.deliveryDate')}</span>
            {withoutThisYear(card.deliveryDate, today)}
          </span>
        )}
        <span
          className="inline-flex shrink-0 items-center gap-1"
          title={`${t('sales.boards.card.sentTitle')}: ${sent}`}
        >
          <Clock className="size-3.5" aria-hidden />
          <span className="sr-only">{t('sales.boards.card.sentTitle')}</span>
          {sentShort(sent, today)}
        </span>
        {transfer ? null : (
          <span className="inline-flex min-w-0 items-center gap-1" title={entered}>
            <UserRound className="size-3.5 shrink-0" aria-hidden />
            <span className="truncate">
              {card.createdByName ? `${card.createdByName} · ${channel}` : channel}
            </span>
          </span>
        )}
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
      <NextStageButtons
        className="mt-1.5"
        name={title}
        orders={[card]}
        from={stage}
        stages={next}
        disabled={moving}
        onMove={(target) => actions.move(card, stage, target, true)}
      />
    </article>
  );
});

/** «Зөөх»: the stages the card may go to, the other pipelines, and its documents. */
function CardMenu({
  card,
  title,
  targets,
  elsewhere,
  onMove,
  onMoveElsewhere,
  onPrint,
}: {
  card: OrderCard;
  title: string;
  targets: readonly SalesStage[];
  elsewhere: readonly { id: number; name: string }[];
  onMove: (stage: SalesStage) => void;
  onMoveElsewhere: (pipelineId: number) => void;
  onPrint: (kind: PrintKind) => void;
}) {
  const { t } = useTranslation();
  // A draft has no prices: it prints no sales document (ADR-0057 #7).
  const kinds = PRINT_KINDS.filter((kind) => kind === 'PICK_LIST' || card.total !== null);
  const moves = targets.length > 0 || elsewhere.length > 0;
  const label = `${t('sales.boards.move')}: ${title}`;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          className="size-7 text-muted-foreground"
          aria-label={label}
          title={label}
        >
          <ArrowRightLeft />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {moves ? <DropdownMenuLabel>{t('sales.boards.move')}</DropdownMenuLabel> : null}
        {targets.map((target) => (
          <DropdownMenuItem key={target.id} onSelect={() => onMove(target)}>
            {target.name}
          </DropdownMenuItem>
        ))}
        {elsewhere.length > 0 ? (
          <>
            {targets.length > 0 ? <DropdownMenuSeparator /> : null}
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>{t('sales.boards.moveElsewhere')}</DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="max-h-80 overflow-y-auto">
                {elsewhere.map((entry) => (
                  <DropdownMenuItem key={entry.id} onSelect={() => onMoveElsewhere(entry.id)}>
                    {entry.name}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          </>
        ) : null}
        {moves ? <DropdownMenuSeparator /> : null}
        <DropdownMenuLabel>{t('sales.print.print')}</DropdownMenuLabel>
        {kinds.map((kind) => (
          <DropdownMenuItem key={kind} onSelect={() => onPrint(kind)}>
            <Printer />
            {t(`sales.printKinds.${kind}`)}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The warehouses' parts of the picking (ADR-0126 #2): each warehouse in its tone, then how many of
 * them are done — one warehouse alone says its state in words. A press unfolds a row per warehouse
 * with the picker under the name; folded, so a column keeps its cards in view (owner, 2026-11-07).
 */
function PickParts({ picks }: { picks: OrderCard['picks'] }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const done = picks.filter((part) => part.status === 'DONE').length;
  const progress = t('sales.pick.cardProgress', { done, count: picks.length });
  const [only] = picks;
  return (
    <section className="mt-1 text-xs" aria-label={t('sales.pick.cardParts')}>
      <button
        type="button"
        className={cn(
          '-mx-1 flex w-[calc(100%+0.5rem)] items-center gap-x-1.5 gap-y-0.5 rounded-md px-1 py-0.5 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring',
          // Two stay on one line, a long name cut; from the third on they wrap, whole.
          picks.length > 2 && 'flex-wrap',
        )}
        aria-expanded={open}
        title={`${progress}. ${t(open ? 'sales.pick.cardCollapse' : 'sales.pick.cardExpand')}`}
        onClick={() => setOpen((shown) => !shown)}
      >
        {picks.map((part) => {
          const tone = PICK_TONES[part.status];
          return (
            <span
              key={part.warehouseId}
              className="inline-flex max-w-full min-w-0 items-center gap-1"
              title={part.warehouseName}
            >
              <span className={cn('size-2 shrink-0 rounded-full', tone.dot)} aria-hidden />
              <span className={cn('truncate', tone.text)}>{part.warehouseName}</span>
              <span className="sr-only">{t(`sales.pick.card.${part.status}`)}</span>
            </span>
          );
        })}
        <span
          className={cn(
            'ml-auto flex shrink-0 items-center gap-0.5 font-medium',
            done === picks.length ? 'text-success' : 'text-muted-foreground',
          )}
        >
          {picks.length === 1 && only ? (
            <span aria-hidden>{t(`sales.pick.card.${only.status}`)}</span>
          ) : (
            <>
              <span aria-hidden>{`${done}/${picks.length}`}</span>
              <span className="sr-only">{progress}</span>
            </>
          )}
          <ChevronDown
            className={cn('size-3.5 transition-transform', open && 'rotate-180')}
            aria-hidden
          />
        </span>
      </button>
      {open ? (
        <ul className="mt-1 divide-y divide-border/60 overflow-hidden rounded-md border border-border/70">
          {picks.map((part) => {
            const tone = PICK_TONES[part.status];
            return (
              <li
                key={part.warehouseId}
                className={cn('flex items-center gap-1.5 px-2 py-1', tone.row)}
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
      className="mt-1 flex items-center justify-between gap-2 rounded-md border-l-[3px] border-destructive bg-danger-soft px-2 py-0.5 text-xs font-semibold text-destructive"
      aria-label={t('sales.lineEdit.card.title', { count: excluded.count })}
    >
      <span>{t('sales.lineEdit.card.title', { count: excluded.count })}</span>
      <span className="font-mono">{`−${formatTugrik(excluded.total)}`}</span>
    </section>
  );
}

/**
 * The money of a card on one line: how it is paid, how many products and the total in bold. A
 * discount, and goods cut or added while preparing (owner 2026-12-10), stand above it. A draft has
 * no prices and shows nothing here.
 */
function CardMoney({
  card,
  lines,
  showsPayment,
}: {
  card: OrderCard;
  lines: string;
  showsPayment: boolean;
}) {
  const { t } = useTranslation();
  if (card.total === null) return null;
  const discount = card.discountTotal === null ? null : new Decimal(card.discountTotal);
  const discounted = discount !== null && discount.gt(0) && card.subtotal !== null;
  const change =
    card.preparedTotal === null ? null : new Decimal(card.preparedTotal).minus(card.total);
  const changed = change !== null && !change.isZero();
  return (
    <div className="mt-1 text-xs">
      {discounted || changed ? (
        <dl className="mb-0.5 grid grid-cols-[auto_1fr] gap-x-3">
          {discounted ? (
            <>
              <dt className="text-muted-foreground">{t('sales.boards.card.subtotal')}</dt>
              <dd className="text-right font-mono text-muted-foreground">
                {formatTugrik(card.subtotal ?? '0')}
              </dd>
              <dt className="text-muted-foreground">{t('sales.boards.card.discount')}</dt>
              <dd className="text-right font-mono text-destructive">{`−${formatTugrik(card.discountTotal ?? '0')}`}</dd>
            </>
          ) : null}
          {changed ? (
            <>
              <dt className="text-muted-foreground">{t('sales.boards.card.ordered')}</dt>
              <dd className="text-right font-mono text-muted-foreground">
                {formatTugrik(card.total)}
              </dd>
              <dt
                className={cn('font-semibold', change.lt(0) ? 'text-destructive' : 'text-success')}
              >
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
        </dl>
      ) : null}
      <div className="flex items-center gap-1.5 *:data-[slot=badge]:h-5 *:data-[slot=badge]:px-1.5">
        {showsPayment ? <PaymentLabel method={card.paymentMethod} /> : null}
        <span className="min-w-0 truncate text-muted-foreground">{lines}</span>
        <span className="sr-only">{t('sales.boards.card.total')}</span>
        <span className="ml-auto shrink-0 font-mono text-sm font-semibold text-foreground">
          {formatTugrik(card.preparedTotal ?? card.total)}
        </span>
      </div>
    </div>
  );
}
