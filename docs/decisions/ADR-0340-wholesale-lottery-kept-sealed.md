# ADR-0340: A wholesale receipt's lottery and QR are kept sealed so every print carries them

|            |                                                                                                   |
| ---------- | ------------------------------------------------------------------------------------------------- |
| Status     | Accepted |
| Date       | 2026-12-11                                                                                        |
| Deciders   | Owner (2026-12-11: «бүгд сугалаатай хэвлэх боломжтой байх» on `/finance/ebarimt-receipts`; then, on a decision card offering a reissue, storing, or no change, «Сугалааг санд хадгалах»), Claude |
| Amends     | ADR-0185 #6, ADR-0017 («never persisted»), CLAUDE.md NEVER (e-Barimt lottery/qrData) — for the wholesale receipts only |
| Keeps      | ADR-0299 and ADR-0065 #4 for the tills (memory only); no lottery or QR data in the clear in any table, audit row, log or api answer other than the print's |

## Context

A wholesale receipt's lottery and QR data reached the centre's memory once (`ReceiptSecretsCache`,
30 minutes, one print); every later print, and every print after a restart (any deploy), was a copy
(«ХУУЛБАР») a citizen cannot register. The owner asked for every receipt on the list to print with
its lottery. PosAPI 3.0 has no call that returns an issued receipt (only `POST`/`DELETE /rest/receipt`,
`/rest/info`, `/rest/sendData`), so a lottery not kept is gone. The tax authority's vendor obligation
«QR код хадгалахгүй» (architecture §9.1) is why it was never kept; the owner was told so and chose
to keep it, over a cancel-and-reissue alternative and over no change.

## Decision

1. `ebarimt_receipts.print_secrets_sealed` (migration `0192`, text, nullable): the lottery and the QR
   data of an issued receipt as one value sealed with AES-256-GCM under `ERKHET_KEY_SECRET` (the
   settings' sealing secret, ADR-0203), bound to its column by the context
   `ebarimt_receipts.print_secrets_sealed` (`ReceiptSecretsSealer`). A database backup alone does
   not reveal them.
2. `EbarimtRelayService.result` seals them after the ISSUED result commits, onto the row only while
   it is CONFIRMED with that ДДТД. Without the secret set they go to the memory cache as before.
3. `POST /ebarimt/receipts/:id/print` carries them on **every** print while the row's value opens;
   otherwise the one print from memory; otherwise a copy. `printable` on the list says so.
4. A cancelled receipt (`CANCELLED` by PosAPI or recorded by hand) has the value emptied.
5. Receipts issued before this decision stay copies: their lotteries were never kept.
6. The tills are unchanged (ADR-0299): their lottery stays in the edge's memory for the shift.

## Consequences

**Positive.** Any wholesale B2C receipt issued from now on can be reprinted for a customer with a
lottery and QR they can register, after any restart.

**Negative.** It departs from the tax authority's vendor rule «QR код хадгалахгүй» at the owner's
choice; whoever can read `finance.read` can print a receipt's lottery again and again. Rotating
`ERKHET_KEY_SECRET` turns earlier receipts into copies. The integrity and integration tests now
assert the values are absent *in the clear* and present sealed.
