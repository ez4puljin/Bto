# ADR-0337: A hall's outages by peak hours, and charged to staff by hand

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-11 |
| Decider | Owner (2026-12-11 04:45 UB: «Супермаркет тасарсан барааны цагийг энгийн цаг болон оргил ачааллын цаг гэж ангилж шүүх боломжтой, Оргил ачааллын цагаар бараа тасарсан бол ажилтанд хариуцлага тооцдог байна. Тасраад 0 үлдэгдэл нэмэгдэхгүй тохируулсан цаг өнгөрөхөд хариуцлага тооцдог байна»; 04:47 UB: «Заалны зохион байгуулагч + эрхтэй хүмүүс гараар ажилтан сонгож хариуцлага тооцдог байна») |
| Builds on | ADR-0334 («Тасарсан бараа»), ADR-0270 (the floor organiser) |

## Decision

1. **A hall's rules** (`pos_stock_out_rules`, migration `0187`, one row per STORE warehouse, `pos.manage`): peak windows (ISO weekdays, «HH:MM» start and end, end excluded, Ulaanbaatar time, at most 12) and `restock_hours` (1–720; empty: never late). «Агуулах → Тасарсан бараа → Оргил цаг».
2. **Each hall outage** in the report is «Оргил цаг» when the moment it reached zero falls in a window of that day, «Энгийн цаг» otherwise; it is «Хугацаа хэтэрсэн» when it stayed at zero (until it came back, or until now) for `restock_hours` or more. A home warehouse's outages have neither. Filters: time (all / peak / normal) and «Хариуцлага тооцох» (peak or late).
3. **Charges are made by hand** (`pos_stock_out_charges`): a holder of the new right `pos.stockouts.charge` (the floor organiser by default; the admin always) picks one or more active staff for a peak or late outage, with a note. The api finds the outage in the ledger at that exact moment (microseconds; the report sends it so) and refuses one that was neither peak nor late (`STOCK_OUT_NOT_LIABLE`), or that it cannot find (`STOCK_OUT_NOT_FOUND`); a person already charged for it is skipped. Why (peak, late) is frozen on the charge. A wrong one is cancelled, never deleted.
4. **«Хариуцлага»** view lists the charges of the last 7/30/90 days with a count per person, for whoever settles them (payroll is not touched).

## Consequences

- No change to the tills or stock posting; the rules are read at report time, so a changed window re-labels past outages, while a charge keeps the reasons of its day.
- Money deducted for a charge is not decided; payroll reads nothing from it yet.
