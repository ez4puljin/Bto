import { Injectable } from '@nestjs/common';
import type { Job } from 'pg-boss';
import type { JobPayloads } from '../../../common/jobs/job-registry';
import type { JobHandler } from '../../../common/jobs/worker/job-handler';
import { ErkhetStockFlowService } from '../services/erkhet-stock-flow.service';

/** erkhet.stock: one run of the stock tie-out with Erkhet's closing stock per location (ADR-0370). */
@Injectable()
export class ErkhetStockJob implements JobHandler<'erkhet.stock'> {
  readonly name = 'erkhet.stock' as const;
  readonly workOptions = { pollingIntervalSeconds: 2 };

  constructor(private readonly flow: ErkhetStockFlowService) {}

  async handle(job: Job<JobPayloads['erkhet.stock']>) {
    return { runId: job.data.runId, ...(await this.flow.execute(job.data.runId)) };
  }
}
