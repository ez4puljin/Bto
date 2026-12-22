import { checkPayrollSettings, PAYROLL_LIMITS } from '@tugeel/shared/payroll';
import { Info, Plus, Trash2 } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useHasPermission } from '@/app/auth-context';
import { DateInput } from '@/components/date-input';
import { FormFooter, FormRow, FormSection } from '@/components/form';
import { MoneyInput } from '@/components/money-input';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { problemFromError } from '@/lib/problem';
import { cn } from '@/lib/utils';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import {
  type PayrollSettings,
  useBanks,
  useKpiSettings,
  usePayrollMutations,
  usePayrollSettings,
} from './payroll-api';
import { cleanPercent } from './payroll-helpers';

/** One width for every short figure on the page, so the fields line up down the form. */
const FIELD_WIDTH = 'w-full @md:w-44';

/** A short figure with its unit («%», «×») drawn inside the field, like the money fields' «₮». */
function UnitInput(props: {
  id: string;
  unit: string;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <div className={cn('relative', FIELD_WIDTH)}>
      <Input
        id={props.id}
        inputMode="decimal"
        autoComplete="off"
        className="pr-8 text-right font-mono"
        disabled={props.disabled}
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
      />
      <span
        aria-hidden
        className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-base font-medium text-muted-foreground"
      >
        {props.unit}
      </span>
    </div>
  );
}

type PercentKey = 'employeeSiPercent' | 'employerSiPercent' | 'pitPercent' | 'latePenaltyPercent';

function SettingsForm({ settings }: { settings: PayrollSettings }) {
  const { t } = useTranslation();
  const canManage = useHasPermission('hr.payroll.manage');
  const mutations = usePayrollMutations();
  const action = useAction();
  const [draft, setDraft] = useState<PayrollSettings>(settings);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (patch: Partial<PayrollSettings>) => {
    setErrors({});
    setDraft((current) => ({ ...current, ...patch }));
  };
  const percentRow = (key: PercentKey, label: string, hint?: string) => (
    <FormRow label={label} htmlFor={`pay-${key}`} hint={hint} error={errors[key]}>
      <UnitInput
        id={`pay-${key}`}
        unit="%"
        disabled={!canManage}
        value={draft[key]}
        onChange={(value) => set({ [key]: cleanPercent(value) })}
      />
    </FormRow>
  );
  const setCredit = (index: number, patch: Partial<PayrollSettings['pitCredits'][number]>) =>
    set({
      pitCredits: draft.pitCredits.map((step, at) => (at === index ? { ...step, ...patch } : step)),
    });

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const checked = checkPayrollSettings({
      ...draft,
      pitCredits: draft.pitCredits.map((step) => ({
        upTo: step.upTo === null || step.upTo === '' ? null : step.upTo,
        credit: step.credit === '' ? '0' : step.credit,
      })),
    });
    if (!checked.ok) {
      const key = checked.path.split('.')[0] ?? '';
      const field = key.startsWith('pitCredits') ? 'pitCredits' : key;
      setErrors({
        [field]:
          field === 'minimumWage' || field === 'pitCredits'
            ? 'validation.money'
            : field === 'siCapMultiplier'
              ? 'validation.weight'
              : 'validation.percent',
      });
      return;
    }
    const ok = await action.run(() => mutations.saveSettings.mutateAsync(checked.settings));
    if (ok) toast.success(t('payroll.web.settings.saved'));
  };

  return (
    <form className="flex flex-col gap-5" noValidate onSubmit={(event) => void submit(event)}>
      <p className="flex items-start gap-2 rounded-xl bg-fill px-3.5 py-3 text-[0.8125rem] text-muted-foreground">
        <Info aria-hidden className="mt-0.5 size-4 shrink-0" />
        {t('payroll.web.settings.note')}
      </p>
      <ProblemAlert problem={action.problem} />
      <FormSection title={t('payroll.web.settings.insurance')}>
        {percentRow('employeeSiPercent', t('payroll.web.settings.employeeSi'))}
        {percentRow(
          'employerSiPercent',
          t('payroll.web.settings.employerSi'),
          t('payroll.web.settings.employerSiHint'),
        )}
        <FormRow
          label={t('payroll.web.settings.minimumWage')}
          htmlFor="pay-minimumWage"
          error={errors.minimumWage}
        >
          <div className={FIELD_WIDTH}>
            <MoneyInput
              id="pay-minimumWage"
              suffix="₮"
              disabled={!canManage}
              value={draft.minimumWage}
              onValueChange={(raw) => set({ minimumWage: raw })}
            />
          </div>
        </FormRow>
        <FormRow
          label={t('payroll.web.settings.siCap')}
          htmlFor="pay-siCapMultiplier"
          hint={t('payroll.web.settings.siCapHint')}
          error={errors.siCapMultiplier}
        >
          <UnitInput
            id="pay-siCapMultiplier"
            unit="×"
            disabled={!canManage}
            value={draft.siCapMultiplier}
            onChange={(value) => set({ siCapMultiplier: cleanPercent(value) })}
          />
        </FormRow>
      </FormSection>
      <FormSection title={t('payroll.web.settings.tax')}>
        {percentRow('pitPercent', t('payroll.web.settings.pit'))}
        <FormRow
          label={t('payroll.web.settings.credits')}
          hint={t('payroll.web.settings.creditsHint')}
          error={errors.pitCredits}
        >
          <div className="flex max-w-md flex-col gap-2">
            <div
              aria-hidden
              className="grid grid-cols-[1.5rem_minmax(0,1fr)_minmax(0,1fr)_2.25rem] gap-2 px-0.5 text-xs text-muted-foreground"
            >
              <span />
              <span>{t('payroll.web.settings.upTo')}</span>
              <span>{t('payroll.web.settings.credit')}</span>
              <span />
            </div>
            <ol className="flex flex-col gap-2">
              {draft.pitCredits.map((step, index) => (
                <li
                  key={index}
                  className="grid grid-cols-[1.5rem_minmax(0,1fr)_minmax(0,1fr)_2.25rem] items-center gap-2"
                >
                  <span
                    aria-hidden
                    className="flex size-6 items-center justify-center rounded-full bg-fill text-xs font-medium text-muted-foreground tabular-nums"
                  >
                    {index + 1}
                  </span>
                  <MoneyInput
                    aria-label={t('payroll.web.settings.upToFor', { index: index + 1 })}
                    suffix="₮"
                    placeholder={t('payroll.web.settings.open')}
                    disabled={!canManage}
                    value={step.upTo ?? ''}
                    onValueChange={(raw) => setCredit(index, { upTo: raw === '' ? null : raw })}
                  />
                  <MoneyInput
                    aria-label={t('payroll.web.settings.creditFor', { index: index + 1 })}
                    suffix="₮"
                    disabled={!canManage}
                    value={step.credit}
                    onValueChange={(raw) => setCredit(index, { credit: raw })}
                  />
                  {canManage ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t('payroll.web.settings.removeStep', { index: index + 1 })}
                      onClick={() =>
                        set({ pitCredits: draft.pitCredits.filter((_, at) => at !== index) })
                      }
                    >
                      <Trash2 />
                    </Button>
                  ) : (
                    <span />
                  )}
                </li>
              ))}
            </ol>
          </div>
          {canManage ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="self-start"
              disabled={draft.pitCredits.length >= PAYROLL_LIMITS.maxBrackets}
              onClick={() =>
                set({ pitCredits: [...draft.pitCredits, { upTo: null, credit: '0' }] })
              }
            >
              <Plus />
              {t('payroll.web.settings.addStep')}
            </Button>
          ) : null}
        </FormRow>
      </FormSection>
      <FormSection title={t('payroll.web.settings.attendance')}>
        {percentRow(
          'latePenaltyPercent',
          t('payroll.web.settings.latePenalty'),
          t('payroll.web.settings.latePenaltyHint'),
        )}
      </FormSection>
      {canManage ? (
        <FormFooter>
          <Button type="submit" pending={mutations.saveSettings.isPending}>
            {t('common.save')}
          </Button>
        </FormFooter>
      ) : null}
    </form>
  );
}

/** The day KPI results are counted from (ADR-0385): the days before it are earned whole. */
function KpiStartForm(props: { kpiFrom: string | null }) {
  const { t } = useTranslation();
  const canManage = useHasPermission('hr.payroll.manage');
  const mutations = usePayrollMutations();
  const action = useAction();
  const [kpiFrom, setKpiFrom] = useState(props.kpiFrom ?? '');
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const ok = await action.run(() =>
      mutations.saveKpiSettings.mutateAsync(kpiFrom === '' ? null : kpiFrom),
    );
    if (ok) toast.success(t('payroll.web.settings.kpiFromSaved'));
  };
  return (
    <form className="mt-6 flex flex-col gap-3" noValidate onSubmit={(event) => void submit(event)}>
      <FormSection title={t('payroll.web.settings.kpi')}>
        <ProblemAlert problem={action.problem} />
        <FormRow
          label={t('payroll.web.settings.kpiFrom')}
          htmlFor="pay-kpiFrom"
          hint={t('payroll.web.settings.kpiFromHint')}
        >
          <div className={FIELD_WIDTH}>
            <DateInput
              id="pay-kpiFrom"
              disabled={!canManage}
              value={kpiFrom}
              onChange={setKpiFrom}
            />
          </div>
        </FormRow>
      </FormSection>
      {canManage ? (
        <FormFooter>
          <Button
            type="submit"
            disabled={kpiFrom === (props.kpiFrom ?? '')}
            pending={mutations.saveKpiSettings.isPending}
          >
            {t('common.save')}
          </Button>
        </FormFooter>
      ) : null}
    </form>
  );
}

/** The banks an employee's account is chosen from (ADR-0359 #3), one per line. */
function BanksForm(props: { banks: string[] }) {
  const { t } = useTranslation();
  const canManage = useHasPermission('hr.payroll.manage');
  const mutations = usePayrollMutations();
  const action = useAction();
  const [text, setText] = useState(props.banks.join('\n'));
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const banks = text
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '');
    const ok = await action.run(() => mutations.saveBanks.mutateAsync(banks));
    if (ok) toast.success(t('payroll.web.staff.banksSaved'));
  };
  return (
    <form className="mt-6 flex flex-col gap-3" noValidate onSubmit={(event) => void submit(event)}>
      <FormSection
        title={t('payroll.web.staff.banksTitle')}
        description={t('payroll.web.staff.banksHint')}
      >
        <ProblemAlert problem={action.problem} />
        <Textarea
          aria-label={t('payroll.web.staff.banksTitle')}
          rows={Math.min(14, Math.max(5, props.banks.length + 1))}
          disabled={!canManage}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      </FormSection>
      {canManage ? (
        <FormFooter>
          <Button type="submit" pending={mutations.saveBanks.isPending}>
            {t('common.save')}
          </Button>
        </FormFooter>
      ) : null}
    </form>
  );
}

/**
 * «Цалингийн тохиргоо» (ADR-0235, hr.payroll.view): the insurance and tax rates, the minimum wage
 * and the cut for each late day. Read by a viewer, changed by hr.payroll.manage.
 */
export function PayrollSettingsPage() {
  const { t } = useTranslation();
  const settings = usePayrollSettings();
  const banks = useBanks();
  const kpi = useKpiSettings();
  return (
    <div>
      <PageHeader
        title={t('payroll.web.settings.title')}
        description={t('payroll.web.settings.description')}
      />
      <ProblemAlert problem={problemFromError(settings.error)} onRetry={settings.refetch} />
      {settings.data ? (
        <SettingsForm key={JSON.stringify(settings.data)} settings={settings.data} />
      ) : null}
      {kpi.data ? <KpiStartForm key={kpi.data.kpiFrom ?? ''} kpiFrom={kpi.data.kpiFrom} /> : null}
      {banks.data ? <BanksForm key={banks.data.join('|')} banks={banks.data} /> : null}
    </div>
  );
}
