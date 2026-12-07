import { Injectable } from '@nestjs/common';
import type { Job } from 'pg-boss';
import type { JobPayloads } from '../../../common/jobs/job-registry';
import type { JobHandler } from '../../../common/jobs/worker/job-handler';
import { systemActor } from '../../identity';
import { ErkhetOpeningFlowService } from '../services/erkhet-opening-flow.service';
import { ErkhetOpeningService } from '../services/erkhet-opening.service';

/** erkhet.opening: one run of the opening tie-out with Erkhet's closing balances (ADR-0297). */
@Injectable()
export class ErkhetOpeningJob implements JobHandler<'erkhet.opening'> {
  readonly name = 'erkhet.opening' as const;
  readonly workOptions = { pollingIntervalSeconds: 2 };

  constructor(private readonly flow: ErkhetOpeningFlowService) {}

  async handle(job: Job<JobPayloads['erkhet.opening']>) {
    return { runId: job.data.runId, ...(await this.flow.execute(job.data.runId)) };
  }
}

/**
 * erkhet.openingNightly, every night at 05:20 Ulaanbaatar time (ADR-0297): after the check of 04:40
 * and its full sync, so a customer or supplier the sync added is there, and long before the store
 * opens. Erkhet's two reports take minutes; nothing at the tills waits for them.
 */
@Injectable()
export class ErkhetOpeningNightlyJob implements JobHandler<'erkhet.openingNightly'> {
  readonly name = 'erkhet.openingNightly' as const;
  readonly workOptions = { pollingIntervalSeconds: 10 };
  readonly cron = '20 5 * * *';

  constructor(private readonly opening: ErkhetOpeningService) {}

  handle() {
    return this.opening.startNightly(systemActor('job:erkhet.openingNightly'));
  }
}
