# ADR-0290: QPay at the supermarket till only

|            |                                                                                                                                       |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Status     | Accepted                                                                                                                              |
| Date       | 2026-12-05                                                                                                                            |
| Deciders   | Owner (2026-12-05, on a decision card: «Зөвхөн посонд»), Claude                                                                       |
| Supersedes | ADR-0080 #1 and #8 for the supermarket till only; ADR-0080 #2–#7 stand, and ADR-0080 stands everywhere else (the customer app, drivers, the office) |
| Relates    | ADR-0018 (QPay Merchant v2, callback-then-check), ADR-0064 (the till's tenders), ADR-0111 (payment types), ADR-0188 (the published api name), ADR-0208 (card terminal charges attach to a sale) |

## Context

ADR-0080 dropped QPay from the whole system on 2026-10-18 and said that a later need for a QR rail,
for example at the supermarket, would be a new ADR. On 2026-12-05 the owner brought QPay.mn's
Merchant v2 documents (the API sheet and the Postman collection, with sandbox access) and chose,
on a decision card, QPay at the supermarket till only: not in the customer app «Bto300», not for
drivers.

QPay's rules for a merchant: a token is asked for rarely and kept until it expires (then refreshed);
an invoice is made per payment and gives a QR text and links to the bank apps; QPay calls the
merchant's `callback_url` when it is paid, and the merchant then asks `payment/check`; polling
`payment/check` on a timer is forbidden — it is asked after the callback or when a person asks.

## Decision

1. **A payment type of kind `QPAY`** (`PAYMENT_TYPE_KINDS`), at most one active, set up on
   «Пос → Төлбөрийн хэлбэрүүд» and offered per till like any type (ADR-0289). Its tenders are tender
   kind `TRANSFER` (no new tender kind) named by the type and by the QPay invoice
   (`qpayClientId`); the books and the shift treat it as a bank transfer, and e-Barimt gets
   `BANK_TRANSFER` (TODO-VERIFY with the accountant: whether the tax office wants
   `BANK_TRANSFER_QPAY`; a later change only adds the code to the edge's mapping). The till's
   snapshot carries the type as `{ kind: 'TRANSFER', qpay: true }`.
2. **Only the centre talks to QPay** (`apps/api/src/integrations/qpay`, plain `fetch`, the token
   kept in memory until a minute before it expires, then refreshed; called only from
   `PosQpayFlowService`, never inside a transaction). Its credentials are api env (`QPAY_*`,
   architecture §10.2); any of them empty means QPay is off and the till says so
   (`QPAY_DISABLED`). The edge has no QPay credentials and relays the kiosk's calls to the centre
   over its edge token; the kiosk asks only its edge.
3. **The invoice** (`pos_qpay_invoices`, owned by pos): made per payment attempt, idempotent on the
   kiosk's `clientId`, of exactly the row's amount, with an ASCII sender number from the till's id
   and a random, unguessable callback path. Statuses `PENDING`, `PAID`, `CANCELLED`, `FAILED`.
4. **PAID only from `payment/check`.** QPay's callback
   (`GET|POST /api/v1/pos/qpay/callback/:token`, public, hidden from the OpenAPI) answers
   `SUCCESS` at once, reads nothing from the call, and starts one `payment/check`; the invoice is
   PAID only when the PAID rows of that check add up to at least its amount. An unknown token is a
   bare 404. The cashier's «Шалгах» asks once, at most every 5 s per invoice; the kiosk's 2-second
   poll reads the centre's row and never reaches QPay. The rule that nothing is marked paid from a
   callback (CLAUDE.md, SPEC §6.12 #1) stands.
5. **«Цуцлах»** checks once more and then cancels an unpaid invoice at QPay; a paid one cannot be
   cancelled: the cashier completes the sale with it, or the money is returned in QPay's merchant
   portal and told to the accountant (Bto records no QPay refund).
6. **One invoice pays one sale.** The edge accepts a QPay tender only when the centre says the
   invoice is PAID, of the tender's amount, and not used by another sale (online only: offline is
   refused with `POS_QPAY_OFFLINE`), and claims it in its own table `edge_qpay_uses` inside the
   sale's transaction; the centre marks `used_by_sale_client_id` when it accepts the sale and
   REJECTs a second sale naming the same invoice (`POS_QPAY_INVOICE_USED`).
7. **A new outside caller** on the already published name (ADR-0188): QPay's servers call the
   callback path on `https://app.puljika.site`. Nothing else is published. If Cloudflare's country
   rule (`STORE_PUBLIC_COUNTRIES`) refuses QPay's calls, that one path is exempted like the
   Facebook webhook; «Шалгах» works either way.

## Alternatives considered

| Alternative                                         | Why rejected                                                                                     |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| A new tender kind `QPAY`                            | Every report, the shift close, the books and the e-Barimt mapping would need a new branch; QPay's money arrives as a bank transfer. |
| The edge talks to QPay itself                       | QPay's secret would sit on the till server, and QPay needs the internet anyway.                  |
| Mark PAID from QPay's callback                      | The callback is unauthenticated; ADR-0018's callback-then-check and SPEC §6.12 #1 forbid it.      |
| Poll `payment/check` every few seconds              | QPay forbids it; the kiosk polls the centre's row instead.                                       |
| A pg-boss job for the callback's check              | The worker has no QPay credentials; the cashier's «Шалгах» covers a lost in-process check.        |

## Consequences

**Positive.** Customers can pay by any bank app's QR at the till; the payment confirms itself
without the cashier reading the customer's phone.

**Negative.** QPay's fee (about 1 %) and its net settlement are for the accountant to match
(TODO-VERIFY); a QPay sale needs the centre and the internet; a paid invoice no sale used is
refunded by hand in QPay's portal.

**Follow-ups.** The production merchant contract and credentials (the owner); the accountant's
answers on `BANK_TRANSFER_QPAY` and on booking QPay's fee.

## Related

ADR-0018, ADR-0064, ADR-0080, ADR-0111, ADR-0188, ADR-0208, ADR-0289, `docs/modules/pos.md`,
`docs/architecture.md` §9.2, §10.2.
