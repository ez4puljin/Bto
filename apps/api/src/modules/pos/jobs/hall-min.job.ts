import { Injectable } from '@nestjs/common';
import type { JobHandler } from '../../../common/jobs/worker/job-handler';
import { PosHallOrdersService } from '../services/pos-hall-orders.service';

/**
 * pos.hallMin, hourly at five past (ADR-0330): every hall with «Автомат захиалга» on orders from the
 * warehouse what fell to its minimum, between 09:05 and 21:05 Ulaanbaatar time only. A second
 * delivery asks for nothing twice: the hall's open orders are checked first. ADR-0361: a hall with
 * «Тасарсан бараа» on also orders what its tills sold within its window and ran out of.
 */
@Injectable()
export class HallMinJob implements JobHandler<'pos.hallMin'> {
  readonly name = 'pos.hallMin' as const;
  readonly workOptions = { pollingIntervalSeconds: 10 };
  readonly cron = '5 9-21 * * *';

  constructor(private readonly halls: PosHallOrdersService) {}

  async handle(): Promise<{ halls: number; orders: number }> {
    const results = await this.halls.runScheduled();
    return {
      halls: results.length,
      orders: results.reduce((sum, result) => sum + result.orders.length, 0),
    };
  }
}
