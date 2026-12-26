import { Inject, Injectable } from '@nestjs/common';
import { Decimal } from '@tugeel/shared/money';
import {
  isBankAccount,
  isRegisterNo,
  maskBankAccount,
  normalizeBankAccount,
  normalizeRegisterNo,
  PAYROLL_BANK_LIMITS,
  PAYROLL_LIMITS,
} from '@tugeel/shared/payroll';
import { addMonths, businessDate } from '@tugeel/shared/time';
import { and, asc, desc, eq, inArray, isNull, lte, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid, notFound } from '../../../common/errors/app-error';
import { PositionsService } from '../../hr';
import { type AuthContext, AuditService, StaffAccountsService } from '../../identity';
import {
  amountOf,
  checkedItems,
  copiedItems,
  type KpiSheetItem,
  type KpiSheetItemInput,
  storedItems,
} from '../kpi-sheet';
import { assertPayroll, PAYROLL_MANAGE } from '../payroll.rights';
import { type PositionKpiItem, positionSheet } from '../position-kpis';
import { payrollKpiTemplates, payrollRuns, payrollSalaries, payrollTerms } from '../schema';
import { PayrollPeopleService, type PayrollPerson } from './payroll-people.service';
import { PayrollPositionKpisService } from './payroll-position-kpis.service';
import { PayrollSettingsService } from './payroll-settings.service';

export interface KpiTemplate {
  id: number;
  name: string;
  items: KpiSheetItem[];
  /** The sum of the items' amounts: what a full score pays. */
  total: string;
  archivedAt: Date | null;
  updatedAt: Date;
}

export interface KpiTemplateInput {
  name: string;
  items: KpiSheetItemInput[];
}

/** One dated salary row (ADR-0359 #1). */
export interface PaySalary {
  effectiveMonth: string;
  baseSalary: string;
  kpiAmount: string;
  /** base + KPI amount: what a full month at a 100 % KPI pays before taxes. */
  total: string;
}

/** An employee's pay terms in one place: salary, insurance, account (ADR-0359). */
export interface PayTerms {
  userId: number;
  fullName: string;
  positionId: number | null;
  position: string | null;
  divisionId: number | null;
  divisionName: string | null;
  left: boolean;
  /** A salary row exists for this month or earlier. */
  hasTerms: boolean;
  /** Only active terms put the person on a payroll run. */
  active: boolean;
  /** False: the position is paid outside the monthly run (ADR-0400), whatever `active` says. */
  onMonthlyRun: boolean;
  baseSalary: string;
  kpiAmount: string;
  monthlyTotal: string;
  /** The month the current salary applies from; null without a salary. */
  salaryEffectiveMonth: string | null;
  /** The month a «this month» change lands on; the next month is the one after it. */
  salaryMonth: string;
  nextBaseSalary: string | null;
  nextKpiAmount: string | null;
  nextEffectiveMonth: string | null;
  paysSocialInsurance: boolean;
  bankName: string | null;
  bankAccount: string | null;
  bankHolder: string | null;
  registerNo: string | null;
  /** Every salary row, newest first. */
  history: PaySalary[];
  updatedAt: Date | null;
}

export interface PayTermsInput {
  paysSocialInsurance: boolean;
  active: boolean;
  bankName: string | null;
  bankAccount: string | null;
  bankHolder: string | null;
  /** Leaves the stored register number as it is when undefined. */
  registerNo?: string | null;
}

/** What the bank transfer list needs of a person; the account may be missing. */
export interface PayAccount {
  bankName: string | null;
  bankAccount: string | null;
  bankHolder: string | null;
  registerNo: string | null;
}

/** An audit line keeps the two letters and the last two digits of a register number. */
const maskRegisterNo = (value: string): string => `${value.slice(0, 2)}••••••${value.slice(-2)}`;

function checkedRegisterNo(value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  const normalized = value === null ? '' : normalizeRegisterNo(value);
  if (!normalized) return null;
  if (!isRegisterNo(normalized))
    throw invalid('registerNo', 'registerNo', 'two Cyrillic letters and eight digits');
  return normalized;
}

export interface ActivePayTerms {
  baseSalary: string;
  kpiAmount: string;
  position: string | null;
  paysSocialInsurance: boolean;
}

type SalaryRow = typeof payrollSalaries.$inferSelect;

const totalOf = (items: readonly KpiSheetItem[]): string =>
  items.reduce((sum, item) => sum.plus(item.amount), amountOf('amount', '0')).toFixed(2);
type TermsRow = typeof payrollTerms.$inferSelect;

const thisMonth = (): string => businessDate().slice(0, 7);
const nextMonthOf = (month: string): string => addMonths(`${month}-01`, 1).slice(0, 7);
const salaryOf = (row: SalaryRow): PaySalary => ({
  effectiveMonth: row.effectiveMonth,
  baseSalary: row.baseSalary.toFixed(2),
  kpiAmount: row.kpiAmount.toFixed(2),
  total: row.baseSalary.plus(row.kpiAmount).toFixed(2),
});

/**
 * The employee's pay terms (ADR-0359): the dated salary (base + KPI amount) in `payroll_salaries`,
 * whether social insurance is paid, and the salary account. KPI templates and the per-person KPI
 * sheets of ADR-0235 #5 stay as history only; the KPI is one amount scored by a monthly percent.
 */
@Injectable()
export class PayrollTermsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly people: PayrollPeopleService,
    private readonly positions: PositionsService,
    private readonly accounts: StaffAccountsService,
    private readonly settings: PayrollSettingsService,
    private readonly positionKpis: PayrollPositionKpisService,
  ) {}

  // ── templates ─────────────────────────────────────────────────────────────

  async templates(includeArchived = false, executor: Db | Tx = this.db): Promise<KpiTemplate[]> {
    const rows = await executor
      .select()
      .from(payrollKpiTemplates)
      .where(includeArchived ? undefined : isNull(payrollKpiTemplates.archivedAt))
      .orderBy(asc(payrollKpiTemplates.name), asc(payrollKpiTemplates.id));
    return rows.map((row) => {
      const items = storedItems(row.items);
      return {
        id: row.id,
        name: row.name,
        items,
        total: totalOf(items),
        archivedAt: row.archivedAt,
        updatedAt: row.updatedAt,
      };
    });
  }

  async saveTemplate(
    ctx: AuthContext,
    id: number | null,
    input: KpiTemplateInput,
  ): Promise<KpiTemplate> {
    assertPayroll(ctx, PAYROLL_MANAGE);
    const name = input.name.trim();
    if (name.length === 0) throw invalid('name', 'isNotEmpty', 'a template needs a name');
    if ([...name].length > PAYROLL_LIMITS.maxName) {
      throw invalid('name', 'maxLength', `at most ${PAYROLL_LIMITS.maxName} characters`);
    }
    const items = checkedItems(input.items);
    return inTransaction(this.db, async (tx) => {
      const before = id === null ? null : await this.template(tx, id);
      const [taken] = await tx
        .select({ id: payrollKpiTemplates.id })
        .from(payrollKpiTemplates)
        .where(
          and(
            isNull(payrollKpiTemplates.archivedAt),
            sql`lower(${payrollKpiTemplates.name}) = lower(${name})`,
            id === null ? undefined : sql`${payrollKpiTemplates.id} <> ${id}`,
          ),
        )
        .limit(1);
      if (taken) {
        throw new AppError('DUPLICATE_VALUE', `a template named ${name} exists`, { field: 'name' });
      }
      let savedId = id;
      if (id === null) {
        const [row] = await tx
          .insert(payrollKpiTemplates)
          .values({ name, items, createdBy: ctx.userId })
          .returning({ id: payrollKpiTemplates.id });
        if (!row) throw new Error('template insert returned no row');
        savedId = row.id;
      } else {
        await tx
          .update(payrollKpiTemplates)
          .set({ name, items, updatedAt: sql`now()` })
          .where(eq(payrollKpiTemplates.id, id));
      }
      if (savedId === null) throw new Error('template id missing');
      await this.audit.record(tx, ctx, {
        action: id === null ? 'CREATE' : 'UPDATE',
        entity: 'payroll_kpi_template',
        entityId: savedId,
        before: before ? { name: before.name, items: before.items } : undefined,
        after: { name, items },
      });
      return this.template(tx, savedId);
    });
  }

  async archiveTemplate(ctx: AuthContext, id: number, archived: boolean): Promise<KpiTemplate> {
    assertPayroll(ctx, PAYROLL_MANAGE);
    return inTransaction(this.db, async (tx) => {
      const before = await this.template(tx, id);
      if ((before.archivedAt !== null) === archived) return before;
      if (!archived) {
        const [taken] = await tx
          .select({ id: payrollKpiTemplates.id })
          .from(payrollKpiTemplates)
          .where(
            and(
              isNull(payrollKpiTemplates.archivedAt),
              sql`lower(${payrollKpiTemplates.name}) = lower(${before.name})`,
            ),
          )
          .limit(1);
        if (taken) {
          throw new AppError('DUPLICATE_VALUE', `a template named ${before.name} exists`, {
            field: 'name',
          });
        }
      }
      await tx
        .update(payrollKpiTemplates)
        .set({ archivedAt: archived ? sql`now()` : null, updatedAt: sql`now()` })
        .where(eq(payrollKpiTemplates.id, id));
      await this.audit.record(tx, ctx, {
        action: archived ? 'ARCHIVE' : 'RESTORE',
        entity: 'payroll_kpi_template',
        entityId: id,
      });
      return this.template(tx, id);
    });
  }

  /**
   * Copies a template's items onto the sheets of several employees at once, replacing what they
   * had; the salary and the insurance flag stay, and a person without terms gets them with a zero
   * salary for HR to fill in.
   */
  async applyTemplate(
    ctx: AuthContext,
    id: number,
    userIds: readonly number[],
  ): Promise<PayTerms[]> {
    assertPayroll(ctx, PAYROLL_MANAGE);
    const unique = [...new Set(userIds)];
    const known = await this.people.byId();
    for (const [index, userId] of unique.entries()) {
      if (!known.has(userId)) {
        throw invalid(`userIds[${index}]`, 'exists', `employee ${userId} not found`);
      }
    }
    await inTransaction(this.db, async (tx) => {
      const template = await this.template(tx, id);
      if (template.archivedAt !== null) {
        throw new AppError('DOC_STATE_INVALID', 'an archived template is not applied', {
          status: 'ARCHIVED',
        });
      }
      const existing = unique.length
        ? await tx.select().from(payrollTerms).where(inArray(payrollTerms.userId, unique))
        : [];
      const had = new Map(existing.map((row) => [row.userId, row]));
      for (const userId of unique) {
        const items = copiedItems(template.items);
        const before = had.get(userId);
        if (before) {
          await tx
            .update(payrollTerms)
            .set({ items, templateId: id, updatedBy: ctx.userId, updatedAt: sql`now()` })
            .where(eq(payrollTerms.userId, userId));
        } else {
          await tx.insert(payrollTerms).values({
            userId,
            baseSalary: amountOf('baseSalary', '0'),
            positionLegacySalary: known.get(userId)?.positionId === null,
            paysSocialInsurance: true,
            templateId: id,
            items,
            active: true,
            updatedBy: ctx.userId,
          });
        }
        await this.audit.record(tx, ctx, {
          action: before ? 'UPDATE' : 'CREATE',
          entity: 'payroll_terms',
          entityId: userId,
          before: before ? { templateId: before.templateId, items: before.items } : undefined,
          after: { templateId: id, items },
        });
      }
    });
    const all = await this.list();
    return all.filter((row) => unique.includes(row.userId));
  }

  private async template(executor: Db | Tx, id: number): Promise<KpiTemplate> {
    const found = (await this.templates(true, executor)).find((row) => row.id === id);
    if (!found) throw notFound('KPI template', id);
    return found;
  }

  // ── terms ─────────────────────────────────────────────────────────────────

  /** Every employee with their terms; those who left appear only while they still hold terms. */
  async list(executor: Db | Tx = this.db): Promise<PayTerms[]> {
    const [people, rows] = await Promise.all([
      this.people.all(),
      executor.select().from(payrollTerms),
    ]);
    const terms = new Map(rows.map((row) => [row.userId, row]));
    const [salaries, month, offRun] = await Promise.all([
      this.salaryRows(
        executor,
        people.map((person) => person.userId),
      ),
      this.salaryMonth(executor),
      this.positionKpis.offRunPositions(executor),
    ]);
    return people
      .filter((person) => !person.left || terms.has(person.userId) || salaries.has(person.userId))
      .map((person) =>
        this.view(
          person,
          terms.get(person.userId) ?? null,
          salaries.get(person.userId) ?? [],
          month,
          offRun,
        ),
      );
  }

  async one(userId: number, executor: Db | Tx = this.db): Promise<PayTerms> {
    const person = (await this.people.byId()).get(userId);
    if (!person) throw notFound('employee', userId);
    const [[row], salaries, month, offRun] = await Promise.all([
      executor.select().from(payrollTerms).where(eq(payrollTerms.userId, userId)),
      this.salaryRows(executor, [userId]),
      this.salaryMonth(executor),
      this.positionKpis.offRunPositions(executor),
    ]);
    return this.view(person, row ?? null, salaries.get(userId) ?? [], month, offRun);
  }

  /** Insurance, the account and whether the person is on payroll; the salary has its own save. */
  async save(ctx: AuthContext, userId: number, input: PayTermsInput): Promise<PayTerms> {
    assertPayroll(ctx, PAYROLL_MANAGE);
    const person = (await this.people.byId()).get(userId);
    if (!person) throw notFound('employee', userId);
    const bank = await this.checkedBank(input, person.fullName);
    const registerNo = checkedRegisterNo(input.registerNo);
    await inTransaction(this.db, async (tx) => {
      await this.accounts.lockAccess(tx);
      const [before] = await tx
        .select()
        .from(payrollTerms)
        .where(eq(payrollTerms.userId, userId))
        .for('update');
      const values = {
        paysSocialInsurance: input.paysSocialInsurance,
        active: input.active,
        ...bank,
        ...(registerNo === undefined ? {} : { registerNo }),
        updatedBy: ctx.userId,
        updatedAt: sql`now()`,
      };
      if (before) await tx.update(payrollTerms).set(values).where(eq(payrollTerms.userId, userId));
      else
        await tx.insert(payrollTerms).values({
          userId,
          baseSalary: amountOf('baseSalary', '0'),
          positionLegacySalary: false,
          items: [],
          ...values,
        });
      await this.audit.record(tx, ctx, {
        action: before ? 'UPDATE' : 'CREATE',
        entity: 'payroll_terms',
        entityId: userId,
        // The account itself stays in payroll: the audit keeps its last four digits only.
        before: before
          ? {
              paysSocialInsurance: before.paysSocialInsurance,
              active: before.active,
              bankName: before.bankName,
              bankAccount: before.bankAccount ? maskBankAccount(before.bankAccount) : null,
              registerNo: before.registerNo ? maskRegisterNo(before.registerNo) : null,
            }
          : undefined,
        after: {
          paysSocialInsurance: input.paysSocialInsurance,
          active: input.active,
          bankName: bank.bankName,
          bankAccount: bank.bankAccount ? maskBankAccount(bank.bankAccount) : null,
          ...(registerNo === undefined
            ? {}
            : { registerNo: registerNo ? maskRegisterNo(registerNo) : null }),
        },
      });
    });
    return this.one(userId);
  }

  /** The caller's own terms: the salary, the KPI amount and their own account, nothing else. */
  async mine(userId: number): Promise<{
    hasTerms: boolean;
    position: string | null;
    baseSalary: string;
    kpiAmount: string;
    monthlyTotal: string;
    nextBaseSalary: string | null;
    nextKpiAmount: string | null;
    nextEffectiveMonth: string | null;
    paysSocialInsurance: boolean;
    bankName: string | null;
    bankAccount: string | null;
    bankHolder: string | null;
    items: KpiSheetItem[];
    kpiTotal: string;
  }> {
    const person = (await this.people.byId()).get(userId);
    const [[row], salaries, month] = await Promise.all([
      this.db.select().from(payrollTerms).where(eq(payrollTerms.userId, userId)),
      this.salaryRows(this.db, [userId]),
      this.salaryMonth(this.db),
    ]);
    const view = person
      ? this.view(person, row ?? null, salaries.get(userId) ?? [], month, new Set())
      : null;
    const on = view !== null && view.hasTerms && view.active;
    const kpiAmount = on ? view.kpiAmount : '0.00';
    return {
      hasTerms: on,
      position: person?.position ?? null,
      baseSalary: on ? view.baseSalary : '0.00',
      kpiAmount,
      monthlyTotal: on ? view.monthlyTotal : '0.00',
      nextBaseSalary: on ? view.nextBaseSalary : null,
      nextKpiAmount: on ? view.nextKpiAmount : null,
      nextEffectiveMonth: on ? view.nextEffectiveMonth : null,
      paysSocialInsurance: row?.paysSocialInsurance ?? true,
      bankName: row?.bankName ?? null,
      bankAccount: row?.bankAccount ?? null,
      bankHolder: row?.bankHolder ?? null,
      // The staff app's sheet: one KPI line, its amount at a full score.
      items: new Decimal(kpiAmount).gt(0) ? [kpiItem(kpiAmount)] : [],
      kpiTotal: kpiAmount,
    };
  }

  /** The active terms by user, for building a run: the latest salary at or before the month. */
  async activeByUser(executor: Db | Tx, month: string): Promise<Map<number, ActivePayTerms>> {
    const [people, rows] = await Promise.all([
      this.people.all(),
      executor.select().from(payrollTerms),
    ]);
    const userIds = people.map((person) => person.userId);
    const [salaries, positions] = await Promise.all([
      this.salariesAt(executor, userIds, month),
      this.positions.positionNamesAt(executor, userIds, month),
    ]);
    const terms = new Map(rows.map((row) => [row.userId, row]));
    const result = new Map<number, ActivePayTerms>();
    for (const person of people) {
      const row = terms.get(person.userId);
      const salary = salaries.get(person.userId);
      if (!salary || row?.active === false) continue;
      result.set(person.userId, {
        baseSalary: salary.baseSalary.toFixed(2),
        kpiAmount: salary.kpiAmount.toFixed(2),
        position: positions.get(person.userId) ?? person.position,
        paysSocialInsurance: row?.paysSocialInsurance ?? true,
      });
    }
    return result;
  }

  /**
   * What one KPI item of a position pays each person in a month: their own KPI amount split over
   * the position's items (ADR-0378 #4), so a cut typed in tugrik takes exactly that much. The
   * position's own amount for someone without pay terms.
   */
  async kpiItemAmounts(
    month: string,
  ): Promise<(userId: number, items: readonly PositionKpiItem[], item: PositionKpiItem) => string> {
    const terms = await this.activeByUser(this.db, month);
    return (userId, items, item) => {
      const own = terms.get(userId);
      const sheet = own ? positionSheet(items, own.kpiAmount, month, null) : null;
      return sheet?.find((line) => line.key === item.key)?.amount ?? item.amount;
    };
  }

  /** One person's terms for the month, or null when they are on no run that month. */
  async activeFor(
    executor: Db | Tx,
    month: string,
    userId: number,
  ): Promise<ActivePayTerms | null> {
    const person = (await this.people.byId()).get(userId);
    if (!person) return null;
    const [[row], salaries, positions] = await Promise.all([
      executor.select().from(payrollTerms).where(eq(payrollTerms.userId, userId)),
      this.salariesAt(executor, [userId], month),
      this.positions.positionNamesAt(executor, [userId], month),
    ]);
    const salary = salaries.get(userId);
    if (!salary || row?.active === false) return null;
    return {
      baseSalary: salary.baseSalary.toFixed(2),
      kpiAmount: salary.kpiAmount.toFixed(2),
      position: positions.get(userId) ?? person.position,
      paysSocialInsurance: row?.paysSocialInsurance ?? true,
    };
  }

  /** The latest salary row at or before the month, by user. */
  async salariesAt(
    executor: Db | Tx,
    userIds: readonly number[],
    month: string,
  ): Promise<Map<number, SalaryRow>> {
    const result = new Map<number, SalaryRow>();
    if (!userIds.length) return result;
    const rows = await executor
      .select()
      .from(payrollSalaries)
      .where(
        and(
          inArray(payrollSalaries.userId, [...userIds]),
          lte(payrollSalaries.effectiveMonth, month),
        ),
      )
      .orderBy(desc(payrollSalaries.effectiveMonth));
    for (const row of rows) if (!result.has(row.userId)) result.set(row.userId, row);
    return result;
  }

  /** The salary accounts of the people, for the bank transfer list (ADR-0359 #11). */
  async accountsOf(
    executor: Db | Tx,
    userIds: readonly number[],
  ): Promise<Map<number, PayAccount>> {
    const result = new Map<number, PayAccount>();
    if (!userIds.length) return result;
    const rows = await executor
      .select()
      .from(payrollTerms)
      .where(inArray(payrollTerms.userId, [...userIds]));
    for (const row of rows) {
      result.set(row.userId, {
        bankName: row.bankName,
        bankAccount: row.bankAccount,
        bankHolder: row.bankHolder,
        registerNo: row.registerNo,
      });
    }
    return result;
  }

  private async salaryRows(
    executor: Db | Tx,
    userIds: readonly number[],
  ): Promise<Map<number, SalaryRow[]>> {
    const result = new Map<number, SalaryRow[]>();
    if (!userIds.length) return result;
    const rows = await executor
      .select()
      .from(payrollSalaries)
      .where(inArray(payrollSalaries.userId, [...userIds]))
      .orderBy(desc(payrollSalaries.effectiveMonth));
    for (const row of rows) result.set(row.userId, [...(result.get(row.userId) ?? []), row]);
    return result;
  }

  /**
   * The month a «this month» salary change lands on (ADR-0359 #1): the calendar month, or the one
   * before it while that month's payroll is still a DRAFT (December's payroll done in early January).
   */
  async salaryMonth(executor: Db | Tx = this.db): Promise<string> {
    const current = thisMonth();
    const previous = addMonths(`${current}-01`, -1).slice(0, 7);
    const [open] = await executor
      .select({ month: payrollRuns.month })
      .from(payrollRuns)
      .where(
        and(
          eq(payrollRuns.kind, 'MONTH'),
          eq(payrollRuns.month, previous),
          eq(payrollRuns.status, 'DRAFT'),
        ),
      );
    return open ? previous : current;
  }

  private view(
    person: PayrollPerson,
    row: TermsRow | null,
    salaries: SalaryRow[],
    month: string,
    offRun: ReadonlySet<number>,
  ): PayTerms {
    const current = salaries.find((entry) => entry.effectiveMonth <= month) ?? null;
    // The nearest change after this month (a scheduled one), oldest first.
    const next = [...salaries].reverse().find((entry) => entry.effectiveMonth > month) ?? null;
    return {
      userId: person.userId,
      fullName: person.fullName,
      positionId: person.positionId,
      position: person.position,
      divisionId: person.divisionId,
      divisionName: person.divisionName,
      left: person.left,
      hasTerms: current !== null,
      active: row?.active ?? true,
      onMonthlyRun: person.positionId === null || !offRun.has(person.positionId),
      baseSalary: current?.baseSalary.toFixed(2) ?? '0.00',
      kpiAmount: current?.kpiAmount.toFixed(2) ?? '0.00',
      monthlyTotal: current ? current.baseSalary.plus(current.kpiAmount).toFixed(2) : '0.00',
      salaryEffectiveMonth: current?.effectiveMonth ?? null,
      nextBaseSalary: next?.baseSalary.toFixed(2) ?? null,
      nextKpiAmount: next?.kpiAmount.toFixed(2) ?? null,
      nextEffectiveMonth: next?.effectiveMonth ?? null,
      paysSocialInsurance: row?.paysSocialInsurance ?? true,
      bankName: row?.bankName ?? null,
      bankAccount: row?.bankAccount ?? null,
      bankHolder: row?.bankHolder ?? null,
      registerNo: row?.registerNo ?? null,
      salaryMonth: month,
      history: salaries.map(salaryOf),
      updatedAt: row?.updatedAt ?? null,
    };
  }

  private async checkedBank(
    input: PayTermsInput,
    fullName: string,
  ): Promise<{ bankName: string | null; bankAccount: string | null; bankHolder: string | null }> {
    const name = input.bankName?.trim() || null;
    const raw = input.bankAccount ? normalizeBankAccount(input.bankAccount) : '';
    const account = raw.length > 0 ? raw : null;
    if (name === null && account === null)
      return { bankName: null, bankAccount: null, bankHolder: null };
    if (name === null) throw invalid('bankName', 'isNotEmpty', 'choose the bank of the account');
    if (account === null)
      throw invalid('bankAccount', 'isNotEmpty', 'type the account number for the bank');
    const banks = await this.settings.banks();
    if (!banks.includes(name)) throw invalid('bankName', 'isIn', 'a bank from the list');
    if (!isBankAccount(account))
      throw invalid('bankAccount', 'bankAccount', '8 to 20 digits, or an IBAN starting with MN');
    const holder = input.bankHolder?.trim() || fullName;
    if ([...holder].length > PAYROLL_BANK_LIMITS.maxHolder)
      throw invalid(
        'bankHolder',
        'maxLength',
        `at most ${PAYROLL_BANK_LIMITS.maxHolder} characters`,
      );
    return { bankName: name, bankAccount: account, bankHolder: holder };
  }
}

/** The run's single KPI item (ADR-0359 #4): the KPI amount, earned by the month's percent. */
export const KPI_ITEM_KEY = 'kpi';
export const kpiItem = (amount: string): KpiSheetItem => ({
  key: KPI_ITEM_KEY,
  name: 'KPI',
  source: 'MANUAL',
  amount,
  sort: 0,
});

export { nextMonthOf, thisMonth };
