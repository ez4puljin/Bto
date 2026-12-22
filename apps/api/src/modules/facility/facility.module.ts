import { Injectable, Module, type OnApplicationBootstrap } from '@nestjs/common';
import { JobWorkerService } from '../../common/jobs/worker/job-worker.service';
import { JobsWorkerModule } from '../../common/jobs/worker/jobs-worker.module';
import { IdentityModule } from '../identity';
import { FacilityController } from './controllers/facility.controller';
import { PurgePhotosJob } from './jobs/purge-photos.job';
import { CounterFiguresService } from './services/counter-figures.service';
import { FacilityService } from './services/facility.service';
import { HandoverService } from './services/handover.service';

/**
 * «Орчны хяналт» (docs/modules/facility.md, ADR-0271): the floor organiser's daily readings, the
 * cleaners' stamped photos and their ratings. Files and names come from identity; store-kpi
 * reads the sellers' counter ratings (ADR-0392).
 */
@Module({
  imports: [IdentityModule],
  providers: [FacilityService, HandoverService, CounterFiguresService],
  exports: [FacilityService, HandoverService, CounterFiguresService],
})
export class FacilityModule {}

/** The HTTP side (api only). */
@Module({
  imports: [FacilityModule],
  controllers: [FacilityController],
})
export class FacilityHttpModule {}

/** Registers the nightly purge once the worker has started (worker only). */
@Injectable()
export class FacilityJobsBootstrap implements OnApplicationBootstrap {
  constructor(
    private readonly worker: JobWorkerService,
    private readonly purge: PurgePhotosJob,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.worker.register(this.purge);
  }
}

/** The worker side: the nightly purge of old pictures. */
@Module({
  imports: [FacilityModule, JobsWorkerModule],
  providers: [PurgePhotosJob, FacilityJobsBootstrap],
})
export class FacilityWorkerModule {}
