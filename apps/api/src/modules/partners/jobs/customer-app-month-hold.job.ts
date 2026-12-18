import { Injectable } from '@nestjs/common';
import { businessDate } from '@tugeel/shared/time';
import type { JobHandler } from '../../../common/jobs/worker/job-handler';
import { CustomerAppAccountsService } from '../services/customer-app-accounts.service';

/**
 * partners.monthHold, at 00:05 Ulaanbaatar time on the 1st and the 21st (owner 2026-12-18,
 * ADR-0377): the stores of «Мөрөн» (21st) or «Орон нутаг» (1st) stop ordering in «Оргил» while the
 * accountant checks every settlement; each is reopened by the office. A run missed at midnight
 * still holds within a few days; running twice holds nothing more.
 */
@Injectable()
export class CustomerAppMonthHoldJob implements JobHandler<'partners.monthHold'> {
  readonly name = 'partners.monthHold' as const;
  readonly workOptions = { pollingIntervalSeconds: 60 };
  readonly cron = '5 0 1,21 * *';

  constructor(private readonly accounts: CustomerAppAccountsService) {}

  async handle(): Promise<{ holds: Array<{ period: string; held: number }> }> {
    const holds = await this.accounts.holdForMonthClose(businessDate());
    return { holds: holds.map((hold) => ({ period: hold.period, held: hold.held })) };
  }
}
