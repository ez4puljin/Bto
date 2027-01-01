# ADR-0435: The opening tie-out corrects a party Erkhet settled to zero, and never cancels Bto's own documents

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-31 |
| Deciders | Owner (2026-12-31 «энэ харилцагчийн эрхэт дээрхи эцсийн үлд bto системтэй таарахгүй байна», customer 20316), Claude (a project thread: the cause and the rule) |
| Related | Amends ADR-0297 #2 (what is compared); ADR-0370 (the stock tie-out, which already compares only the opening) |

## Context

The nightly tie-out (ADR-0297) keeps Bto's balances of 2026-12-06 equal to Erkhet's. Two faults were found on 2026-12-31.

1. **A party Erkhet settled to zero was never corrected.** Erkhet's «Авлага өглөг» leaves out a party with no balance. The run looked up customer and supplier ids only for the codes in that report, so a party Bto still held was `NO_PARTY`: shown, never posted. Eleven balances stood like this, some since 2026-12-08.
2. **Bto's own documents were cancelled.** Bto's side was every line dated up to the day. A receipt entered after the go-live with its padaan's date (2026-12-04 … 06) is a payable of Bto's that Erkhet never had; the run saw it as a difference and posted its opposite the next night. The payables of ten receipts at nine suppliers were taken out this way or, for the one of point 1, would have been.

## Decision

1. The ids are looked up for Erkhet's parties and for every party Bto holds on the account (`tieOutPartyCodes`). `NO_PARTY` is left for a code Bto really does not have.
2. Bto's side is what its `OPENING` documents hold on the day (the import and the earlier corrections), not every line dated up to it (`tieOutFacts(…, { openingOnly: true })`). A document of Bto's own is Bto's, whatever its date.
3. The first run after this change undoes the earlier cancellations by itself: Erkhet − opening is exactly what they took out. Nothing is reversed by hand, no migration.
4. «Авлага, өглөгийн гүйлгээ» goes on showing Bto's whole balance of the day beside Erkhet's: a supplier with such a receipt differs there by the receipt.

## Consequences

- Bto's balance of 2026-12-06 in the reports is Erkhet's closing plus Bto's own documents dated on or before that day.
- A document entered in both systems with a day up to 2026-12-06 is counted twice. Nobody enters the same document in both since the go-live; if it happens, one of the two is deleted.

## Alternatives considered

| Alternative | Why rejected |
|---|---|
| Correct the eleven balances by hand | The next party that Erkhet settles to zero would stand again |
| Move the receipts' dates after the opening | Loses the padaan's date, and the next late receipt is cancelled again |
