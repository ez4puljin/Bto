---
title: Баярын мэндчилгээ
description: Баяр ёслолоор харилцагчдаа мэндчилэх хэвтээ зураг.
size: landscape
order: 50
---

# Баярын мэндчилгээ

Баяр ёслолын өдрүүдэд харилцагч, худалдан авагчдад илгээх мэндчилгээ. Бараа сонгох албагүй.

| key | type | label | required | hint |
| --- | --- | --- | --- | --- |
| holiday | select | Баяр | тийм | Шинэ жил / Цагаан сар / Эмэгтэйчүүдийн баяр / Наадам / Хүүхдийн баяр |
| greeting | text | Мэндчилгээ | тийм | Сар шинэдээ сайхан шинэлээрэй! |
| signature | text | Гарын үсэг | үгүй | Оргил бөөний төв |
| product | product | Бараа (заавал биш) | үгүй | |

## Prompt

A wide festive greeting card for the Mongolian holiday: {{holiday}} (interpret this Mongolian
holiday: New Year = snow, fir tree and fireworks; Tsagaan Sar = Mongolian Lunar New Year with
traditional blue and gold patterns, a ger and festive food; Women's Day = spring flowers; Naadam
= horses, archery and the steppe; Children's Day = balloons and bright colours).
{{#product}}The product "{{product}}" appears naturally in the festive scene as a gift.
{{/product}}

Text on the picture, in Mongolian exactly as written:
- The greeting "{{greeting}}" large and elegant.
{{#signature}}- Smaller, in a corner: "{{signature}}".
{{/signature}}
