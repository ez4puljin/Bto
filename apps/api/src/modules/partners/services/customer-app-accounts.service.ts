import { Inject, Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, notFound } from '../../../common/errors/app-error';
import {
  type AuthContext,
  type CustomerAccountGate,
  type CustomerAccountView,
  CustomerAccountsService,
  type CustomerUserStatus,
  type IssuedCode,
  systemActor,
} from '../../identity';
import { customers } from '../schema';
import { CustomersService } from './customers.service';

/**
 * Partners' answer to identity's CUSTOMER_ACCOUNT_GATE (ADR-0079 #2): an inactive or unknown
 * customer cannot sign in to the customer app, redeem a code or refresh a session.
 */
@Injectable()
export class CustomerAccountGateService implements CustomerAccountGate {
  async isActive(executor: Db | Tx, customerId: number): Promise<boolean> {
    const [row] = await executor
      .select({ status: customers.status })
      .from(customers)
      .where(eq(customers.id, customerId));
    return row?.status === 'ACTIVE';
  }
}

/** The month's settlement hold of one settlement group (ADR-0377). */
export interface MonthHold {
  group: 'DAY_20' | 'MONTH_END';
  /** 'DAY_20:2026-12', 'MONTH_END:2027-01': one hold per group and month. */
  period: string;
}

/** Days a missed run still holds after the hold's day (the worker was down at midnight). */
const LATE_DAYS = 4;

/**
 * Which holds fall on a business day (owner 2026-12-18, ADR-0377): «Мөрөн» (DAY_20) on the 21st,
 * «Орон нутаг» (MONTH_END) on the 1st, while the accountant checks every store's settlement. A day
 * up to LATE_DAYS after still counts, for a run the worker missed; any other day holds nothing.
 */
export function monthHoldsDue(today: string): MonthHold[] {
  const month = today.slice(0, 7);
  const day = today.slice(8, 10);
  const within = (first: number) =>
    day >= String(first).padStart(2, '0') && day <= String(first + LATE_DAYS).padStart(2, '0');
  const due: MonthHold[] = [];
  if (within(21)) due.push({ group: 'DAY_20', period: `DAY_20:${month}` });
  if (within(1)) due.push({ group: 'MONTH_END', period: `MONTH_END:${month}` });
  return due;
}

const HOLD_ACTOR = systemActor('customer-app-month-hold');

/**
 * The «Апп» card of a customer's page (ADR-0079 #11): every change locks the customer row first
 * (FOR NO KEY UPDATE, as a credit decision does), checks it, and hands identity the transaction
 * that writes the account.
 */
@Injectable()
export class CustomerAppAccountsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly customers: CustomersService,
    private readonly accounts: CustomerAccountsService,
  ) {}

  async get(customerId: number): Promise<CustomerAccountView | null> {
    await this.assertExists(customerId);
    return this.accounts.get(customerId);
  }

  /** Links a phone to an active customer, or changes it (a new code is then needed). */
  link(ctx: AuthContext, customerId: number, phone: string): Promise<CustomerAccountView> {
    return inTransaction(this.db, async (tx) => {
      await this.lockActive(tx, customerId);
      return this.accounts.linkInTx(tx, ctx, customerId, phone);
    });
  }

  issueCode(ctx: AuthContext, customerId: number): Promise<IssuedCode> {
    return inTransaction(this.db, async (tx) => {
      await this.lockActive(tx, customerId);
      return this.accounts.issueCodeInTx(tx, ctx, customerId);
    });
  }

  /** «Нууц үг тохируулах»: the office sets the store's password directly (no code). */
  setPassword(
    ctx: AuthContext,
    customerId: number,
    password: string,
  ): Promise<CustomerAccountView> {
    return inTransaction(this.db, async (tx) => {
      await this.lockActive(tx, customerId);
      return this.accounts.setPasswordInTx(tx, ctx, customerId, password);
    });
  }

  /** «Аппыг хаах» works for any customer; «нээх» only for an active one. */
  setStatus(
    ctx: AuthContext,
    customerId: number,
    status: CustomerUserStatus,
  ): Promise<CustomerAccountView> {
    return inTransaction(this.db, async (tx) => {
      const locked = await this.customers.lockForUpdate(tx, customerId);
      if (status === 'ACTIVE' && locked.status !== 'ACTIVE') {
        throw new AppError('CUSTOMER_INACTIVE', `customer ${customerId} is inactive`, {
          id: customerId,
        });
      }
      return this.accounts.setStatusInTx(tx, ctx, customerId, status);
    });
  }

  /**
   * The month's settlement hold (ADR-0377): every active store of the due groups stops ordering in
   * the app until the office turns «Апп ашиглах» on again. Running twice holds nothing more.
   */
  async holdForMonthClose(today: string): Promise<Array<MonthHold & { held: number }>> {
    const results: Array<MonthHold & { held: number }> = [];
    for (const hold of monthHoldsDue(today)) {
      const held = await inTransaction(this.db, async (tx) => {
        const rows = await tx
          .select({ id: customers.id })
          .from(customers)
          .where(and(eq(customers.settlementGroup, hold.group), eq(customers.status, 'ACTIVE')));
        return this.accounts.holdOrdersInTx(
          tx,
          HOLD_ACTOR,
          rows.map((row) => row.id),
          hold.period,
        );
      });
      results.push({ ...hold, held });
    }
    return results;
  }

  private async lockActive(tx: Tx, customerId: number): Promise<void> {
    const locked = await this.customers.lockForUpdate(tx, customerId);
    if (locked.status !== 'ACTIVE') {
      throw new AppError('CUSTOMER_INACTIVE', `customer ${customerId} is inactive`, {
        id: customerId,
      });
    }
  }

  private async assertExists(customerId: number): Promise<void> {
    const [row] = await this.db
      .select({ id: customers.id })
      .from(customers)
      .where(eq(customers.id, customerId));
    if (!row) throw notFound('customer', customerId);
  }
}
