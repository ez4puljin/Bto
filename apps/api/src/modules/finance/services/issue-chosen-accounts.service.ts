import { Injectable } from '@nestjs/common';
import { businessDate } from '@tugeel/shared/time';
import type { Db, Tx } from '../../../common/db/db.types';
import { invalid } from '../../../common/errors/app-error';
import { FinChartService } from '../../../finance-core';
import type { AuthContext } from '../../identity';
import type { IssueAccount, IssueAccounts } from '../../inventory';
import { FinBooks } from './fin-books';
import { issueAccountKey } from './issue-account-key';

/** Before any document: the key holds its account on every posting day. */
const RULE_FROM = '2000-01-01';

/**
 * Finance's answer to inventory's `ISSUE_ACCOUNTS` (ADR-0327, owner 2026-12-10): the maker of a
 * goods issue may book it to any active account of the chart that takes a line without a party or
 * a money account. The choice gets the account's own posting key `ISSUE_ACCT_<code>` with a
 * company rule, so the source still names a key and never an account (ADR-0071).
 */
@Injectable()
export class IssueChosenAccountsService implements IssueAccounts {
  constructor(
    private readonly chart: FinChartService,
    private readonly books: FinBooks,
  ) {}

  async active(executor?: Db | Tx): Promise<IssueAccount[]> {
    const accounts = await this.chart.accounts(
      this.books.source(),
      { company: await this.books.company() },
      this.books.executor(executor),
    );
    return accounts
      .filter((account) => account.status === 'ACTIVE' && account.control === 'NONE')
      .map(({ code, name }) => ({ code, name }));
  }

  async prepareInTx(tx: Tx, ctx: AuthContext, code: string): Promise<IssueAccount> {
    const company = await this.books.company();
    const accounts = await this.chart.accounts(this.books.source(), { company }, tx);
    const account = accounts.find((row) => row.code === code);
    if (!account || account.status !== 'ACTIVE' || account.control !== 'NONE') {
      throw invalid('accountCode', 'exists', `${code} is not an account an issue may book to`);
    }
    const key = issueAccountKey(account.code);
    const rules = await this.chart.rules(this.books.source(), { company, on: businessDate() }, tx);
    if (rules.get(key)?.accountId !== account.id) {
      const keeper = await this.books.issueAccountKeeper(ctx);
      await this.chart.defineKeyInTx(tx, keeper, { company, code: key });
      await this.chart.setRuleInTx(tx, keeper, {
        company,
        key,
        accountId: account.id,
        effectiveFrom: RULE_FROM,
      });
    }
    return { code: account.code, name: account.name };
  }
}
