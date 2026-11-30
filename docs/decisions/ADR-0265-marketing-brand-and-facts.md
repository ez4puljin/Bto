# ADR-0265: Logo and name on every marketing picture, varied looks, extra wishes, product facts

- Status: Accepted
- Date: 2026-11-30
- Extends: ADR-0261, ADR-0264

## Context

After trying «Маркетингийн зураг» the owner asked for four changes:

1. The company's name and logo on every picture.
2. A different look each time: posters of one skill shared one background.
3. A field for their own wishes.
4. Picking a product fills its name, price and the discount of the discount programs with the
   percent off, plus a choice whether the percent shows on the picture.

## Decision

1. **Name and logo.**
   - `marketing_image_settings.brand_name` (migration 0136; this installation's row starts as
     «Оргил бөөний төв») holds the name. It is edited on the image settings card, and the prompt
     asks for it on every picture.
   - The logo is the company logo already uploaded for product pictures (`ai.picture_stamp`,
     ADR-0198), read through `PictureGateway`.
   - The model is told to leave the top-right corner plain. The server then draws the logo there
     on a white rounded card (`stampedAd`, a fifth of the width), before the picture is shown or
     kept.
   - The logo is not given to the model as a reference, since a model redraws a logo wrongly.
2. **Varied looks.** `skills/_styles.md` lists looks, one `- ` line each. Every picture gets one of
   them at random, unless its skill has its own `style` field. The skills lost their fixed
   colours.
3. **Extra wishes.** Every skill gets a last optional field `extra` («Нэмэлт заавар»). It is sent
   after the common rules as the store's wishes, to be followed unless they break those rules.
4. **Product facts.**
   - A skill table may name a sixth column `fill`: `name`, `regularPrice`, `price` or `discount`.
   - `GET /marketing/products/:id/facts` (`marketing.images.create`) quotes one base unit today
     through pricing's `PriceQuoteService`, the same quote the orders and the till use. It reads
     the supermarket's list first, and the wholesale list when only that one discounts.
   - It answers «15 900₮», «12 900₮» and «-20%».
   - The web fills those fields when a product is picked; the person may still change them.
   - A new field type `check` (ticked by default when its hint says so) is a yes/no. The sale
     poster's «Хямдралын хувийг зураг дээр гаргах» shows the badge only when it is ticked.
   - Prompt sections may now nest.
   - marketing now depends on pricing (eslint `MODULE_DEPS`).

## Consequences

A picture's look is less predictable. The person steers it with «Нэмэлт заавар», or a skill fixes
it with its own `style` field. A store without a logo uploaded gets the name only.
