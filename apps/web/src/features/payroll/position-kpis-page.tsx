import { Decimal } from '@tugeel/shared/money';
import {
  isAutomaticKpiSource,
  isBuiltKpiSource,
  KPI_FREQUENCIES,
  hasKpiUnitCut,
  KPI_RACE_LIMITS,
  KPI_SOURCES,
  kpiPaidMonthly,
  type KpiEvaluatorKind,
  type KpiFrequency,
  type KpiSource,
  PAYROLL_AMOUNT_PATTERN,
  PAYROLL_LIMITS,
  PAYROLL_PERCENT_PATTERN,
  PAYROLL_SALARY_EFFECTIVE,
  type PayrollSalaryEffective,
} from '@tugeel/shared/payroll';
import type { TFunction } from 'i18next';
import {
  BriefcaseBusiness,
  Download,
  Pencil,
  Plus,
  Printer,
  Trash2,
  Upload,
  UserPlus,
} from 'lucide-react';
import { type FormEvent, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { useHasPermission } from '@/app/auth-context';
import { DialogFormFooter, FormField } from '@/components/form';
import {
  EmptyState,
  FilterBar,
  FilterToggle,
  ListCard,
  ListTable,
  RowAction,
  RowActions,
  SegmentedControl,
  SkeletonRows,
} from '@/components/list';
import { MoneyInput } from '@/components/money-input';
import { NativeSelect } from '@/components/native-select';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { ColumnSpec } from '@/lib/column-layout';
import { ubTodayDate } from '@/lib/dayjs';
import { saveBlob } from '@/lib/download';
import { problemFromError } from '@/lib/problem';
import { useSetParam } from '@/lib/search-params';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { randomUuid } from '@/lib/uuid';
import { cn } from '@/lib/utils';
import {
  type PayrollPositionKpiItem,
  type PayrollPositionKpiItemRequest,
  type PayrollPositionPay,
  useAllTerms,
  usePayrollMutations,
  usePositionPays,
} from './payroll-api';
import { cleanPercent, money, percent } from './payroll-helpers';
import { type PositionKpiFile, positionKpiFile, readPositionKpiFile } from './position-kpi-file';
import { PositionKpiImportDialog } from './position-kpi-import';

const COLUMNS: readonly ColumnSpec[] = [
  { key: 'name', kind: 'text', weight: 3, min: 14 },
  { key: 'items', kind: 'text', weight: 4, min: 14, drop: 1 },
  { key: 'base', kind: 'money', width: 9.5 },
  { key: 'kpi', kind: 'money', width: 9.5 },
  { key: 'total', kind: 'money', width: 9.5, drop: 2 },
  { key: 'people', kind: 'count', width: 6 },
  { key: 'actions', kind: 'actions', actions: 3 },
];

/** What may score an item: a person, or one of Bto's own measures (`KPI_SOURCES`). */
const PEOPLE = ['MANAGER', 'USER'] as const;
const MEASURES = KPI_SOURCES.filter(isAutomaticKpiSource);
const plain = (amount: string): string => amount.replace(/\.00$/, '');

const measureName = (t: TFunction, source: KpiSource): string =>
  source === 'MANUAL' ? '' : t(`payroll.web.positions.measures.${source}`);

/** One KPI item while it is edited; amounts and the threshold are text as typed. */
interface KpiDraft {
  rid: string;
  key: string | null;
  name: string;
  source: KpiSource;
  amount: string;
  threshold: string;
  evaluatorKind: KpiEvaluatorKind;
  evaluatorUserId: string;
  frequency: KpiFrequency;
  /** The race's prizes by rank; an empty text at the end is not sent. */
  prizes: string[];
  /** What each void or edited product takes off (ADR-0392). */
  unitCut: string;
}

const draftOf = (item: PayrollPositionKpiItem): KpiDraft => ({
  rid: randomUuid(),
  key: item.key,
  name: item.name,
  source: item.source,
  amount: plain(item.amount),
  threshold: item.thresholdPercent,
  evaluatorKind: item.evaluatorKind,
  evaluatorUserId: item.evaluatorUserId === null ? '' : String(item.evaluatorUserId),
  frequency: item.frequency,
  prizes: item.prizes.map(plain),
  unitCut: item.unitCut === null ? '' : plain(item.unitCut),
});

const emptyDraft = (): KpiDraft => ({
  rid: randomUuid(),
  key: null,
  name: '',
  source: 'MANUAL',
  amount: '',
  threshold: '0',
  evaluatorKind: 'MANAGER',
  evaluatorUserId: '',
  frequency: 'MONTHLY',
  prizes: [],
  unitCut: '',
});

const prizesOf = (draft: KpiDraft): string[] =>
  draft.source === 'SALES_RACE'
    ? draft.prizes.slice(0, draft.prizes.findLastIndex((prize) => prize !== '') + 1)
    : [];

/** The first thing wrong with the items as an i18n key, or null. */
function draftsProblem(drafts: readonly KpiDraft[]): string | null {
  for (const draft of drafts) {
    if (draft.name.trim() === '') return 'validation.required';
    if (!PAYROLL_AMOUNT_PATTERN.test(draft.amount) || new Decimal(draft.amount).lte(0)) {
      return 'validation.money';
    }
    if (!PAYROLL_PERCENT_PATTERN.test(draft.threshold)) return 'validation.percent';
    if (draft.evaluatorKind === 'USER' && draft.evaluatorUserId === '') {
      return 'validation.kpiEvaluator';
    }
    if (draft.source === 'SALES_RACE') {
      const prizes = prizesOf(draft);
      if (prizes.length === 0) return 'validation.kpiPrizes';
      if (prizes.some((prize) => !PAYROLL_AMOUNT_PATTERN.test(prize))) return 'validation.money';
      if (prizes.some((prize, index) => index > 0 && new Decimal(prize).gt(prizes[index - 1]!))) {
        return 'validation.kpiPrizesOrder';
      }
    }
    if (hasKpiUnitCut(draft.source)) {
      if (!PAYROLL_AMOUNT_PATTERN.test(draft.unitCut) || new Decimal(draft.unitCut).lte(0)) {
        return 'validation.kpiUnitCut';
      }
    }
  }
  if (drafts.filter((draft) => draft.source === 'ATTENDANCE').length > 1) {
    return 'validation.kpiOneAttendance';
  }
  return null;
}

const requestOf = (drafts: readonly KpiDraft[]): PayrollPositionKpiItemRequest[] =>
  drafts.map((draft, index) => ({
    ...(draft.key ? { key: draft.key } : {}),
    name: draft.name.trim(),
    source: draft.source,
    amount: draft.amount,
    sort: index + 1,
    thresholdPercent: draft.threshold,
    evaluatorKind: draft.evaluatorKind,
    evaluatorUserId: draft.evaluatorKind === 'USER' ? Number(draft.evaluatorUserId) : null,
    // Bto's own score is the month's.
    frequency: draft.evaluatorKind === 'AUTO' ? 'MONTHLY' : draft.frequency,
    prizes: prizesOf(draft),
    unitCut: hasKpiUnitCut(draft.source) ? draft.unitCut : null,
  }));

/** The monthly items' sum typed so far, as money text; null while an amount is not valid. */
function monthlyTotalOf(drafts: readonly KpiDraft[]): string | null {
  let total = new Decimal(0);
  for (const draft of drafts) {
    if (!kpiPaidMonthly(draft.frequency) && draft.evaluatorKind !== 'AUTO') continue;
    if (!PAYROLL_AMOUNT_PATTERN.test(draft.amount)) return null;
    total = total.plus(draft.amount);
  }
  return total.toFixed(2);
}

/** The race's prizes, the first place first; a place left empty is not paid. */
function PrizesField(props: {
  index: number;
  prizes: readonly string[];
  onChange: (prizes: string[]) => void;
}) {
  const { t } = useTranslation();
  const rows = props.prizes.length === 0 ? [''] : props.prizes;
  return (
    <fieldset className="flex flex-col gap-2 rounded-md bg-muted/50 p-2 @3xl:col-span-full">
      <legend className="sr-only">
        {t('payroll.web.positions.prizesFor', { index: props.index })}
      </legend>
      <p className="text-xs text-muted-foreground">{t('payroll.web.positions.prizesHint')}</p>
      <div className="flex flex-wrap gap-2">
        {rows.map((prize, place) => (
          <label key={place} className="flex w-44 flex-col gap-1 text-xs text-muted-foreground">
            {t('payroll.web.positions.place', { place: place + 1 })}
            <MoneyInput
              aria-label={t('payroll.web.positions.prizeFor', {
                index: props.index,
                place: place + 1,
              })}
              className="text-foreground"
              suffix="₮"
              value={prize}
              onValueChange={(raw) =>
                props.onChange(rows.map((value, at) => (at === place ? raw : value)))
              }
            />
          </label>
        ))}
        <div className="flex items-end gap-1">
          {rows.length < KPI_RACE_LIMITS.maxPrizes ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => props.onChange([...rows, ''])}
            >
              <Plus />
              {t('payroll.web.positions.addPlace')}
            </Button>
          ) : null}
          {rows.length > 1 ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => props.onChange(rows.slice(0, -1))}
            >
              {t('payroll.web.positions.removePlace')}
            </Button>
          ) : null}
        </div>
      </div>
    </fieldset>
  );
}

/** The items of a position: name, amount, threshold, who scores and how often; any number of rows. */
function PositionKpiEditor(props: {
  items: readonly KpiDraft[];
  onChange: (items: KpiDraft[]) => void;
}) {
  const { t } = useTranslation();
  const terms = useAllTerms();
  const people = useMemo(
    () =>
      (terms.data ?? [])
        .filter((row) => !row.left)
        .sort((a, b) => a.fullName.localeCompare(b.fullName, 'mn')),
    [terms.data],
  );
  const update = (rid: string, patch: Partial<KpiDraft>) =>
    props.onChange(props.items.map((item) => (item.rid === rid ? { ...item, ...patch } : item)));
  const grid =
    '@3xl:grid-cols-[minmax(0,1fr)_8.5rem_5.5rem_minmax(0,14rem)_8.5rem_2.25rem] @3xl:items-start';
  return (
    <div className="@container flex flex-col gap-2">
      {props.items.length === 0 ? (
        <p className="rounded-lg border border-dashed px-3 py-4 text-center text-sm text-muted-foreground">
          {t('payroll.web.positions.noItems')}
        </p>
      ) : (
        <>
          <div
            aria-hidden
            className={cn('hidden gap-2 px-1 text-xs text-muted-foreground @3xl:grid', grid)}
          >
            <span>{t('payroll.web.positions.itemName')}</span>
            <span>{t('payroll.web.positions.amount')}</span>
            <span>{t('payroll.web.positions.threshold')}</span>
            <span>{t('payroll.web.positions.evaluator')}</span>
            <span>{t('payroll.web.positions.frequency')}</span>
            <span />
          </div>
          <ul className="flex flex-col gap-2">
            {props.items.map((item, index) => {
              const at = { index: index + 1 };
              return (
                <li
                  key={item.rid}
                  className={cn(
                    'grid gap-2 rounded-lg border bg-card p-2 @3xl:border-0 @3xl:bg-transparent @3xl:p-0',
                    grid,
                  )}
                >
                  <Input
                    aria-label={t('payroll.web.positions.itemNameFor', at)}
                    placeholder={t('payroll.web.positions.itemName')}
                    maxLength={PAYROLL_LIMITS.maxName}
                    value={item.name}
                    onChange={(event) => update(item.rid, { name: event.target.value })}
                  />
                  <MoneyInput
                    aria-label={t('payroll.web.positions.amountFor', at)}
                    placeholder={t('payroll.web.positions.amount')}
                    suffix="₮"
                    value={item.amount}
                    onValueChange={(raw) => update(item.rid, { amount: raw })}
                  />
                  <Input
                    aria-label={t('payroll.web.positions.thresholdFor', at)}
                    inputMode="decimal"
                    placeholder="0–100"
                    className="text-right"
                    value={item.threshold}
                    onChange={(event) =>
                      update(item.rid, { threshold: cleanPercent(event.target.value) })
                    }
                  />
                  <div className="flex min-w-0 flex-col gap-2">
                    <NativeSelect
                      aria-label={t('payroll.web.positions.evaluatorFor', at)}
                      value={item.evaluatorKind === 'AUTO' ? item.source : item.evaluatorKind}
                      onChange={(event) => {
                        const { value } = event.target;
                        const measure = MEASURES.find((source) => source === value);
                        update(
                          item.rid,
                          measure
                            ? { evaluatorKind: 'AUTO', source: measure }
                            : {
                                evaluatorKind: PEOPLE.find((kind) => kind === value) ?? 'MANAGER',
                                source: 'MANUAL',
                              },
                        );
                      }}
                    >
                      <optgroup label={t('payroll.web.positions.evaluatorPeople')}>
                        {PEOPLE.map((kind) => (
                          <option key={kind} value={kind}>
                            {t(`payroll.web.positions.evaluators.${kind}`)}
                          </option>
                        ))}
                      </optgroup>
                      <optgroup label={t('payroll.web.positions.evaluatorSystem')}>
                        {MEASURES.map((source) => {
                          const name = measureName(t, source);
                          return (
                            <option key={source} value={source}>
                              {isBuiltKpiSource(source)
                                ? name
                                : t('payroll.web.positions.measureSoon', { name })}
                            </option>
                          );
                        })}
                      </optgroup>
                    </NativeSelect>
                    {item.evaluatorKind === 'USER' ? (
                      <NativeSelect
                        aria-label={t('payroll.web.positions.evaluatorUserFor', at)}
                        value={item.evaluatorUserId}
                        onChange={(event) =>
                          update(item.rid, { evaluatorUserId: event.target.value })
                        }
                      >
                        <option value="">{t('payroll.web.positions.chooseEmployee')}</option>
                        {people.map((person) => (
                          <option key={person.userId} value={person.userId}>
                            {person.fullName}
                          </option>
                        ))}
                      </NativeSelect>
                    ) : null}
                  </div>
                  <NativeSelect
                    aria-label={t('payroll.web.positions.frequencyFor', at)}
                    disabled={item.evaluatorKind === 'AUTO'}
                    value={item.evaluatorKind === 'AUTO' ? 'MONTHLY' : item.frequency}
                    onChange={(event) =>
                      update(item.rid, {
                        frequency:
                          KPI_FREQUENCIES.find((value) => value === event.target.value) ??
                          'MONTHLY',
                      })
                    }
                  >
                    {KPI_FREQUENCIES.map((value) => (
                      <option key={value} value={value}>
                        {t(`payroll.web.positions.frequencies.${value}`)}
                      </option>
                    ))}
                  </NativeSelect>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t('payroll.web.positions.removeFor', at)}
                    onClick={() =>
                      props.onChange(props.items.filter((other) => other.rid !== item.rid))
                    }
                  >
                    <Trash2 />
                  </Button>
                  {item.source === 'SALES_RACE' ? (
                    <PrizesField
                      index={index + 1}
                      prizes={item.prizes}
                      onChange={(prizes) => update(item.rid, { prizes })}
                    />
                  ) : null}
                  {hasKpiUnitCut(item.source) ? (
                    <div className="flex flex-wrap items-end gap-x-3 gap-y-1 rounded-md bg-muted/50 p-2 @3xl:col-span-full">
                      <label className="flex w-56 flex-col gap-1 text-xs text-muted-foreground">
                        {t('payroll.web.positions.unitCut')}
                        <MoneyInput
                          aria-label={t('payroll.web.positions.unitCutFor', at)}
                          className="text-foreground"
                          suffix="₮"
                          value={item.unitCut}
                          onValueChange={(unitCut) => update(item.rid, { unitCut })}
                        />
                      </label>
                      <p className="min-w-56 flex-1 text-xs text-muted-foreground">
                        {t('payroll.web.positions.unitCutHint')}
                      </p>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </>
      )}
      <div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => props.onChange([...props.items, emptyDraft()])}
        >
          <Plus />
          {t('payroll.web.positions.addItem')}
        </Button>
      </div>
    </div>
  );
}

function PositionDialog(props: { position: PayrollPositionPay; onClose: () => void }) {
  const { t } = useTranslation();
  const mutations = usePayrollMutations();
  const action = useAction();
  const [base, setBase] = useState(() => plain(props.position.baseSalary));
  const [items, setItems] = useState<KpiDraft[]>(() => props.position.items.map(draftOf));
  const [deducts, setDeducts] = useState(props.position.deductAttendance);
  const [monthlyRun, setMonthlyRun] = useState(props.position.monthlyRun);
  const [baseError, setBaseError] = useState<string | undefined>();
  const [itemsError, setItemsError] = useState<string | undefined>();
  const kpiTotal = monthlyTotalOf(items);
  const total =
    kpiTotal !== null && PAYROLL_AMOUNT_PATTERN.test(base)
      ? new Decimal(base).plus(kpiTotal).toFixed(2)
      : null;
  const close = () => {
    action.clear();
    props.onClose();
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!PAYROLL_AMOUNT_PATTERN.test(base)) {
      setBaseError('validation.money');
      return;
    }
    const problem = draftsProblem(items);
    if (problem) {
      setItemsError(problem);
      return;
    }
    const ok = await action.run(() =>
      mutations.savePositionPay.mutateAsync({
        positionId: props.position.positionId,
        baseSalary: base,
        deductAttendance: deducts,
        monthlyRun,
        items: requestOf(items),
      }),
    );
    if (ok) {
      toast.success(t('payroll.web.positions.saved'));
      close();
    }
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : close())}>
      <DialogContent closeLabel={t('common.close')} size="xl">
        <DialogHeader>
          <DialogTitle>
            {t('payroll.web.positions.editTitle', { name: props.position.name })}
          </DialogTitle>
        </DialogHeader>
        <form className="flex flex-col gap-4" noValidate onSubmit={(event) => void submit(event)}>
          <ProblemAlert problem={action.problem} />
          <div className="grid gap-3 sm:grid-cols-3">
            <FormField
              label={t('payroll.web.positions.base')}
              htmlFor="position-base"
              error={baseError}
            >
              <MoneyInput
                id="position-base"
                suffix="₮"
                value={base}
                onValueChange={(raw) => {
                  setBaseError(undefined);
                  setBase(raw);
                }}
              />
            </FormField>
            <div className="rounded-lg bg-muted/50 p-3">
              <p className="text-xs text-muted-foreground">{t('payroll.web.positions.kpi')}</p>
              <p className="font-mono font-medium">{kpiTotal === null ? '' : money(kpiTotal)}</p>
            </div>
            <div className="rounded-lg bg-muted/50 p-3">
              <p className="text-xs text-muted-foreground">{t('payroll.web.positions.total')}</p>
              <p className="font-mono font-semibold">{total === null ? '' : money(total)}</p>
            </div>
          </div>
          <div className="flex items-start gap-2">
            <Checkbox
              id="position-monthly-run"
              checked={monthlyRun}
              onCheckedChange={(checked) => setMonthlyRun(checked === true)}
              aria-describedby="position-monthly-run-hint"
            />
            <div className="flex flex-col gap-0.5">
              <Label htmlFor="position-monthly-run">{t('payroll.web.positions.monthlyRun')}</Label>
              <p id="position-monthly-run-hint" className="text-[0.8125rem] text-muted-foreground">
                {t('payroll.web.positions.monthlyRunHint')}
              </p>
            </div>
          </div>
          <div className="flex items-start gap-2">
            <Checkbox
              id="position-deducts"
              checked={deducts}
              onCheckedChange={(checked) => setDeducts(checked === true)}
              aria-describedby="position-deducts-hint"
            />
            <div className="flex flex-col gap-0.5">
              <Label htmlFor="position-deducts">
                {t('payroll.web.positions.deductAttendance')}
              </Label>
              <p id="position-deducts-hint" className="text-[0.8125rem] text-muted-foreground">
                {t('payroll.web.positions.deductAttendanceHint')}
              </p>
            </div>
          </div>
          <FormField
            label={t('payroll.web.positions.items')}
            error={itemsError}
            hint={t('payroll.web.positions.itemsHint')}
          >
            <PositionKpiEditor
              items={items}
              onChange={(next) => {
                setItemsError(undefined);
                setItems(next);
              }}
            />
          </FormField>
          <p className="text-[0.8125rem] text-muted-foreground">
            {t('payroll.web.positions.frequencyHint')}
          </p>
          <p className="text-[0.8125rem] text-muted-foreground">
            {t('payroll.web.positions.saveHint')}
          </p>
          <DialogFormFooter
            pending={mutations.savePositionPay.isPending}
            onCancel={close}
            submitLabel={t('common.save')}
          />
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** «Ажилтнуудад хэрэглэх»: the holders' salaries take the position's amounts. */
function ApplyDialog(props: { position: PayrollPositionPay; onClose: () => void }) {
  const { t } = useTranslation();
  const mutations = usePayrollMutations();
  const action = useAction();
  const [effective, setEffective] = useState<PayrollSalaryEffective>('NEXT_MONTH');
  const { position } = props;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    let applied = position.employeeCount;
    const ok = await action.run(async () => {
      const result = await mutations.applyPositionPay.mutateAsync({
        positionId: position.positionId,
        effective,
      });
      applied = result.applied;
    });
    if (ok) {
      toast.success(t('payroll.web.positions.applied', { count: applied }));
      props.onClose();
    }
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : props.onClose())}>
      <DialogContent closeLabel={t('common.close')} size="md">
        <DialogHeader>
          <DialogTitle>
            {t('payroll.web.positions.applyTitle', { name: position.name })}
          </DialogTitle>
        </DialogHeader>
        <form className="flex flex-col gap-4" noValidate onSubmit={(event) => void submit(event)}>
          <ProblemAlert problem={action.problem} />
          <p className="text-sm">
            {t('payroll.web.positions.applyText', {
              count: position.employeeCount,
              base: money(position.baseSalary),
              kpi: money(position.kpiMonthlyTotal),
            })}
          </p>
          <SegmentedControl
            name={t('payroll.web.positions.effective')}
            options={PAYROLL_SALARY_EFFECTIVE}
            value={effective}
            label={(value) => t(`payroll.web.positions.effectiveOptions.${value}`)}
            onChange={setEffective}
          />
          <p className="text-[0.8125rem] text-muted-foreground">
            {effective === 'THIS_MONTH'
              ? t('payroll.web.staff.thisMonthHint')
              : t('payroll.web.staff.nextMonthHint')}
          </p>
          <DialogFormFooter
            pending={mutations.applyPositionPay.isPending}
            onCancel={props.onClose}
            disabled={position.employeeCount === 0}
            submitLabel={t('payroll.web.positions.apply')}
          />
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** The position's pay on one A4, in a tab of its own. */
function PrintAction({ position }: { position: PayrollPositionPay }) {
  const { t } = useTranslation();
  return (
    <RowAction
      label={t('payroll.web.print.printFor', { name: position.name })}
      icon={Printer}
      disabled={position.items.length === 0}
      onClick={() =>
        window.open(`/hr/payroll/positions/print?id=${position.positionId}`, '_blank', 'noopener')
      }
    />
  );
}

/**
 * «Албан тушаалын KPI» (ADR-0378, hr.payroll.view): each position's base salary and its KPI items —
 * the amount, the threshold below which an item pays nothing, who scores it and how often. A
 * manager edits them and gives the amounts to the position's holders; nothing is paid from here.
 */
export function PayrollPositionKpisPage() {
  const { t } = useTranslation();
  const [search] = useSearchParams();
  const setParam = useSetParam();
  const canManage = useHasPermission('hr.payroll.manage');
  const showArchived = search.get('archived') === '1';
  const positions = usePositionPays(showArchived);
  const [editing, setEditing] = useState<PayrollPositionPay | null>(null);
  const [applying, setApplying] = useState<PayrollPositionPay | null>(null);
  const [importing, setImporting] = useState<PositionKpiFile | null>(null);
  const chooser = useRef<HTMLInputElement>(null);
  const terms = useAllTerms(canManage);
  const exportFile = () => {
    const names = new Map((terms.data ?? []).map((row) => [row.userId, row.fullName]));
    saveBlob(
      new Blob([JSON.stringify(positionKpiFile(rows, names), null, 2)], {
        type: 'application/json',
      }),
      `kpi-${ubTodayDate()}.json`,
    );
  };
  const read = async (file: File | undefined) => {
    if (chooser.current) chooser.current.value = '';
    if (!file) return;
    const parsed = readPositionKpiFile(await file.text());
    if (parsed) setImporting(parsed);
    else toast.warning(t('payroll.web.positions.importBad'));
  };
  const rows = positions.data ?? [];

  return (
    <div>
      <PageHeader
        title={t('payroll.web.positions.title')}
        description={t('payroll.web.positions.description')}
        actions={
          <>
            {rows.some((row) => row.items.length > 0) ? (
              <Button variant="outline" size="sm" asChild>
                <Link to="/hr/payroll/positions/print" target="_blank">
                  <Printer />
                  {t('payroll.web.print.printAll')}
                </Link>
              </Button>
            ) : null}
            {canManage ? (
              <>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={rows.every((row) => row.items.length === 0)}
                  onClick={exportFile}
                >
                  <Download />
                  {t('payroll.web.positions.exportFile')}
                </Button>
                <Button variant="outline" size="sm" onClick={() => chooser.current?.click()}>
                  <Upload />
                  {t('payroll.web.positions.importFile')}
                </Button>
                <input
                  ref={chooser}
                  type="file"
                  accept="application/json,.json"
                  hidden
                  aria-label={t('payroll.web.positions.importFile')}
                  onChange={(event) => void read(event.target.files?.[0])}
                />
              </>
            ) : null}
          </>
        }
      />
      <FilterBar>
        <FilterToggle
          label={t('payroll.web.positions.showArchived')}
          checked={showArchived}
          onCheckedChange={(checked) => setParam('archived', checked ? '1' : null)}
        />
      </FilterBar>
      <ProblemAlert problem={problemFromError(positions.error)} onRetry={positions.refetch} />
      <ListCard scroll>
        {positions.data && rows.length === 0 ? (
          <EmptyState title={t('payroll.web.positions.empty')} icon={BriefcaseBusiness} />
        ) : (
          <ListTable columns={COLUMNS}>
            <TableHeader>
              <TableRow>
                <TableHead>{t('payroll.web.positions.position')}</TableHead>
                <TableHead>{t('payroll.web.positions.items')}</TableHead>
                <TableHead className="text-right">{t('payroll.web.positions.base')}</TableHead>
                <TableHead className="text-right">{t('payroll.web.positions.kpi')}</TableHead>
                <TableHead className="text-right">{t('payroll.web.positions.total')}</TableHead>
                <TableHead className="text-right">{t('payroll.web.positions.people')}</TableHead>
                <TableHead>
                  <span className="sr-only">{t('common.actions')}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {positions.isPending ? <SkeletonRows columns={7} /> : null}
              {rows.map((row) => {
                const archived = row.archivedAt !== null;
                return (
                  <TableRow
                    key={row.positionId}
                    className={cn(archived && 'text-muted-foreground')}
                  >
                    <TableCell className="font-medium">
                      {row.name}
                      {archived ? (
                        <Badge variant="outline" className="ml-2">
                          {t('payroll.web.positions.archived')}
                        </Badge>
                      ) : null}
                      {row.monthlyRun ? null : (
                        <span className="block text-xs font-normal text-muted-foreground">
                          {t('payroll.web.positions.offMonthlyRun')}
                        </span>
                      )}
                      {row.deductAttendance ? (
                        <span className="block text-xs font-normal text-muted-foreground">
                          {t('payroll.web.positions.deductsAttendance')}
                        </span>
                      ) : null}
                    </TableCell>
                    <TableCell className="truncate text-muted-foreground">
                      {row.items
                        .map((item) =>
                          item.thresholdPercent === '0'
                            ? item.name
                            : `${item.name} (${percent(item.thresholdPercent)})`,
                        )
                        .join(', ') || t('payroll.web.positions.none')}
                    </TableCell>
                    <TableCell className="text-right font-mono">{money(row.baseSalary)}</TableCell>
                    <TableCell className="text-right font-mono">
                      {money(row.kpiMonthlyTotal)}
                    </TableCell>
                    <TableCell className="text-right font-mono">
                      {money(row.monthlyTotal)}
                    </TableCell>
                    <TableCell className="text-right font-mono">{row.employeeCount}</TableCell>
                    <RowActions>
                      <PrintAction position={row} />
                      {canManage ? (
                        <>
                          <RowAction
                            label={t('payroll.web.positions.applyFor', { name: row.name })}
                            icon={UserPlus}
                            disabled={
                              archived || row.employeeCount === 0 || row.baseSalary === '0.00'
                            }
                            onClick={() => setApplying(row)}
                          />
                          <RowAction
                            label={t('payroll.web.positions.editFor', { name: row.name })}
                            icon={Pencil}
                            onClick={() => setEditing(row)}
                          />
                        </>
                      ) : null}
                    </RowActions>
                  </TableRow>
                );
              })}
            </TableBody>
          </ListTable>
        )}
      </ListCard>
      {editing ? <PositionDialog position={editing} onClose={() => setEditing(null)} /> : null}
      {applying ? <ApplyDialog position={applying} onClose={() => setApplying(null)} /> : null}
      {importing ? (
        <PositionKpiImportDialog
          file={importing}
          positions={rows.filter((row) => row.archivedAt === null)}
          people={terms.data ?? []}
          onClose={() => setImporting(null)}
        />
      ) : null}
    </div>
  );
}
