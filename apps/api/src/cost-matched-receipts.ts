import 'reflect-metadata';
import { parseArgs } from 'node:util';
import { NestFactory } from '@nestjs/core';
import { Decimal } from '@tugeel/shared/money';
import { AppModule } from './app.module';
import { DB } from './common/db/db.tokens';
import type { Db } from './common/db/db.types';
import { inTransaction } from './common/db/transaction';
import { ReceiptsService } from './modules/inventory';

/** Thrown to roll a dry run back. */
class DryRun extends Error {}

/**
 * `node dist/cost-matched-receipts.js [--receipt <R-number>]… [--apply]`, from `apps/api` after
 * `nest build`, or inside the api's container (ADR-0414): the one-time costing of the supermarket's
 * matched delivery notes whose receipts were posted before a match costed them itself. Each is
 * costed at its matched prices in the name of the person who matched it, in its own transaction:
 * the supplier's bill, and the sale prices as at any first costing. Without `--apply` it is a dry
 * run: everything is worked out and rolled back. `--apply` needs the receipts named. A receipt
 * costed meanwhile is left out, so running it again finds nothing to do. It boots the whole api
 * module, so that the books, the prices and the orders are bound as they are in a request.
 */
async function main(): Promise<void> {
  // pnpm 11 forwards a `--` separator to the script verbatim; options never start with one.
  const args = process.argv.slice(2);
  while (args[0] === '--') args.shift();
  const { values } = parseArgs({
    args,
    options: {
      receipt: { type: 'string', multiple: true },
      apply: { type: 'boolean', default: false },
    },
  });
  if (values.apply && !values.receipt?.length) {
    throw new Error('--apply needs the receipts named with --receipt');
  }
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  try {
    const db = app.get<Db>(DB);
    const receipts = app.get(ReceiptsService, { strict: false });
    let count = 0;
    let total = new Decimal(0);
    for (const id of await receipts.uncostedStoreReceipts(values.receipt)) {
      let done: { number: string; payable: Decimal } | null = null;
      try {
        done = await inTransaction(db, async (tx) => {
          const result = await receipts.costMatchedInTx(tx, id);
          if (!values.apply) {
            done = result;
            throw new DryRun();
          }
          return result;
        });
      } catch (error) {
        if (!(error instanceof DryRun)) throw error;
      }
      if (!done) continue;
      count += 1;
      total = total.plus(done.payable);
      console.log(`${done.number}\t${done.payable.toFixed(2)}`);
    }
    console.log(`${values.apply ? 'Costed' : 'Dry run'}: ${count} receipt(s), ${total.toFixed(2)}`);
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
