import type { Sharp, SharpOptions } from 'sharp';
import { UnreadablePictureError } from './product-picture';

// A cleaning photo with its date and time burnt in (ADR-0271): the server's own clock, so a phone
// whose clock was set back cannot date an old picture. Drawn with libvips' Pango, as the price
// labels are (ADR-0226): the api image installs a font with Cyrillic.

type SharpFactory = (
  input?: Buffer | Uint8Array | Uint8ClampedArray | SharpOptions,
  options?: SharpOptions,
) => Sharp;

let factory: SharpFactory | undefined;

async function vips(): Promise<SharpFactory> {
  factory ??= (await import('sharp')).default as SharpFactory;
  return factory;
}

/** Liberation Sans has Cyrillic; then any sans the machine has. */
const FONT = 'Liberation Sans, Arial, DejaVu Sans, sans-serif';
/** A decoded photo larger than this is refused before it takes the memory (a phone's is ~50 MP). */
const MAX_INPUT_PIXELS = 120_000_000;
/** Small enough for a tenth of a megabyte at 1024 px, the stamp's thin strokes still clean. */
const JPEG_QUALITY = 68;

const escapeMarkup = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * The photo turned upright by its EXIF, scaled to `side` pixels on its long side, with a dark band
 * along its bottom holding `title` (the date and time, large and bold) and `caption` under it (the
 * task and who took it); re-encoded as a small JPEG without EXIF.
 */
export async function stampedPhoto(
  bytes: Buffer,
  stamp: { title: string; caption: string },
  side: number,
): Promise<Buffer> {
  try {
    const sharp = await vips();
    const { data, info } = await sharp(bytes, {
      limitInputPixels: MAX_INPUT_PIXELS,
      failOn: 'error',
    })
      .rotate()
      .resize({ width: side, height: side, fit: 'inside', withoutEnlargement: true })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const { width, height } = info;
    const big = Math.max(16, Math.round(Math.min(width, height) * 0.065));
    const small = Math.max(12, Math.round(big * 0.6));
    const pad = Math.round(big * 0.45);
    const markup =
      `<span size="${big * 1024}" weight="bold" foreground="#ffffff">${escapeMarkup(stamp.title)}</span>\n` +
      `<span size="${small * 1024}" foreground="#ffffff">${escapeMarkup(stamp.caption)}</span>`;
    const text = await sharp({
      text: {
        text: markup,
        font: FONT,
        dpi: 72,
        rgba: true,
        width: Math.max(1, width - 2 * pad),
        wrap: 'word-char',
      },
    })
      .png()
      .toBuffer({ resolveWithObject: true });
    const bandHeight = Math.min(height, text.info.height + 2 * pad);
    const band = await sharp({
      create: {
        width,
        height: bandHeight,
        channels: 4,
        background: { r: 0, g: 0, b: 0, alpha: 0.6 },
      },
    })
      .png()
      .toBuffer();
    return await sharp(data, { raw: { width, height, channels: info.channels } })
      .composite([
        { input: band, left: 0, top: height - bandHeight },
        { input: text.data, left: pad, top: Math.max(0, height - bandHeight + pad) },
      ])
      .jpeg({ quality: JPEG_QUALITY, mozjpeg: true })
      .toBuffer();
  } catch (error: unknown) {
    throw new UnreadablePictureError(error instanceof Error ? error.message : 'unknown');
  }
}
