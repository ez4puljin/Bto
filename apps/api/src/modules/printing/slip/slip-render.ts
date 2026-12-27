import { code128Modules } from '@tugeel/shared/gtin';
import type { OverlayOptions } from 'sharp';
import {
  CSS_WIDTH,
  escapeMarkup,
  FONT,
  type LabelBitmap,
  type Run,
  run,
  vips,
} from '../label/label-render';

// A warehouse's picking slip as a picture for its 80 mm printer (ADR-0410): short blocks of text
// down the roll, drawn with the price label's tools (libvips' Pango, the web's Inter) at CSS pixels
// × `dots / 272`. A receipt printer has no grey, so the text is semibold at least, as the browser
// prints it on the roll (owner 2026-12-10).

export type SlipWeight = 'semibold' | 'bold';
export type SlipAlign = 'left' | 'center' | 'right';

export type SlipBlock =
  /** A paragraph, wrapped by words; `label` stands before the text in the lighter weight. */
  | {
      kind: 'text';
      text: string;
      label?: string;
      px?: number;
      weight?: SlipWeight;
      align?: SlipAlign;
      /** White on a black band. */
      inverse?: boolean;
    }
  /** Two texts at the ends of a line; the right one moves under the left when they do not fit. */
  | {
      kind: 'row';
      left: string;
      right: string;
      px?: number;
      leftWeight?: SlipWeight;
      rightWeight?: SlipWeight;
    }
  /** A document's number as Code 128 bars across the middle (printable ASCII only). */
  | { kind: 'barcode'; text: string }
  | { kind: 'rule'; rule: 'solid' | 'thick' | 'dashed' }
  | { kind: 'space'; px: number };

/** The slip's text size, in CSS pixels, where a block names none. */
const TEXT_PX = 13;
/** Between two blocks, and above and below an inverted band's text. */
const GAP_PX = 4;
/** How tall a barcode's bars stand; its quiet zone is ten modules a side. */
const BARCODE_PX = 44;
const QUIET_MODULES = 10;
/** Clear of the paper's edges. */
const EDGE_PX = 3;

interface Placed {
  overlay: OverlayOptions;
  /** Dots down to the block's foot. */
  bottom: number;
}

/** A paragraph's RGBA pixels, cut to its ink. */
async function paragraph(
  block: Extract<SlipBlock, { kind: 'text' }>,
  width: number,
  scale: number,
): Promise<{ data: Buffer; width: number; height: number } | null> {
  if (`${block.label ?? ''}${block.text}`.trim() === '') return null;
  const size = Math.round((block.px ?? TEXT_PX) * scale * 1024);
  const colour = block.inverse ? '#ffffff' : '#000000';
  const span = (text: string, weight: SlipWeight) =>
    `<span size="${size}" weight="${weight}" foreground="${colour}">${escapeMarkup(text)}</span>`;
  const markup =
    (block.label ? span(block.label, 'semibold') : '') +
    span(block.text, block.label ? 'bold' : (block.weight ?? 'semibold'));
  const sharp = await vips();
  const { data, info } = await sharp({
    text: {
      text: markup,
      font: FONT,
      dpi: 72,
      rgba: true,
      width,
      wrap: 'word-char',
      align: block.align ?? 'left',
    },
  })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

const picture = (one: { data: Buffer; width: number; height: number }) => ({
  input: one.data,
  raw: { width: one.width, height: one.height, channels: 4 as const },
});

const shape = (width: number, height: number, svg: string) => ({
  input: Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${svg}</svg>`,
  ),
});

/** Draws a slip `widthDots` wide (576 for 80 mm paper, 384 for 58 mm), as tall as its blocks. */
export async function renderSlip(
  blocks: readonly SlipBlock[],
  widthDots = 576,
): Promise<LabelBitmap> {
  const scale = widthDots / CSS_WIDTH;
  const dots = (css: number) => Math.max(1, Math.round(css * scale));
  const edge = dots(EDGE_PX);
  const limit = widthDots - 2 * edge;
  const gap = dots(GAP_PX);
  const placed: Placed[] = [];
  let top = edge;
  const put = (overlay: OverlayOptions, left: number, at: number, height: number) =>
    placed.push({ overlay: { ...overlay, left, top: at }, bottom: at + height });

  /** One line of a row, `left` dots from the edge, its frame's top at `at`. */
  const putRun = (one: Run, left: number, at: number) => {
    if (one.width === 0) return;
    put(
      { input: one.rgba, raw: { width: one.width, height: one.height, channels: 4 } },
      left,
      at,
      one.height,
    );
  };

  for (const block of blocks) {
    switch (block.kind) {
      case 'text': {
        const pad = block.inverse ? gap : 0;
        const image = await paragraph(block, limit - 2 * pad, scale);
        if (!image) break;
        const width = Math.min(image.width, limit);
        const left =
          block.align === 'center'
            ? Math.round((widthDots - width) / 2)
            : block.align === 'right'
              ? widthDots - edge - pad - width
              : edge + pad;
        if (block.inverse) {
          const height = image.height + 2 * pad;
          put(
            shape(limit, height, `<rect width="${limit}" height="${height}" fill="#000"/>`),
            edge,
            top,
            height,
          );
        }
        put(picture(image), left, top + pad, image.height);
        top += image.height + 2 * pad + gap;
        break;
      }
      case 'row': {
        const px = block.px ?? TEXT_PX;
        const [left, right] = await Promise.all([
          run([{ text: block.left, px, weight: block.leftWeight ?? 'semibold' }], scale),
          run([{ text: block.right, px, weight: block.rightWeight ?? 'bold' }], scale),
        ]);
        // A run's frame holds the tallest and the deepest letters: lines stand closer than it.
        const step = Math.round(px * 1.35 * scale);
        const lift = Math.max(0, Math.round((left.height - step) / 2));
        const fits = left.width + right.width + dots(8) <= limit;
        const from = Math.max(0, top - lift);
        putRun(cut(left, limit), edge, from);
        const line = fits || left.width === 0 ? from : from + step;
        const shown = cut(right, limit);
        putRun(shown, widthDots - edge - shown.width, line);
        top += (line === from ? step : 2 * step) + Math.round(gap / 2);
        break;
      }
      case 'barcode': {
        const widths = code128Modules(block.text);
        const modules = widths.reduce((sum, one) => sum + one, 0);
        // Whole dots a module: a scanner reads no blurred bars.
        const dot = Math.max(1, Math.min(3, Math.floor(limit / (modules + 2 * QUIET_MODULES))));
        const height = dots(BARCODE_PX);
        let x = 0;
        const bars = widths.map((width, index) => {
          const bar =
            index % 2 === 0
              ? `<rect x="${x}" y="0" width="${width * dot}" height="${height}" fill="#000"/>`
              : '';
          x += width * dot;
          return bar;
        });
        if (x > limit) break;
        put(shape(x, height, bars.join('')), Math.round((widthDots - x) / 2), top + gap, height);
        top += height + 2 * gap;
        break;
      }
      case 'rule': {
        const height = dots(block.rule === 'thick' ? 2 : 1);
        const middle = height / 2;
        put(
          shape(
            limit,
            height,
            `<line x1="0" y1="${middle}" x2="${limit}" y2="${middle}" stroke="#000" stroke-width="${height}"${
              block.rule === 'dashed' ? ` stroke-dasharray="${dots(4)} ${dots(3)}"` : ''
            }/>`,
          ),
          edge,
          top,
          height,
        );
        top += height + gap;
        break;
      }
      case 'space':
        top += dots(block.px);
        break;
    }
  }

  const height = Math.max(top, ...placed.map((one) => one.bottom)) + edge;
  const sharp = await vips();
  const grey = await sharp({
    create: { width: widthDots, height, channels: 3, background: '#ffffff' },
  })
    .composite(placed.map((one) => one.overlay))
    .raw()
    .toBuffer();
  // Black and white only: any channel is the grey.
  const channels = grey.length / (widthDots * height);
  const single = Buffer.alloc(widthDots * height);
  for (let index = 0; index < single.length; index += 1) {
    single[index] = grey[index * channels] ?? 255;
  }
  return { width: widthDots, height, grey: single };
}

/** A line's first `limit` dots: a code too long for the paper is cut, never drawn over the edge. */
function cut(one: Run, limit: number): Run {
  if (one.width <= limit) return one;
  const rgba = Buffer.alloc(limit * one.height * 4);
  for (let y = 0; y < one.height; y += 1) {
    one.rgba.copy(rgba, y * limit * 4, y * one.width * 4, (y * one.width + limit) * 4);
  }
  return { ...one, rgba, width: limit };
}
