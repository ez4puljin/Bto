import type { OverlayOptions, Sharp, SharpOptions } from 'sharp';

/**
 * The supermarket price label drawn on the server for the staff app's Bluetooth printers, the LAN
 * printers and the PC bridge (ADR-0226 #2), in the till's design (owner 2026-12-22, ADR-0342):
 * the web's `PriceLabelCard` as the till prints it at 1rem on its 72 mm roll, drawn with libvips'
 * Pango (sharp's `text` input). Every length is the card's CSS pixels × `dots / 272`.
 *
 *   ╭──────────────────────────────────╮  2 px rounded frame, 12 / 10 px padding
 *   │ Product name (15 semibold, 2 lines)│
 *   │ 29,700₮ (32 bold)                  │  the old price struck before it (17)
 *   │ Хямдрал −10% · 1+1 урамшуулалтай    │  14 bold, when there is an offer
 *   │ 2 ш-с дээш: 29,130₮ (13 medium)     │  when there is a bulk price
 *   │ ────────────────────────────────── │
 *   │ Код 101007 · ш          2026-12-22 │  11
 *   ╰──────────────────────────────────╯
 */

/** What one label says; the strings are printed as given (the caller formats them). */
export interface LabelFace {
  name: string;
  code: string;
  /** YYYY-MM-DD. */
  date: string;
  /** Thousands with commas, no ₮; empty when unknown. */
  price: string;
  /** Empty when the till has no bulk price for the product. */
  bulkQty: string;
  bulkPrice: string;
  /** The price before the discount, struck through before the price; empty without one. */
  regularPrice?: string;
  /** Whole percent off, digits only; empty without one (owner 2026-12-16). */
  percent?: string;
  /** The product's N+M, «1+1»; empty without one (owner 2026-12-16). */
  bonus?: string;
  /** The base unit's name; «ш» when not given. */
  unit?: string;
}

/** A label as 8-bit grey pixels, one byte a dot, rows top to bottom; 255 is white. */
export interface LabelBitmap {
  width: number;
  height: number;
  grey: Buffer;
}

type SharpFactory = (input?: Buffer | Uint8Array | SharpOptions, options?: SharpOptions) => Sharp;

let factory: SharpFactory | undefined;

/** libvips, loaded at the first label and not when the api starts (as common/images does). */
export async function vips(): Promise<SharpFactory> {
  factory ??= (await import('sharp')).default as SharpFactory;
  return factory;
}

export const CSS_WIDTH = 272;
/**
 * Inter, the till's and the web's font (Debian's `fonts-inter`: Cyrillic and ₮); then Liberation
 * Sans and any sans, which may lack ₮.
 */
export const FONT = 'Inter, Liberation Sans, DejaVu Sans, sans-serif';
/** Invisible glyphs taller and deeper than any text, so every run's image has the same frame. */
const STRUT = 'ÉЙqу|';
const NBSP = ' ';

export interface Segment {
  text: string;
  px: number;
  bold?: boolean;
  /** Pango's weight name; `bold` alone is «bold». */
  weight?: 'medium' | 'semibold' | 'bold';
  strike?: boolean;
}

export interface Run {
  /** RGBA pixels of the visible part, full frame height. */
  rgba: Buffer;
  width: number;
  height: number;
  /** Rows from the frame's top down to the baseline. */
  baseline: number;
}

export const escapeMarkup = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const span = (segment: Segment, scale: number) =>
  `<span size="${Math.max(1, Math.round(segment.px * scale * 1024))}"${
    segment.weight ? ` weight="${segment.weight}"` : segment.bold ? ' weight="bold"' : ''
  }${segment.strike ? ' strikethrough="true"' : ''} foreground="#000000">${escapeMarkup(segment.text)}</span>`;

async function rasterise(markup: string): Promise<{ data: Buffer; width: number; height: number }> {
  const sharp = await vips();
  const { data, info } = await sharp({
    text: { text: markup, font: FONT, dpi: 72, rgba: true, wrap: 'none' },
  })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

const baselines = new Map<number, number>();

/** Where the baseline sits in a strut's frame of this pixel size: the bottom of an «H». */
async function strutBaseline(sizeDots: number): Promise<number> {
  const key = Math.round(sizeDots * 1024);
  const known = baselines.get(key);
  if (known !== undefined) return known;
  const image = await rasterise(
    `<span size="${key}" foreground="#000000">H</span><span size="${key}" fgalpha="1">${STRUT}</span>`,
  );
  let bottom = 0;
  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      if ((image.data[(y * image.width + x) * 4 + 3] ?? 0) > 0) {
        bottom = y + 1;
        break;
      }
    }
  }
  baselines.set(key, bottom);
  return bottom;
}

/** One line of text in spans, cut to its visible columns, with its baseline. */
export async function run(segments: readonly Segment[], scale: number): Promise<Run> {
  const largest = Math.max(...segments.map((segment) => segment.px)) * scale;
  const strutSize = Math.round(largest * 1024);
  const image = await rasterise(
    `${segments.map((segment) => span(segment, scale)).join('')}<span size="${strutSize}" fgalpha="1">${STRUT}</span>`,
  );
  let left = image.width;
  let right = -1;
  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      if ((image.data[(y * image.width + x) * 4 + 3] ?? 0) > 0) {
        if (x < left) left = x;
        if (x > right) right = x;
      }
    }
  }
  const baseline = await strutBaseline(largest);
  if (right < left) {
    return { rgba: Buffer.alloc(0), width: 0, height: image.height, baseline };
  }
  const width = right - left + 1;
  const rgba = Buffer.alloc(width * image.height * 4);
  for (let y = 0; y < image.height; y += 1) {
    image.data.copy(
      rgba,
      y * width * 4,
      (y * image.width + left) * 4,
      (y * image.width + right + 1) * 4,
    );
  }
  return { rgba, width, height: image.height, baseline };
}

/** The offer line (owner 2026-12-16): «Хямдрал −10%», «1+1 урамшуулалтай», or both. */
function dealText(face: LabelFace): string {
  const parts: string[] = [];
  if (face.percent) parts.push(`Хямдрал −${face.percent}%`);
  if (face.bonus) parts.push(`${face.bonus} урамшуулалтай`);
  return parts.join(`${NBSP}·${NBSP}`);
}

/** Inter's metrics (the till's and the web's font): ascent and descent per em. */
const INTER_ASCENT = 1984 / 2048;
const INTER_DESCENT = 494 / 2048;

/** Where the baseline sits in a CSS line box `lineHeightPx` tall holding text of `px`. */
const baselineInLine = (px: number, lineHeightPx: number) =>
  (lineHeightPx - (INTER_ASCENT + INTER_DESCENT) * px) / 2 + INTER_ASCENT * px;

/**
 * `text` in lines no wider than `limit` dots, by words (a word too long by characters), at most
 * `maxLines`; the last line kept ends with «…» when text was left over (CSS `line-clamp`).
 */
async function wrapText(
  text: string,
  style: (text: string) => Segment[],
  scale: number,
  limit: number,
  maxLines: number,
): Promise<Run[]> {
  const words = text.split(/\s+/).filter((word) => word.length > 0);
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if ((await run(style(candidate), scale)).width <= limit) {
      current = candidate;
      continue;
    }
    if (current) lines.push(current);
    current = '';
    for (const char of word) {
      if (current && (await run(style(current + char), scale)).width > limit) {
        lines.push(current);
        current = char;
      } else {
        current += char;
      }
    }
  }
  if (current) lines.push(current);
  if (lines.length > maxLines) {
    let last = lines[maxLines - 1] ?? '';
    while (last.length > 0 && (await run(style(`${last}…`), scale)).width > limit) {
      last = last.slice(0, -1).trimEnd();
    }
    lines.splice(maxLines - 1, lines.length, `${last}…`);
  }
  return Promise.all(lines.map((line) => run(style(line), scale)));
}

/** A one-line run shrunk 3 % at a time until it fits `limit` dots, never below half. */
async function fitted(
  segments: (factor: number) => Segment[],
  scale: number,
  limit: number,
): Promise<{ run: Run; factor: number }> {
  let factor = 1;
  let line = await run(segments(factor), scale);
  while (line.width > limit && factor > 0.5) {
    factor -= 0.03;
    line = await run(segments(factor), scale);
  }
  return { run: line, factor };
}

interface Placed {
  run: Run;
  /** Left edge of the visible text, in dots. */
  x: number;
  /** The baseline, in dots from the label's top. */
  baselineY: number;
}

/** «29,700» → «29,700₮»: the till's money as the label prints it. */
const tugrik = (thousands: string) => (thousands ? `${thousands}₮` : '');

/**
 * Draws one label `widthDots` wide (576 for 80 mm paper, 384 for 58 mm), as tall as its frame,
 * in the till's «Үнэ шалгах → Шошго хэвлэх» design (owner 2026-12-22, ADR-0342): the web's
 * `PriceLabelCard` at 1rem on the 72 mm the roll prints — a rounded 2 px frame, the name (two
 * lines at most), the big price (the old one struck before it), the offer, the bulk price, then
 * the code and the day under a line. Every length below is that card's CSS pixels × `dots / 272`.
 */
export async function renderLabel(face: LabelFace, widthDots = 576): Promise<LabelBitmap> {
  const scale = widthDots / CSS_WIDTH;
  const dots = (css: number) => css * scale;
  const frame = 2;
  const padX = 12;
  const padY = 10;
  const gap = 4;
  const contentLeft = frame + padX;
  const contentWidth = CSS_WIDTH - 2 * contentLeft;
  const limit = Math.floor(dots(contentWidth));
  const placed: Placed[] = [];
  const unit = face.unit || 'ш';
  const line = (one: Run, px: number, lineHeightPx: number, top: number) =>
    placed.push({
      run: one,
      x: dots(contentLeft),
      baselineY: dots(top + baselineInLine(px, lineHeightPx)),
    });
  let y = frame + padY;

  // The name: 15 px semibold, tight lines, two at most.
  const nameLines = await wrapText(
    face.name.trim(),
    (text) => [{ text, px: 15, weight: 'semibold' }],
    scale,
    limit,
    2,
  );
  for (const one of nameLines) {
    line(one, 15, 18.75, y);
    y += 18.75;
  }
  y += gap;

  // The price: 32 px bold, the price before the discount struck before it.
  const price = await fitted(
    (factor) => [
      ...(face.regularPrice
        ? [
            {
              text: tugrik(face.regularPrice),
              px: 17 * factor,
              weight: 'semibold' as const,
              strike: true,
            },
            { text: `${NBSP}${NBSP}`, px: 17 * factor },
          ]
        : []),
      { text: tugrik(face.price), px: 32 * factor, weight: 'bold' as const },
    ],
    scale,
    limit,
  );
  line(price.run, 32 * price.factor, 32 * price.factor, y);
  y += 32 * price.factor + gap;

  // The offer (owner 2026-12-16): «Хямдрал −10%», «1+1 урамшуулалтай», or both; 14 px bold.
  const deal = dealText(face);
  if (deal) {
    const fit = await fitted(
      (factor) => [{ text: deal, px: 14 * factor, weight: 'bold' }],
      scale,
      limit,
    );
    line(fit.run, 14 * fit.factor, 14 * 1.375, y);
    y += 14 * 1.375 + gap;
  }

  // The bulk price: «2 ш-с дээш: 29,130₮», 13 px medium.
  if (face.bulkQty && face.bulkPrice) {
    const text = `${face.bulkQty} ${unit}-с дээш: ${tugrik(face.bulkPrice)}`;
    const fit = await fitted(
      (factor) => [{ text, px: 13 * factor, weight: 'medium' }],
      scale,
      limit,
    );
    line(fit.run, 13 * fit.factor, 13 * 1.375, y);
    y += 13 * 1.375 + gap;
  }

  // The footer: a line, then «Код 101007 · ш» on the left and the day on the right, 11 px.
  const ruleTop = y;
  const rule = Math.max(2, Math.round(dots(1)));
  y += 1 + 4;
  const codeRun = await run([{ text: `Код ${face.code} · ${unit}`, px: 11 }], scale);
  const dateRun = await run([{ text: face.date, px: 11 }], scale);
  const footBaseline = dots(y + baselineInLine(11, 16.5));
  placed.push({ run: codeRun, x: dots(contentLeft), baselineY: footBaseline });
  placed.push({
    run: dateRun,
    x: dots(contentLeft + contentWidth) - dateRun.width,
    baselineY: footBaseline,
  });
  y += 16.5 + padY + frame;

  const height = Math.round(dots(y));
  const border = Math.max(2, Math.round(dots(frame)));
  const radius = dots(6);
  const outline = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${widthDots}" height="${height}">` +
      `<rect x="${border / 2}" y="${border / 2}" width="${widthDots - border}" height="${height - border}"` +
      ` rx="${radius}" ry="${radius}" fill="none" stroke="#000" stroke-width="${border}"/></svg>`,
  );
  const layers: OverlayOptions[] = [
    { input: outline, left: 0, top: 0 },
    {
      input: {
        create: {
          width: Math.max(1, Math.round(dots(contentWidth))),
          height: rule,
          channels: 4 as const,
          background: { r: 0, g: 0, b: 0, alpha: 1 },
        },
      },
      left: Math.round(dots(contentLeft)),
      top: Math.round(dots(ruleTop)),
    },
  ];
  for (const item of placed) {
    if (item.run.width === 0) continue;
    const left = Math.max(0, Math.round(item.x));
    const top = Math.round(item.baselineY - item.run.baseline);
    const width = Math.min(item.run.width, widthDots - left);
    if (width <= 0 || top < 0 || top + item.run.height > height) continue;
    let input = item.run.rgba;
    if (width < item.run.width) {
      input = await (
        await vips()
      )(item.run.rgba, {
        raw: { width: item.run.width, height: item.run.height, channels: 4 },
      })
        .extract({ left: 0, top: 0, width, height: item.run.height })
        .raw()
        .toBuffer();
    }
    layers.push({
      input,
      raw: { width, height: item.run.height, channels: 4 },
      left,
      top,
    });
  }
  const grey = await (
    await vips()
  )({
    create: { width: widthDots, height, channels: 3, background: '#ffffff' },
  })
    .composite(layers)
    .greyscale()
    .raw()
    .toBuffer();
  // greyscale() keeps three channels in a raw buffer: take one.
  const channels = grey.length / (widthDots * height);
  const single = Buffer.alloc(widthDots * height);
  for (let index = 0; index < single.length; index += 1) {
    single[index] = grey[index * channels] ?? 255;
  }
  return { width: widthDots, height, grey: single };
}

/** The label as a black-and-white PNG, as the printer will print it (for tests and previews). */
export async function labelPng(bitmap: LabelBitmap): Promise<Buffer> {
  const bw = Buffer.alloc(bitmap.grey.length);
  for (let index = 0; index < bw.length; index += 1) {
    bw[index] = (bitmap.grey[index] ?? 255) < INK_THRESHOLD ? 0 : 255;
  }
  const sharp = await vips();
  return sharp(bw, { raw: { width: bitmap.width, height: bitmap.height, channels: 1 } })
    .png()
    .toBuffer();
}

/** Grey below this prints black (the old system's 150). */
export const INK_THRESHOLD = 150;
