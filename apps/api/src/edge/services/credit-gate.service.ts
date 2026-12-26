import { Injectable, Logger } from '@nestjs/common';
import { Decimal } from '@tugeel/shared/money';
import type { CreditCheckResponseWire, EdgeCustomer } from '@tugeel/shared/pos';
import { AppError } from '../../common/errors/app-error';
import { CentralClient, CentralError } from './central.client';
import { CustomerStore } from './customer.store';

/**
 * Whether a till may put this much on a customer's credit (ADR-0109 #7, ADR-0408): the limit less
 * the customer's balance on 120101, with no tolerance. Online the centre decides under the
 * customer's lock, counting what this edge sold on credit and has not replayed yet. Offline (the
 * centre did not answer in time) the till decides the same from the feed it pulled last. A hold or
 * a passed limit is 409 CREDIT_BLOCKED either way (owner 2026-12-26 «Хэтэрвэл борлуулалт амжилттай
 * болохгүй»; before, the cashier could go on offline). Called with no edge transaction open.
 */
@Injectable()
export class CreditGate {
  private readonly logger = new Logger(CreditGate.name);

  constructor(
    private readonly central: CentralClient,
    private readonly customers: CustomerStore,
  ) {}

  async assert(customerId: number, amount: Decimal): Promise<void> {
    const customer = this.customers.get(customerId);
    let answer: CreditCheckResponseWire | null = null;
    try {
      answer = await this.ask(customerId, amount);
    } catch (error: unknown) {
      if (!(error instanceof CentralError)) throw error;
      // An answer that refuses the question (the customer is gone) is no outage.
      if (error.status !== null && error.status < 500) {
        throw blocked('INACTIVE', { exposure: customer.exposure, limit: customer.creditLimit });
      }
      this.logger.warn(`credit check offline: ${error.message}`);
    }
    if (answer) {
      if (answer.ok) return;
      throw blocked(answer.reason ?? 'LIMIT', {
        exposure: answer.exposure,
        limit: answer.limit,
        excess: answer.excess,
        available: answer.available ?? null,
      });
    }
    const { creditHold, creditLimit, available } = await this.customers.one(customerId);
    if (creditHold) throw blocked('HOLD', { exposure: customer.exposure, limit: creditLimit });
    if (creditLimit === null || available === null || amount.lte(available)) return;
    throw blocked('LIMIT', {
      exposure: new Decimal(creditLimit).minus(available).plus(amount).toFixed(2),
      limit: creditLimit,
      excess: amount.minus(available).toFixed(2),
      available,
    });
  }

  /**
   * One customer with what may be taken on credit right now: the centre's answer, or the last
   * feed's when it does not come (`live` says which).
   */
  async standing(customerId: number): Promise<EdgeCustomer> {
    const known = await this.customers.one(customerId);
    try {
      const answer = await this.ask(customerId, new Decimal(0));
      if (answer.available === undefined) return { ...known, live: false };
      return {
        ...known,
        creditHold: answer.reason === 'HOLD',
        creditLimit: answer.limit,
        available: answer.available,
        live: true,
      };
    } catch (error: unknown) {
      if (!(error instanceof CentralError)) throw error;
      this.logger.warn(`credit standing offline: ${error.message}`);
      return { ...known, live: false };
    }
  }

  private async ask(customerId: number, amount: Decimal): Promise<CreditCheckResponseWire> {
    const unsent = (await this.customers.pending([customerId], null)).get(customerId);
    // Returns not replayed yet can outweigh the sales: the wire takes no negative amount.
    const pendingOnEdge = Decimal.max(unsent ?? 0, 0).toFixed(2);
    return this.central.creditCheck({ customerId, amount: amount.toFixed(2), pendingOnEdge });
  }
}

function blocked(reason: string, params: Record<string, string | null>): AppError {
  return new AppError('CREDIT_BLOCKED', `the credit check refused: ${reason}`, {
    reason,
    ...params,
  });
}
