# Erkhet's October, replayed in Bto

The owner's request of 2026-12-03 («эрхэт борлуулалттай төстэй борлуулалт хий. Систем 1 сар ажиллах
байдлыг төрөл бүрээр шалгах»): Erkhet's October 2026 stock documents of the Mörön company are made
again in Bto, day by day, through the ordinary staff API, so a month of real-sized work runs through
receipts, transfers, picking, sales, stock and the books. The owner chose the real system
(app.puljika.site) and accepted that its data is reset afterwards.

- **Dates.** Bto dates every document by the day it is made; nothing is back-dated. October's days
  are replayed in order, one after another (the owner's pace: an October day an hour).
- **Kharkhorin** (its own company and installation) is left out.
- **Nothing reaches Erkhet but GET**: the lines come from `GET /api/v1/erkhet/inventory-lines`,
  which reads Erkhet's «Бараа материал» list through the saved sign-in.
- **No e-Barimt, no SMS.** Wholesale sales go through the pipeline «Эрхэт туршилт», whose stages
  never issue e-Barimt (the tool refuses one that does). Till sales are not replayed yet.
- **Prices.** Receipts take Erkhet's unit cost; sales orders are priced by Bto's own resolver
  (the nightly Erkhet sync keeps Bto's prices at Erkhet's).
- **Stock.** Bto never goes below zero: an Erkhet product with a negative opening starts at 0, and a
  sale picks what is on the shelf (the rest is the order's deduction, «Хасалт»); an order with
  nothing to pick is cancelled.

| Erkhet | Bto |
|---|---|
| Opening stock per warehouse (`opening.json` from «Бараа материал /Өртгөөр/») | `OPENING` adjustments, ≤ 500 lines each, at Erkhet's unit cost |
| kind −4 on 150101 (receipt) | a goods receipt from the supplier of the same name, posted and costed |
| kind −5 on 150101 (move to «Заал-N …») | a push transfer to the store, shipped and received |
| kind −29 on 510101, not «Pos» | a sales order to the customer of the same name: confirmed, picked, sold |
| kind −29 on 510101, «Pos …» | counted, waiting (the till's replay comes next) |
| kind −26 (return), other lines | counted, left out |

## Running it (on the centre's PC, in `~/bto`)

```bash
export BTO_REPLAY_LOGIN=… BTO_REPLAY_PASSWORD=…   # the replay's own staff account
node tools/erkhet-replay/replay.mjs fetch --date 2026-10-01   # Erkhet's lines of the day
node tools/erkhet-replay/replay.mjs plan --date 2026-10-01    # counts, amounts, what Bto lacks
node tools/erkhet-replay/replay.mjs opening --file opening.json            # a dry run
node tools/erkhet-replay/replay.mjs opening --file opening.json --apply
node tools/erkhet-replay/replay.mjs run --date 2026-10-01                  # a dry run
node tools/erkhet-replay/replay.mjs run --date 2026-10-01 --apply [--limit 20]
```

State lives in `.data/erkhet-replay/` (gitignored): the fetched lines, the plans, Bto's directory
(products by code, warehouses, suppliers and customers by name; six hours), `done.json` (every
document made, so a run continues where the last one stopped; requests carry stable
`Idempotency-Key`s) and `warehouses.json`, an optional map `{ "Erkhet location": "Bto warehouse" }`
for names that differ.

A document that failed, or an order left waiting for stock, is tried again by the next run of its
day; each step looks at the document's state first, so a rerun finishes what the last one began
(the creating request is replayed by its key, so it must run on the same Ulaanbaatar day). A
receipt gets its delivery-note totals from its own lines before posting (ADR-0115) and is dated
today, like the rest of the replay (the books' accounts of an October date are closed ones, so its
costing would be refused with `ACCOUNT_ROLE_MISSING`; a receipt posted with October's date stays
uncosted); a transfer
ships from the source shelf holding most of each product, as much as is there, and is cancelled
when nothing is; an order with nothing to pick is cancelled while still confirmed (a picking order
cannot be), otherwise every line is picked as far as the shelves allow and sold.

`node --test tools/erkhet-replay/plan.test.mjs` checks the grouping.
