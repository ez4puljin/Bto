# ADR-0293: The opening stock goes wherever Erkhet holds it, the home warehouse still sells

|            |                                                                                                   |
| ---------- | ------------------------------------------------------------------------------------------------- |
| Status     | Accepted                                                                                          |
| Date       | 2026-12-07                                                                                        |
| Deciders   | Owner (2026-12-07, «Эрхэт дээрхи байршилын бүрийн барааны үлдэгдэл Bto-д орох ёстой … харьяа агуулахаас л үлдэгдэл нь борлуулалт болон нөөцлөлт хийгдэх үед хасагддаг байна»), Claude |
| Relates    | Amends ADR-0033 #2 (the home rule) for the opening only; ADR-0036 #5 (opening stock import)        |

## Context

Bto went into real use on 2026-12-07 with its stock taken from Erkhet's stock of 2026-12-06, per
location. 218 products held stock in an Erkhet location that is not their Bto home warehouse (for
example 166 products in «Гэрээт компани» whose home is «Бөөний агуулах»). The opening import
refused them with the home rule (`NOT_ALLOWED`), and one refused row blocks the whole import.

## Decision

1. **The opening stock import takes a line in a wholesale warehouse other than the product's home**
   with the warning `NOT_HOME` (naming the home) instead of the error. The stock is booked where
   Erkhet holds it.
2. **Nothing else changes.** Sales orders still reserve and pick only from the product's home
   warehouse (ADR-0055 #3); receipts, upward adjustments and transfers into another wholesale
   warehouse are still refused (ADR-0033 #2). Stock outside the home is moved by a transfer to the
   home, or counted.

## Consequences

- A product may show stock in two wholesale warehouses after the opening; the stock outside its
  home is not offered to orders until it is moved.
- Integration test: an opening line outside the home is accepted with `NOT_HOME`.
