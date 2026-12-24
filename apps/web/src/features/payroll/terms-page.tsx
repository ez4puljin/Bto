import { Decimal } from '@tugeel/shared/money';
import {
  isBankAccount,
  isRegisterNo,
  maskBankAccount,
  normalizeBankAccount,
  normalizeRegisterNo,
  PAYROLL_AMOUNT_PATTERN,
  PAYROLL_SALARY_EFFECTIVE,
  type PayrollSalaryEffective,
} from '@tugeel/shared/payroll';
import { matchesQuery, queryTerms, searchKeys } from '@tugeel/shared/text';
import { addMonths } from '@tugeel/shared/time';
import { Wallet } from 'lucide-react';
import { type FormEvent, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { useHasPermission } from '@/app/auth-context';
import { DialogFormFooter, FormField } from '@/components/form';
import {
  ChevronHead,
  EmptyState,
  FilterBar,
  FilterToggle,
  ListCard,
  ListTable,
  ButtonRow,
  SearchField,
  SegmentedControl,
  SkeletonRows,
} from '@/components/list';
import { MoneyInput } from '@/components/money-input';
import { NativeSelect } from '@/components/native-select';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useDivisions } from '@/features/hr/workforce-api';
import type { ColumnSpec } from '@/lib/column-layout';
import { problemFromError } from '@/lib/problem';
import { useSetParam } from '@/lib/search-params';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { type PayrollTerms, usePayrollMutations, useAllTerms, useBanks } from './payroll-api';
import { money } from './payroll-helpers';

// The name with the position and the month's total always stay; the division, the bank and the
// status leave a narrow table first.
const COLUMNS: readonly ColumnSpec[] = [
  { key: 'employee', kind: 'text', weight: 3, min: 15 },
  { key: 'division', kind: 'text', weight: 2, min: 8, drop: 2 },
  { key: 'salary', kind: 'money', width: 9.5 },
  { key: 'kpi', kind: 'money', width: 9.5, drop: 4 },
  { key: 'total', kind: 'money', width: 9.5 },
  { key: 'insurance', kind: 'status', width: 7.5 },
  { key: 'bank', kind: 'text', weight: 2, min: 9, drop: 1 },
  { key: 'status', kind: 'status', width: 8.5, drop: 3 },
  { key: 'chevron', kind: 'chevron' },
];

const plain = (value: string | null | undefined) => (value ?? '').replace(/\.00$/, '');

/** The salary change (ADR-0359 #1): base and KPI amount, from this month or from the next. */
const nextMonth = (month: string): string => addMonths(`${month}-01`, 1).slice(0, 7);

function SalaryForm(props: { terms: PayrollTerms }) {
  const { t } = useTranslation();
  const canManage = useHasPermission('hr.payroll.manage');
  const mutations = usePayrollMutations();
  const action = useAction();
  const { terms } = props;
  const [base, setBase] = useState(() => plain(terms.nextBaseSalary ?? terms.baseSalary));
  const [kpi, setKpi] = useState(() => plain(terms.nextKpiAmount ?? terms.kpiAmount));
  const [effective, setEffective] = useState<PayrollSalaryEffective>(
    terms.hasTerms ? 'NEXT_MONTH' : 'THIS_MONTH',
  );
  const [error, setError] = useState<{ base?: string; kpi?: string }>({});
  const total =
    PAYROLL_AMOUNT_PATTERN.test(base) && PAYROLL_AMOUNT_PATTERN.test(kpi)
      ? new Decimal(base).plus(kpi).toFixed(2)
      : null;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const problems = {
      base: PAYROLL_AMOUNT_PATTERN.test(base) ? undefined : 'validation.money',
      kpi: PAYROLL_AMOUNT_PATTERN.test(kpi) ? undefined : 'validation.money',
    };
    setError(problems);
    if (problems.base || problems.kpi) return;
    const ok = await action.run(() =>
      mutations.saveSalary.mutateAsync({
        userId: terms.userId,
        baseSalary: base,
        kpiAmount: kpi,
        effective,
      }),
    );
    if (ok)
      toast.success(
        t(
          effective === 'THIS_MONTH'
            ? 'payroll.web.staff.savedThis'
            : 'payroll.web.staff.savedNext',
        ),
      );
  };
  return (
    <form className="flex flex-col gap-3" noValidate onSubmit={(event) => void submit(event)}>
      <ProblemAlert problem={action.problem} />
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-lg bg-muted/50 p-3">
          <p className="text-xs text-muted-foreground">{t('payroll.web.staff.base')}</p>
          <p className="font-mono font-medium">{money(terms.baseSalary)}</p>
        </div>
        <div className="rounded-lg bg-muted/50 p-3">
          <p className="text-xs text-muted-foreground">{t('payroll.web.staff.kpi')}</p>
          <p className="font-mono font-medium">{money(terms.kpiAmount)}</p>
        </div>
        <div className="rounded-lg bg-muted/50 p-3">
          <p className="text-xs text-muted-foreground">{t('payroll.web.staff.total')}</p>
          <p className="font-mono font-semibold">{money(terms.monthlyTotal)}</p>
        </div>
      </div>
      {terms.nextEffectiveMonth && terms.nextBaseSalary !== null ? (
        <p className="text-xs text-muted-foreground">
          {t('payroll.web.staff.scheduled', {
            month: terms.nextEffectiveMonth,
            base: money(terms.nextBaseSalary),
            kpi: money(terms.nextKpiAmount ?? '0'),
          })}
        </p>
      ) : null}
      {canManage ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField label={t('payroll.web.staff.base')} htmlFor="salary-base" error={error.base}>
              <MoneyInput
                id="salary-base"
                suffix="₮"
                value={base}
                onValueChange={(raw) => {
                  setError((prior) => ({ ...prior, base: undefined }));
                  setBase(raw);
                }}
              />
            </FormField>
            <FormField
              label={t('payroll.web.staff.kpi')}
              htmlFor="salary-kpi"
              error={error.kpi}
              hint={t('payroll.web.staff.kpiHint')}
            >
              <MoneyInput
                id="salary-kpi"
                suffix="₮"
                value={kpi}
                onValueChange={(raw) => {
                  setError((prior) => ({ ...prior, kpi: undefined }));
                  setKpi(raw);
                }}
              />
            </FormField>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <SegmentedControl
              name={t('payroll.web.staff.effective')}
              options={PAYROLL_SALARY_EFFECTIVE}
              value={effective}
              label={(value) =>
                t(`payroll.web.staff.effectiveOptions.${value}`, {
                  month: value === 'THIS_MONTH' ? terms.salaryMonth : nextMonth(terms.salaryMonth),
                })
              }
              onChange={setEffective}
            />
            <span className="text-xs text-muted-foreground">
              {effective === 'THIS_MONTH'
                ? t('payroll.web.staff.thisMonthHint')
                : t('payroll.web.staff.nextMonthHint')}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-[0.8125rem] text-muted-foreground">
              {total ? t('payroll.web.staff.newTotal', { amount: money(total) }) : null}
            </span>
            <Button type="submit" pending={mutations.saveSalary.isPending}>
              {t('payroll.web.staff.saveSalary')}
            </Button>
          </div>
        </>
      ) : null}
      {terms.history.length > 0 ? (
        <details className="text-[0.8125rem]">
          <summary className="cursor-pointer text-muted-foreground">
            {t('payroll.web.staff.history', { count: terms.history.length })}
          </summary>
          <ul className="mt-2 space-y-1">
            {terms.history.map((row) => (
              <li key={row.effectiveMonth} className="flex justify-between gap-2 font-mono">
                <span>{row.effectiveMonth}</span>
                <span>
                  {money(row.baseSalary)} + {money(row.kpiAmount)} = {money(row.total)}
                </span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </form>
  );
}

/** Insurance, the account and whether the person is paid by payroll (ADR-0359 #3). */
function TermsForm(props: { terms: PayrollTerms; onClose: () => void }) {
  const { t } = useTranslation();
  const canManage = useHasPermission('hr.payroll.manage');
  const banks = useBanks();
  const mutations = usePayrollMutations();
  const action = useAction();
  const { terms } = props;
  const [insured, setInsured] = useState(terms.paysSocialInsurance);
  const [active, setActive] = useState(terms.active);
  const [bank, setBank] = useState(terms.bankName ?? '');
  const [account, setAccount] = useState(terms.bankAccount ?? '');
  const [holder, setHolder] = useState(terms.bankHolder ?? '');
  const [register, setRegister] = useState(terms.registerNo ?? '');
  const [error, setError] = useState<{ bank?: string; account?: string; register?: string }>({});
  const bankOptions = useMemo(() => {
    const list = banks.data ?? [];
    // A bank taken off the list still shows on the person who has it.
    return terms.bankName && !list.includes(terms.bankName) ? [terms.bankName, ...list] : list;
  }, [banks.data, terms.bankName]);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const normalized = normalizeBankAccount(account);
    const registerNo = normalizeRegisterNo(register);
    const problems = {
      register:
        registerNo !== '' && !isRegisterNo(registerNo) ? 'validation.registerNo' : undefined,
      bank: normalized !== '' && bank === '' ? 'validation.bankNeeded' : undefined,
      account:
        bank !== '' && normalized === ''
          ? 'validation.bankAccountNeeded'
          : normalized !== '' && !isBankAccount(normalized)
            ? 'validation.bankAccount'
            : undefined,
    };
    setError(problems);
    if (problems.bank || problems.account || problems.register) return;
    const ok = await action.run(() =>
      mutations.saveTerms.mutateAsync({
        userId: terms.userId,
        paysSocialInsurance: insured,
        active,
        bankName: bank === '' ? null : bank,
        bankAccount: normalized === '' ? null : normalized,
        bankHolder: holder.trim() === '' ? null : holder.trim(),
        registerNo: registerNo === '' ? null : registerNo,
      }),
    );
    if (ok) {
      toast.success(t('payroll.web.terms.saved'));
      props.onClose();
    }
  };
  return (
    <form className="flex flex-col gap-4" noValidate onSubmit={(event) => void submit(event)}>
      <ProblemAlert problem={action.problem} />
      <div className="grid gap-4 sm:grid-cols-3">
        <FormField
          label={t('payroll.web.terms.insured')}
          htmlFor="terms-insured"
          hint={t('payroll.web.terms.insuredHint')}
        >
          <Switch
            id="terms-insured"
            disabled={!canManage}
            checked={insured}
            onCheckedChange={setInsured}
          />
        </FormField>
        <FormField
          label={t('payroll.web.terms.active')}
          htmlFor="terms-active"
          hint={t('payroll.web.terms.activeHint')}
        >
          <Switch
            id="terms-active"
            disabled={!canManage}
            checked={active}
            onCheckedChange={setActive}
          />
        </FormField>
        <FormField
          label={t('payroll.web.staff.registerNo')}
          htmlFor="terms-register"
          hint={t('payroll.web.staff.registerNoHint')}
          error={error.register}
        >
          <Input
            id="terms-register"
            autoComplete="off"
            disabled={!canManage}
            value={register}
            onChange={(event) => {
              setError((prior) => ({ ...prior, register: undefined }));
              setRegister(event.target.value);
            }}
          />
        </FormField>
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <FormField label={t('payroll.web.staff.bank')} htmlFor="terms-bank" error={error.bank}>
          <NativeSelect
            id="terms-bank"
            disabled={!canManage}
            value={bank}
            onChange={(event) => {
              setError((prior) => ({ ...prior, bank: undefined }));
              setBank(event.target.value);
            }}
          >
            <option value="">{t('payroll.web.staff.noBank')}</option>
            {bankOptions.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </NativeSelect>
        </FormField>
        <FormField
          label={t('payroll.web.staff.account')}
          htmlFor="terms-account"
          error={error.account}
        >
          <Input
            id="terms-account"
            inputMode="numeric"
            autoComplete="off"
            disabled={!canManage}
            value={account}
            onChange={(event) => {
              setError((prior) => ({ ...prior, account: undefined }));
              setAccount(event.target.value);
            }}
          />
        </FormField>
        <FormField
          label={t('payroll.web.staff.holder')}
          htmlFor="terms-holder"
          hint={t('payroll.web.staff.holderHint')}
        >
          <Input
            id="terms-holder"
            disabled={!canManage}
            placeholder={terms.fullName}
            value={holder}
            onChange={(event) => setHolder(event.target.value)}
          />
        </FormField>
      </div>
      {canManage ? (
        <DialogFormFooter pending={mutations.saveTerms.isPending} onCancel={props.onClose} />
      ) : null}
    </form>
  );
}

/** One person's pay: the salary (dated), insurance and the account. */
function TermsDialog(props: { terms: PayrollTerms; onClose: () => void }) {
  const { t } = useTranslation();
  const { terms } = props;
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : props.onClose())}>
      <DialogContent closeLabel={t('common.close')} size="xl">
        <DialogHeader>
          <DialogTitle>{terms.fullName}</DialogTitle>
          <p className="text-[0.8125rem] text-muted-foreground">
            {[terms.position, terms.divisionName].filter(Boolean).join(' · ') || t('common.none')}
          </p>
        </DialogHeader>
        <section className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold">{t('payroll.web.staff.salarySection')}</h3>
          <SalaryForm terms={terms} />
        </section>
        <section className="flex flex-col gap-2 border-t border-border/80 pt-4">
          <h3 className="text-sm font-semibold">{t('payroll.web.staff.termsSection')}</h3>
          <TermsForm terms={terms} onClose={props.onClose} />
        </section>
      </DialogContent>
    </Dialog>
  );
}

/**
 * «Ажилтнуудын цалин» (ADR-0359, hr.payroll.view) lists the staff with their own salary (base +
 * KPI amount), the insurance flag and the account; a row opens the person in a window (`?user=`),
 * where hr.payroll.manage changes the salary from this month or the next.
 */
export function PayrollTermsPage() {
  const { t } = useTranslation();
  const [search] = useSearchParams();
  const setParam = useSetParam();
  const terms = useAllTerms();
  const divisions = useDivisions();
  const query = search.get('q') ?? '';
  const divisionParam = search.get('division') ?? '';
  const showLeft = search.get('left') === '1';
  const open = Number(search.get('user') ?? '');
  const rows = useMemo(() => {
    const words = queryTerms(query);
    return (terms.data ?? [])
      .filter((row) => row.left === showLeft)
      .filter((row) => divisionParam === '' || String(row.divisionId) === divisionParam)
      .filter(
        (row) =>
          words.length === 0 ||
          matchesQuery(
            searchKeys(row.fullName, [row.position ?? '', row.divisionName ?? '']),
            words,
          ),
      )
      .sort((a, b) => a.fullName.localeCompare(b.fullName, 'mn'));
  }, [terms.data, query, divisionParam, showLeft]);
  const opened =
    Number.isInteger(open) && open > 0 ? terms.data?.find((row) => row.userId === open) : undefined;
  const filtered = query !== '' || divisionParam !== '' || showLeft;

  return (
    <div>
      <PageHeader
        title={t('payroll.web.staff.title')}
        description={t('payroll.web.staff.description')}
      />
      <FilterBar
        end={
          terms.data ? (
            <span className="text-[0.8125rem] text-muted-foreground">
              {t('payroll.web.terms.count', { count: rows.length })}
            </span>
          ) : null
        }
      >
        <SearchField
          className="sm:w-auto sm:max-w-72 sm:min-w-48 sm:flex-1"
          aria-label={t('payroll.web.search')}
          placeholder={t('payroll.web.search')}
          value={query}
          onChange={(event) => setParam('q', event.target.value || null)}
        />
        <NativeSelect
          variant="filter"
          aria-label={t('payroll.web.division')}
          value={divisionParam}
          onChange={(event) => setParam('division', event.target.value || null)}
        >
          <option value="">{t('payroll.web.allDivisions')}</option>
          {(divisions.data ?? []).map((division) => (
            <option key={division.id} value={division.id}>
              {division.name}
            </option>
          ))}
        </NativeSelect>
        <FilterToggle
          label={t('payroll.web.terms.showLeft')}
          checked={showLeft}
          onCheckedChange={(checked) => setParam('left', checked ? '1' : null)}
        />
      </FilterBar>
      <ProblemAlert problem={problemFromError(terms.error)} onRetry={terms.refetch} />
      <ListCard scroll>
        {terms.data && rows.length === 0 ? (
          <EmptyState
            title={filtered ? t('payroll.web.noMatch') : t('payroll.web.terms.empty')}
            icon={Wallet}
            onClearFilters={
              filtered
                ? () => {
                    setParam('q', null);
                    setParam('division', null);
                    setParam('left', null);
                  }
                : undefined
            }
          />
        ) : (
          <ListTable columns={COLUMNS}>
            <TableHeader>
              <TableRow>
                <TableHead>{t('payroll.web.terms.columns.employee')}</TableHead>
                <TableHead>{t('payroll.web.terms.columns.division')}</TableHead>
                <TableHead className="text-right">{t('payroll.web.staff.base')}</TableHead>
                <TableHead className="text-right">{t('payroll.web.staff.kpi')}</TableHead>
                <TableHead className="text-right">{t('payroll.web.staff.total')}</TableHead>
                <TableHead>{t('payroll.web.terms.columns.insurance')}</TableHead>
                <TableHead>{t('payroll.web.staff.bank')}</TableHead>
                <TableHead>{t('payroll.web.terms.columns.status')}</TableHead>
                <ChevronHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {terms.isPending ? <SkeletonRows columns={9} /> : null}
              {rows.map((row) => (
                <ButtonRow
                  key={row.userId}
                  onOpen={() => setParam('user', String(row.userId))}
                  selected={row.userId === open}
                >
                  <TableCell>
                    <button
                      type="button"
                      className="block w-full min-w-0 truncate text-left font-medium"
                      onClick={() => setParam('user', String(row.userId))}
                    >
                      {row.fullName}
                    </button>
                    <span className="block truncate text-xs text-muted-foreground">
                      {row.position ?? t('common.none')}
                    </span>
                  </TableCell>
                  <TableCell className="truncate">
                    {row.divisionName ?? (
                      <span className="text-muted-foreground">{t('common.none')}</span>
                    )}
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    {row.hasTerms ? money(row.baseSalary) : t('common.none')}
                  </TableCell>
                  <TableCell className="text-right font-mono">
                    {row.hasTerms ? money(row.kpiAmount) : t('common.none')}
                  </TableCell>
                  <TableCell className="text-right font-mono font-medium">
                    {row.hasTerms ? money(row.monthlyTotal) : t('common.none')}
                  </TableCell>
                  <TableCell>
                    {row.paysSocialInsurance ? (
                      <Badge variant="success">{t('common.yes')}</Badge>
                    ) : (
                      <Badge variant="outline">{t('common.no')}</Badge>
                    )}
                  </TableCell>
                  <TableCell className="truncate">
                    {row.bankName && row.bankAccount ? (
                      <>
                        <span className="block truncate">{row.bankName}</span>
                        <span className="block truncate font-mono text-xs text-muted-foreground">
                          {maskBankAccount(row.bankAccount)}
                        </span>
                      </>
                    ) : (
                      <Badge variant="warning">{t('payroll.web.staff.noAccount')}</Badge>
                    )}
                  </TableCell>
                  <TableCell>
                    {!row.hasTerms ? (
                      <Badge variant="warning">{t('payroll.web.staff.noSalary')}</Badge>
                    ) : row.active && !row.onMonthlyRun ? (
                      <Badge variant="outline">{t('payroll.web.terms.statusOffRun')}</Badge>
                    ) : row.active ? (
                      <Badge variant="success">{t('payroll.web.terms.statusActive')}</Badge>
                    ) : (
                      <Badge variant="outline">{t('payroll.web.terms.statusOff')}</Badge>
                    )}
                  </TableCell>
                </ButtonRow>
              ))}
            </TableBody>
          </ListTable>
        )}
      </ListCard>
      {opened ? (
        <TermsDialog key={opened.userId} terms={opened} onClose={() => setParam('user', null)} />
      ) : null}
    </div>
  );
}
