# ADR-0418: a hall movement is made urgent by hand, and the app asks how it goes

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-28 |
| Decider | Owner (2026-12-28 «ачилтаар илгээсэнг яаралтай болгож өөрчлөх боломжтой болго», «захиалга руу орж яаралтай болгох боломжтой болго. Гараар яаралтай болгоно», «заавал аль нэгийг сонгодог болго»); #2 to #5 are Claude's defaults |
| Migration | `0262_load_unchosen` (only adds) |
| Amends | ADR-0409 (`urgent` was a mark alone on a hall movement too), ADR-0411 (the app preselected «Үндсэн ачилт») |

## Context

A hall movement sent as the main load waits until the lead sends a batch. The flag of ADR-0409 marked
such an order urgent and moved it to the «Яаралтай» window, but nothing was confirmed or printed. The
app preselected the main load, so a seller who never looked at the choice sent the main load; an app
before 0.31.0 does not ask at all.

## Decision

1. An open hall movement has «Яаралтай болгох» for those who order the work (`setPriority`'s rights),
   never for a bound keeper (ADR-0415).
2. Turning `urgent` on (`PATCH /sales-orders/:id/priority`) sends a waiting hall movement in the same
   transaction, as the app's urgent one goes (ADR-0411): confirmed, its card on the printed stage, a
   pick list asked at every warehouse. A caller who may not move the cards sets the mark alone; the
   order then waits on the «Яаралтай» window.
3. One already with the warehouses, in no batch, gets the pick lists it was never asked for, of the
   parts still to be prepared. No list is asked twice (`TransferPaperNotice.once`).
4. An order of a batch takes the mark alone: its goods are on the batch's papers. Taken out of the
   batch and then made urgent, it gets its own lists.
5. The staff app (0.32.0) preselects nothing; a hall movement is not sent without a choice. The server
   refuses no older app, so nobody is stopped from ordering: an order whose body lacks `urgent` is
   kept as `load_unchosen`, and the table shows «Хуучин апп» on it. App 0.31.0 leaves `urgent` out for
   the main load too, so its main loads carry the mark.

## Consequences

Turning the mark off does not take an order back from the warehouses. Refusing old apps is left for
when every phone is on 0.32.0.
