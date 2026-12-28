# ADR-0426: «Үлдэгдэл шинэчлэх» lists documents by their own day

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-28 |
| Decider | Owner (2026-12-28: «үлдэгдэл шинэчлэх нь тулгасан өдөр болон түүнээс өмнөх өдрөөр ямар нэг гүйлгээ хийгдсэн, завсар хийгдсэн баримтуудыг гаргаж ирдэг байх. … 2026-12-25-ны эцсийн үлдэгдэлтэй тулгасан бол 12/26 27 28 пос борлуулалт харагддаггүй, орлого харагдаггүй зөвхөн 25 болон түүнээс өмнөх огноотой орлого нөхөж авах, засвар хийгдсэн баримтуудыг гаргаж ирдэг»); what each kind's own day is, is Claude's default |
| Migration | none |
| Amends | ADR-0372 #1, ADR-0405 #4 (which documents a refresh offers) |

## Context

A refresh listed everything posted after the balance a count is compared with. A count compared with
12-25 and looked at on 12-28 listed some 540 till sales and every receipt and movement of three days,
and the few documents that do belong to 12-25 had to be found among them. The ledger dates a row by
its posting (ADR-0372), so the day a document belongs to has to be read from the document.

## Decision

1. A refresh offers, and the server takes, only documents whose **own day** is on or before the day the
   count is compared with: its `balance_date`, or the day the product was first counted when it has none.
2. The own day is
   - a receipt: its delivery note's date, or the day it was posted if that is earlier or the note has
     none; goods it awaited (ADR-0421) count on the day they arrived;
   - an issue: the day written on it; of a correction, on the issue it corrects;
   - a till sale: the day the till sold it;
   - opening stock and its correction: the warehouse's first day, as it was held from the start;
   - anything else: the first day it moved the warehouse. A correction inside a document so keeps the
     document's day, and a transfer made to correct another (ADR-0314), or to take back a cancelled
     move (ADR-0425), has that one's day.
3. A count with a day still ticks nothing by itself (ADR-0405 #4); one tick at the head of the list
   takes all. The list shows each document's own day, with the time it was posted below it.
4. The «later change» columns and the product report still show every movement since.

## Consequences

- A receipt entered later without a note date has the day it was entered: write the note's date on it
  («Засах») and it appears.
- A transfer done on the day but entered later has the day it was entered and is not offered: Bto has
  no other day for it.
- A receipt whose note is dated before the count's day is offered although its goods may have come
  after the shelves were counted; that is why it is ticked by hand.

## Related

ADR-0314, ADR-0372, ADR-0405, ADR-0407, ADR-0421, ADR-0425, docs/modules/inventory.md.
