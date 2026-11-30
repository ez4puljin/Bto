---
title: Сошиал пост
description: Барааг сурталчлах Facebook, Instagram-ийн пост.
size: square
order: 40
---

# Сошиал пост

Өдөр тутмын сурталчилгааны пост. Барааг амьдралын орчинд харуулна.

| key | type | label | required | hint | fill |
| --- | --- | --- | --- | --- | --- |
| product | product | Бараа | тийм | |
| headline | text | Гарчиг | тийм | Өглөөний цайндаа |
| scene | select | Орчин | тийм | Гал тогоо / Гэр бүлийн ширээ / Оффис / Гадаа зугаалга / Баярын ширээ |
| price | text | Үнэ | үгүй | 4 900₮ | price |

## Prompt

A square lifestyle social media post. The product "{{product}}" is shown in a realistic, warm,
inviting scene: {{scene}} (interpret this Mongolian place: kitchen, family dinner table, office
desk, outdoor picnic, festive holiday table). Natural light, appetising and cosy, shallow depth of
field, the product sharp in the foreground.

Text on the picture, in Mongolian exactly as written:
- The headline "{{headline}}" in a friendly rounded font.
{{#price}}- A small price tag "{{price}}".
{{/price}}
