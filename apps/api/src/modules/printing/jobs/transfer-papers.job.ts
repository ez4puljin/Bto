import { Injectable } from '@nestjs/common';
import type { Job } from 'pg-boss';
import type { JobPayloads } from '../../../common/jobs/job-registry';
import type { JobHandler } from '../../../common/jobs/worker/job-handler';
import { TransferPapersPrintService } from '../services/transfer-papers.service';

/** printing.transferPapers (ADR-0411): a hall movement's papers on the warehouses' printers, at once. */
@Injectable()
export class TransferPapersJob implements JobHandler<'printing.transferPapers'> {
  readonly name = 'printing.transferPapers' as const;
  // Someone stands waiting for the paper.
  readonly workOptions = { pollingIntervalSeconds: 1 };

  constructor(private readonly papers: TransferPapersPrintService) {}

  handle(job: Job<JobPayloads['printing.transferPapers']>) {
    return this.papers.print(job.data.ids);
  }
}
