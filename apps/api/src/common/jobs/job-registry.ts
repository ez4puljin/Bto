import {
  COMMON_JOB_QUEUES,
  type JobName,
  type QueueOptions,
  type ScheduledPayload,
  scheduledQueue,
} from './job-catalog';

/**
 * Bto's jobs and the merged queue map (ADR-0013, ADR-0069 #7). Names are `<module>.<verb>`; the
 * canonical list lives in the "Exposes" column of docs/architecture.md §4. Add the name there and
 * here before writing a handler. `pnpm db:migrate` creates or updates every queue below (ADR-0024).
 */
export {
  JOB_NAME_PATTERN,
  type JobName,
  type JobPayloads,
  PGBOSS_SCHEMA,
  type ScheduledPayload,
} from './job-catalog';

declare module './job-catalog' {
  interface JobPayloads {
    /** Read and check an uploaded import sheet (ADR-0036 #1–2). */
    'imports.validate': { jobId: number };
    /** Apply a checked import in one transaction (ADR-0036 #3). */
    'imports.commit': { jobId: number };
    /** Take back the most recent committed import (ADR-0036 #7). */
    'imports.revert': { jobId: number };
    /** Nightly: the ledger against both balance caches and the day's warehouse snapshot (D10). */
    'inventory.reconcile': ScheduledPayload;
    /** First night of a month: the snapshot partitions and the bin snapshot (D9). */
    'inventory.snapshotMonthly': ScheduledPayload;
    /** Nightly: old sessions, password codes and idempotency keys; abandoned and deleted files. */
    'identity.housekeeping': ScheduledPayload;
    /** Nightly: the rows of old unsuccessful imports and sheets past their retention. */
    'imports.housekeeping': ScheduledPayload;
    /** Nightly: the receivables cache against the ledger and the invoices (ADR-0060 #4). */
    'finance.reconcile': ScheduledPayload;
    /** Mornings: the customer app's «due soon» and «overdue» invoice reminders (ADR-0079 #8). */
    'notifications.invoiceReminders': ScheduledPayload;
    /** The morning notice of the price labels nobody printed (ADR-0288). */
    'notifications.labelFollowUp': ScheduledPayload;
    /** Every 15 minutes: the daily sales totals of the management reports (ADR-0108 #6). */
    'reporting.refresh': ScheduledPayload;
    /** One check of Erkhet's customers and items against Bto's (ADR-0203 #5). */
    /** `full`: a check started by «Бүгдийг тааруулах» brings Bto to Erkhet as the night's does. */
    'erkhet.sync': { runId: number; full?: boolean };
    /** Nights: starts the day's Erkhet check when its sign-in is saved (ADR-0203 #5). */
    'erkhet.nightly': ScheduledPayload;
    /** One run of the copy of Erkhet's receivable and payable transactions (ADR-0219). */
    'erkhet.ledger': { runId: number };
    /** Nights: keeps Bto's books up with Erkhet once the copy was posted (ADR-0219 #7). */
    'erkhet.ledgerNightly': ScheduledPayload;
    /** One run of the opening tie-out with Erkhet's closing balances (ADR-0297). */
    'erkhet.opening': { runId: number };
    /** Nights: the opening tie-out, after the check of 04:40 (ADR-0297). */
    'erkhet.openingNightly': ScheduledPayload;
    /** One run of the stock tie-out with Erkhet's closing stock per location (ADR-0370). */
    'erkhet.stock': { runId: number };
    /** One read of Erkhet's balances by location through erxes (ADR-0221). */
    'erxes.stockRead': { runId: number };
    /** Nights at 01:30: a month's purchase receipts from e-Barimt's API, when switched on (ADR-0228). */
    'ebarimtcheck.pull': ScheduledPayload;
    /** Hourly 09:05–21:05: the halls' automatic orders from their minimums (ADR-0330). */
    'pos.hallMin': ScheduledPayload;
    /** Prints a hall movement's papers on the warehouses' own printers (ADR-0411). */
    'printing.transferPapers': { ids: number[] };
    /** Mornings at 07:00: each warehouse's sheet of its problem products (ADR-0230 #6). */
    'stockproblems.morningSheets': ScheduledPayload;
    /** Nights at 03:40: the cleaning photos past their days let go of their pictures (ADR-0271). */
    'facility.purgePhotos': ScheduledPayload;
    /** 00:05 on the 1st and 21st: the month's settlement hold of «Оргил» stores (ADR-0377). */
    'partners.monthHold': ScheduledPayload;
    /** Sends one settlement SMS batch through WeSend, message by message (ADR-0216). */
    'notifications.sendSms': { batchId: number };
    /** Fills one ended phone call's transcript from the provider's copy (ADR-0232 #3). */
    'phoneagent.reconcile': { callId: number };
    /** Every five minutes: closes the phone calls the bridge never ended (ADR-0232 #3). */
    'phoneagent.sweep': ScheduledPayload;
  }
}

function importQueue(retryLimit: number, expireInSeconds: number): QueueOptions {
  return {
    policy: 'exclusive',
    retryLimit,
    retryDelay: 10,
    expireInSeconds,
    heartbeatSeconds: 60,
    retentionSeconds: 7 * 86_400,
    deleteAfterSeconds: 7 * 86_400,
  };
}

/** Bto's queues. */
const BTO_JOB_QUEUES = {
  // One job per import (singletonKey = the import id); a crashed worker is noticed by the heartbeat.
  'imports.validate': importQueue(2, 900),
  'imports.commit': importQueue(1, 3_600),
  'imports.revert': importQueue(1, 3_600),
  'inventory.reconcile': scheduledQueue(),
  'inventory.snapshotMonthly': scheduledQueue(),
  'identity.housekeeping': scheduledQueue(),
  'imports.housekeeping': scheduledQueue(),
  'finance.reconcile': scheduledQueue(),
  'notifications.invoiceReminders': scheduledQueue(),
  'notifications.labelFollowUp': scheduledQueue(),
  'reporting.refresh': scheduledQueue(),
  // One job per check (singletonKey = the run id). No retry: a failed check says why on its row
  // and the person, or the next night, starts another.
  'erkhet.sync': {
    policy: 'exclusive',
    retryLimit: 0,
    expireInSeconds: 1_200,
    heartbeatSeconds: 60,
    retentionSeconds: 7 * 86_400,
    deleteAfterSeconds: 7 * 86_400,
  },
  'erkhet.nightly': scheduledQueue(),
  // One job per run of the ledger copy (singletonKey = the run id). No retry: a failed run says why
  // on its row, and the next one goes on where it stopped. The first check reads Erkhet's whole
  // history and the addresses follow a run, so it may take long.
  'erkhet.ledger': {
    policy: 'exclusive',
    retryLimit: 0,
    expireInSeconds: 7_200,
    heartbeatSeconds: 60,
    retentionSeconds: 7 * 86_400,
    deleteAfterSeconds: 7 * 86_400,
  },
  'erkhet.ledgerNightly': scheduledQueue(),
  // ADR-0297: Erkhet writes each of the two balance reports for minutes; one run at a time, never
  // retried (the next night or «Шалгах» runs again from the start).
  'erkhet.opening': {
    policy: 'exclusive',
    retryLimit: 0,
    expireInSeconds: 3_600,
    heartbeatSeconds: 60,
    retentionSeconds: 7 * 86_400,
    deleteAfterSeconds: 7 * 86_400,
  },
  'erkhet.openingNightly': scheduledQueue(),
  // ADR-0370: Erkhet writes the store's stock report for minutes; one run at a time, never retried
  // («Шалгах» runs again from the start).
  'erkhet.stock': {
    policy: 'exclusive',
    retryLimit: 0,
    expireInSeconds: 3_600,
    heartbeatSeconds: 60,
    retentionSeconds: 7 * 86_400,
    deleteAfterSeconds: 7 * 86_400,
  },
  // One job per read (singletonKey = the run id). No retry: a refused call is counted on the run,
  // and a run stopped by a restart is closed INTERRUPTED by the next start (ADR-0221).
  'erxes.stockRead': {
    policy: 'exclusive',
    retryLimit: 0,
    expireInSeconds: 3_600,
    heartbeatSeconds: 60,
    retentionSeconds: 7 * 86_400,
    deleteAfterSeconds: 7 * 86_400,
  },
  'ebarimtcheck.pull': scheduledQueue(),
  'stockproblems.morningSheets': scheduledQueue(),
  'pos.hallMin': scheduledQueue(),
  // Each paper is claimed once on its row, so a retry prints nothing twice; what is not printed is
  // the lead's to print. Kept short: a paper hours late is of no use.
  'printing.transferPapers': {
    policy: 'standard',
    retryLimit: 1,
    retryDelay: 5,
    expireInSeconds: 120,
    retentionSeconds: 3_600,
    deleteAfterSeconds: 86_400,
  },
  'facility.purgePhotos': scheduledQueue(),
  'partners.monthHold': scheduledQueue(),
  // One job per batch (singletonKey = the batch id). A retry skips what is no longer QUEUED and
  // resends with each message's own Idempotency-Key, so WeSend never sends a text twice.
  'notifications.sendSms': {
    policy: 'exclusive',
    retryLimit: 2,
    retryDelay: 60,
    expireInSeconds: 3_600,
    heartbeatSeconds: 60,
    retentionSeconds: 7 * 86_400,
    deleteAfterSeconds: 7 * 86_400,
  },
  // One job per ended call (singletonKey = the call id). The provider needs a while to finish a
  // conversation: a read too early fails and is tried again, a minute apart and then further.
  'phoneagent.reconcile': {
    policy: 'exclusive',
    retryLimit: 6,
    retryDelay: 60,
    retryBackoff: true,
    expireInSeconds: 300,
    heartbeatSeconds: 60,
    retentionSeconds: 7 * 86_400,
    deleteAfterSeconds: 7 * 86_400,
  },
  // Every five minutes, one run at a time. No retry: the next run closes what this one missed.
  'phoneagent.sweep': {
    policy: 'exclusive',
    retryLimit: 0,
    expireInSeconds: 600,
    heartbeatSeconds: 60,
    retentionSeconds: 3_600,
    deleteAfterSeconds: 86_400,
  },
} as const satisfies Readonly<Partial<Record<JobName, QueueOptions>>>;

/** Every owner's queues: a job name without a queue fails typecheck. */
export const JOB_QUEUES: Readonly<Record<JobName, QueueOptions>> = {
  ...COMMON_JOB_QUEUES,
  ...BTO_JOB_QUEUES,
};

/**
 * Scheduled jobs that no longer exist. pg-boss keeps a schedule's row until it is taken off, and
 * would go on sending a job nobody works every time it is due, so the worker takes these off at
 * each start. `erxes.pull`: the copy of erxes's deals, stopped on the owner's word (ADR-0324).
 */
export const RETIRED_SCHEDULES: readonly string[] = ['erxes.pull'];
