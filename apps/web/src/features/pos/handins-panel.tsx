import { Decimal } from '@tugeel/shared/money';
import { Check, ExternalLink } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useHasPermission } from '@/app/auth-context';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { NativeSelect } from '@/components/native-select';
import { ProblemAlert } from '@/components/problem-alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { formatUbDateTime } from '@/lib/dayjs';
import { formatCount, formatTugrik } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { randomUuid } from '@/lib/uuid';
import {
  HANDIN_KINDS,
  type HandinCashierCash,
  type HandinChange,
  type HandinDay,
  type HandinFilter,
  type HandinKind,
  type HandinShift,
  statementHref,
  useHandinMutations,
  useHandins,
} from './handins-api';

const MONEY = /^\d{1,12}(\.\d{1,2})?$/;
const MAX_DAYS = 62;

/** «−12,000₮» in red for a shortage, «+5,000₮» in green for a surplus, «0₮» muted. */
export function DifferenceText({ value, className }: { value: string | null; className?: string }) {
  if (value === null) return <span className={cn('text-muted-foreground', className)}>{'—'}</span>;
  const amount = new Decimal(value);
  return (
    <span
      className={cn(
        'font-mono tabular-nums',
        amount.isZero()
          ? 'text-muted-foreground'
          : amount.isNegative()
            ? 'text-destructive'
            : 'text-success',
        className,
      )}
    >
      {amount.gt(0) ? '+' : ''}
      {formatTugrik(value)}
    </span>
  );
}

function within(from: string | undefined, to: string | undefined): boolean {
  if (!from || !to || to < from) return false;
  const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;
  return days < MAX_DAYS;
}

/**
 * «Посын борлуулалт»'s hand-in (ADR-0310, owner 2026-12-09): under the sales' tiles, the filter's
 * total sales and total handed in, what was handed in by kind and, once a till is chosen, the
 * difference by kind and in all. The money follows the filter: a cashier's filter counts that
 * cashier's sales and shifts (the transfer, card and credit of a till-day are the whole till's, so
 * they count only where the cashier worked the till that day alone). A tile opens the till-days to
 * confirm; «Шилжүүлэг» of one till-day not matched yet opens its bank statement.
 */
export function HandinTiles(props: {
  from: string | undefined;
  to: string | undefined;
  tillId: number | undefined;
  cashierUserId: number | undefined;
  cashierName?: string | undefined;
}) {
  const { t } = useTranslation();
  const ok = within(props.from, props.to);
  const filter: HandinFilter | null = ok
    ? {
        from: props.from ?? '',
        to: props.to ?? '',
        tillId: props.tillId,
        cashierUserId: props.cashierUserId,
      }
    : null;
  const handins = useHandins(filter);
  // Owner 2026-12-11 «Тушаах бэлэн мөнгө дарахад зөвхөн … бэлэн мөнгө … Бусад төлбөрийн карт ч мөн
  // ялгаагүй»: a tile opens the dialog on its own kind only.
  const [open, setOpen] = useState<HandinKind | null>(null);
  if (!ok) {
    return <p className="mb-3 text-xs text-muted-foreground">{t('pos.handins.pickDays')}</p>;
  }
  const view = handins.data;
  const totals = view?.totals;
  const days = view?.days ?? [];
  const salesTotal = days.reduce((sum, day) => sum.plus(day.salesTotal), new Decimal(0));
  const handedTotal = totals
    ? HANDIN_KINDS.reduce((sum, kind) => sum.plus(totals.handedIn[kind]), new Decimal(0))
    : null;
  const handedMissing = totals ? HANDIN_KINDS.some((kind) => totals.missing[kind] > 0) : false;
  const handedText = (kind: HandinKind) => {
    if (!totals) return '—';
    if (days.length > 0 && totals.missing[kind] === days.length) return null;
    return formatTugrik(totals.handedIn[kind]);
  };
  const tile =
    'rounded-xl bg-card px-3 py-2 text-left shadow-card ring-1 ring-black/[0.06] transition-colors hover:bg-accent touch:min-h-11';
  return (
    <section aria-label={t('pos.handins.label')} className="mb-3">
      <ProblemAlert problem={problemFromError(handins.error)} onRetry={handins.refetch} />
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        <div className="col-span-2 flex flex-col justify-center gap-0.5 rounded-xl bg-canvas px-3 py-2 sm:col-span-3 lg:col-span-2">
          <div className="text-sm font-medium">
            {t('pos.handins.title')}
            <span className="ml-2 text-[0.75rem] font-normal text-muted-foreground">
              {t('pos.handins.tillDays', { count: days.length })}
            </span>
          </div>
          <TotalLine
            label={t('pos.handins.totalSold')}
            value={formatTugrik(salesTotal.toFixed(2))}
          />
          <TotalLine
            label={t('pos.handins.totalHanded')}
            value={handedTotal ? formatTugrik(handedTotal.toFixed(2)) : '—'}
            warn={handedMissing}
          />
        </div>
        {HANDIN_KINDS.map((kind) => {
          const text = handedText(kind);
          const missing = totals?.missing[kind] ?? 0;
          return (
            <button
              key={kind}
              type="button"
              className={tile}
              aria-label={t('pos.handins.handedOf', { kind: t(`pos.handins.kinds.${kind}`) })}
              onClick={() => setOpen(kind)}
            >
              <div className="text-[0.75rem] leading-tight text-muted-foreground">
                {t('pos.handins.handedOf', { kind: t(`pos.handins.kinds.${kind}`) })}
              </div>
              <div className="font-mono text-lg font-semibold tabular-nums lg:max-xl:text-base">
                {text ?? (
                  <span className="text-sm font-normal text-warning">
                    {kind === 'TRANSFER'
                      ? t('pos.handins.notMatched')
                      : t('pos.handins.notEntered')}
                  </span>
                )}
              </div>
              {text !== null && missing > 0 ? (
                <div className="text-[0.75rem] text-warning">
                  {t('pos.handins.missingDays', { count: missing })}
                </div>
              ) : null}
            </button>
          );
        })}
        {/* Owner 2026-12-12 «Тушаасан картны доор зөрүү карт нэмж нийт болон төлбөрийн төрөл тус
            бүрийн зөрүүг харуулдаг болго»: the differences show for any filter, not only a till. A
            kind's difference counts only the till-days whose hand-in is known; the others are named. */}
        <div className="col-span-2 flex flex-col justify-center rounded-xl bg-card px-3 py-2 shadow-card ring-1 ring-black/[0.06] sm:col-span-3 lg:col-span-2">
          <div className="text-[0.75rem] leading-tight text-muted-foreground">
            {t('pos.handins.totalDifference')}
          </div>
          <DifferenceText
            className="text-lg font-semibold"
            value={totals && days.length > 0 ? totals.totalDifference : null}
          />
          {handedMissing ? (
            <div className="text-[0.75rem] text-warning">{t('pos.handins.differencePartial')}</div>
          ) : null}
        </div>
        {HANDIN_KINDS.map((kind) => {
          const missing = totals?.missing[kind] ?? 0;
          const none = !totals || (days.length > 0 && missing === days.length);
          return (
            <button
              key={kind}
              type="button"
              className={tile}
              aria-label={t('pos.handins.differenceOf', { kind: t(`pos.handins.kinds.${kind}`) })}
              onClick={() => setOpen(kind)}
            >
              <div className="text-[0.75rem] leading-tight text-muted-foreground">
                {t('pos.handins.differenceOf', { kind: t(`pos.handins.kinds.${kind}`) })}
              </div>
              {none && totals ? (
                <div className="text-sm text-warning">
                  {kind === 'TRANSFER' ? t('pos.handins.notMatched') : t('pos.handins.notEntered')}
                </div>
              ) : (
                <DifferenceText
                  className="text-lg font-semibold lg:max-xl:text-base"
                  value={none || !totals ? null : totals.difference[kind]}
                />
              )}
              {!none && missing > 0 ? (
                <div className="text-[0.75rem] text-warning">
                  {t('pos.handins.missingDays', { count: missing })}
                </div>
              ) : null}
            </button>
          );
        })}
      </div>
      <HandinDialog
        open={open !== null}
        kind={open ?? undefined}
        days={days}
        cashierName={props.cashierUserId ? props.cashierName : undefined}
        onClose={() => setOpen(null)}
      />
    </section>
  );
}

function TotalLine({ label, value, warn }: { label: string; value: string; warn?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-2 text-[0.8125rem]">
      <span className="text-muted-foreground">{label}</span>
      <span className={cn('font-mono font-semibold tabular-nums', warn && 'text-warning')}>
        {value}
      </span>
    </div>
  );
}

/** The till-days of the filter, each kind's sold, handed in and difference, and the confirmations. */
export function HandinDialog(props: {
  open: boolean;
  /** Only this kind; every kind when left out. */
  kind?: HandinKind | undefined;
  days: HandinDay[];
  cashierName?: string | undefined;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const kinds = props.kind ? [props.kind] : HANDIN_KINDS;
  return (
    <Dialog open={props.open} onOpenChange={(next) => (next ? undefined : props.onClose())}>
      <DialogContent size="xl" closeLabel={t('common.close')}>
        <DialogHeader>
          <DialogTitle>
            {props.kind
              ? t('pos.handins.handedOf', { kind: t(`pos.handins.kinds.${props.kind}`) })
              : t('pos.handins.dialogTitle')}
          </DialogTitle>
          <DialogDescription>{t('pos.handins.dialogDescription')}</DialogDescription>
        </DialogHeader>
        <div className="flex max-h-[70vh] flex-col gap-4 overflow-y-auto">
          {props.days.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('pos.handins.empty')}</p>
          ) : null}
          {props.days.map((day) => (
            <HandinDayCard
              key={`${day.tillId}-${day.day}`}
              day={day}
              kinds={kinds}
              cashierName={props.cashierName}
            />
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function HandinDayCard({
  day,
  kinds,
  cashierName,
}: {
  day: HandinDay;
  kinds: readonly HandinKind[];
  cashierName?: string | undefined;
}) {
  const { t } = useTranslation();
  // ADR-0339 #5 (owner 2026-12-11 «кассчин бүрээр»): a till-day several cashiers worked is handed in
  // and confirmed cashier by cashier.
  const byCashier = day.cashiers.length > 1 || day.sharedWith.length > 0;
  // Owner 2026-12-11 «Давхар харагдаж байгааг зас»: with one cashier on screen the rows above are
  // already theirs, so their inputs go into those rows and no second card repeats them.
  const onlyCashier = byCashier && day.cashiers.length === 1 ? day.cashiers[0] : undefined;
  const total = kinds.reduce((sum, kind) => sum.plus(day.difference[kind] ?? '0'), new Decimal(0));
  const handed = kinds.reduce((sum, kind) => sum.plus(day.handedIn[kind] ?? '0'), new Decimal(0));
  // One kind: its row says it all, so the header carries no totals.
  const totals = kinds.length > 1;
  return (
    <section className="rounded-lg ring-1 ring-border">
      <header className="flex flex-wrap items-baseline justify-between gap-2 border-b px-3 py-2">
        <div className="font-medium">
          <span className="font-mono">{day.day}</span>
          {' · '}
          {day.tillCode}
          {' · '}
          {day.tillName}
          {cashierName ? (
            <span className="ml-2 text-sm font-normal text-muted-foreground">
              {t('pos.handins.cashierOf', { name: cashierName })}
            </span>
          ) : null}
        </div>
        <div
          className={cn(
            'flex flex-wrap items-baseline gap-x-4 gap-y-1 text-sm',
            !totals && 'hidden',
          )}
        >
          <span>
            <span className="text-muted-foreground">{t('pos.handins.totalSold')}</span>{' '}
            <span className="font-mono font-semibold tabular-nums">
              {formatTugrik(day.salesTotal)}
            </span>
          </span>
          <span>
            <span className="text-muted-foreground">{t('pos.handins.totalHanded')}</span>{' '}
            <span className="font-mono font-semibold tabular-nums">
              {formatTugrik(handed.toFixed(2))}
            </span>
          </span>
          <span>
            <span className="text-muted-foreground">{t('pos.handins.totalDifference')}</span>{' '}
            <DifferenceText value={total.toFixed(2)} className="font-semibold" />
          </span>
        </div>
      </header>
      <div className="divide-y">
        {kinds.map((kind) => (
          <HandinRow
            key={kind}
            day={day}
            kind={kind}
            byCashier={byCashier}
            cashierRow={onlyCashier}
          />
        ))}
      </div>
      {byCashier && day.cashiers.length > 1 ? (
        <div className="border-t px-3 py-2">
          <div className="mb-2 text-sm font-medium">{t('pos.handins.byCashier')}</div>
          <div className="grid gap-2 @container">
            {day.cashiers.map((row) => (
              <CashierCard key={row.cashierUserId} day={day} row={row} kinds={kinds} />
            ))}
          </div>
        </div>
      ) : null}
    </section>
  );
}

function HandinRow({
  day,
  kind,
  byCashier,
  cashierRow,
}: {
  day: HandinDay;
  kind: HandinKind;
  byCashier: boolean;
  cashierRow?: HandinCashierCash | undefined;
}) {
  const { t } = useTranslation();
  const sold = day.sold[kind];
  const handed = day.handedIn[kind];
  const difference = day.difference[kind];
  const provisional =
    kind === 'TRANSFER' && handed !== null && day.transferLines === 0 && day.transferTyped !== null;
  return (
    <div className="grid gap-2 px-3 py-2 @container sm:grid-cols-[8rem_repeat(3,minmax(0,8rem))_minmax(0,1fr)] sm:items-center">
      <div className="text-sm font-medium">{t(`pos.handins.kinds.${kind}`)}</div>
      <Figure label={t('pos.handins.sold')} value={formatTugrik(sold)} />
      <Figure
        label={provisional ? t('pos.handins.handedProvisional') : t('pos.handins.handed')}
        value={
          handed === null ? (
            <span className="text-warning">
              {kind === 'TRANSFER' ? t('pos.handins.notMatched') : t('pos.handins.notEntered')}
            </span>
          ) : (
            formatTugrik(handed)
          )
        }
      />
      <Figure label={t('pos.handins.difference')} value={<DifferenceText value={difference} />} />
      <div className="flex min-w-0 flex-col gap-1.5">
        {kind === 'CASH' ? (
          <>
            <CashShifts day={day} />
            {/* Owner 2026-12-11: with several cashiers each one's cash is typed in their own card. */}
            {day.cashiers.length > 1 ? null : <TypedCash day={day} />}
          </>
        ) : cashierRow ? (
          <CashierAmount day={day} row={cashierRow} kind={kind} />
        ) : byCashier ? null : (
          <TypedAmount day={day} kind={kind} />
        )}
        {kind === 'TRANSFER' ? <TransferLink day={day} /> : null}
      </div>
    </div>
  );
}

type TypedKind = 'TRANSFER' | 'CARD' | 'CREDIT';

/**
 * ADR-0339 #5 (owner 2026-12-11 «Гол касс бүрийн тушаах болон тушаасан нийт зөрүүг гаргах»): one
 * cashier of the till-day: what they had to hand in, what they handed in and the difference, with
 * the transfer, card and credit the organiser confirms for them.
 */
function CashierCard({
  day,
  row,
  kinds,
}: {
  day: HandinDay;
  row: HandinCashierCash;
  kinds: readonly HandinKind[];
}) {
  const { t } = useTranslation();
  const single = kinds.length === 1;
  const due = kinds.reduce((sum, kind) => sum.plus(row.sold[kind]), new Decimal(0));
  const missing = kinds.some((kind) => row.handedIn[kind] === null);
  const handed = kinds.reduce((sum, kind) => sum.plus(row.handedIn[kind] ?? '0'), new Decimal(0));
  const difference = kinds.reduce(
    (sum, kind) =>
      row.handedIn[kind] === null
        ? sum
        : sum.plus(new Decimal(row.handedIn[kind] ?? '0').minus(row.sold[kind])),
    new Decimal(0),
  );
  return (
    <div className="rounded-md ring-1 ring-border">
      <div
        className={cn(
          'flex flex-wrap items-baseline justify-between gap-2 border-b bg-canvas px-2 py-1.5 text-sm',
          single && 'hidden',
        )}
      >
        <span className="font-medium">{row.cashierName ?? `#${row.cashierUserId}`}</span>
        <span className="flex flex-wrap items-baseline gap-x-4">
          <span>
            <span className="text-muted-foreground">{t('pos.handins.due')}</span>{' '}
            <span className="font-mono font-semibold tabular-nums">
              {formatTugrik(due.toFixed(2))}
            </span>
          </span>
          <span>
            <span className="text-muted-foreground">{t('pos.handins.handed')}</span>{' '}
            <span className={cn('font-mono font-semibold tabular-nums', missing && 'text-warning')}>
              {formatTugrik(handed.toFixed(2))}
            </span>
          </span>
          <span>
            <span className="text-muted-foreground">{t('pos.handins.totalDifference')}</span>{' '}
            <DifferenceText value={difference.toFixed(2)} className="font-semibold" />
          </span>
        </span>
      </div>
      <div className="divide-y">
        {kinds.map((kind) => (
          <div
            key={kind}
            className="grid gap-2 px-2 py-1.5 sm:grid-cols-[7rem_repeat(3,minmax(0,7rem))_minmax(0,1fr)] sm:items-center"
          >
            <div className={cn('text-sm', single && 'font-medium')}>
              {single
                ? (row.cashierName ?? `#${row.cashierUserId}`)
                : t(`pos.handins.kinds.${kind}`)}
            </div>
            <Figure
              label={single ? t('pos.handins.due') : t('pos.handins.sold')}
              value={formatTugrik(row.sold[kind])}
            />
            <Figure
              label={t('pos.handins.handed')}
              value={
                row.handedIn[kind] === null ? (
                  <span className="text-warning">{t('pos.handins.notEntered')}</span>
                ) : (
                  formatTugrik(row.handedIn[kind] ?? '0')
                )
              }
            />
            <Figure
              label={t('pos.handins.difference')}
              value={
                <DifferenceText
                  value={
                    row.handedIn[kind] === null
                      ? null
                      : new Decimal(row.handedIn[kind] ?? '0').minus(row.sold[kind]).toFixed(2)
                  }
                />
              }
            />
            <div className="min-w-0">
              {kind !== 'CASH' ? (
                <CashierAmount day={day} row={row} kind={kind} />
              ) : !row.hasShift || row.amount !== null ? (
                <ul>
                  <TypedCashLine day={day} row={row} />
                </ul>
              ) : null}
            </div>
          </div>
        ))}
      </div>
      {row.typedAt ? (
        <div className="border-t px-2 py-1 text-[0.75rem] text-muted-foreground">
          {t('pos.handins.confirmedBy', {
            name: row.typedBy ?? '',
            at: formatUbDateTime(Date.parse(row.typedAt)),
          })}
        </div>
      ) : null}
    </div>
  );
}

function CashierAmount({
  day,
  row,
  kind,
}: {
  day: HandinDay;
  row: HandinCashierCash;
  kind: TypedKind;
}) {
  const { t } = useTranslation();
  const canConfirm = useHasPermission('pos.handins.confirm');
  const mutations = useHandinMutations();
  const typed = row.typed[kind];
  // ADR-0346: a cashier who closed their day at the till declared their own sales of the kind.
  const declared = typed === null && (row.counted ?? null) !== null;
  const [amount, setAmount] = useState(typed ?? (declared ? row.sold[kind] : ''));
  // ADR-0348: the statement's money in from the cashier's own account fills their transfer; it wins
  // over a typed amount, so nothing is typed once it is there.
  const statement = kind === 'TRANSFER' ? row.statementTransfer : null;
  if (statement) {
    return (
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted-foreground">
          {t('pos.handins.fromCashierAccount', {
            amount: formatTugrik(statement.amount),
            count: statement.lineCount,
          })}
        </span>
        <Link
          to={statementHref(day)}
          className="inline-flex items-center gap-1 text-primary underline-offset-4 hover:underline"
        >
          <ExternalLink aria-hidden className="size-3.5" />
          {t('pos.handins.openStatement')}
        </Link>
      </div>
    );
  }
  if (!canConfirm) return null;
  const valid = MONEY.test(amount);
  const name = row.cashierName ?? `#${row.cashierUserId}`;
  const send = (value: string | null) =>
    mutations.setAmount.mutate(
      { tillId: day.tillId, day: day.day, kind, amount: value, cashierUserId: row.cashierUserId },
      {
        onSuccess: () => {
          if (value === null) setAmount('');
          toast.success(
            t(value === null ? 'pos.handins.amountCleared' : 'pos.handins.amountSaved'),
          );
        },
      },
    );
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {declared ? (
        <span className="w-full text-muted-foreground">{t('pos.handins.declaredAtTill')}</span>
      ) : null}
      <Input
        aria-label={t('pos.handins.cashierAmountOf', {
          kind: t(`pos.handins.kinds.${kind}`),
          name,
        })}
        inputMode="decimal"
        className="h-8 w-32 font-mono"
        value={amount}
        placeholder={row.sold[kind]}
        onChange={(event) => setAmount(event.target.value.trim())}
      />
      <Button
        size="sm"
        disabled={!valid || mutations.setAmount.isPending}
        onClick={() => send(amount)}
      >
        {t('pos.handins.confirm')}
      </Button>
      {typed !== null ? (
        <Button
          size="sm"
          variant="ghost"
          disabled={mutations.setAmount.isPending}
          onClick={() => send(null)}
        >
          {t('pos.handins.clear')}
        </Button>
      ) : null}
    </div>
  );
}

function Figure({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-2 sm:block">
      <div className="text-[0.75rem] text-muted-foreground">{label}</div>
      <div className="font-mono text-sm tabular-nums">{value}</div>
    </div>
  );
}

function TransferLink({ day }: { day: HandinDay }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      {day.transferLines > 0 ? (
        <span className="text-muted-foreground">
          {t('pos.handins.transferLines', { count: day.transferLines })}
        </span>
      ) : null}
      {day.transferLines > 0 && day.transferTyped !== null ? (
        <span className="text-xs text-muted-foreground">{t('pos.handins.statementWins')}</span>
      ) : null}
      <Link
        to={statementHref(day)}
        className="inline-flex items-center gap-1 text-primary underline-offset-4 hover:underline"
      >
        <ExternalLink aria-hidden className="size-3.5" />
        {t('pos.handins.openStatement')}
      </Link>
    </div>
  );
}

function CashShifts({ day }: { day: HandinDay }) {
  const { t } = useTranslation();
  if (day.shifts.length === 0) {
    return <span className="text-sm text-muted-foreground">{t('pos.handins.noShift')}</span>;
  }
  return (
    <ul className="flex flex-col gap-1.5">
      {day.shifts.map((shift) => (
        <CashShift key={shift.id} shift={shift} />
      ))}
    </ul>
  );
}

function CashShift({ shift }: { shift: HandinShift }) {
  const { t } = useTranslation();
  const canConfirm = useHasPermission('pos.handins.confirm');
  const mutations = useHandinMutations();
  const [amount, setAmount] = useState(shift.cash ?? '');
  const [key, setKey] = useState(randomUuid);
  const valid = MONEY.test(amount) && new Decimal(amount).gt(0);
  const who = [shift.number, shift.cashierName].filter(Boolean).join(' · ');
  if (shift.status === 'OPEN') {
    return (
      <li className="text-sm text-muted-foreground">
        {t('pos.handins.shiftOpen', { shift: who })}
      </li>
    );
  }
  if (!shift.counted) {
    // ADR-0346: closed by the system at its day's end; the cashiers' cash is confirmed below.
    return (
      <li className="text-sm text-muted-foreground">
        {t('pos.handins.shiftAutoClosed', { shift: shift.number })}
      </li>
    );
  }
  if (shift.status === 'HANDED_OVER') {
    return (
      <li className="flex flex-wrap items-center gap-1.5 text-sm">
        <ShiftCashOwner shift={shift} />
        <Check aria-hidden className="size-4 text-success" />
        <span>
          {t('pos.handins.cashConfirmed', { shift: who, number: shift.handoverNumber ?? '' })}
        </span>
        {shift.handoverPaymentId !== null ? (
          <Link
            className="text-primary underline-offset-4 hover:underline"
            to={`/finance/payments?payment=${shift.handoverPaymentId}`}
          >
            {t('pos.handins.openVoucher')}
          </Link>
        ) : null}
        {canConfirm ? <ShiftCashEdit shift={shift} /> : null}
        <ChangeHistory changes={shift.changes} />
      </li>
    );
  }
  return (
    <li className="flex flex-wrap items-center gap-1.5 text-sm">
      <ShiftCashOwner shift={shift} />
      <span className="min-w-0 truncate">{who}</span>
      {canConfirm ? (
        <>
          <Input
            aria-label={t('pos.handins.cashAmountOf', { shift: shift.number })}
            inputMode="decimal"
            className="h-8 w-32 font-mono"
            value={amount}
            onChange={(event) => setAmount(event.target.value.trim())}
          />
          <Button
            size="sm"
            disabled={!valid || mutations.confirmCash.isPending}
            onClick={() =>
              mutations.confirmCash.mutate(
                {
                  id: shift.id,
                  amount: new Decimal(amount).eq(shift.cash ?? '-1') ? null : amount,
                  key,
                },
                {
                  onSuccess: () => {
                    setKey(randomUuid());
                    toast.success(t('pos.handins.cashDone', { shift: shift.number }));
                  },
                },
              )
            }
          >
            {t('pos.handins.confirm')}
          </Button>
        </>
      ) : (
        <span className="text-muted-foreground">
          {t('pos.handins.cashWaiting', { amount: formatTugrik(shift.cash ?? '0') })}
        </span>
      )}
      {mutations.confirmCash.error ? (
        <div className="w-full">
          <ProblemAlert problem={problemFromError(mutations.confirmCash.error)} />
        </div>
      ) : null}
    </li>
  );
}

/**
 * ADR-0354 (owner 2026-12-14): the floor organiser changes a confirmed shift hand-in or takes it
 * back; its voucher is reposted on its own day and the change stays in the history below.
 */
function ShiftCashEdit({ shift }: { shift: HandinShift }) {
  const { t } = useTranslation();
  const mutations = useHandinMutations();
  const [open, setOpen] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const current = shift.cash === null ? '' : new Decimal(shift.cash).toFixed(0);
  const [amount, setAmount] = useState(current);
  const [reason, setReason] = useState('');
  const valid = MONEY.test(amount) && new Decimal(amount).gt(0) && amount !== current;
  const send = (value: string | null) =>
    mutations.changeShiftCash.mutate(
      { id: shift.id, amount: value, reason: reason.trim() || null },
      {
        onSuccess: () => {
          setOpen(false);
          setCancelling(false);
          setReason('');
          toast.success(
            t(value === null ? 'pos.handins.changeCancelled' : 'pos.handins.changeSaved', {
              shift: shift.number,
            }),
          );
        },
      },
    );
  if (!open) {
    return (
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
        {t('pos.handins.edit')}
      </Button>
    );
  }
  return (
    <div className="flex w-full flex-wrap items-center gap-1.5">
      <Input
        aria-label={t('pos.handins.cashAmountOf', { shift: shift.number })}
        inputMode="decimal"
        className="h-8 w-32 font-mono"
        value={amount}
        onChange={(event) => setAmount(event.target.value.replace(/[\s,]/g, ''))}
      />
      <Input
        aria-label={t('pos.handins.changeReason')}
        placeholder={t('pos.handins.changeReason')}
        className="h-8 w-56"
        value={reason}
        maxLength={300}
        onChange={(event) => setReason(event.target.value)}
      />
      <Button
        size="sm"
        disabled={!valid || mutations.changeShiftCash.isPending}
        onClick={() => send(amount)}
      >
        {t('pos.handins.save')}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        disabled={mutations.changeShiftCash.isPending}
        onClick={() => setCancelling(true)}
      >
        {t('pos.handins.cancelHandin')}
      </Button>
      <ConfirmDialog
        open={cancelling}
        title={t('pos.handins.cancelTitle')}
        description={t('pos.handins.cancelDescription', {
          shift: shift.number,
          amount: formatTugrik(shift.cash ?? '0'),
        })}
        confirmLabel={t('pos.handins.cancelHandin')}
        variant="destructive"
        pending={mutations.changeShiftCash.isPending}
        problem={
          mutations.changeShiftCash.error ? problemFromError(mutations.changeShiftCash.error) : null
        }
        onConfirm={() => send(null)}
        onClose={() => setCancelling(false)}
      />
      {mutations.changeShiftCash.error && !cancelling ? (
        <div className="w-full">
          <ProblemAlert problem={problemFromError(mutations.changeShiftCash.error)} />
        </div>
      ) : null}
    </div>
  );
}

/** ADR-0354: every change of a confirmed cash hand-in, newest first; never removed. */
function ChangeHistory({ changes }: { changes: HandinChange[] }) {
  const { t } = useTranslation();
  if (changes.length === 0) return null;
  return (
    <div className="w-full text-[0.75rem] text-muted-foreground">
      <div className="font-medium">{t('pos.handins.history')}</div>
      <ul className="flex flex-col gap-0.5">
        {changes.map((change) => (
          <li key={`${change.at}-${change.oldPaymentNumber ?? ''}`}>
            {t('pos.handins.historyLine', {
              at: formatUbDateTime(Date.parse(change.at)),
              by: change.byName ?? '',
              from: formatTugrik(change.oldAmount),
              to:
                change.newAmount === null
                  ? t('pos.handins.historyCancelled')
                  : formatTugrik(change.newAmount),
            })}
            {change.reason ? ` · ${change.reason}` : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * ADR-0346 #6 (owner 2026-12-12): before one shift a day a cashier closed another's shift to hand
 * in their own drawer; the floor organiser names whose cash the count is. No money moves.
 */
function ShiftCashOwner({ shift }: { shift: HandinShift }) {
  const { t } = useTranslation();
  const canConfirm = useHasPermission('pos.handins.confirm');
  const mutations = useHandinMutations();
  if (!canConfirm || shift.choices.length < 2) return null;
  return (
    <div className="flex w-full flex-wrap items-center gap-1.5">
      <span className="text-muted-foreground">
        {t('pos.handins.shiftCashOf', { shift: shift.number })}
      </span>
      <NativeSelect
        aria-label={t('pos.handins.shiftCashOf', { shift: shift.number })}
        className="h-8 w-56"
        value={shift.cashierUserId}
        disabled={mutations.setShiftCashier.isPending}
        onChange={(event) => {
          const cashierUserId = Number.parseInt(event.target.value, 10);
          const name = shift.choices.find((row) => row.userId === cashierUserId)?.name ?? '';
          mutations.setShiftCashier.mutate(
            { id: shift.id, cashierUserId },
            {
              onSuccess: () =>
                toast.success(t('pos.handins.shiftCashierSaved', { shift: shift.number, name })),
            },
          );
        }}
      >
        {shift.choices.map((row) => (
          <option key={row.userId} value={row.userId}>
            {row.userId === shift.openedByUserId
              ? t('pos.handins.shiftOpener', { name: row.name ?? `#${row.userId}` })
              : (row.name ?? `#${row.userId}`)}
          </option>
        ))}
      </NativeSelect>
      {mutations.setShiftCashier.error ? (
        <div className="w-full">
          <ProblemAlert problem={problemFromError(mutations.setShiftCashier.error)} />
        </div>
      ) : null}
    </div>
  );
}

function TypedAmount({ day, kind }: { day: HandinDay; kind: 'CARD' | 'CREDIT' | 'TRANSFER' }) {
  const { t } = useTranslation();
  const canConfirm = useHasPermission('pos.handins.confirm');
  const mutations = useHandinMutations();
  const confirmedBy =
    kind === 'CARD'
      ? day.cardConfirmedBy
      : kind === 'CREDIT'
        ? day.creditConfirmedBy
        : day.transferConfirmedBy;
  const confirmedAt =
    kind === 'CARD'
      ? day.cardConfirmedAt
      : kind === 'CREDIT'
        ? day.creditConfirmedAt
        : day.transferConfirmedAt;
  const typed =
    confirmedAt === null ? null : kind === 'TRANSFER' ? day.transferTyped : day.tillHandedIn[kind];
  const [amount, setAmount] = useState(typed ?? '');
  const valid = MONEY.test(amount);
  const stamp =
    confirmedAt !== null
      ? t('pos.handins.confirmedBy', {
          name: confirmedBy ?? '',
          at: formatUbDateTime(Date.parse(confirmedAt)),
        })
      : null;
  if (!canConfirm) {
    return stamp ? <span className="text-xs text-muted-foreground">{stamp}</span> : null;
  }
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-1.5">
        <Input
          aria-label={t('pos.handins.amountOf', { kind: t(`pos.handins.kinds.${kind}`) })}
          inputMode="decimal"
          className="h-8 w-32 font-mono"
          value={amount}
          placeholder={day.tillSold[kind]}
          onChange={(event) => setAmount(event.target.value.trim())}
        />
        <Button
          size="sm"
          disabled={!valid || mutations.setAmount.isPending}
          onClick={() =>
            mutations.setAmount.mutate(
              { tillId: day.tillId, day: day.day, kind, amount },
              { onSuccess: () => toast.success(t('pos.handins.amountSaved')) },
            )
          }
        >
          {t('pos.handins.confirm')}
        </Button>
        {confirmedAt !== null ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={mutations.setAmount.isPending}
            onClick={() =>
              mutations.setAmount.mutate(
                { tillId: day.tillId, day: day.day, kind, amount: null },
                {
                  onSuccess: () => {
                    setAmount('');
                    toast.success(t('pos.handins.amountCleared'));
                  },
                },
              )
            }
          >
            {t('pos.handins.clear')}
          </Button>
        ) : null}
      </div>
      {stamp ? <span className="text-xs text-muted-foreground">{stamp}</span> : null}
      {mutations.setAmount.error ? (
        <ProblemAlert problem={problemFromError(mutations.setAmount.error)} />
      ) : null}
    </div>
  );
}

/**
 * ADR-0339 (owner 2026-12-11): the cashiers of the till-day whose shift did not close that day with
 * a count; the holder of `pos.handins.cash` types what each handed in, and the cash receipt voucher
 * is posted at once.
 */
function TypedCash({ day }: { day: HandinDay }) {
  const lines = day.cashiers.filter((row) => !row.hasShift || row.amount !== null);
  if (lines.length === 0) return null;
  return (
    <ul className="flex flex-col gap-2">
      {lines.map((row) => (
        <TypedCashLine key={row.cashierUserId} day={day} row={row} />
      ))}
    </ul>
  );
}

const WHOLE = /^\d{1,12}$/;

function TypedCashLine({ day, row }: { day: HandinDay; row: HandinCashierCash }) {
  const { t } = useTranslation();
  const canType = useHasPermission('pos.handins.cash');
  const mutations = useHandinMutations();
  const saved = row.amount === null ? '' : new Decimal(row.amount).toFixed(0);
  // ADR-0346 (owner 2026-12-12): the cashier's count at the till fills the field; when the money
  // given matches, «Батлах» confirms it as it is, otherwise the organiser types what was given.
  const counted = row.counted ? new Decimal(row.counted.amount).toFixed(0) : null;
  const [amount, setAmount] = useState(saved || counted || '');
  const valid = WHOLE.test(amount) && new Decimal(amount).gt(0);
  const name = row.cashierName ?? `#${row.cashierUserId}`;
  const stamps = [
    row.enteredAt
      ? t('pos.handins.typedBy', {
          name: row.enteredBy ?? '',
          at: formatUbDateTime(Date.parse(row.enteredAt)),
        })
      : null,
    row.updatedAt
      ? t('pos.handins.typedChangedBy', {
          name: row.updatedBy ?? '',
          at: formatUbDateTime(Date.parse(row.updatedAt)),
        })
      : null,
  ].filter(Boolean);
  const save = (value: string | null) =>
    mutations.setCash.mutate(
      { tillId: day.tillId, day: day.day, cashierUserId: row.cashierUserId, amount: value },
      {
        onSuccess: () => {
          if (value === null) setAmount('');
          toast.success(t(value === null ? 'pos.handins.typedCleared' : 'pos.handins.typedSaved'));
        },
      },
    );
  return (
    <li className="flex flex-col gap-1 rounded-md bg-canvas px-2 py-1.5 text-sm">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className="font-medium">{name}</span>
        <span className="text-[0.75rem] text-muted-foreground">
          {t('pos.handins.typedSold', { amount: formatTugrik(row.soldCash) })}
        </span>
        {row.amount === null ? (
          <span className="text-[0.75rem] text-warning">
            {row.counted ? t('pos.handins.tillCountUnconfirmed') : t('pos.handins.typedMissing')}
          </span>
        ) : null}
      </div>
      {row.counted ? (
        <div className="text-[0.75rem] text-muted-foreground">
          {t('pos.handins.tillCount', {
            amount: formatTugrik(row.counted.amount),
            at: formatUbDateTime(Date.parse(row.counted.countedAt)),
          })}
          {row.counted.counts.length > 0 ? (
            <span className="ml-1 font-mono">
              {`(${row.counted.counts
                .map((note) => `${formatCount(note.note)}×${formatCount(note.count)}`)
                .join(', ')})`}
            </span>
          ) : null}
        </div>
      ) : null}
      {canType ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <Input
            aria-label={t('pos.handins.typedAmountOf', { name })}
            inputMode="numeric"
            className="h-8 w-32 font-mono"
            value={amount}
            placeholder={new Decimal(row.soldCash).toFixed(0)}
            onChange={(event) => setAmount(event.target.value.replace(/[\s,]/g, ''))}
          />
          <Button
            size="sm"
            disabled={!valid || amount === saved || mutations.setCash.isPending}
            onClick={() => save(amount)}
          >
            {row.amount === null && row.counted
              ? t('pos.handins.confirm')
              : t('pos.handins.typedSave')}
          </Button>
          {row.amount !== null ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={mutations.setCash.isPending}
              onClick={() => save(null)}
            >
              {t('pos.handins.clear')}
            </Button>
          ) : null}
        </div>
      ) : row.amount !== null ? (
        <span className="font-mono tabular-nums">{formatTugrik(row.amount)}</span>
      ) : null}
      {row.paymentId !== null ? (
        <div className="flex flex-wrap items-center gap-1.5 text-[0.75rem]">
          <Check aria-hidden className="size-3.5 text-success" />
          <span>{t('pos.handins.typedVoucher', { number: row.paymentNumber ?? '' })}</span>
          <Link
            className="text-primary underline-offset-4 hover:underline"
            to={`/finance/payments?payment=${row.paymentId}`}
          >
            {t('pos.handins.openVoucher')}
          </Link>
        </div>
      ) : null}
      {stamps.length > 0 ? (
        <span className="text-[0.75rem] text-muted-foreground">{stamps.join(' · ')}</span>
      ) : null}
      <ChangeHistory changes={row.changes} />
      {mutations.setCash.error ? (
        <ProblemAlert problem={problemFromError(mutations.setCash.error)} />
      ) : null}
    </li>
  );
}
