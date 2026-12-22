import { Decimal } from '@tugeel/shared/money';
import {
  SALES_PLAN_AMOUNT_PATTERN,
  SALES_PLAN_LIMITS,
  SALES_PLAN_MODES,
  SALES_PLAN_UNITS,
  type SalesPlanMode,
  type SalesPlanStatus,
  type SalesPlanUnit,
} from '@tugeel/shared/pos';
import { businessDate, daysInMonth } from '@tugeel/shared/time';
import { Pencil, Settings2, Target } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { useHasPermission } from '@/app/auth-context';
import { CheckboxGroup } from '@/components/checkbox-group';
import { DateInput, MonthInput } from '@/components/date-input';
import { DialogFormFooter, FormField } from '@/components/form';
import { EmptyState, SegmentedControl } from '@/components/list';
import { MoneyInput } from '@/components/money-input';
import { NativeSelect } from '@/components/native-select';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { formatUbMinute } from '@/lib/dayjs';
import { formatTugrik } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { useSetParam } from '@/lib/search-params';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { cn } from '@/lib/utils';
import {
  type SalesPlanEntry,
  type SalesPlanMonth,
  type SalesPlanPlace,
  useSalesPlanMutations,
  useSalesPlans,
  useSalesPlanSeries,
} from './plans-api';
import { SalesPlanChart } from './plans-chart';

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const dotted = (date: string) => date.replaceAll('-', '.');
/** `120000000.00` → `120000000`, as it is typed. */
const plain = (amount: string) => amount.replace(/\.00$/, '');
const percentText = (value: string) => `${plain(value).replace(/(\.\d)0$/, '$1')}%`;

/** A plan as it stands: a draft, met, missed, still running or not begun. */
type Outcome = 'DRAFT' | 'MET' | 'MISSED' | 'RUNNING' | 'AHEAD';
const OUTCOME_BADGE = {
  DRAFT: 'warning',
  MET: 'success',
  MISSED: 'destructive',
  RUNNING: 'default',
  AHEAD: 'outline',
} as const satisfies Record<Outcome, string>;

function outcomeOf(
  entry: SalesPlanEntry,
  plan: NonNullable<SalesPlanEntry['plan']>,
  today: string,
): Outcome {
  if (plan.status === 'DRAFT') return 'DRAFT';
  if (new Decimal(entry.actual).gte(plan.amount)) return 'MET';
  if (today > plan.to) return 'MISSED';
  return today < plan.from ? 'AHEAD' : 'RUNNING';
}

/**
 * «Борлуулалтын төлөвлөгөө» (ADR-0386): what each till, or each of its cashiers, must sell in the
 * month, typed and approved by management; how far it got; and its sales by day, month and year.
 */
export function SalesPlansPage() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const setParam = useSetParam();
  const monthParam = params.get('month') ?? '';
  const month = MONTH.test(monthParam) ? monthParam : businessDate().slice(0, 7);
  const plans = useSalesPlans(month);
  const canManage = useHasPermission('pos.plans.manage');
  const [editing, setEditing] = useState<{ place: SalesPlanPlace; entry: SalesPlanEntry } | null>(
    null,
  );
  const [settings, setSettings] = useState(false);
  const view = plans.data;
  const planned = view?.places.filter((place) => place.mode !== null) ?? [];
  const settingsButton = (
    <Button variant="outline" onClick={() => setSettings(true)}>
      <Settings2 />
      {t('pos.plans.settings.open')}
    </Button>
  );
  return (
    <div>
      <PageHeader
        title={t('pos.plans.title')}
        description={t('pos.plans.description')}
        actions={
          <>
            <MonthInput
              aria-label={t('pos.plans.month')}
              className="w-40"
              required
              value={month}
              onChange={(value) => setParam('month', value)}
            />
            {canManage && view ? settingsButton : null}
          </>
        }
      />
      <div className="flex flex-col gap-4">
        <ProblemAlert problem={problemFromError(plans.error)} onRetry={plans.refetch} />
        {view?.locked ? (
          <Alert>
            <AlertDescription>{t('pos.plans.locked')}</AlertDescription>
          </Alert>
        ) : null}
        {view && planned.length === 0 ? (
          <Card>
            <EmptyState
              icon={Target}
              title={t(canManage ? 'pos.plans.none' : 'pos.plans.noneYet')}
              action={canManage ? settingsButton : null}
            />
          </Card>
        ) : null}
        {view
          ? planned.map((place) => (
              <PlaceCard
                key={place.tillId}
                place={place}
                today={view.today}
                canEdit={canManage && !view.locked}
                onEdit={(entry) => setEditing({ place, entry })}
              />
            ))
          : null}
        {view && planned.length > 0 ? <ChartCard month={view.month} places={planned} /> : null}
      </div>
      {editing && view ? (
        <PlanDialog
          month={view.month}
          place={editing.place}
          entry={editing.entry}
          onClose={() => setEditing(null)}
        />
      ) : null}
      {settings && view ? <SettingsDialog view={view} onClose={() => setSettings(false)} /> : null}
    </div>
  );
}

function PlaceCard(props: {
  place: SalesPlanPlace;
  today: string;
  canEdit: boolean;
  onEdit: (entry: SalesPlanEntry) => void;
}) {
  const { t } = useTranslation();
  const { place } = props;
  const names = place.positions.map((position) => position.name).join(', ');
  return (
    <Card>
      <CardHeader>
        <CardTitle>{place.name}</CardTitle>
        <CardDescription>
          {names === ''
            ? t('pos.plans.measuredNobody')
            : t(place.mode === 'PERSON' ? 'pos.plans.measuredOwn' : 'pos.plans.measured', {
                names,
              })}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {place.entries.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('pos.plans.nobody')}</p>
        ) : (
          <ul className="flex flex-col divide-y">
            {place.entries.map((entry) => (
              <li key={entry.userId ?? 0} className="py-4 first:pt-0 last:pb-0">
                <EntryRow
                  name={entry.name ?? place.name}
                  own={entry.userId !== null}
                  entry={entry}
                  today={props.today}
                  onEdit={props.canEdit ? () => props.onEdit(entry) : null}
                />
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

/** One plan: how much of it is sold, and what the days left must bring. */
function EntryRow(props: {
  name: string;
  own: boolean;
  entry: SalesPlanEntry;
  today: string;
  onEdit: (() => void) | null;
}) {
  const { t } = useTranslation();
  const { entry } = props;
  const { plan } = entry;
  const outcome = plan ? outcomeOf(entry, plan, props.today) : null;
  const running = outcome === 'RUNNING' || outcome === 'AHEAD';
  const filled = entry.percent === null ? '0' : Decimal.min(100, entry.percent).toFixed();
  const facts: [string, string][] = plan
    ? [
        [t('pos.plans.amount'), formatTugrik(plan.amount)],
        [t('pos.plans.actual'), formatTugrik(entry.actual)],
        ...(running && entry.dailyNeeded !== null
          ? ([
              [
                t('pos.plans.dailyNeeded', { days: entry.daysLeft }),
                formatTugrik(entry.dailyNeeded),
              ],
            ] as [string, string][])
          : []),
        ...(running && entry.forecast !== null
          ? ([[t('pos.plans.forecast'), formatTugrik(entry.forecast)]] as [string, string][])
          : []),
      ]
    : [
        [t('pos.plans.actual'), formatTugrik(entry.actual)],
        ...(entry.suggested !== null
          ? ([[t('pos.plans.suggested'), formatTugrik(entry.suggested)]] as [string, string][])
          : []),
      ];
  return (
    <div className="@container flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {props.own ? <span className="font-medium">{props.name}</span> : null}
        <span className="text-sm text-muted-foreground">
          {t('pos.plans.days', { from: dotted(entry.from), to: dotted(entry.to) })}
        </span>
        {outcome ? (
          <Badge variant={OUTCOME_BADGE[outcome]}>{t(`pos.plans.outcomes.${outcome}`)}</Badge>
        ) : (
          <Badge variant="warning">{t('pos.plans.outcomes.NONE')}</Badge>
        )}
        {props.onEdit ? (
          <Button
            variant={plan ? 'outline' : 'default'}
            size="sm"
            className="ml-auto"
            aria-label={t(plan ? 'pos.plans.editFor' : 'pos.plans.enterFor', { name: props.name })}
            onClick={props.onEdit}
          >
            {plan ? <Pencil /> : <Target />}
            {t(plan ? 'pos.plans.edit' : 'pos.plans.enter')}
          </Button>
        ) : null}
      </div>
      {plan && entry.percent !== null ? (
        <div className="flex items-center gap-3">
          <span
            role="progressbar"
            aria-label={t('pos.plans.progressOf', { name: props.name })}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={new Decimal(filled).floor().toNumber()}
            className="relative h-2.5 min-w-0 flex-1 overflow-hidden rounded-full bg-fill"
          >
            <span
              className={cn(
                'absolute inset-y-0 left-0 rounded-full',
                outcome === 'MET'
                  ? 'bg-success'
                  : outcome === 'MISSED'
                    ? 'bg-destructive'
                    : 'bg-primary',
              )}
              style={{ width: `${filled}%` }}
            />
          </span>
          <span className="font-mono text-lg font-semibold">{percentText(entry.percent)}</span>
        </div>
      ) : null}
      <dl className="grid grid-cols-2 gap-x-6 gap-y-2 @2xl:grid-cols-4">
        {facts.map(([label, value]) => (
          <div key={label} className="flex min-w-0 flex-col">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="font-mono text-sm font-medium">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

const keyOf = (tillId: number, userId: number | null) => `${tillId}:${userId ?? ''}`;

/** The sales of one till, or of one cashier at it, by day, month or year against the plan. */
function ChartCard(props: { month: string; places: readonly SalesPlanPlace[] }) {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const setParam = useSetParam();
  const unit: SalesPlanUnit =
    SALES_PLAN_UNITS.find((value) => value === params.get('by')) ?? SALES_PLAN_UNITS[0];
  const choices = props.places.flatMap((place) => [
    { key: keyOf(place.tillId, null), tillId: place.tillId, userId: null, label: place.name },
    ...place.entries.flatMap((entry) =>
      entry.userId === null
        ? []
        : [
            {
              key: keyOf(place.tillId, entry.userId),
              tillId: place.tillId,
              userId: entry.userId,
              label: `${place.name}: ${entry.name ?? ''}`,
            },
          ],
    ),
  ]);
  const chosen = choices.find((choice) => choice.key === params.get('of')) ?? choices[0]!;
  const series = useSalesPlanSeries({
    tillId: chosen.tillId,
    userId: chosen.userId,
    unit,
    month: props.month,
  });
  const title = t(`pos.plans.chart.titles.${unit}`, {
    month: dotted(props.month),
    year: props.month.slice(0, 4),
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{chosen.label}</CardDescription>
        <CardAction className="flex flex-wrap items-center justify-end gap-2">
          {choices.length > 1 ? (
            <NativeSelect
              variant="filter"
              aria-label={t('pos.plans.chart.of')}
              value={chosen.key}
              onChange={(event) => setParam('of', event.target.value)}
            >
              {choices.map((choice) => (
                <option key={choice.key} value={choice.key}>
                  {choice.label}
                </option>
              ))}
            </NativeSelect>
          ) : null}
          <SegmentedControl
            name={t('pos.plans.chart.by')}
            options={SALES_PLAN_UNITS}
            value={unit}
            label={(value) => t(`pos.plans.chart.units.${value}`)}
            onChange={(value) => setParam('by', value === 'DAY' ? '' : value)}
          />
        </CardAction>
      </CardHeader>
      <CardContent>
        <ProblemAlert problem={problemFromError(series.error)} onRetry={series.refetch} />
        {series.data ? <SalesPlanChart label={title} unit={unit} points={series.data} /> : null}
      </CardContent>
    </Card>
  );
}

/** Typing a plan: its days, its amount, kept as a draft or approved; an approved one says why. */
function PlanDialog(props: {
  month: string;
  place: SalesPlanPlace;
  entry: SalesPlanEntry;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const mutations = useSalesPlanMutations();
  const action = useAction();
  const { entry, place, month } = props;
  const { plan } = entry;
  const approved = plan?.status === 'APPROVED';
  const [from, setFrom] = useState(entry.from);
  const [to, setTo] = useState(entry.to);
  const [amount, setAmount] = useState(plan ? plain(plan.amount) : '');
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const days = { min: `${month}-01`, max: `${month}-${daysInMonth(month)}` };
  const changed =
    !plan || plan.from !== from || plan.to !== to || plain(plan.amount) !== plain(amount);
  const name = entry.name ? `${place.name}: ${entry.name}` : place.name;
  const close = () => {
    action.clear();
    props.onClose();
  };
  const save = async (status: SalesPlanStatus) => {
    const found: Record<string, string> = {};
    if (from === '' || from < days.min || from > days.max) found.from = 'validation.planDays';
    if (to === '' || to < from || to > days.max) found.to = 'validation.planDays';
    if (!SALES_PLAN_AMOUNT_PATTERN.test(amount) || new Decimal(amount).lte(0)) {
      found.amount = 'validation.money';
    }
    if (approved && (changed || status !== plan.status) && reason.trim() === '') {
      found.reason = 'validation.required';
    }
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    const ok = await action.run(() =>
      mutations.save.mutateAsync({
        month,
        tillId: place.tillId,
        userId: entry.userId,
        from,
        to,
        amount,
        status,
        reason: reason.trim() === '' ? null : reason.trim(),
      }),
    );
    if (ok) {
      toast.success(t(status === 'APPROVED' ? 'pos.plans.approved' : 'pos.plans.drafted'));
      close();
    }
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : close())}>
      <DialogContent closeLabel={t('common.close')} size="md">
        <DialogHeader>
          <DialogTitle>{name}</DialogTitle>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          noValidate
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            void save('APPROVED');
          }}
        >
          <ProblemAlert problem={action.problem} />
          <div className="grid grid-cols-2 gap-3">
            <FormField label={t('pos.plans.from')} htmlFor="plan-from" error={errors.from}>
              <DateInput id="plan-from" required {...days} value={from} onChange={setFrom} />
            </FormField>
            <FormField label={t('pos.plans.to')} htmlFor="plan-to" error={errors.to}>
              <DateInput id="plan-to" required {...days} value={to} onChange={setTo} />
            </FormField>
          </div>
          <FormField
            label={t('pos.plans.amount')}
            htmlFor="plan-amount"
            error={errors.amount}
            hint={
              entry.suggested === null
                ? t('pos.plans.noSuggestion')
                : t('pos.plans.suggestion', {
                    amount: formatTugrik(entry.suggested),
                    from: dotted(entry.from),
                    to: dotted(entry.to),
                  })
            }
          >
            <div className="flex gap-2">
              <div className="min-w-0 flex-1">
                <MoneyInput
                  id="plan-amount"
                  suffix="₮"
                  value={amount}
                  onValueChange={(raw) => {
                    setErrors({});
                    setAmount(raw);
                  }}
                />
              </div>
              {entry.suggested !== null ? (
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => setAmount(plain(entry.suggested ?? ''))}
                >
                  {t('pos.plans.takeSuggestion')}
                </Button>
              ) : null}
            </div>
          </FormField>
          {approved ? (
            <FormField
              label={t('pos.plans.reason')}
              htmlFor="plan-reason"
              error={errors.reason}
              hint={t('pos.plans.reasonHint')}
            >
              <Textarea
                id="plan-reason"
                rows={2}
                maxLength={SALES_PLAN_LIMITS.reason}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
              />
            </FormField>
          ) : null}
          {plan && plan.history.length > 0 ? <PlanHistory plan={plan} /> : null}
          <DialogFormFooter
            pending={mutations.save.isPending}
            onCancel={close}
            submitLabel={t(approved ? 'common.save' : 'pos.plans.approve')}
            beforeSubmit={
              <Button
                type="button"
                variant="outline"
                disabled={mutations.save.isPending}
                onClick={() => void save('DRAFT')}
              >
                {t(approved ? 'pos.plans.backToDraft' : 'pos.plans.saveDraft')}
              </Button>
            }
          />
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** What the plan said before each change, the last change first. */
function PlanHistory({ plan }: { plan: NonNullable<SalesPlanEntry['plan']> }) {
  const { t } = useTranslation();
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-medium">{t('pos.plans.history')}</h3>
      <ul className="flex max-h-48 flex-col divide-y overflow-y-auto rounded-lg border px-3 text-[0.8125rem]">
        {[...plan.history].reverse().map((change) => (
          <li key={change.at} className="py-2">
            <p>
              {t('pos.plans.was', {
                amount: formatTugrik(change.amount),
                from: dotted(change.from),
                to: dotted(change.to),
                status: t(`pos.plans.statuses.${change.status}`),
              })}
            </p>
            {change.reason ? <p>{t('pos.plans.why', { reason: change.reason })}</p> : null}
            <p className="text-xs text-muted-foreground">
              {t('pos.plans.changedBy', {
                name: change.byName ?? '',
                at: formatUbMinute(change.at),
              })}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}

const MODES = ['NONE', ...SALES_PLAN_MODES] as const;
type ModeChoice = (typeof MODES)[number];
interface PlaceDraft {
  tillId: number;
  name: string;
  mode: ModeChoice;
  positionIds: number[];
}

/** Which tills are planned, as a whole or by cashier, and whose KPI each plan is. */
function SettingsDialog({ view, onClose }: { view: SalesPlanMonth; onClose: () => void }) {
  const { t } = useTranslation();
  const mutations = useSalesPlanMutations();
  const action = useAction();
  const [drafts, setDrafts] = useState<PlaceDraft[]>(() =>
    view.places.map((place) => ({
      tillId: place.tillId,
      name: place.name,
      mode: place.mode ?? 'NONE',
      positionIds: place.positions.map((position) => position.id),
    })),
  );
  /** The till planned by cashier without a position to plan. */
  const [emptyTill, setEmptyTill] = useState<number | null>(null);
  const update = (tillId: number, patch: Partial<PlaceDraft>) => {
    setEmptyTill(null);
    setDrafts((current) =>
      current.map((draft) =>
        draft.tillId === tillId
          ? { ...draft, ...patch }
          : // A position has one plan: ticked here, it leaves the other tills.
            {
              ...draft,
              positionIds: draft.positionIds.filter((id) => !patch.positionIds?.includes(id)),
            },
      ),
    );
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const empty = drafts.find((draft) => draft.mode === 'PERSON' && draft.positionIds.length === 0);
    if (empty) {
      setEmptyTill(empty.tillId);
      return;
    }
    const ok = await action.run(() =>
      mutations.savePlaces.mutateAsync({
        month: view.month,
        places: drafts.map((draft) => ({
          tillId: draft.tillId,
          mode: draft.mode === 'NONE' ? null : draft.mode,
          positionIds: draft.mode === 'NONE' ? [] : draft.positionIds,
        })),
      }),
    );
    if (ok) {
      toast.success(t('pos.plans.settings.saved'));
      onClose();
    }
  };
  const modeName = (mode: SalesPlanMode | 'NONE') => t(`pos.plans.settings.modes.${mode}`);
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent closeLabel={t('common.close')} size="lg">
        <DialogHeader>
          <DialogTitle>{t('pos.plans.settings.title')}</DialogTitle>
          <p className="text-[0.8125rem] text-muted-foreground">{t('pos.plans.settings.hint')}</p>
        </DialogHeader>
        <form className="flex flex-col gap-4" noValidate onSubmit={(event) => void submit(event)}>
          <ProblemAlert problem={action.problem} />
          {drafts.map((draft) => (
            <fieldset
              key={draft.tillId}
              className="flex flex-col gap-3 rounded-xl border px-4 py-3"
              aria-label={draft.name}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium">{draft.name}</span>
                <SegmentedControl<ModeChoice>
                  name={t('pos.plans.settings.modeOf', { name: draft.name })}
                  options={MODES}
                  value={draft.mode}
                  label={modeName}
                  onChange={(mode) => update(draft.tillId, { mode })}
                />
              </div>
              {draft.mode === 'NONE' ? null : (
                <FormField
                  label={t(
                    draft.mode === 'PERSON'
                      ? 'pos.plans.settings.ownPositions'
                      : 'pos.plans.settings.positions',
                  )}
                  error={emptyTill === draft.tillId ? 'validation.planPositions' : undefined}
                >
                  <CheckboxGroup
                    name={`plan-${draft.tillId}`}
                    options={view.positions.map((position) => ({
                      value: position.id,
                      label: position.name,
                    }))}
                    value={draft.positionIds}
                    onChange={(positionIds) => update(draft.tillId, { positionIds })}
                  />
                </FormField>
              )}
            </fieldset>
          ))}
          <DialogFormFooter pending={mutations.savePlaces.isPending} onCancel={onClose} />
        </form>
      </DialogContent>
    </Dialog>
  );
}
