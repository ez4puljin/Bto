---
title: Хямдралын постер
description: Барааны зураг, хуучин ба шинэ үнэ, хямдралын тэмдэгтэй босоо постер.
size: portrait
order: 10
---

# Хямдралын постер

Дэлгүүрийн хаалга, ханан дээр болон Facebook-ийн story-д тавих босоо постер.

| key | type | label | required | hint |
| --- | --- | --- | --- | --- |
| product | product | Бараа | тийм | |
| headline | text | Гарчиг | тийм | ХЯМДРАЛ |
| oldPrice | text | Хуучин үнэ | үгүй | 15 900₮ |
| newPrice | text | Шинэ үнэ | тийм | 12 900₮ |
| badge | text | Хямдралын тэмдэг | үгүй | -20% |
| until | text | Хугацаа | үгүй | 12 сарын 31 хүртэл |

## Prompt

A vertical sale poster for a store. The product "{{product}}" is the hero, large in the centre,
photographed in a bright studio with a soft shadow, on a bold red and yellow gradient background
with dynamic sale shapes.

Text on the poster, in Mongolian exactly as written:
- At the top, the huge headline "{{headline}}".
{{#badge}}- A round sticker badge near the product with "{{badge}}".
{{/badge}}{{#oldPrice}}- The old price "{{oldPrice}}" small and crossed out.
{{/oldPrice}}- The new price "{{newPrice}}" very large and bold, in a contrasting price tag.
{{#until}}- At the bottom, smaller: "{{until}}".
{{/until}}
