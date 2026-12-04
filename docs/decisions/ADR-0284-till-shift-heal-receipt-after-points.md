# ADR-0284: A till heals a shift the centre forgot; the e-Barimt is for what the customer pays after bonus points and vouchers

|           |                                                                                                   |
| --------- | ------------------------------------------------------------------------------------------------- |
| Status    | Accepted                                                                                          |
| Date      | 2026-12-04                                                                                        |
| Deciders  | Owner (2026-12-04: «Төв дээр ээлж байхгүй мөртлөө касс дээр ээлж ажиллаж байдаг алдаа дахиж гаргахгүй болго», «ваучер болон оноо хасагдаад төлөх дүнгээр нөат баримт дүн гардаг байх ёстой»), Claude |
| Relates   | ADR-0063 #4 (the outbox), ADR-0140 (replaying a refused document), ADR-0269 (clearing the centre's transactions), ADR-0065 (the till's e-Barimt), ADR-0110 (partner vouchers), ADR-0112 #12 (points on the receipt, superseded here) |

## Context

On 2026-12-01 the centre's transactions were cleared (ADR-0269) while the till К1 still had the
shift it opened on 2026-11-17. The till kept selling in it; the centre, which no longer knew the
shift, refused the next sale (`POS_SHIFT_STATE_INVALID`, `status: MISSING`) and its receipt
status (`NOT_FOUND`). The sale's stock and money never reached the centre, and nothing told the
cashier. The e-Barimt of the sale was issued.

The owner also wants the till's e-Barimt to show what the customer pays: bonus points (and, as
first said, partner vouchers) taken off, not sent as cash (ADR-0112 #12).

## Decision

1. **The edge heals a missing shift.** When the centre refuses a SALE, RETURN, VOID or
   SHIFT_CLOSED with `POS_SHIFT_STATE_INVALID` and `params.status = MISSING`, the edge puts the
   shift's own SHIFT_OPENED outbox row back to PENDING (its earlier `seq` sends it first; the
   centre answers DUPLICATE if it has it) and the refused row too, in the same transaction as the
   answer. A RECEIPT_STATUS refused while its sale is pending again goes again too. At most
   `SHIFT_HEAL_LIMIT` (5) tries per row; after that it stays REJECTED for the admin. At start the
   edge does the same for rows an older edge left REJECTED with that code.
2. **The centre closes the refusal it logged** (`pos_sync_rejections.replayed_at`, `replayed_by`
   null) when the same node's document of the same kind and client id is later applied.
3. **Clearing refuses an open till.** `deploy/store/reset-transactions.sh --yes` stops when the
   till server has an open shift or an unsent document.
4. **Points come off the receipt.** A till sale's receipt is for the total less what bonus points
   (and partner vouchers, #5) paid: each line and its VAT brought down in proportion (`scaleLines`, money to 2 places, the
   last line taking the rounding); its payments are cash, card and transfer. A partial return's
   replacement keeps the same share of the sale. A sale paid wholly by points gets no receipt.
5. **Partner vouchers come off the same way** (owner 2026-12-04, asked whether a partner's later
   payment of the face value makes that part revenue: «Ваучер ч гэсэн мөн адил»).
   `VOUCHERS_OFF_RECEIPT` (true) is the one switch; off, a voucher would stay on the receipt as a
   payment under `VOUCHER_PAYMENT_CODE`. TODO-VERIFY with the accountant how the partner's payment
   is reported.

## Consequences

- A shift the centre forgot no longer blocks the till's sales from reaching the centre; the
  2026-12-04 sale refused on live goes in after the edge restarts with this change.
- The books still credit sales and VAT at the full price for points and vouchers (ADR-0110,
  ADR-0112); the VAT reported through e-Barimt is lower by their share. The accountant reconciles the two.
- Sales the centre applied before it was cleared are not sent again (they were SENT).
