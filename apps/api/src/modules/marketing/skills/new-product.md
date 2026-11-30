---
title: Шинэ бараа
description: Шинээр ирсэн барааг танилцуулах дөрвөлжин зураг.
size: square
order: 20
---

# Шинэ бараа

Шинээр ирсэн барааг худалдан авагчдад танилцуулах. Facebook, Instagram-ийн пост, апп-ын баннерт тохирно.

| key | type | label | required | hint | fill |
| --- | --- | --- | --- | --- | --- |
| product | product | Бараа | тийм | |
| headline | text | Гарчиг | тийм | ШИНЭ БАРАА ИРЛЭЭ |
| details | textarea | Товч тайлбар | үгүй | 1 хайрцагт 12 ширхэг, Солонгос улсад үйлдвэрлэв |
| price | text | Үнэ | үгүй | 8 500₮ | price |
| style | select | Өнгө төрх | тийм | Цэвэрхэн цагаан / Тод өнгөлөг / Байгалийн ногоон / Тансаг хар алт |

## Prompt

A square social media advertisement announcing a new product in the store. The product
"{{product}}" stands in the centre on an elegant podium, with soft studio lighting.
Visual style: {{style}} (interpret this Mongolian style name: clean white = minimal white studio;
bright colourful = vivid playful colours; natural green = fresh leaves and natural light; luxury
black gold = dark background with gold accents).

Text on the picture, in Mongolian exactly as written:
- The headline "{{headline}}" at the top, bold.
{{#details}}- One short line under the product: "{{details}}".
{{/details}}{{#price}}- The price "{{price}}" in a neat price tag.
{{/price}}
