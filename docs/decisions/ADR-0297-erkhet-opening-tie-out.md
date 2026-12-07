# ADR-0297: The opening balances follow Erkhet's closing balances of 2026-12-06, per account and party, every night

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-07 |
| Decider | Owner (2026-12-07 03:27 UB «Дансны үлдэгдэл 2026/12/06 эцсийн үлдэгдлээр тохируул. Bto-д байхгүй дансны үлдэгдэл оруулах шаардлагагүй»; 03:30 «… bto-д 2026/12/06 огноогоор таарч байгааг шалгадаг болго. Эрхэт дээр өмнөх огноогоор өөрчлөлт хийсэн байвал bto шалгаад bto-д 2026/12/06 огноогоор өөрчлөлтийг шинэчилдэг байх»; 03:40 «… харилцагч, нийлүүлэгч бүрээр орно. Зөрөхгүй байх ёстой»; 03:45 «150101 хамаагүй ээ. Өөрийнхөөрөө шийд») |

Builds on ADR-0102 (the opening import), ADR-0203 (the Erkhet check) and ADR-0219 (the copy of Erkhet's receivable and payable transactions, which stays off: it would count twice beside this opening).

## Context

Bto went into real use on 2026-12-07 with books that start from Erkhet's closing balances of 2026-12-06, loaded once as FIN_OPENING import #8 (Ж-20261206-0003; every account and 974 party balances agreed). Erkhet stays in use beside Bto for a while, and its people still post into earlier days. The owner wants Bto's 12-06 balances to keep following Erkhet's, per customer and supplier, with no difference left.

Erkhet has no API. Its «Гүйлгээ баланс» (`main-journal/report/generate`, `report_kind=tb`) and «Авлага өглөг» (`debt/report/generate`, `get_kind=account_customer`) are forms whose «Тайлан авах» POST answers an HTML table and changes nothing; each takes two to three minutes for the whole history.

## Decision

1. **A tie-out run** (`erkhet_opening_runs`, job `erkhet.opening`) signs in with the saved Erkhet account, asks the two reports for the opening day (`erkhet_settings.opening_date`, default `2026-12-06`), and holds Bto's books of that day (`FinReports.accountPartyBalances`, source BTO, lines dated up to it) against them. These two report forms are the only POSTs Bto sends Erkhet besides the sign-in; both are read-only.
2. **What is compared** (`erkhet-opening-plan.ts`): every account of Erkhet's trial balance. A customer or supplier account (control RECEIVABLE / ADVANCE_RECEIVED, PAYABLE / ADVANCE_PAID) per party, by code: Erkhet's parties, the cents by which they miss Erkhet's own account given to the largest. Every other account as a whole; a money account through its money account. Not compared: the inventory account (150101 follows Bto's stock, the owner), the opening offset account (390101, which takes what corrections move and Erkhet's own imbalance) and the Erkhet copies' clearing account. An Erkhet account Bto's chart lacks is counted as `NO_ACCOUNT`, never posted; a party code Bto has no customer or supplier for is `NO_PARTY`, shown, never posted.
3. **Correcting.** A run that corrects posts Erkhet − Bto of every difference as FIN.OPENING documents dated the opening day (`FinanceImportsService.postTieOutInTx`, source FIN, key `erkhet-tieout:<run>:<n>`, up to 499 lines each, balanced on 390101), in the name of a staff member: «Шалгаад засах» names the person who pressed it as the night's poster. A run that finds nothing posts nothing.
4. **Every night at 05:20** (`erkhet.openingNightly`, after the 04:40 check and its full sync, before the store opens) once a person started the tie-out and the night's switch of «Эрхэт тулгалт» is on; it corrects when «Шөнийн шалгалт зөрүүг засна» is on. A run that cannot read Erkhet, finds Erkhet's parties more than 1 ₮ off its own account, or is refused by the books stops with its reason and posts nothing.
5. **Stock is not part of it.** Stock documents are dated today and cannot be backdated; a stock tie-out with Erkhet's 12-06 stock per location is a later step.

## Consequences

The 12-06 balances stay equal to Erkhet's without anyone retyping them; a correction shows on «Санхүү → Эрхэт тулгалт → Эхний үлдэгдлийн тулгалт» with its document numbers and every difference. Because the corrections are dated 12-06, every report after that day moves with them. A closed 12-06 period refuses the correction (`POSTING_REFUSED`). When Bto's books replace Erkhet for good, the night's switch is turned off and this ADR superseded. Migration `0160_erkhet_opening_tieout` (additive).

## Related

ADR-0102, ADR-0203, ADR-0219, ADR-0277, `docs/modules/erkhet.md`.
