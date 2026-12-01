# ADR-0269: The centre's test transactions are cleared once; master data stays

|           |                                                                                       |
| --------- | ------------------------------------------------------------------------------------- |
| Status    | Accepted                                                                              |
| Date      | 2026-12-01                                                                            |
| Deciders  | Owner (2026-12-01: «өмнөх дундаж өртгөөрийг бичилтийг бүгдийг устгаж… Систем бодит ажил нэг ч хийгээгүй»; card «Бүгдийг цэвэрлэх»), Claude |
| Relates   | ADR-0268 (FIFO), ADR-0186 #5–#7 (the store seed's manifest and backups)                |

## Context

The centre on the store PC (app.puljika.site) had only been tried by staff. Its stock, sales and books were test entries, and those made before ADR-0268 were costed at the moving average. The owner wants the books to hold FIFO entries only and allowed every earlier entry to be deleted.

## Decision

1. `deploy/store/reset-transactions.sql`, run by `deploy/store/reset-transactions.sh --yes` in `~/bto`, clears the transactions in one transaction. First it takes `backup.sh`, pauses auto-deploy and stops the api and the worker. Without `--yes` it only counts the rows.
2. **Cleared:** every table of the store seed's «documents» class (`apps/api/src/db/store-seed/manifest.ts`) except HR's attendance and requests. Also cleared: stock balances, lots, FIFO layers and the changeover, snapshots, document counters (numbers start again), the books' documents, journal, open items, party balances and intake log, payroll runs, notifications, stock problem sheets, imports, expiry markdowns, the register's receipt sources, the receipt events of base prices, idempotency keys, print jobs, Erkhet sync runs, and queued jobs.
3. **Kept:** products, units, barcodes, prices (base prices stay; only their link to a cleared receipt goes), customers, suppliers, warehouses and bins (a stocktake's lock is lifted), staff, rights and sessions, settings and sealed keys, the chart of accounts, companies and fiscal periods, the tills and the edge's link, HR, chats, calls (their order link goes), the expiry register, the audit log.
4. It refuses while a till shift is open. It runs with `session_replication_role = replica` so the append-only guards do not stop it. At the end it checks every foreign key from a kept table into a cleared one: if any kept row would point at a cleared row, nothing is committed.
5. A test in `finance-stock.int-spec.ts` runs the script after real postings. It checks that the documents, stock, layers and books are empty, that the products and customers are kept, that both reconciles pass, and that the script names every «documents» table of the manifest.

## Consequences

- After the run, stock is zero everywhere: opening stock is entered by a stocktake or receipts, and its cost layers start from those.
- The way back is the backup taken first (`docs/runbooks/store-install.md` §9).
- The script is for this one cut-over; it stays in the repository so the same reset can be repeated before real use starts, after a backup.
