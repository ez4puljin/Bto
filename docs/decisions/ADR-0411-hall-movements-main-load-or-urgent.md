# ADR-0411: a hall movement is sent as the main load or urgent, and its papers print by themselves

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-27 |
| Decider | Owner (2026-12-27 «Заалны хөдөлгөөн 2 төрлөөр аппаас илгээгддэг байх. Үндсэн ачилт болон Яаралтайгаар. … яаралтайгаар илгээсэн бол тухайн захиалгын бэлдэх падаан шууд агуулах бүрийн принтер дээр хэвлэгддэг байх. Харин Үндсэн ачилт бол худалдагч захиалга дээр хүлээгдэж байна»; «Хөдөлгөөний баримтын агуулах тус бүр бэлтгэсэн бол шууд автоматаар Агуулахын ахлахын PC дээр шууд хэвлэгддэг байх. Эсвэл яаралтай захиалга нь … тухайн агуулах нь өөрөө падаанаа хэвлэдэг»; «агуулах ахлах процесс хянадаг байна. Хэрэв аль нэг агуулахын pc ажиллахгүй үед өөрийн printer агуулах тус бүрээр хэвлэх боломжтой»); the minute before a paper counts as missing and the barcode on the movement document are Claude's defaults |
| Migration | `0258_transfer_papers` (only adds) |
| Amends | ADR-0409 (what urgent does to a hall movement), ADR-0410 (a warehouse's printer also prints without anyone asking), ADR-0399 (an urgent movement's card starts at the printed stage) |

## Context

- A hall's seller who needed goods now sent the order, went to the lead for one long pick list, walked it round the warehouses, waited, and went back to the lead for the movement document.
- Sellers wrote «яаралтай» in the order's note; ADR-0409 gave the order a mark, which only sorted it.

## Decision

1. **The staff app sends a hall movement (an order of a TRANSFER pipeline) as «Үндсэн ачилт» or «Яаралтай».** It is the order's `urgent` mark; there is no second field. The main load stays on the board's stage as before.
2. **An urgent movement is confirmed as it is sent.** Its card goes to the pipeline's printed stage (ADR-0399), else to the first stage ahead that prints pick lists, else to the one that confirms; only over NONE, CONFIRM and PICK stages. Every warehouse of the order is asked for its pick list. All of it is one transaction with the order.
3. **A movement document per warehouse.** When a part of a hall movement is confirmed, the document of that part (what was prepared, from which warehouse to which hall, two signatures, the door lock's barcode of ADR-0381) is asked for: on the warehouse's own printer when the order is urgent, on the lead's PC otherwise.
4. **A paper is a row** (`transfer_papers`): the order, the warehouse, the kind (PICK_LIST, MOVEMENT) and where it goes (WAREHOUSE, LEAD). Sales asks through the hook `TRANSFER_PAPER_PRINTER`; the job `printing.transferPapers` claims each row once and queues the slip. A part opened and confirmed again calls for a new paper and closes the old one.
5. **What a warehouse's printer did not print falls to the lead**: no printer, not answering, a failed job, or nothing after a minute. No paper is lost, and none prints by itself twice: a PC takes a paper before it prints it.
6. **The lead follows every paper** on «Бэлтгэлийн хяналт» (`sales.boards.overview`): where it was printed or why not, a press to print a warehouse's papers or any one of them, also one already printed. The switch «Энэ компьютер автоматаар хэвлэнэ» is kept on that PC and prints what waits by itself, whichever page is open. Without it a strip above the boards says what waits.
7. **The move to the hall stays a person's press.** The papers move no stock.

## Consequences

- The browser of the lead's PC opens its print window for each paper unless Chrome was started with `--kiosk-printing`.
- A paper is listed for 48 hours and while its order is open: a pick list until its part is prepared, a movement document until the goods are moved.
- An app of an earlier version sends the urgent mark too, so its urgent movements print as well.
- A pipeline whose stage prints movement documents on a move (ADR-0143) still does; the lead can switch that off in «Самбарын тохиргоо».
- Code 128 moved from the web to `@tugeel/shared/gtin`: the api draws it now too.

## Related

ADR-0143, ADR-0226, ADR-0381, ADR-0399, ADR-0404, ADR-0409, ADR-0410; `docs/modules/printing.md`, `docs/modules/sales.md`.
