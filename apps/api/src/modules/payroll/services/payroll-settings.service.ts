import { Inject, Injectable } from '@nestjs/common';
import { Decimal, toMoney } from '@tugeel/shared/money';
import {
  checkPayrollSettings,
  DEFAULT_PAYROLL_SETTINGS,
  PAYROLL_BANK_LIMITS,
  PAYROLL_DEFAULT_BANKS,
  type PayrollSettings,
  type PayrollTaxCreditBracket,
} from '@tugeel/shared/payroll';
import { isIsoDate } from '@tugeel/shared/time';
import { eq, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { invalid } from '../../../common/errors/app-error';
import { type AuthContext, AuditService } from '../../identity';
import { assertPayroll, PAYROLL_MANAGE } from '../payroll.rights';
import { payrollSettings } from '../schema';

/** The stored settings (or a run's snapshot of them) as `PayrollSettings`. */
export function settingsOf(value: unknown): PayrollSettings {
  const raw = value as Partial<PayrollSettings> | null;
  if (!raw || typeof raw !== 'object') return DEFAULT_PAYROLL_SETTINGS;
  return { ...DEFAULT_PAYROLL_SETTINGS, ...raw };
}

/**
 * The payroll rates (ADR-0235 #6): the late penalty, the insurance percents and its capped base,
 * the income tax and its credit table. One row; without it the defaults of the shared rules.
 */
@Injectable()
export class PayrollSettingsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
  ) {}

  async get(executor: Db | Tx = this.db): Promise<PayrollSettings> {
    const [row] = await executor.select().from(payrollSettings).where(eq(payrollSettings.id, 1));
    if (!row) return DEFAULT_PAYROLL_SETTINGS;
    return {
      latePenaltyPercent: row.latePenaltyPercent.toString(),
      employeeSiPercent: row.employeeSiPercent.toString(),
      employerSiPercent: row.employerSiPercent.toString(),
      minimumWage: row.minimumWage.toString(),
      siCapMultiplier: row.siCapMultiplier.toString(),
      pitPercent: row.pitPercent.toString(),
      pitCredits: (row.pitCredits as PayrollTaxCreditBracket[]).map((step) => ({
        upTo: step.upTo,
        credit: step.credit,
      })),
    };
  }

  /** The banks an account is chosen from (ADR-0359 #3). */
  async banks(executor: Db | Tx = this.db): Promise<string[]> {
    const [row] = await executor
      .select({ banks: payrollSettings.banks })
      .from(payrollSettings)
      .where(eq(payrollSettings.id, 1));
    const stored = row?.banks;
    return Array.isArray(stored) ? (stored as string[]) : [...PAYROLL_DEFAULT_BANKS];
  }

  async saveBanks(ctx: AuthContext, input: readonly string[]): Promise<string[]> {
    assertPayroll(ctx, PAYROLL_MANAGE);
    const banks: string[] = [];
    for (const [index, raw] of input.entries()) {
      const name = raw.trim().replace(/\s+/g, ' ');
      if (name.length === 0) throw invalid(`banks[${index}]`, 'isNotEmpty', 'a bank needs a name');
      if ([...name].length > PAYROLL_BANK_LIMITS.maxBankName)
        throw invalid(`banks[${index}]`, 'maxLength', `at most ${PAYROLL_BANK_LIMITS.maxBankName}`);
      if (banks.some((bank) => bank.toLowerCase() === name.toLowerCase()))
        throw invalid(`banks[${index}]`, 'unique', 'a bank is listed once');
      banks.push(name);
    }
    if (banks.length === 0) throw invalid('banks', 'arrayNotEmpty', 'at least one bank');
    if (banks.length > PAYROLL_BANK_LIMITS.maxBanks)
      throw invalid('banks', 'arrayMaxSize', `at most ${PAYROLL_BANK_LIMITS.maxBanks} banks`);
    return inTransaction(this.db, async (tx) => {
      const before = await this.banks(tx);
      const current = await this.get(tx);
      // The row may not exist yet: it is created with the rates as they read now.
      await tx
        .insert(payrollSettings)
        .values({
          id: 1,
          latePenaltyPercent: new Decimal(current.latePenaltyPercent),
          employeeSiPercent: new Decimal(current.employeeSiPercent),
          employerSiPercent: new Decimal(current.employerSiPercent),
          minimumWage: toMoney(current.minimumWage),
          siCapMultiplier: new Decimal(current.siCapMultiplier),
          pitPercent: new Decimal(current.pitPercent),
          pitCredits: current.pitCredits,
          banks,
          updatedBy: ctx.userId,
        })
        .onConflictDoUpdate({
          target: payrollSettings.id,
          set: { banks, updatedBy: ctx.userId, updatedAt: sql`now()` },
        });
      await this.audit.record(tx, ctx, {
        action: 'UPDATE',
        entity: 'payroll_settings',
        entityId: 1,
        before: { banks: before },
        after: { banks },
      });
      return banks;
    });
  }

  /** The day KPI results are counted from (ADR-0385); null = every day is counted. */
  async kpiFrom(executor: Db | Tx = this.db): Promise<string | null> {
    const [row] = await executor
      .select({ kpiFrom: payrollSettings.kpiFrom })
      .from(payrollSettings)
      .where(eq(payrollSettings.id, 1));
    return row?.kpiFrom ?? null;
  }

  async saveKpiFrom(ctx: AuthContext, kpiFrom: string | null): Promise<string | null> {
    assertPayroll(ctx, PAYROLL_MANAGE);
    if (kpiFrom !== null && !isIsoDate(kpiFrom)) throw invalid('kpiFrom', 'isDate', 'YYYY-MM-DD');
    return inTransaction(this.db, async (tx) => {
      const before = await this.kpiFrom(tx);
      const current = await this.get(tx);
      // The row may not exist yet: it is created with the rates as they read now.
      await tx
        .insert(payrollSettings)
        .values({
          id: 1,
          latePenaltyPercent: new Decimal(current.latePenaltyPercent),
          employeeSiPercent: new Decimal(current.employeeSiPercent),
          employerSiPercent: new Decimal(current.employerSiPercent),
          minimumWage: toMoney(current.minimumWage),
          siCapMultiplier: new Decimal(current.siCapMultiplier),
          pitPercent: new Decimal(current.pitPercent),
          pitCredits: current.pitCredits,
          kpiFrom,
          updatedBy: ctx.userId,
        })
        .onConflictDoUpdate({
          target: payrollSettings.id,
          set: { kpiFrom, updatedBy: ctx.userId, updatedAt: sql`now()` },
        });
      await this.audit.record(tx, ctx, {
        action: 'UPDATE',
        entity: 'payroll_settings',
        entityId: 1,
        before: { kpiFrom: before },
        after: { kpiFrom },
      });
      return kpiFrom;
    });
  }

  async update(ctx: AuthContext, input: PayrollSettings): Promise<PayrollSettings> {
    assertPayroll(ctx, PAYROLL_MANAGE);
    const checked = checkPayrollSettings(input);
    if (!checked.ok) throw invalid(checked.path, 'payrollSettings', checked.detail);
    const next = checked.settings;
    return inTransaction(this.db, async (tx) => {
      const before = await this.get(tx);
      const values = {
        latePenaltyPercent: new Decimal(next.latePenaltyPercent),
        employeeSiPercent: new Decimal(next.employeeSiPercent),
        employerSiPercent: new Decimal(next.employerSiPercent),
        minimumWage: toMoney(next.minimumWage),
        siCapMultiplier: new Decimal(next.siCapMultiplier),
        pitPercent: new Decimal(next.pitPercent),
        pitCredits: next.pitCredits,
        updatedBy: ctx.userId,
        updatedAt: sql`now()`,
      };
      await tx
        .insert(payrollSettings)
        .values({ id: 1, ...values })
        .onConflictDoUpdate({ target: payrollSettings.id, set: values });
      await this.audit.record(tx, ctx, {
        action: 'UPDATE',
        entity: 'payroll_settings',
        entityId: 1,
        before,
        after: next,
      });
      return this.get(tx);
    });
  }
}
