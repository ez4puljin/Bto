# Erkhet's last receipt prices into Bto

`load.mjs` loads Erkhet's last 2026 receipt price of each product into `erkhet_last_receipt_prices` (migration `0202`, ADR-0353). The receipt window's line panel shows the newer of Bto's own last receipt price and this one as «Өмнөх орлого», Erkhet's marked «Эрхэт». It is a reference only: the table moves no stock, cost (`avg_cost`, the ledger, cost layers), payables, base prices or sale prices, and nothing but this tool writes it.

`rules.mjs` holds the CSV reading and the row checks, and `rules.test.mjs` proves them on made-up rows: `node --test tools/erkhet-last-receipts/rules.test.mjs`.

## The file

A UTF-8 CSV (a BOM is fine; fields in double quotes may hold commas), one row per product, with exactly this header:

```
product_id,sku,erkhet_code,unit_price,receipt_date,doc_number,partner_code,partner_name,location_code,location_name,method
```

`unit_price` is Erkhet's «Нэгж үнэ» per base unit, with at most 4 decimals (`1850.4754`); `receipt_date` is `YYYY-MM-DD`; `method` is how the row was paired with the Bto product and is only counted. The file holds real prices and partners: keep it in the gitignored `tmp/`, never in this repository, which is public.

## What it checks

Each row: a product id, a price above 0, a real date, an Erkhet code and a document number; the product named on no other row; the product present in Bto, with the row's `sku` and `ACTIVE`. A row that fails is refused with its reason.

## Running it

From the repository root. Without `--apply` it is a dry run and writes nothing:

```bash
node tools/erkhet-last-receipts/load.mjs --file tmp/erkhet-last-receipts.csv --source erkhet-2026-last-receipts.csv
node tools/erkhet-last-receipts/load.mjs --file tmp/erkhet-last-receipts.csv --source erkhet-2026-last-receipts.csv --apply
```

| Option | Meaning |
|---|---|
| `--file <csv>` | The file, relative to the current folder |
| `--source <name>` | The file's name as it is stored on every row (`source`) and in the audit row |
| `--apply` | Load. Refused, with nothing written, while any row is refused |
| `--skip-refused` | With `--apply`: load the valid rows and leave the refused ones out |

| Variable | Meaning |
|---|---|
| `ERKHET_PRICES_DATABASE_URL` | The database, as role `migrator` (the table's owner; the api's `app` role may only read it). Never defaulted: the tool does nothing without it |

**What it prints:** rows read, would insert / would update / would be unchanged (after `--apply`: inserted, updated, unchanged), the valid rows by pairing method, and the refused rows by reason with the first 20 of each as a line number and a product id. Never a name, a code or a price, so the output can be pasted.

**What `--apply` does:** in one transaction, it locks the table against a second load, reads the products again, inserts the new products' rows and updates the rows whose values differ (stamping `source` and `loaded_at`), leaves the rest untouched, and writes one `audit_log` row (`SYSTEM`, `cli:erkhet-last-receipt-prices`, `IMPORT`, entity `erkhet_last_receipt_prices`, the source's name, the counts). It never deletes: a product left out of a later file keeps its row. Running it again with the same file changes nothing but the audit row.

### Against the development database

The development database is the one `apps/api/.env` names. Take its `MIGRATOR_DATABASE_URL` into the variable without printing it:

```bash
export ERKHET_PRICES_DATABASE_URL="$(grep '^MIGRATOR_DATABASE_URL=' apps/api/.env | cut -d= -f2-)"
node tools/erkhet-last-receipts/load.mjs --file tmp/erkhet-last-receipts.csv --source erkhet-2026-last-receipts.csv
unset ERKHET_PRICES_DATABASE_URL
```

### Against the real system

On the centre's PC, in `~/bto`, after the deploy that carries migration `0202`. The database listens on the PC's loopback on `STORE_PG_PORT`; the password is `MIGRATOR_DB_PASSWORD`, both in `deploy/store/.env`. Put the file in `~/bto/tmp/`, run the dry run, read it, then apply:

```bash
cd ~/bto
pw="$(grep '^MIGRATOR_DB_PASSWORD=' deploy/store/.env | cut -d= -f2-)"
port="$(grep '^STORE_PG_PORT=' deploy/store/.env | cut -d= -f2-)"
export ERKHET_PRICES_DATABASE_URL="postgres://migrator:${pw}@127.0.0.1:${port}/bto"
node tools/erkhet-last-receipts/load.mjs --file tmp/erkhet-last-receipts.csv --source erkhet-2026-last-receipts.csv
node tools/erkhet-last-receipts/load.mjs --file tmp/erkhet-last-receipts.csv --source erkhet-2026-last-receipts.csv --apply
unset ERKHET_PRICES_DATABASE_URL pw port
```

The `pg` driver is the api's (`apps/api/node_modules`), so the checkout must have its dependencies installed.
