# ADR-0285: The phone line takes an unrecognised caller's order on a guest customer

|           |                                                                                       |
| --------- | ------------------------------------------------------------------------------------- |
| Status    | Accepted                                                                              |
| Date      | 2026-12-04                                                                            |
| Deciders  | Owner (2026-12-04: «Бүртгэлгүй дугаар байсан захиалга бүрэн авч үүсгэж, ажилтан эргэж холбогдож баталгаажуулдаг байна … Самбар руу илгээдэг байх хэрэгтэй»), Claude |
| Relates   | ADR-0232 #4 (an order belongs to a recognised caller's call; changed here), ADR-0180 (the order's «Мэдээлэл») |

## Context

ADR-0232 #4 let only a recognised store order by phone: any other number left a callback. On the
owner's own line most callers ring from numbers Bto does not hold yet, so the AI listened to a
whole order and then said it could not take it; staff had to ask everything again.

## Decision

1. **A guest customer per line** (`phone_lines.guest_customer_id`, migration 0154, nullable, set in
   the line's dialog by `phone.lines.manage`; an ACTIVE customer). Null keeps ADR-0232 #4: an
   unrecognised caller leaves a callback and no order.
2. **With a guest customer set**, the call carries the dynamic variable `guest_orders = true` and an
   unrecognised caller's `quote` and `place_order` are served: the quote answers its lines with
   `prices: false` and no amount (a stranger still hears no price), «no order without yes» holds as
   for a store, and the order is a DRAFT on the PHONE_AI stage **on the guest customer**, PICKUP,
   without an address, with the caller's number as its contact phone. It reserves nothing and
   passes no credit check, like every phone draft.
3. **Staff name the real customer** when they ring back: the order's «Мэдээлэл» (ADR-0180,
   `changeParty`) replaces the guest customer; lines are edited on the draft as usual, then it is
   confirmed. Nothing new was built for this.
4. The call itself stays an unrecognised caller's (`phone_calls.customer_id` null) with its order:
   the check `phone_calls_order_customer` is dropped. `order_status` stays refused for a stranger.
5. The agent no longer tells such a caller that the number is unregistered; it says staff will
   ring back to confirm.

## Consequences

- Draft orders of people Bto does not know appear on the board under one customer's name; the
  contact phone and the call (its transcript) say who to ring. A draft nobody confirms is
  cancelled like any other.
- Reports by customer show nothing of these until staff name the customer, because a draft is not
  a sale.
- A prank caller can leave drafts; the line's working hours and the «тийм» rule are the only
  brakes. Clearing the line's guest customer switches this off at once.
