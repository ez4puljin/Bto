# ADR-0299: A till reprints every receipt of its open shift with the lottery and the QR

|            |                                                                                                   |
| ---------- | ------------------------------------------------------------------------------------------------- |
| Status     | Accepted |
| Date       | 2026-12-07                                                                                        |
| Deciders   | Owner (2026-12-07, on a decision card: «Ээлжийн дотор бүгд»; asked «Борлуулалтын түүхээр дахин баримт хэвлэхдээ өмнө гарсан НӨАТ-ийн мэдээлэлтэй нь хэвлэгддэг болго»), Claude |
| Amends     | ADR-0065 #4 and #6 (which receipts reprint with the lottery and the QR)                            |
| Keeps      | ADR-0065 #4's memory-only rule, ADR-0022, CLAUDE.md NEVER (no lottery or QR in a database, a file or a log) |

## Context

ADR-0065 #4 let only the till's last receipt reprint with its lottery and QR; any other reprint,
from «Борлуулалтын түүх» too, was a copy («ХУУЛБАР») with the ДДТД, the buyer, the lines and the VAT
but without the lottery and the QR. A customer who comes back for a receipt they lost after the
next sale could not get one they can register. The owner asked for the reprint to carry the e-Barimt
facts it had. Storing the lottery and the QR would break CLAUDE.md NEVER, ADR-0022 and the tax
authority's integration rule «QR код хадгалахгүй», so the reach is widened inside memory instead.

## Decision

1. `PrintableCache` keeps the lottery and the QR of **every receipt a till issued in its open
   shift**, in the edge process's memory only, keyed by till and sale; at most 3,000 per till
   (the oldest dropped first, a copy then).
2. A print of a receipt of that till's open shift (right after the sale, «Дахин хэвлэх», or
   «Борлуулалтын түүх») carries them, as often as the cashier asks; another till gets a copy.
3. A late receipt is still offered once in «e-Баримт» (its first print, at any till); after it,
   it reprints with them at its own till like the others.
4. The shift's close, or a restart of the edge (an update included), forgets them: every reprint
   after it is a copy, as before.

## Consequences

**Positive.** A customer who comes back the same shift gets a full receipt they can register.
Nothing new is stored; the test scanning both databases for the lottery and the QR stands.

**Negative.** A cashier can reprint any unclaimed receipt of the shift with its lottery; the risk
is bounded to the shift and is what the owner accepted. An update during the day ends the window
early for the receipts before it.
