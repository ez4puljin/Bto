import { Injectable } from '@nestjs/common';
import type { JobHandler } from '../../../common/jobs/worker/job-handler';
import { LabelFollowUpNotifier } from '../services/label-follow-up-notifier';

/**
 * notifications.labelFollowUp, every morning at 08:30 Ulaanbaatar time (ADR-0288 #4): yesterday's
 * price changes and the labels nobody printed, told to the holders of `pricing.labels.followup`.
 * Once per day and person, however often it is delivered.
 */
@Injectable()
export class LabelFollowUpJob implements JobHandler<'notifications.labelFollowUp'> {
  readonly name = 'notifications.labelFollowUp' as const;
  readonly workOptions = { pollingIntervalSeconds: 10 };
  readonly cron = '30 8 * * *';

  constructor(private readonly notifier: LabelFollowUpNotifier) {}

  handle() {
    return this.notifier.remind();
  }
}
