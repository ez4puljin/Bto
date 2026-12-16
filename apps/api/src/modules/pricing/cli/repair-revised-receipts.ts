import 'reflect-metadata';
import { parseArgs } from 'node:util';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DbModule } from '../../../common/db/db.module';
import { JobsModule } from '../../../common/jobs/jobs.module';
import { CoreModule } from '../../../core.module';
import { systemActor } from '../../identity';
import { PricingModule } from '../pricing.module';
import {
  describeRevisedReceiptRepair,
  RevisedReceiptRepairService,
} from '../services/revised-receipt-repair.service';

@Module({ imports: [CoreModule.forRoot('api'), DbModule, JobsModule, PricingModule] })
class RepairRevisedReceiptsModule {}

/**
 * `node dist/modules/pricing/cli/repair-revised-receipts.js [--receipt <R-number>]… [--costed] [--apply]`,
 * from `apps/api` after `nest build`, or inside the api's container (ADR-0363): the one-time
 * repair of receipts edited before an edit priced its products again. It corrects the stale
 * printed supplier references of their lines and writes the price events the edits should have
 * written, so «Үнэ хянах» shows the corrected prices. Without `--apply` it is a dry run:
 * everything is worked out in a transaction that is rolled back, and the rows are printed
 * (receipt, sku, outcome, the supplier price before and after). `--receipt` narrows it to the
 * named receipts. `--costed` (only with `--receipt`) also prices a costed receipt's stale lines by
 * their own price: the line's printed reference is frozen and stays, only the review's price
 * changes. Audit label `cli:revised-receipt-prices`. Needs migration 0221, and the
 * compiled build: `tsx` emits no decorator metadata. Running it again finds nothing to do.
 */
async function main(): Promise<void> {
  // pnpm 11 forwards a `--` separator to the script verbatim; options never start with one.
  const args = process.argv.slice(2);
  while (args[0] === '--') args.shift();
  const { values } = parseArgs({
    args,
    options: {
      receipt: { type: 'string', multiple: true },
      costed: { type: 'boolean', default: false },
      apply: { type: 'boolean', default: false },
    },
  });
  const app = await NestFactory.createApplicationContext(RepairRevisedReceiptsModule, {
    logger: ['error'],
  });
  try {
    const result = await app
      .get(RevisedReceiptRepairService)
      .run(systemActor('cli:revised-receipt-prices'), {
        dryRun: !values.apply,
        costedByOwnPrice: values.costed,
        ...(values.receipt && values.receipt.length > 0 ? { receiptNumbers: values.receipt } : {}),
      });
    for (const line of describeRevisedReceiptRepair(result)) console.log(line);
  } finally {
    await app.close();
  }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
