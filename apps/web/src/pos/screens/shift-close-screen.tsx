import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Decimal } from '@tugeel/shared/money';
import {
  DENOMINATIONS,
  type EdgeSession,
  type EdgeShiftCloseRequest,
  type EdgeShiftSummary,
  POS_LIMITS,
  cashVariance,
  denominationTotal,
  handoverAmount,
} from '@tugeel/shared/pos';
import { cn } from 'cn';
import { Landmark, LogOut, Printer } from 'lucide-react';
import { type FormEvent, type ReactNode, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { formatUbDateTime } from '@/lib/dayjs';
import { formatCount, formatMnt, formatTugrik } from '@/lib/money';
import { fieldMoney, parseMoney, wireMoney } from '../amounts';
import { CardSettlement } from '../components/day-summary-dialog';
import { COUNT_DIGITS, countOf } from '../notes';
import { KioskHeader } from '../components/kiosk-header';
import { KioskAlert } from '../components/layout';
import { usePrint } from '../components/print-context';
import { type ShiftClosePrint, type ShiftTransfer, transfersOf } from '../shift-close';
import { useCredentials, useKiosk } from '../kiosk-context';
import { typeDigits } from '../keys';
import { useProblemText } from '../messages';
import { kioskKeys, useParked } from '../queries';

function Figure(props: { label: string; value: ReactNode; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-2">
      <dt
        className={cn('text-[0.9375rem]', props.strong ? 'font-semibold' : 'text-muted-foreground')}
      >
        {props.label}
      </dt>
      <dd
        className={cn(
          'text-right font-mono',
          props.strong ? 'text-xl font-semibold' : 'text-[0.9375rem] font-medium',
        )}
      >
        {props.value}
      </dd>
    </div>
  );
}

/** Counted − expected: red when the drawer is short, amber when over, green when even. */
function VarianceTile({ variance }: { variance: Decimal | null }) {
  const { t } = useTranslation();
  const tone =
    variance === null || variance.isZero()
      ? 'bg-success-soft text-success'
      : variance.isNegative()
        ? 'bg-danger-soft text-destructive'
        : 'bg-warning-soft text-warning';
  const text =
    variance === null
      ? t('common.none')
      : variance.isZero()
        ? t('posKiosk.shiftClose.even')
        : variance.isNegative()
          ? t('posKiosk.shiftClose.short', { amount: formatTugrik(variance.abs().toFixed(2)) })
          : t('posKiosk.shiftClose.over', { amount: formatTugrik(variance.toFixed(2)) });
  return (
    <div
      role="status"
      className={cn('flex items-baseline justify-between rounded-xl px-4 py-3', tone)}
    >
      <span className="text-[0.9375rem] font-medium">{t('pos.fields.variance')}</span>
      <span className="font-mono text-2xl font-semibold tracking-tight">{text}</span>
    </div>
  );
}

/**
 * The shift's figures as the day summary shows them (owner 2026-12-04): the sales and how many
 * went on credit, every payment type's money, the returns and the cash the drawer should hold.
 */
function ShiftFigures({ shift }: { shift: EdgeShiftSummary }) {
  const { t } = useTranslation();
  const payments = shift.payments ?? [];
  const credit = shift.creditSales && shift.creditSales !== '0.00' ? shift.creditSales : null;
  return (
    <dl className="divide-y divide-border">
      {/* The three the owner checks first (2026-12-06): how many sales, for how much, on credit. */}
      <Figure label={t('posKiosk.shiftClose.totalCount')} value={formatCount(shift.salesCount)} />
      <Figure
        strong
        label={t('posKiosk.shiftClose.totalAmount')}
        value={formatTugrik(shift.total)}
      />
      <Figure
        label={t('posKiosk.shiftClose.creditCount')}
        value={t('posKiosk.shiftClose.creditCountValue', {
          count: shift.creditCount ?? 0,
          amount: formatTugrik(credit ?? '0'),
        })}
      />
      <Figure label={t('pos.fields.openingFloat')} value={formatTugrik(shift.openingFloat)} />
      {payments.length ? (
        payments.map((payment) => (
          <Figure
            key={`${payment.paymentTypeId ?? payment.kind}:${payment.name}`}
            label={payment.name}
            value={formatTugrik(payment.net)}
          />
        ))
      ) : (
        <>
          <Figure label={t('pos.fields.cashSales')} value={formatTugrik(shift.cashSales)} />
          <Figure label={t('pos.fields.cardSales')} value={formatTugrik(shift.cardSales)} />
        </>
      )}
      {shift.returnsCount ? (
        <Figure
          label={t('posKiosk.z.returns', { count: shift.returnsCount })}
          value={`−${formatTugrik(shift.cashRefunds)}`}
        />
      ) : null}
      <Figure
        strong
        label={t('pos.fields.expectedCash')}
        value={formatTugrik(shift.expectedCash)}
      />
    </dl>
  );
}

/**
 * The money the cashier took by transfer into their own account, and where to send it on: the
 * bank, the account, its holder and the description to write (owner 2026-12-04).
 */
function TransferReminder({ transfers }: { transfers: ShiftTransfer[] }) {
  const { t } = useTranslation();
  return (
    <section
      aria-labelledby="close-transfers"
      className="space-y-3 rounded-xl bg-card p-5 shadow-card ring-1 ring-black/[0.06]"
    >
      <h2 id="close-transfers" className="flex items-center gap-2 text-[0.9375rem] font-semibold">
        <Landmark aria-hidden className="size-5 text-primary" />
        {t('posKiosk.shiftClose.transferTitle')}
      </h2>
      {transfers.map((transfer) =>
        transfer.handover ? (
          <div key={transfer.name} className="space-y-2 rounded-xl bg-info-soft px-4 py-3">
            <p className="text-[0.9375rem] font-medium">
              {t('posKiosk.shiftClose.transferText', {
                name: transfer.name,
                amount: formatTugrik(transfer.amount),
              })}
            </p>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[0.9375rem]">
              <dt className="text-muted-foreground">{t('posKiosk.shiftClose.transferBank')}</dt>
              <dd className="font-semibold">{transfer.handover.bank}</dd>
              <dt className="text-muted-foreground">{t('posKiosk.shiftClose.transferAccount')}</dt>
              <dd className="font-mono text-lg font-semibold">{transfer.handover.account}</dd>
              {transfer.handover.holder ? (
                <>
                  <dt className="text-muted-foreground">
                    {t('posKiosk.shiftClose.transferHolder')}
                  </dt>
                  <dd>{transfer.handover.holder}</dd>
                </>
              ) : null}
              <dt className="text-muted-foreground">
                {t('posKiosk.shiftClose.transferReference')}
              </dt>
              <dd className="font-mono font-semibold">{transfer.reference}</dd>
            </dl>
          </div>
        ) : (
          <KioskAlert key={transfer.name} tone="warning">
            {t('posKiosk.shiftClose.transferNotSet', {
              name: transfer.name,
              amount: formatTugrik(transfer.amount),
            })}
          </KioskAlert>
        ),
      )}
    </section>
  );
}

/**
 * «Ээлж хаах»: the shift's expected figures, the cash counted in the drawer, the change kept for
 * the next shift and a note; the variance follows the count. The answer is the Z summary.
 */
export function ShiftCloseScreen(props: {
  session: EdgeSession;
  shift: EdgeShiftSummary;
  /**
   * ADR-0331: the earlier business day this still open shift was opened on; it is closed before
   * today's first sale, so the screen cannot be left. Null: a shift of today.
   */
  staleDay?: string | null;
  cartCount: number;
  onCancel: () => void;
  onClosed: (summary: EdgeShiftSummary, print: ShiftClosePrint) => void;
}) {
  const { t } = useTranslation();
  const { client } = useKiosk();
  const { epoch } = useCredentials();
  const queryClient = useQueryClient();
  const problemText = useProblemText();
  const { shift } = props;
  const parked = useParked();
  const { printShiftClose } = usePrint();
  // The banknotes counted, one field per note (owner 2026-12-04): their total is the cash counted.
  const [counts, setCounts] = useState<Record<number, string>>({});
  const [floatKept, setFloatKept] = useState(() => fieldMoney(shift.openingFloat));
  const [note, setNote] = useState('');
  const [tried, setTried] = useState(false);
  const [asking, setAsking] = useState(false);
  const close = useMutation({
    mutationFn: (body: EdgeShiftCloseRequest) => client.closeShift(body),
    onSuccess: (summary, body) => {
      setAsking(false);
      const print: ShiftClosePrint = {
        summary,
        tillCode: props.session.till.code,
        tillName: props.session.till.name,
        day: props.staleDay ?? props.session.businessDate,
        paymentTypes: props.session.paymentTypes ?? [],
        counts: rows,
        note: body.note,
      };
      printShiftClose(print, new Date().toISOString());
      props.onClosed(summary, print);
    },
  });

  // The figures as the edge has them now, not as they were at the last sale.
  useEffect(() => {
    void queryClient.invalidateQueries({ queryKey: kioskKeys.session(epoch) });
  }, [queryClient, epoch]);

  const rows = DENOMINATIONS.map((note) => ({ note, count: countOf(counts[note]) }));
  const entered = Object.values(counts).some((text) => text !== '');
  const countedAmount = denominationTotal(rows);
  const setCount = (note: number, text: string) =>
    setCounts((current) => ({
      ...current,
      [note]: text.replace(/\D/g, '').slice(0, COUNT_DIGITS),
    }));
  const keptAmount = parseMoney(floatKept);
  const keptTooMuch = keptAmount !== null && keptAmount.gt(countedAmount);
  const variance = entered ? cashVariance(countedAmount, shift.expectedCash) : null;
  const blocked = props.cartCount > 0;
  const valid = entered && keptAmount !== null && !keptTooMuch && !blocked;
  const transfers = transfersOf({
    summary: shift,
    tillCode: props.session.till.code,
    day: props.staleDay ?? props.session.businessDate,
    paymentTypes: props.session.paymentTypes ?? [],
  });
  // ADR-0208: a till whose card type drives the bank's terminal closes the terminal's day here.
  const hasTerminal = (props.session.paymentTypes ?? []).some((type) => Boolean(type.terminal));

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setTried(true);
    if (valid) setAsking(true);
  };
  const confirm = () => {
    if (!valid || close.isPending || keptAmount === null) return;
    close.mutate({
      countedCash: wireMoney(countedAmount),
      floatKept: wireMoney(keptAmount),
      note: note.trim() || null,
    });
  };

  return (
    <div className="flex h-dvh flex-col bg-canvas">
      <KioskHeader session={props.session} />
      <main className="flex-1 overflow-y-auto p-4">
        <div className="mx-auto max-w-5xl space-y-4">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">
              {t('posKiosk.shiftClose.title')}
            </h1>
            <p className="text-[0.8125rem] text-muted-foreground">
              {t('posKiosk.shiftClose.description', { number: shift.number })}
            </p>
            <p className="text-[0.9375rem] font-medium" data-testid="close-scope">
              {t('posKiosk.shiftClose.scope', {
                till: props.session.till.name,
                day: props.staleDay ?? props.session.businessDate,
              })}
            </p>
          </div>
          {props.staleDay ? (
            <KioskAlert tone="warning">
              {t('posKiosk.shiftClose.staleDay', { day: props.staleDay })}
            </KioskAlert>
          ) : null}
          {blocked ? (
            <KioskAlert tone="warning">
              {t('posKiosk.shiftClose.cartNotEmpty', { count: props.cartCount })}
            </KioskAlert>
          ) : null}
          {parked.data?.length ? (
            <KioskAlert tone="info">
              {t('posKiosk.shiftClose.parkedWaiting', { count: parked.data.length })}
            </KioskAlert>
          ) : null}
          <div className="grid items-start gap-4 lg:grid-cols-2">
            <div className="space-y-4">
              <section
                aria-labelledby="close-expected"
                className="rounded-xl bg-card p-5 shadow-card ring-1 ring-black/[0.06]"
              >
                <h2 id="close-expected" className="mb-2 text-[0.9375rem] font-semibold">
                  {t('posKiosk.shiftClose.expected')}
                </h2>
                <ShiftFigures shift={shift} />
              </section>
              {transfers.length ? <TransferReminder transfers={transfers} /> : null}
              {hasTerminal ? (
                <div className="rounded-xl bg-card p-2 shadow-card ring-1 ring-black/[0.06]">
                  <CardSettlement />
                </div>
              ) : null}
            </div>
            <form
              aria-labelledby="close-count"
              className="@container space-y-4 rounded-xl bg-card p-5 shadow-card ring-1 ring-black/[0.06]"
              onSubmit={submit}
              noValidate
            >
              <h2 id="close-count" className="text-[0.9375rem] font-semibold">
                {t('posKiosk.shiftClose.notesTitle')}
              </h2>
              <p className="text-sm text-muted-foreground">{t('posKiosk.shiftClose.notesHint')}</p>
              <div className="grid grid-cols-1 gap-x-6 gap-y-2 @md:grid-cols-2">
                {DENOMINATIONS.map((note, index) => {
                  const value = counts[note] ?? '';
                  return (
                    <label key={note} className="flex items-center gap-3">
                      <span className="w-16 shrink-0 text-right font-mono text-[0.9375rem]">
                        {formatCount(note)}
                      </span>
                      <Input
                        aria-label={t('posKiosk.daySummary.noteCount', {
                          note: formatCount(note),
                        })}
                        autoFocus={index === 0}
                        inputMode="numeric"
                        autoComplete="off"
                        className="h-11 w-20 text-right font-mono text-base md:text-base"
                        value={value}
                        onChange={(event) => setCount(note, event.target.value)}
                        onKeyDown={(event) =>
                          typeDigits(event, value, (next) => setCount(note, next))
                        }
                      />
                      <span className="min-w-0 flex-1 truncate text-right font-mono text-sm text-muted-foreground">
                        {formatMnt(new Decimal(note).times(countOf(value)).toFixed(2))}
                      </span>
                    </label>
                  );
                })}
              </div>
              <div className="flex items-baseline justify-between border-t border-border pt-3">
                <span className="text-[0.9375rem] font-medium">
                  {t('posKiosk.shiftClose.notesTotal')}
                </span>
                <span data-testid="close-counted" className="font-mono text-2xl font-semibold">
                  {formatTugrik(countedAmount.toFixed(2))}
                </span>
              </div>
              {tried && !entered ? (
                <p role="alert" className="text-sm text-destructive">
                  {t('posKiosk.shiftClose.notesEmpty')}
                </p>
              ) : null}
              <div className="space-y-1.5">
                <Label htmlFor="close-float" className="text-[0.9375rem]">
                  {t('pos.fields.floatKept')}
                </Label>
                <Input
                  id="close-float"
                  inputMode="decimal"
                  autoComplete="off"
                  className="h-12 text-right font-mono text-xl md:text-xl"
                  value={floatKept}
                  aria-invalid={keptAmount === null || keptTooMuch}
                  aria-describedby={
                    keptTooMuch || keptAmount === null ? 'close-float-error' : undefined
                  }
                  onChange={(event) => setFloatKept(event.target.value)}
                  onKeyDown={(event) => typeDigits(event, floatKept, setFloatKept)}
                />
                {keptAmount === null || keptTooMuch ? (
                  <p id="close-float-error" className="text-sm text-destructive">
                    {keptTooMuch ? t('posKiosk.shiftClose.floatTooMuch') : t('validation.money')}
                  </p>
                ) : null}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="close-note" className="text-[0.9375rem]">
                  {t('pos.fields.note')}
                </Label>
                <Textarea
                  id="close-note"
                  rows={2}
                  maxLength={POS_LIMITS.maxNote}
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                />
              </div>
              <VarianceTile variance={variance} />
              <div className="flex justify-end gap-2 border-t border-border/80 pt-4">
                {props.staleDay ? null : (
                  <Button
                    type="button"
                    variant="ghost"
                    size="lg"
                    className="h-12"
                    onClick={props.onCancel}
                  >
                    {t('common.cancel')}
                  </Button>
                )}
                <Button type="submit" size="lg" className="h-12 px-6 text-base" disabled={blocked}>
                  {t('posKiosk.shiftClose.submit')}
                </Button>
              </div>
            </form>
          </div>
        </div>
      </main>
      <ConfirmDialog
        open={asking}
        variant="default"
        title={t('posKiosk.shiftClose.confirmTitle')}
        description={t('posKiosk.shiftClose.confirmDescription')}
        confirmLabel={t('posKiosk.shiftClose.submit')}
        pending={close.isPending}
        onConfirm={confirm}
        onClose={() => {
          setAsking(false);
          close.reset();
        }}
      >
        <VarianceTile variance={variance} />
        {close.isError ? <KioskAlert>{problemText(close.error)}</KioskAlert> : null}
      </ConfirmDialog>
    </div>
  );
}

/** The Z summary the edge answered for the closed shift; «Гарах» signs the cashier out. */
export function ShiftSummaryScreen(props: {
  session: EdgeSession;
  summary: EdgeShiftSummary;
  /** The closing slip as it was printed; «Хаалтын баримт хэвлэх» prints it again. */
  print: ShiftClosePrint | null;
  onSignOut: () => void;
}) {
  const { t } = useTranslation();
  const { printShiftClose } = usePrint();
  const { summary } = props;
  const variance = summary.variance === null ? null : new Decimal(summary.variance);
  return (
    <div className="flex h-dvh flex-col bg-canvas">
      <KioskHeader session={props.session} />
      <main className="flex-1 overflow-y-auto p-4">
        <section
          aria-labelledby="z-title"
          className="mx-auto max-w-xl space-y-4 rounded-2xl bg-card p-6 shadow-card ring-1 ring-black/[0.06] lg:max-w-3xl"
        >
          <div>
            <h1 id="z-title" className="text-2xl font-semibold tracking-tight">
              {t('posKiosk.z.title')}
            </h1>
            <p className="text-[0.8125rem] text-muted-foreground">
              {t('posKiosk.z.description', { number: summary.number })}
            </p>
          </div>
          {/* Two columns on a till: 12 to 15 rows in one were taller than the 704px under the
              header, so the page opened scrolled to «Гарах» with the title cut. Each row carries
              its own rule, so both columns end with one. */}
          <dl className="*:break-inside-avoid *:border-b lg:columns-2 lg:gap-x-10">
            <Figure
              label={t('pos.fields.openedAt')}
              value={formatUbDateTime(Date.parse(summary.openedAt))}
            />
            {summary.closedAt ? (
              <Figure
                label={t('pos.fields.closedAt')}
                value={formatUbDateTime(Date.parse(summary.closedAt))}
              />
            ) : null}
            <Figure label={t('pos.fields.salesCount')} value={formatCount(summary.salesCount)} />
            {summary.creditCount ? (
              <Figure
                label={t('posKiosk.shiftClose.creditCount')}
                value={formatCount(summary.creditCount)}
              />
            ) : null}
            <Figure label={t('pos.fields.cashSales')} value={formatTugrik(summary.cashSales)} />
            <Figure label={t('pos.fields.cardSales')} value={formatTugrik(summary.cardSales)} />
            {summary.creditSales && summary.creditSales !== '0.00' ? (
              <Figure
                label={t('posKiosk.z.creditSales')}
                value={formatTugrik(summary.creditSales)}
              />
            ) : null}
            <Figure label={t('pos.fields.salesTotal')} value={formatTugrik(summary.total)} />
            <Figure label={t('pos.fields.salesVat')} value={formatTugrik(summary.vatTotal)} />
            {summary.returnsCount ? (
              <Figure
                label={t('posKiosk.z.returns', { count: summary.returnsCount })}
                value={`−${formatTugrik(summary.cashRefunds)}`}
              />
            ) : null}
            {summary.creditRefunds && summary.creditRefunds !== '0.00' ? (
              <Figure
                label={t('posKiosk.z.creditRefunds')}
                value={`−${formatTugrik(summary.creditRefunds)}`}
              />
            ) : null}
            <Figure
              label={t('pos.fields.openingFloat')}
              value={formatTugrik(summary.openingFloat)}
            />
            <Figure
              label={t('pos.fields.expectedCash')}
              value={formatTugrik(summary.expectedCash)}
            />
            {summary.countedCash !== null ? (
              <Figure
                label={t('pos.fields.countedCash')}
                value={formatTugrik(summary.countedCash)}
              />
            ) : null}
            {summary.floatKept !== null ? (
              <Figure label={t('pos.fields.floatKept')} value={formatTugrik(summary.floatKept)} />
            ) : null}
            {summary.countedCash !== null && summary.floatKept !== null ? (
              <Figure
                strong
                label={t('posKiosk.z.handover')}
                value={formatTugrik(
                  handoverAmount(summary.countedCash, summary.floatKept).toFixed(2),
                )}
              />
            ) : null}
          </dl>
          <VarianceTile variance={variance} />
          <div className="grid gap-2 sm:grid-cols-2">
            <Button
              type="button"
              variant="outline"
              size="lg"
              className="h-12 text-base"
              onClick={() =>
                printShiftClose(
                  props.print ?? {
                    summary,
                    tillCode: props.session.till.code,
                    tillName: props.session.till.name,
                    day: props.session.businessDate,
                    paymentTypes: props.session.paymentTypes ?? [],
                    counts: [],
                    note: null,
                  },
                  new Date().toISOString(),
                )
              }
            >
              <Printer />
              {t('posKiosk.shiftClose.print')}
            </Button>
            <Button size="lg" className="h-12 text-base" autoFocus onClick={props.onSignOut}>
              <LogOut />
              {t('posKiosk.menu.logout')}
            </Button>
          </div>
        </section>
      </main>
    </div>
  );
}
