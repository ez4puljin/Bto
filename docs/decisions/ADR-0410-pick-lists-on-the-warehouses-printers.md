# ADR-0410: an 80 mm pick list prints on each warehouse's own printer, and the lead sees how the printers stand

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-27 |
| Decider | Owner (2026-12-27 «Самбарын захиалга бэлдэх падаан 80мм хэвлэхэд агуулахын нярав бүрийн 80мм printer Дээр тухайн агуулахын бэлдэх падаан хэвлэгддэг тохиргоо нэм. Агуулахын няравын 80mm printer системд таниулдаг powershell command бэлдэж өгөөрэй. Агуулахын ахлахын дэлгэц дээр агуулахын 80mm холболт хэвийн зэрэг нь харагддаг байх»); what happens without a printer, and the door barcode, are Claude's defaults, told to the owner |
| Migration | `0257_warehouse_printers` (only adds) |
| Amends | ADR-0226 (the print stations also take picking slips), ADR-0404 (an 80 mm pick list first tries the warehouses' printers) |

## Context

- More than a third of the orders reaching the pick-list stage hold goods of two to four warehouses. The 80 mm list came out of one printer, was torn by warehouse and carried.
- Bto already reaches an 80 mm printer without a browser: the print stations and the Windows bridge of the price labels.

## Decision

1. **A warehouse has at most one printer; a printer may serve several warehouses** (`print_station_warehouses`, the warehouse is the key). «Систем → Принтер» sets it; naming a warehouse on another printer moves it.
2. **The trigger is the paper.** Every 80 mm pick list asked for on the web (an order, ticked orders, a stage move, a batch's sheets) goes to `POST /printing/pick-lists`. A4 and the sales documents print as before.
3. **The server draws one slip per order and warehouse** from the pipeline's pick-list template (ADR-0143): the store and the warehouse first, then the template's columns and texts (without the order's facts, #8). The company's name, logo and QR codes stay off. The caller prints what they may see of the orders. Up to 20 slips travel in one print job, cut after each.
4. **What no printer takes is printed by the browser, that part alone:** a warehouse without a printer (silently), a printer that is off, out of paper or not answering (named in a warning), a slip that failed, and a transfer's paper with the door lock's barcode (ADR-0381), which goes with whoever moves the goods. When the server cannot be asked, the browser prints everything. A slip still waiting after 15 seconds is watched for the two minutes a job lives; if it fails, «Энд хэвлэх» is offered.
5. **The bridge says how Windows finds its printer** with every call (`X-Printer-State`). Health is ok, no_paper, printer_off, printer_error, offline (the PC does not call) or disabled. A bridge installed earlier says nothing and counts as ok while it calls. A LAN printer is asked with a TCP connection when its health is read.
6. **The lead's screen** «Бэлтгэлийн хяналт» shows it (`GET /printing/warehouses`, `sales.boards.overview`): a line of badges above the lists and a table below with today's printed and failed slips.
7. **The PowerShell line is the one of ADR-0226.** The installer now offers the likely 80 mm printer for Enter and has a test slip printed at the end (`POST /print-bridge/test`, the bridge's key).
8. **An 80 mm pick list carries neither the order's facts nor «Бэлдсэн»** (owner 2026-12-27, «бэлдэх падаан дээр эдгээр мэдээлэл арилга»): no fulfilment, address, contact, payment, author, note and no place to write the picked count, whatever the template says, on the slips and in the browser alike (`rollPickLayout` in `@tugeel/shared/sales`), and on a batch's sheet no «Бэлдсэн». A4 follows the template as before.

## Consequences

- A slip whose job is DONE was taken by Windows' spooler; a driver that hides an empty roll still counts as printed.
- One bridge serves one printer on a PC. A second 80 mm printer on the same PC needs a second PC or a LAN printer.
- The printable page in its own tab (outside the shell) prints in the browser, as before.
- `printing` now depends on `sales`; nothing in `sales` depends on `printing`.

## Related

ADR-0143, ADR-0226, ADR-0280, ADR-0381, ADR-0388, ADR-0399, ADR-0404; `docs/modules/printing.md`.
