---
title: Хямдралын постер
description: Барааны зураг, хуучин ба шинэ үнэ, хямдралын тэмдэгтэй босоо постер.
size: portrait
order: 10
---

# Хямдралын постер

Дэлгүүрийн хаалга, ханан дээр болон Facebook-ийн story-д тавих босоо постер.

Бараа сонгоход нэр, үнэ, хямдралын тохиргоонд байгаа хямдарсан үнэ, хувь нь өөрөө бөглөгдөнө
(сүүлийн «fill» багана).

| key | type | label | required | hint | fill |
| --- | --- | --- | --- | --- | --- |
| product | product | Бараа | тийм | | |
| headline | text | Гарчиг | тийм | ХЯМДРАЛ | |
| oldPrice | text | Хуучин үнэ | үгүй | 15 900₮ | regularPrice |
| newPrice | text | Шинэ үнэ | тийм | 12 900₮ | price |
| badge | text | Хямдралын хувь | үгүй | -20% | discount |
| showBadge | check | Хямдралын хувийг зураг дээр гаргах | | тийм | |
| until | text | Хугацаа | үгүй | 12 сарын 31 хүртэл | |

## Prompt

A vertical sale poster for a store. The product "{{product}}" is the hero, large in the centre,
photographed with a soft shadow, with eye-catching sale shapes around it.

Text on the poster, in Mongolian exactly as written:
- At the top, the huge headline "{{headline}}".
{{#showBadge}}{{#badge}}- A round sticker badge near the product with "{{badge}}".
{{/badge}}{{/showBadge}}{{#oldPrice}}- The old price "{{oldPrice}}" small and crossed out.
{{/oldPrice}}- The new price "{{newPrice}}" very large and bold, in a contrasting price tag.
{{#until}}- At the bottom, smaller: "{{until}}".
{{/until}}
