import { Injectable } from '@nestjs/common';
import type { JobHandler } from '../../../common/jobs/worker/job-handler';
import { FacilityService } from '../services/facility.service';

/**
 * facility.purgePhotos, every night at 03:40 Ulaanbaatar time (ADR-0271 #6): the cleaning photos
 * older than their days let go of their pictures; the storage's cleanup removes the bytes. Running
 * twice changes nothing.
 */
@Injectable()
export class PurgePhotosJob implements JobHandler<'facility.purgePhotos'> {
  readonly name = 'facility.purgePhotos' as const;
  readonly workOptions = { pollingIntervalSeconds: 60 };
  readonly cron = '40 3 * * *';

  constructor(private readonly facility: FacilityService) {}

  async handle(): Promise<{ purged: number }> {
    return { purged: await this.facility.purgeOldPhotos() };
  }
}
