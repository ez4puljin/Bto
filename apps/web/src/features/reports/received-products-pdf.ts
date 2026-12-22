import { formatTugrik } from '@/lib/money';
import { type PdfLink, type PdfPage, picturePdf } from '@/lib/picture-pdf';
import type { ReceivedProductsReport } from './api';

/**
 * «Агуулахад буусан бараа» as a PDF to send to customers (owner 2026-12-21, from the sample they
 * gave): phone-sized pages (360 × 780 pt); a cover with the logo, the period, the order phone and
 * a list of the categories that jumps to each one; then the products by category with their
 * picture, name, code and price. Each page is drawn on a canvas in the web font and saved as one
 * JPEG picture (`picturePdf`, no PDF library).
 */

export interface ReceivedPdfTexts {
  company: string;
  title: string;
  /** «Огноо: 2026.11.22 – 2026.12.21» */
  period: string;
  /** «Байршил: …» when locations were chosen, or empty. */
  locations: string;
  phoneLabel: string;
  phone: string;
  /** Under the phone, in brackets when given («Орон нутгийн ХТ - Долгор»). */
  contact: string;
  summary: string;
  noCategory: string;
  count: (count: number) => string;
  continued: (name: string) => string;
  code: (sku: string) => string;
  noPrice: string;
  /** The footer's left text. */
  footer: string;
}

const W = 360;
const H = 780;
/** Canvas pixels per point: sharp on a phone at about 100 KB a page. */
const SCALE = 2.25;
const M = 12;
const FOOTER_TOP = H - 24;
const GREEN = '#0b5d1e';
const INK = '#1f2937';
const GREY = '#6b7280';
const RULE = '#e5e7eb';
const FONT = '"Inter Variable", Inter, Arial, sans-serif';

const font = (weight: number, size: number) => `${weight} ${size}px ${FONT}`;

type Product = ReceivedProductsReport['products'][number];
type Category = ReceivedProductsReport['categories'][number];

/** Words onto lines no wider than `width`; a word longer than a line is cut by letters. */
function wrap(ctx: CanvasRenderingContext2D, text: string, width: number): string[] {
  const lines: string[] = [];
  let current = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = current ? `${current} ${word}` : word;
    if (ctx.measureText(next).width <= width) {
      current = next;
      continue;
    }
    if (current) lines.push(current);
    let piece = '';
    for (const letter of word) {
      if (ctx.measureText(piece + letter).width > width && piece) {
        lines.push(piece);
        piece = '';
      }
      piece += letter;
    }
    current = piece;
  }
  if (current || lines.length === 0) lines.push(current);
  return lines;
}

/** At most `max` lines, the last one ending in «…» when the text goes on. */
function clip(ctx: CanvasRenderingContext2D, lines: string[], width: number, max: number) {
  if (lines.length <= max) return lines;
  const kept = lines.slice(0, max);
  let last = `${kept[max - 1]!}…`;
  while (last.length > 1 && ctx.measureText(last).width > width) last = `${last.slice(0, -2)}…`;
  kept[max - 1] = last;
  return kept;
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

interface Page {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  links: PdfLink[];
}

function newPage(): Page {
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(W * SCALE);
  canvas.height = Math.round(H * SCALE);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('no canvas');
  ctx.scale(SCALE, SCALE);
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, W, H);
  ctx.textBaseline = 'alphabetic';
  return { canvas, ctx, links: [] };
}

function footer(page: Page, texts: ReceivedPdfTexts, index: number, count: number) {
  const { ctx } = page;
  ctx.fillStyle = RULE;
  ctx.fillRect(M, FOOTER_TOP, W - 2 * M, 0.75);
  ctx.font = font(400, 7);
  ctx.fillStyle = GREY;
  ctx.textAlign = 'left';
  ctx.fillText(texts.footer, M, FOOTER_TOP + 13);
  ctx.textAlign = 'right';
  ctx.fillText(`${index + 1} / ${count}`, W - M, FOOTER_TOP + 13);
  ctx.textAlign = 'left';
}

/** A picture by its address, or null when it cannot be read (the row then shows an empty box). */
function loadImage(url: string, signal?: AbortSignal): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const image = new Image();
    // Stopped: the request is dropped at once instead of being waited for.
    const stop = () => {
      image.src = '';
      resolve(null);
    };
    const end = (value: HTMLImageElement | null) => {
      signal?.removeEventListener('abort', stop);
      resolve(value);
    };
    image.onload = () => end(image);
    image.onerror = () => end(null);
    signal?.addEventListener('abort', stop, { once: true });
    image.src = url;
  });
}

/** Loads the pictures a few at a time, so a long list does not open hundreds of requests. */
async function loadImages(
  urls: string[],
  onProgress?: (done: number) => void,
  signal?: AbortSignal,
) {
  const images = new Map<string, HTMLImageElement | null>();
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < urls.length) {
      const url = urls[next++]!;
      images.set(url, await loadImage(url, signal));
      signal?.throwIfAborted();
      done += 1;
      onProgress?.(done);
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  return images;
}

async function fontsReady(): Promise<void> {
  const sample = 'Аа Өө Үү Aa 0123 ₮ ›';
  await Promise.all(
    [400, 600, 700].map((weight) =>
      document.fonts.load(`${weight} 12px "Inter Variable"`, sample).catch(() => []),
    ),
  );
}

const ROW_IMAGE_W = 44;
const ROW_IMAGE_H = 54;
const TEXT_X = M + ROW_IMAGE_W + 12;
const PRICE_W = 84;
const NAME_W = W - M - PRICE_W - TEXT_X - 6;
const HEADER_H = 26;
const INDEX_ROW_H = 21;

interface Measured {
  product: Product;
  lines: string[];
  height: number;
}

function measure(ctx: CanvasRenderingContext2D, product: Product): Measured {
  ctx.font = font(700, 10);
  const lines = clip(ctx, wrap(ctx, product.name, NAME_W), NAME_W, 3);
  const text = lines.length * 13 + 14;
  return { product, lines, height: Math.max(ROW_IMAGE_H + 12, text + 16) };
}

function drawRow(
  page: Page,
  row: Measured,
  y: number,
  image: HTMLImageElement | null,
  texts: ReceivedPdfTexts,
) {
  const { ctx } = page;
  const top = y + (row.height - ROW_IMAGE_H) / 2;
  ctx.save();
  roundRect(ctx, M + 2, top, ROW_IMAGE_W, ROW_IMAGE_H, 4);
  ctx.fillStyle = '#fff';
  ctx.fill();
  ctx.clip();
  if (image && image.naturalWidth > 0) {
    const fit = Math.min(ROW_IMAGE_W / image.naturalWidth, ROW_IMAGE_H / image.naturalHeight);
    const w = image.naturalWidth * fit;
    const h = image.naturalHeight * fit;
    ctx.drawImage(image, M + 2 + (ROW_IMAGE_W - w) / 2, top + (ROW_IMAGE_H - h) / 2, w, h);
  }
  ctx.restore();
  roundRect(ctx, M + 2, top, ROW_IMAGE_W, ROW_IMAGE_H, 4);
  ctx.strokeStyle = RULE;
  ctx.lineWidth = 0.75;
  ctx.stroke();

  const textHeight = row.lines.length * 13 + 14;
  let ty = y + (row.height - textHeight) / 2 + 10;
  ctx.font = font(700, 10);
  ctx.fillStyle = INK;
  ctx.textAlign = 'left';
  for (const line of row.lines) {
    ctx.fillText(line, TEXT_X, ty);
    ty += 13;
  }
  ctx.font = font(400, 8);
  ctx.fillStyle = GREY;
  ctx.fillText(texts.code(row.product.sku), TEXT_X, ty + 2);

  const price = row.product.price;
  ctx.textAlign = 'right';
  ctx.font = price ? font(700, 12) : font(400, 9);
  ctx.fillStyle = price ? GREEN : GREY;
  ctx.fillText(price ? formatTugrik(price) : texts.noPrice, W - M - 4, y + row.height / 2 + 4);
  ctx.textAlign = 'left';

  ctx.fillStyle = RULE;
  ctx.fillRect(M, y + row.height - 0.5, W - 2 * M, 0.5);
}

function drawCategoryHeader(page: Page, y: number, name: string, count: string) {
  const { ctx } = page;
  roundRect(ctx, M, y, W - 2 * M, HEADER_H, 6);
  ctx.fillStyle = GREEN;
  ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.font = font(400, 8);
  const countWidth = ctx.measureText(count).width;
  ctx.textAlign = 'right';
  ctx.fillText(count, W - M - 10, y + 16.5);
  ctx.textAlign = 'left';
  ctx.font = font(700, 11);
  const [line] = clip(ctx, wrap(ctx, name, W - 2 * M - 30 - countWidth), W - 2 * M - 30, 1);
  ctx.fillText(line ?? '', M + 10, y + 17);
}

/** The cover's top part (logo, title, period, phone); returns where the summary goes. */
function drawCover(page: Page, texts: ReceivedPdfTexts, logo: HTMLImageElement | null): number {
  const { ctx } = page;
  let y = 14;
  if (logo && logo.naturalWidth > 0) {
    const w = 150;
    const h = (logo.naturalHeight / logo.naturalWidth) * w;
    ctx.drawImage(logo, (W - w) / 2, y, w, h);
    y += h + 6;
  }
  ctx.textAlign = 'center';
  ctx.fillStyle = GREEN;
  ctx.font = font(700, 15);
  for (const line of wrap(ctx, texts.title, W - 2 * M)) {
    y += 17;
    ctx.fillText(line, W / 2, y);
  }
  ctx.fillStyle = INK;
  ctx.font = font(400, 10);
  y += 17;
  ctx.fillText(texts.period, W / 2, y);
  if (texts.locations) {
    ctx.font = font(400, 9);
    ctx.fillStyle = GREY;
    for (const line of clip(ctx, wrap(ctx, texts.locations, W - 2 * M), W - 2 * M, 2)) {
      y += 13;
      ctx.fillText(line, W / 2, y);
    }
  }
  y += 12;
  if (texts.phone) {
    const boxH = texts.contact ? 68 : 54;
    roundRect(ctx, M, y, W - 2 * M, boxH, 8);
    ctx.fillStyle = '#eaf5ec';
    ctx.fill();
    ctx.fillStyle = GREY;
    ctx.font = font(400, 8);
    ctx.fillText(texts.phoneLabel, W / 2, y + 15);
    ctx.fillStyle = GREEN;
    ctx.font = font(700, 18);
    ctx.fillText(texts.phone, W / 2, y + 36);
    const phoneWidth = ctx.measureText(texts.phone).width;
    const digits = texts.phone.replace(/[^\d+]/g, '');
    if (digits) {
      page.links.push({
        x: W / 2 - phoneWidth / 2 - 6,
        y: y + 20,
        w: phoneWidth + 12,
        h: 22,
        to: { uri: `tel:${digits}` },
      });
    }
    if (texts.contact) {
      ctx.fillStyle = INK;
      ctx.font = font(400, 9);
      ctx.fillText(`(${texts.contact})`, W / 2, y + 54);
    }
    y += boxH + 8;
  }
  ctx.textAlign = 'left';
  return y;
}

export interface ReceivedPdfInput {
  report: ReceivedProductsReport;
  texts: ReceivedPdfTexts;
  logoUrl: string | null;
  /** How much of the work is done, 0 … 100, never going back. */
  onProgress?: (percent: number) => void;
  /** Stops the work: the promise then rejects with the signal's reason. */
  signal?: AbortSignal;
}

/** The pictures take most of the time; the rest is shared by the pages' drawing and saving. */
const PICTURES_SHARE = 80;
const DRAWING_SHARE = 10;

/** Lets the window draw the progress and hear «Зогсоох» between two pages. */
const breathe = () => new Promise<void>((resolve) => window.setTimeout(resolve, 0));

/** The whole list as a PDF file. */
export async function receivedProductsPdf(input: ReceivedPdfInput): Promise<Blob> {
  const { report, texts, signal } = input;
  input.onProgress?.(0);
  await fontsReady();
  signal?.throwIfAborted();
  const urls = [...new Set(report.products.flatMap((p) => (p.thumbUrl ? [p.thumbUrl] : [])))];
  const total = urls.length;
  const [images, logo] = await Promise.all([
    loadImages(
      urls,
      (done) => input.onProgress?.(Math.floor((done / total) * PICTURES_SHARE)),
      signal,
    ),
    input.logoUrl ? loadImage(input.logoUrl, signal) : Promise.resolve(null),
  ]);
  signal?.throwIfAborted();
  input.onProgress?.(PICTURES_SHARE);

  const pages: Page[] = [];
  const add = () => {
    const page = newPage();
    pages.push(page);
    return page;
  };
  const bottom = FOOTER_TOP - 6;

  // The cover and the categories' list; their links are filled in once the products are laid out.
  let page = add();
  let y = drawCover(page, texts, logo);
  page.ctx.textAlign = 'center';
  page.ctx.fillStyle = GREY;
  page.ctx.font = font(400, 8);
  page.ctx.fillText(texts.summary, W / 2, y + 8);
  page.ctx.textAlign = 'left';
  y += 18;
  const categoryName = (category: Category) => category.name ?? texts.noCategory;
  const indexLinks: { link: PdfLink; category: number }[] = [];
  report.categories.forEach((category, index) => {
    if (y + INDEX_ROW_H > bottom) {
      page = add();
      y = M;
    }
    const { ctx } = page;
    ctx.font = font(400, 10);
    ctx.fillStyle = INK;
    const [name] = clip(ctx, wrap(ctx, categoryName(category), W - 2 * M - 50), W - 2 * M - 50, 1);
    ctx.fillText(name ?? '', M + 4, y + 14);
    ctx.textAlign = 'right';
    ctx.fillStyle = GREEN;
    ctx.font = font(700, 10);
    ctx.fillText(`${category.count}  ›`, W - M - 4, y + 14);
    ctx.textAlign = 'left';
    ctx.fillStyle = RULE;
    ctx.fillRect(M, y + INDEX_ROW_H - 0.5, W - 2 * M, 0.5);
    const link: PdfLink = { x: M, y, w: W - 2 * M, h: INDEX_ROW_H, to: { page: 0 } };
    page.links.push(link);
    indexLinks.push({ link, category: index });
    y += INDEX_ROW_H;
  });

  // The products, each category under its header; a category cut by a page goes on under its
  // name «(үргэлжлэл)».
  const starts: { page: number; top: number }[] = [];
  page = add();
  y = M;
  let offset = 0;
  for (const [index, category] of report.categories.entries()) {
    const rows = report.products
      .slice(offset, offset + category.count)
      .map((product) => measure(page.ctx, product));
    offset += category.count;
    const first = rows[0]?.height ?? 0;
    if (y + HEADER_H + 8 + first > bottom) {
      page = add();
      y = M;
    }
    starts[index] = { page: pages.length - 1, top: Math.max(0, y - 4) };
    drawCategoryHeader(page, y, categoryName(category), texts.count(category.count));
    y += HEADER_H + 6;
    for (const row of rows) {
      if (y + row.height > bottom) {
        page = add();
        y = M;
        drawCategoryHeader(
          page,
          y,
          texts.continued(categoryName(category)),
          texts.count(category.count),
        );
        y += HEADER_H + 6;
      }
      const url = row.product.thumbUrl;
      drawRow(page, row, y, url ? (images.get(url) ?? null) : null, texts);
      y += row.height;
    }
    y += 14;
    await breathe();
    signal?.throwIfAborted();
    input.onProgress?.(
      PICTURES_SHARE + Math.floor((offset / report.products.length) * DRAWING_SHARE),
    );
  }
  for (const { link, category } of indexLinks) {
    const start = starts[category];
    if (start) link.to = start;
  }

  pages.forEach((p, index) => footer(p, texts, index, pages.length));
  const out: PdfPage[] = pages.map((p) => ({ canvas: p.canvas, links: p.links }));
  const saved = PICTURES_SHARE + DRAWING_SHARE;
  return picturePdf(out, {
    ...(signal ? { signal } : {}),
    onPage: (done) => input.onProgress?.(saved + Math.floor((done / out.length) * (100 - saved))),
    title: texts.title,
    author: texts.company,
    width: W,
    height: H,
    quality: 0.8,
  });
}
