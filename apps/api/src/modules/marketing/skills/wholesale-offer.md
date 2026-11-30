---
title: Бөөний санал
description: Дэлгүүр, харилцагчдад илгээх бөөний үнийн санал.
size: square
order: 30
---

# Бөөний санал

Дэлгүүр, ресторан зэрэг бөөний харилцагчдад Viber, Facebook-ээр илгээх зураг.

| key | type | label | required | hint |
| --- | --- | --- | --- | --- |
| product | product | Бараа | тийм | |
| headline | text | Гарчиг | тийм | БӨӨНИЙ ҮНЭ |
| boxPrice | text | Хайрцагны үнэ | тийм | 1 хайрцаг 98 000₮ |
| minimum | text | Доод хэмжээ | үгүй | 5 хайрцагнаас дээш |
| phone | text | Утас | үгүй | 9911-2233 |

## Prompt

A square business-to-business wholesale offer picture for shop owners. Several boxes and a
neat stack of the product "{{product}}" in a clean warehouse setting, trustworthy and
professional, deep blue and white colours.

Text on the picture, in Mongolian exactly as written:
- The headline "{{headline}}" at the top.
- The price "{{boxPrice}}" very large in the middle.
{{#minimum}}- Under it, smaller: "{{minimum}}".
{{/minimum}}{{#phone}}- At the bottom with a phone icon: "{{phone}}".
{{/phone}}
