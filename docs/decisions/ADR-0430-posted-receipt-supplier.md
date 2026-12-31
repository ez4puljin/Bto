# ADR-0430 The supplier of a posted receipt is corrected in place

Status: Accepted, 2026-12-31. Extends ADR-0336 and ADR-0419.

## Context

Owner, 2026-12-31: «баталсан орлого нийлүүлэгч солих боломжтой болго». A receipt entered under the wrong supplier could only be deleted and typed again; a priced one had already put its bill on the wrong supplier's 310101 balance. The owner's standing rule for warehouse documents (2026-12-11): the document itself is edited, its own history says who changed what, no correction document is shown.

## Decision

1. `POST /receipts/:id/revise` takes `supplierId`. Whoever may edit a posted receipt (`inventory.receipts.manage`) may change it, priced or not, together with the other corrections of the same edit; the reason is required as always. The new supplier must be active. The history gets a change of kind `SUPPLIER` with both names and codes.
2. The goods, the stock ledger and the sale prices do not move. The receipt's products are linked to the new supplier; the old supplier's links stay. A supermarket delivery made from the receipt follows it. A purchase order keeps the supplier it was ordered from.
3. A priced receipt's documents in the books (`BTO/GOODS_RECEIPT/<id>`, `BTO/RECEIPT_RECOST/<id>:…`) move to the other supplier's party through `FinReparty` (migration `0267_receipt_supplier_changed`, functions only): the party on the lines and open items and the supplier's name in the descriptions. Nothing is reversed, no amount, account, date or number changes. The door is `fin.reparty_documents`, `SECURITY DEFINER`, transaction flag `bto.reparty`, the pattern of ADR-0419's redate.
4. The receipt is then costed again at the same prices with the new supplier's VAT status and contract discount (ADR-0428): the old supplier's agreement leaves, the new one's is chosen as at a first costing. Who confirmed the prices, and when, stays.
5. Refused: `RECEIPT_SUPPLIER_SETTLED` when the receipt's payable was ever paired with a payment or a return, an undone pairing included, because an allocation stands on one party; `RECEIPT_SUPPLIER_PERIOD_CLOSED` when a document lies in a month that is not open. A payment that was not paired stays on the supplier it was made to.

## Consequences

- The party report and the supplier's page show the receipt under the new supplier on its own date, as if it had been entered so; the trace is the receipt's history and the audit row.
- A receipt whose payable is already settled needs its pairing resolved by the accountant first; one paired and unpaired cannot be moved this way.
