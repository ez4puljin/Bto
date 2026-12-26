import { Injectable } from '@nestjs/common';
import { Decimal } from '@tugeel/shared/money';
import type { Tx } from '../../../common/db/db.types';
import { FinReader } from '../../../finance-core';
import { BTO_SOURCE, customerRef, FinPartiesBridge } from '../../fin-bridge';
import { systemActor } from '../../identity';
import type { CreditCheckInput, CreditChecker, CreditDecision } from '../../sales';
import { FinBooks } from './fin-books';

/**
 * The credit check sales runs under the customer lock when an order is confirmed or re-priced
 * (ADR-0060 #2, SPEC §6.2), on the Finance Core's exposure since F2 (ADR-0073 #4, ADR-0090): the
 * customer's party is locked in the same transaction, after the customer row. A customer on hold is
 * refused; one with a limit is refused when the net receivable, the other open orders and this
 * order pass it. An overdue amount never refuses (owner 2026-10-21, ADR-0101 #3): it only reminds,
 * and the refusal carries it for the message. The receivable is the balance on the sales'
 * receivable account alone (role AR, 120101 — owner 2026-12-26, ADR-0408): a personal loan or an
 * advance on another account is no part of a store's limit.
 */
const CHUNK = 500;
const RECEIVABLE_KEY = 'AR';

@Injectable()
export class CreditControlService implements CreditChecker {
  private readonly actor = systemActor('finance:credit');

  constructor(
    private readonly reader: FinReader,
    private readonly books: FinBooks,
    private readonly parties: FinPartiesBridge,
  ) {}

  /**
   * The net receivable of many customers at once, without a lock (the till's customer feed,
   * ADR-0109): open debit less open credit on account 120101; zero for one without items.
   */
  async netReceivables(customerIds: readonly number[]): Promise<Map<number, Decimal>> {
    const result = new Map<number, Decimal>();
    const company = await this.books.company();
    for (let start = 0; start < customerIds.length; start += CHUNK) {
      const parties = await this.parties.partiesOfCustomers(
        customerIds.slice(start, start + CHUNK),
      );
      const customerOf = new Map(
        [...parties].map(([customerId, partyId]) => [Number.parseInt(partyId, 10), customerId]),
      );
      if (customerOf.size === 0) continue;
      const rows = await this.reader.partyBalances(this.books.source(this.actor), {
        company,
        partyIds: [...customerOf.keys()],
        postingKey: RECEIVABLE_KEY,
        limit: customerOf.size,
      });
      for (const row of rows) {
        const customerId = customerOf.get(row.partyId);
        if (customerId !== undefined) result.set(customerId, row.net);
      }
    }
    return result;
  }

  async check(tx: Tx, input: CreditCheckInput): Promise<CreditDecision> {
    const { customer } = input;
    const exposure = await this.reader.exposureInTx(tx, this.books.source(this.actor), {
      company: await this.books.company(),
      party: { system: BTO_SOURCE, ref: customerRef(customer.id) },
      postingKey: RECEIVABLE_KEY,
    });
    const total = new Decimal(exposure.net).plus(input.openOrders).plus(input.amount);
    const refused = (reason: 'HOLD' | 'LIMIT', excess = new Decimal(0)) => ({
      ok: false as const,
      reason,
      exposure: total,
      limit: customer.creditLimit,
      excess,
      overdueAmount: new Decimal(exposure.overdue),
      oldestDueDate: exposure.oldestDueDate,
    });
    if (customer.creditHold) return refused('HOLD');
    if (customer.creditLimit !== null && total.gt(customer.creditLimit)) {
      return refused('LIMIT', total.minus(customer.creditLimit));
    }
    return { ok: true, exposure: total };
  }
}
