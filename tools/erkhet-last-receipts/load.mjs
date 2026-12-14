// Loads Erkhet's last 2026 receipt price per product into erkhet_last_receipt_prices (ADR-0353):
// a reference shown by the receipt window, never stock, cost, payables or prices. Writes only that
// table and one audit row. Prints counts and line numbers, never names or prices.
//
//   node tools/erkhet-last-receipts/load.mjs --file <csv> --source <name>            dry run
//   node tools/erkhet-last-receipts/load.mjs --file <csv> --source <name> --apply    the load
//   ... [--skip-refused]   load the valid rows even when some are refused
//
// ERKHET_PRICES_DATABASE_URL: the database, as role migrator (the table's owner). Never defaulted.
// See README.md.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, join, resolve } from 'node:path';
import { checkHeader, parseCsv, plan, readRows, refusalReport } from './rules.mjs';

const ROOT = resolve(import.meta.dirname, '../..');
const option = (name) => {
  const at = process.argv.indexOf(`--${name}`);
  if (at < 0) return undefined;
  const value = process.argv[at + 1];
  if (value === undefined || value.startsWith('--')) throw new Error(`--${name} needs a value`);
  return value;
};
const apply = process.argv.includes('--apply');
const skipRefused = process.argv.includes('--skip-refused');
const file = option('file');
const source = option('source');
if (!file) throw new Error('--file <csv> is required');
if (!source || source.trim() === '') throw new Error('--source <name> is required');
const url = process.env.ERKHET_PRICES_DATABASE_URL;
if (!url) throw new Error('set ERKHET_PRICES_DATABASE_URL (role migrator); see the README');

const AUDIT_LABEL = 'cli:erkhet-last-receipt-prices';
const CHUNK = 1000;

const records = parseCsv(readFileSync(resolve(process.cwd(), file), 'utf8'));
if (records.length === 0) throw new Error('the file is empty');
checkHeader(records[0].fields);
const own = readRows(records.slice(1));

const require = createRequire(join(ROOT, 'apps/api/package.json'));
const { Client } = require('pg');
const client = new Client({ connectionString: url, application_name: 'erkhet-last-receipts' });
await client.connect();

const ids = own.rows.map((row) => row.productId);
const productsOf = async () => {
  const result = await client.query(
    'SELECT id::text AS id, sku, status FROM products WHERE id = ANY($1::bigint[])',
    [ids],
  );
  return new Map(result.rows.map((row) => [row.id, { sku: row.sku, status: row.status }]));
};
const storedOf = async () => {
  const result = await client.query(
    `SELECT product_id::text AS id, erkhet_code, unit_price::text AS unit_price,
            receipt_date::text AS receipt_date, doc_number, partner_code, partner_name,
            location_code, location_name
       FROM erkhet_last_receipt_prices WHERE product_id = ANY($1::bigint[])`,
    [ids],
  );
  return new Map(
    result.rows.map((row) => [
      row.id,
      {
        erkhetCode: row.erkhet_code,
        unitPrice: row.unit_price,
        receiptDate: row.receipt_date,
        docNumber: row.doc_number,
        partnerCode: row.partner_code,
        partnerName: row.partner_name,
        locationCode: row.location_code,
        locationName: row.location_name,
      },
    ]),
  );
};

const report = (planned, applied) => {
  const refused = [...own.refused, ...planned.refused];
  const counts = {
    rows: records.length - 1,
    insert: planned.insert.length,
    update: planned.update.length,
    unchanged: planned.unchanged.length,
    refused: refused.length,
  };
  console.log(
    applied ? 'Applied:' : apply ? 'Nothing written:' : 'Dry run (nothing written; --apply loads):',
  );
  console.log(`  rows               ${counts.rows}`);
  console.log(`  ${applied ? 'inserted          ' : 'would insert      '} ${counts.insert}`);
  console.log(`  ${applied ? 'updated           ' : 'would update      '} ${counts.update}`);
  console.log(`  ${applied ? 'unchanged         ' : 'would be unchanged'} ${counts.unchanged}`);
  console.log(`  refused            ${counts.refused}`);
  const methods = new Map();
  for (const row of [...planned.insert, ...planned.update, ...planned.unchanged]) {
    methods.set(row.method || '(none)', (methods.get(row.method || '(none)') ?? 0) + 1);
  }
  if (methods.size > 0) {
    console.log('  valid rows by pairing method:');
    for (const [method, count] of [...methods].sort()) console.log(`    ${method}: ${count}`);
  }
  for (const { reason, count, first } of refusalReport(refused)) {
    console.log(`  refused ${reason}: ${count}`);
    for (const item of first) {
      console.log(`    line ${item.line}, product_id ${item.productId ?? '(none)'}`);
    }
  }
  return counts;
};

const upsert = async (rows) => {
  for (let at = 0; at < rows.length; at += CHUNK) {
    const part = rows.slice(at, at + CHUNK);
    const column = (name) => part.map((row) => row[name]);
    await client.query(
      `INSERT INTO erkhet_last_receipt_prices AS t
              (product_id, erkhet_code, unit_price, receipt_date, doc_number, partner_code,
               partner_name, location_code, location_name, source, loaded_at)
       SELECT u.product_id, u.erkhet_code, u.unit_price, u.receipt_date, u.doc_number,
              u.partner_code, u.partner_name, u.location_code, u.location_name, $10, now()
         FROM unnest($1::bigint[], $2::text[], $3::numeric[], $4::date[], $5::text[], $6::text[],
                     $7::text[], $8::text[], $9::text[])
              AS u(product_id, erkhet_code, unit_price, receipt_date, doc_number, partner_code,
                   partner_name, location_code, location_name)
       ON CONFLICT (product_id) DO UPDATE SET
              erkhet_code = excluded.erkhet_code, unit_price = excluded.unit_price,
              receipt_date = excluded.receipt_date, doc_number = excluded.doc_number,
              partner_code = excluded.partner_code, partner_name = excluded.partner_name,
              location_code = excluded.location_code, location_name = excluded.location_name,
              source = excluded.source, loaded_at = excluded.loaded_at`,
      [
        column('productId'),
        column('erkhetCode'),
        column('unitPrice'),
        column('receiptDate'),
        column('docNumber'),
        column('partnerCode'),
        column('partnerName'),
        column('locationCode'),
        column('locationName'),
        basename(source.trim()),
      ],
    );
  }
};

let exitCode = 0;
try {
  if (!apply) {
    report(plan(own.rows, await productsOf(), await storedOf()), false);
  } else {
    await client.query('BEGIN');
    // One load at a time; the products read inside the transaction that writes.
    await client.query('LOCK TABLE erkhet_last_receipt_prices IN SHARE ROW EXCLUSIVE MODE');
    const planned = plan(own.rows, await productsOf(), await storedOf());
    const refusedCount = own.refused.length + planned.refused.length;
    if (refusedCount > 0 && !skipRefused) {
      await client.query('ROLLBACK');
      report(planned, false);
      console.log(`Not applied: ${refusedCount} rows refused (--skip-refused loads the rest).`);
      exitCode = 1;
    } else {
      await upsert([...planned.insert, ...planned.update]);
      const counts = {
        rows: records.length - 1,
        insert: planned.insert.length,
        update: planned.update.length,
        unchanged: planned.unchanged.length,
        refused: refusedCount,
      };
      await client.query(
        `INSERT INTO audit_log (actor_kind, actor_label, action, entity, entity_id, after)
         VALUES ('SYSTEM', $1, 'IMPORT', 'erkhet_last_receipt_prices', $2, $3::jsonb)`,
        [AUDIT_LABEL, basename(source.trim()), JSON.stringify(counts)],
      );
      await client.query('COMMIT');
      report(planned, true);
    }
  }
} catch (error) {
  await client.query('ROLLBACK').catch(() => undefined);
  throw error;
} finally {
  await client.end();
}
process.exitCode = exitCode;
