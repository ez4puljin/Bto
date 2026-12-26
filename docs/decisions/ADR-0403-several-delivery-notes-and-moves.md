# ADR-0403: Several delivery notes of a supplier in a receiving day, ticked moves, the archive and who enters a hall

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-26 |
| Deciders | Owner (2026-12-26 «Нэг нийлүүлэгч олон падаанаар бараа өгөхөд … олон үүсгэх боломжтой болгох … маш хялбар байх. Бараануудыг check*лэж өөр тулгалт руу шилжүүлэх эсвэл өөр падаан руу хийх», «Үндсэн заалны худалдагч нар Заалны архи байршил дээр үүсгэсэн хүлээн авалт руу орох боломжгүй байх», «Хаагдсан хүлээн авалтыг архив хийх») |
| Amends | ADR-0307 #2 (one OPEN note per supplier per day) |

## Context

A receiving day merged everything one supplier brought into one note, while the supplier hands over several papers. On live no seller has a warehouse scope, so every seller entered every hall's day, and the sellers of «Үндсэн заал» received goods in a day of «Заалны архи». A warehouse scope would have kept them out, but it also limits every other document they write.

## Decision

1. **A supplier may have several notes in a day.** The unique index on (day, supplier) is dropped; the one OPEN supplier-less group stays unique. Each note is matched by itself and posts its own receipt. Notes are numbered 1, 2, … in the order they were made and only when there are several; `supplier_doc_no` carries the paper's own number.
2. **Sellers do nothing new.** A scan goes to the note where the product already is, else to the supplier's oldest OPEN note that holds goods. Only the organizer (`…approve`) opens another note and moves goods.
3. **Ticked lines** of one OPEN note move together (`:id/move-lines`): to an OPEN note, or to a new one of the same or another supplier, in this day or another open day. All or none: a product already on the target note is refused by name (`STORE_RECEIVING_PRODUCT_TAKEN`), quantities are never added up silently. A move is no correction of the seller; the earlier corrections of a line follow it.
4. **Whole notes** move to another open day, or to one opened for them (`:id/move-notes`), and take its hall. A matched note stays: its goods are booked, and «Засах» of the receipt moves those (ADR-0336 #6).
5. **The archive**: a CLOSED or CANCELLED day gets `archived_at`, leaves the everyday list and shows under «Архив»; it can be taken back. Nothing else about it changes.
6. **Positions per hall** (`store_receiving_hall_roles`): a hall with positions named takes only sellers holding one of them, for reading and writing (`STORE_RECEIVING_OTHER_HALL`); a hall with none is open to every seller. Organizers and holders of the price-alert or cost rights pass everywhere. The warehouse scope still applies beside it.
7. **The price review stays with the day**: `GET /pricing/reviews/receiving-days` says for each matched note whether the accountant checked the prices, how many are reviewed and wait, by whom and when. It holds no price.

## Consequences

Migration `0251_receiving_notes`: adds two columns, a CHECK and a table, drops one index; the version before it keeps working on it. After the deploy the owner names the positions of «Заалны архи» once («Байршлын эрх»); until then nothing is restricted. The staff app shows the note's number with its next APK.

Tests: `store-receiving-batches.int-spec.ts`, `receivings-page.test.tsx`.

## Related

ADR-0027, ADR-0272, ADR-0307, ADR-0336, ADR-0368, ADR-0384, ADR-0392.
