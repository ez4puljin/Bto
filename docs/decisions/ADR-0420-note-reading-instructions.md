# ADR-0420: the person tells the model how to read a delivery note

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-28 |
| Decider | Owner (2026-12-28 «орлого падаан scan хийхдээ ai promt бичдэг болгох. Жишээ нь нэгж үнэ нь хөнгөлөлтгүй үнээр бодох …, барааны хөнгөлөлтийг сонгосон бараагаар оруулах …»); #2 to #6 are Claude's defaults |
| Migration | `0264_note_instructions` (only adds) |
| Amends | ADR-0210 (the model read a note with the supplier's memory alone, and read no discounts) |

## Context

Suppliers print discounts differently: one prints the price after it, another before it with a column of
percentages, a third one discount under the lines. The reading took the printed price as it stood, so
the person typed the discounts again on the draft, and could not tell the model what to do.

## Decision

1. A reading takes `instructions`, free text of at most 2000 characters, typed on «Падаан унших» with
   ready sentences beside it. They go to the model before its own notes on the supplier's form and win
   over them; they shape only the proposal, which a person still checks.
2. `keepInstructions` (on by default) keeps them for the supplier's next notes
   (`receipt_note_templates.instructions`): at once when the supplier is named, at saving the draft when it
   was recognised. A reading that says nothing uses the kept ones; an empty text sent with
   `keepInstructions` clears them. Each change is audited.
3. «Мартуулах» forgets what the model learned, not what a person wrote.
4. The model reads discounts: a line's (a percentage or an amount) and the whole note's, with prices and
   amounts then before the discount. The draft gets them as the receipt's own (ADR-0103, ADR-0374): lines
   of one percentage share a LINES discount, an amount stands on its own line, the note's is NOTE.
5. A reading waiting for its check can be read again with other instructions and another supplier
   (`POST /receipt-notes/:id/retry` takes READY too); the new proposal replaces the old.
6. Discounts are shown to those who see costs, like the prices.

## Consequences

A receipt may now hold 500 discounts (50 before): a long note can discount every line by its own amount.
The instructions are stored; the prompt, the pages and the raw answer still are not.
