# ADR-0380: Voice picking in the staff app (a trial)

| | |
|---|---|
| Status | Accepted (a trial; amends nothing) |
| Date | 2026-12-21 |
| Deciders | Owner («bto системд сонгосон захиалгын өөрийн агуулахын барааг Pick-by-Voice ашиглан бэлдэх туршилтыг хийе … дурын бараагаа хэлээд авсан, байхгүй, өөр ширхгээр бэлдсэнээ хэлдэг … одоогийн claude api ашиглан ярилцаж захиалга сонгодог байх … Монгол хоолой таних ai нэмэлтээр холбохыг сонгож ашигла … eleven credit … Ажилтны аппаар туршилт хийж үзье»), Claude (Claude Code session) |

## Context

Keepers pick an order's part in their warehouse on the staff app (ADR-0126, ADR-0132): they tap a
line or scan a barcode, type the count and press «Батлах». The owner wants to try picking by
voice: the keeper says a product and «авсан», «байхгүй» or a number, ignores the rest of what they
say, chooses the order by voice too, and the system uses the Claude key Bto already has and a
Mongolian speech recogniser, ElevenLabs if the owner's credit can be used.

On 2026-12-21 the owner's ElevenLabs account answered every call with `payment_issue` (a failed
invoice), so a second recogniser is needed for the trial to run at all.

## Decision

1. **The phone keeps the counts; the server only understands.** `POST /sales-voice/understand`
   (right `sales.orders.pick`) takes a recorded clip (base64, ≤ about 25 s) with what the screen
   shows: the parts to choose from (mode ORDERS) or the part's lines with their units and counts
   (mode LINES). It answers one command — `OPEN_ORDER`, `TAKE`, `COUNT` (lines with FULL, OUT or a
   quantity in one of the line's units), `CONFIRM`, `YES`, `NO`, `NEXT`, `REPEAT`, `STOP` or
   `NONE` — and a short Mongolian reply. The phone applies it to its own counts and confirms them
   through the ordinary «Батлах» (ADR-0132): every picking rule (the ordered quantity never
   edited, more than ordered allowed, ADR-0316) stays where it is. Nothing is written, kept or
   logged: no clip, words or answer (ADR-0045 #7).
2. **Recognition**: first Chimege (`POST https://api.chimege.com/v1.2/transcribe`, the clip as the
   raw body, the server's `CHIMEGE_API_TOKEN`, added 2026-12-21 at the owner's request; Chimege
   converts the AAC clip itself, and a clip under 5 KB is padded with zero bytes because Chimege
   refuses smaller files); when it is not configured or fails, ElevenLabs Scribe (`scribe_v2`, `mon`, the screen's product names as key terms)
   with the server's `ELEVENLABS_API_KEY`; when it is not configured or refuses (an account refused
   with 401/402 is skipped for five minutes), OpenAI's `gpt-4o-transcribe` (`mn`) with the
   connected OpenAI key, else the key saved for «Маркетингийн зураг» (ADR-0261). Neither: 503
   `AI_NOT_CONFIGURED`.
3. **Understanding**: the connected Claude key through `LlmGateway.guideClient` (Haiku, for speed;
   metered as `ASK`, no new usage purpose, no migration), else the model in force. Structured
   output; the answer is sanitised against what the screen sent (known lines, units, orders,
   plain decimal quantities).
4. **Speaking back**: `POST /sales-voice/speak` gives an MP3 of a sentence in the phone line's
   ElevenLabs voice (the agent's `tts.voice_id`, ADR-0232); null when ElevenLabs cannot speak, and
   the words stay on the screen.
5. **The staff app** (`expo-audio` 57.0.5, `RECORD_AUDIO` already granted to the staff variant):
   «Дуугаар бэлдэх» on «Бэлтгэл» (choose the order by voice; the part opens with `voice=1` and the
   talk goes on there) and on a part. A loop records until the keeper stops speaking (the level
   against the room's own noise, `src/voice/vad.ts`), sends, applies, speaks, listens again; the
   microphone is off while the phone speaks. «Илгээх» sends at once where the phone reports no
   level (Safari `/m/`). Confirming by voice asks «Батлах уу?» and needs «тийм».

## Consequences

- A new native module: the staff app needs a new APK; Safari `/m/` records through the browser.
- Each command costs a recognition and a small Haiku call; a spoken reply costs ElevenLabs
  characters. While the ElevenLabs invoice is unpaid, replies are silent and OpenAI recognises.
- A trial: if the owner keeps it, the next steps are batch picking by voice (ADR-0280), shelf codes
  in the spoken item and a usage purpose of its own.

## Related

ADR-0045, ADR-0126, ADR-0132, ADR-0232, ADR-0261, ADR-0316; `docs/modules/sales.md`.
