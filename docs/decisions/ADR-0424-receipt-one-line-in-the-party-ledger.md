# ADR-0424: a goods receipt is one line of the party ledger, at what it came to

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-28 |
| Decider | Owner (2026-12-28 «падааны засвар харагддаггүй байх. Засварын өөрчлөлтийг падааны хуудас руу орж хардаг байх. Анхны үнэ биш одоогийн засвар хийгдээд эцсийн дүнгүүд нь харагддаг байх нь зөв»); #2 and #4 are Claude's defaults |
| Migration | none |
| Amends | ADR-0133 (the turnover of «Авлага өглөгийн тайлан»), the report's receipt rows of 2026-12-15 and 2026-12-17 |

## Context

The books keep a receipt's bill as it was first priced, its discount as a debit beside it (ADR-0236)
and every later correction as an entry of its own (`RECEIPT_RECOST/<id>:<version>`). «Авлага өглөгийн
тайлан» listed them all: a receipt corrected three times took six rows in three looks, and one with a
discount looked different from one without.

## Decision

1. The report shows a receipt once per account and party, at the net of its bill, its discounts and
   its corrections dated in the period, on the bill's date. Its corrections are read on the receipt:
   «Засварын түүх» and a new card «Падааны дүнгийн өөрчлөлт», the amount after each costing that
   changed it, with who and when (`GET /receipts/:id/costing` `payableHistory`; cost holders only).
2. The debit and credit of the rows above count the same way (`FinLedgerFilter.netted`), so the lines
   add up to them. **Opening, closing and debit less credit are the ledger's to the tögrög; the
   turnover's two sides are each smaller than the trial balance's by what the discounts and the
   corrections took back.** The books do not change.
3. A discount is said in the row's text («хөнгөлөлт 155,960.00»): the receipt's discounts as they
   stand now. Its breakdown by kind is on the receipt; `GET /finance/reports/ledger/receipt-discounts`
   is gone.
4. A receipt corrected to nothing for a party (it went to another supplier) leaves no row; one its
   discounts took to zero stays at 0. A correction dated in the period of a receipt billed before it
   is one row «Орлогын өртгийн засвар» with the receipt's number.
5. Screen, print and Excel are the same paper, so all three change together. The running balance runs
   over the rows shown.

## Consequences

Someone tying the report's turnover to «Гүйлгээ баланс» finds that difference on 310101 and ties the
balances instead. «Нийлүүлэгчийн тооцоо» and the journal still list every entry.
