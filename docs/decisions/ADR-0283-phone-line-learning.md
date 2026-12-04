# ADR-0283: The phone line learns from its calls: taught words, the AI's guesses and lessons

|           |                                                                                       |
| --------- | ------------------------------------------------------------------------------------- |
| Status    | Accepted                                                                              |
| Date      | 2026-12-04                                                                            |
| Deciders  | Owner (2026-12-04: «ярьж буй ai хэрхэн сургах вэ? Ухаалгаар суралцдаг байх хэрэгтэй»), Claude |
| Relates   | ADR-0232 (the phone AI order line), ADR-0045 #7 (nothing spoken is logged)            |

## Context

The agent's model cannot be retrained by us. What it misses on a call is of two kinds: a product
the caller names in their own words («улаан кола», «том ус») that the search does not find, and a
way of speaking staff want changed after reading a transcript. The «Олдоогүй хайлтууд» list showed
the first kind but nothing could be done with it.

## Decision

1. **Taught words** (`phone_product_aliases`, migration 0153): a phrase and the product it means,
   one row per product and strict search key. The phone's search (`PhoneSearchIndex`) adds an
   ACTIVE phrase's words to the product's words, and a query that holds every word of a phrase
   (each at least 0.9 alike) finds the product first, as `exact`. The index is rebuilt as soon as
   a word is taught, kept or rejected (its key carries a stamp of the table).
2. **The AI's guesses, without a model.** When an answered call ends, its tool turns are read: a
   search that found nothing, followed (before the next such search) by searches that found
   products, of which the call quoted one, makes the guess «those words → that product»; with no
   quote, a next search with exactly one product does (`guessAliases`, pure). Guesses are stored
   SUGGESTED in the call's ending transaction (`ON CONFLICT DO NOTHING`, so a re-run adds nothing)
   and used only after a person presses «Зөв» (ACTIVE). «Буруу» keeps the row REJECTED, so the
   same guess is never offered again. Rows are never deleted.
3. **Lessons** (`phone_agent_lessons`): instructions of at most 300 characters, together at most
   3,000 while active (`PHONE_LESSONS_FULL`). Every answered call carries the active ones, one
   line each, as the dynamic variable `lessons` (`-` when none); the prompt places them under
   «Ажилтнуудын заавар», below the fixed rules, which win where they differ.
4. **Rights.** Reading and the words: `phone.calls.read`. Lessons change what the agent says:
   `phone.lines.manage`.
5. **Screen.** «Борлуулалт → Утасны дуудлага → Сургалт» (AI-ийн санал, Хоч нэрс, Заавар); a row of
   «Олдоогүй хайлтууд» opens «Бараатай холбох» with its words.

## Consequences

- The agent's prompt and `agent.json` gained `{{lessons}}`; the agent must be pushed again
  (`tools/call-bridge/agent/push.mjs`) before lessons are heard.
- Nothing of a conversation leaves Bto for this: the guesses come from the stored tool turns.
