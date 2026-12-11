import { Decimal } from '@tugeel/shared/money';
import { formatQty } from '@/lib/money';
import type { PurchaseOrderPrint } from './api';

/**
 * One supplier's order sheet as a file to send (owner 2026-12-11: «нийлүүлэгч рүү орж тухайн
 * нийлүүлэгчийн захиалгын pdf гардаг байх», «шууд хуулах дараад бусад програмд paste хийдэг»):
 * the same sheet as the browser print (`PurchaseOrderPrintPage`), drawn on a canvas in Inter and
 * saved as a PDF of A4 pages (one JPEG picture each; no PDF library) or as one tall PNG for the
 * clipboard, which takes pictures only.
 */

type Sheet = PurchaseOrderPrint['sheets'][number];

export interface SheetTexts {
  company: string;
  title: string;
  facts: [string, string][];
  head: string[];
  total: string;
  empty: string;
  signatures: [string, string];
  signature: string;
  page: (page: number, pages: number) => string;
}

/** A4 at 200 dpi. */
const PAGE_W = 1654;
const PAGE_H = 2339;
const MM = PAGE_W / 210;
const MARGIN = Math.round(12 * MM);
const INNER = PAGE_W - 2 * MARGIN;
const FONT = '"Inter Variable", Inter, Arial, sans-serif';
const BASE = 22;
const LINE = 30;
const PAD = 8;
/** Column widths in mm (186 mm inside the margins) and which are numbers (right aligned). */
const COLUMNS: { mm: number; right?: boolean }[] = [
  { mm: 8, right: true },
  { mm: 22 },
  { mm: 72 },
  { mm: 24 },
  { mm: 14 },
  { mm: 14, right: true },
  { mm: 18, right: true },
  { mm: 14, right: true },
];

interface Block {
  height: number;
  /** Repeated at the top of every page after the first (the table's head). */
  draw: (ctx: CanvasRenderingContext2D, y: number) => void;
}

const font = (weight: number, size = BASE) => `${weight} ${size}px ${FONT}`;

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

function columnXs(): { x: number; w: number; right?: boolean }[] {
  const total = COLUMNS.reduce((sum, column) => sum + column.mm, 0);
  let x = MARGIN;
  return COLUMNS.map((column) => {
    const w = (column.mm / total) * INNER;
    const at = { x, w, right: column.right };
    x += w;
    return at;
  });
}

function tableRow(
  ctx: CanvasRenderingContext2D,
  cells: string[],
  options: { bold?: boolean; fill?: string; span?: number },
): Block {
  const xs = columnXs();
  // A cell that spans the first `span` columns (the total row's text).
  const span = options.span ?? 1;
  const boxes = [
    {
      x: xs[0]!.x,
      w: xs.slice(0, span).reduce((s, c) => s + c.w, 0),
      right: span === 1 && xs[0]!.right,
    },
    ...xs.slice(span),
  ];
  ctx.font = font(options.bold ? 600 : 400);
  const wrapped = cells.map((cell, index) => wrap(ctx, cell, boxes[index]!.w - 2 * PAD));
  const height = Math.max(...wrapped.map((lines) => lines.length)) * LINE + 2 * PAD;
  return {
    height,
    draw: (c, y) => {
      if (options.fill) {
        c.fillStyle = options.fill;
        c.fillRect(MARGIN, y, INNER, height);
      }
      c.strokeStyle = '#555';
      c.lineWidth = 1.5;
      c.fillStyle = '#000';
      c.font = font(options.bold ? 600 : 400);
      c.textBaseline = 'top';
      boxes.forEach((box, index) => {
        c.strokeRect(box.x, y, box.w, height);
        const lines = wrapped[index] ?? [];
        c.textAlign = box.right ? 'right' : 'left';
        const tx = box.right ? box.x + box.w - PAD : box.x + PAD;
        lines.forEach((line, n) => c.fillText(line, tx, y + PAD + n * LINE + 3));
      });
      c.textAlign = 'left';
    },
  };
}

function headerBlock(ctx: CanvasRenderingContext2D, texts: SheetTexts): Block {
  const half = INNER / 2 - 12;
  ctx.font = font(400);
  const facts = texts.facts.map(([label, value]) => {
    ctx.font = font(400);
    const labelWidth = ctx.measureText(`${label}: `).width;
    ctx.font = font(600);
    return { label, lines: wrap(ctx, value, half - labelWidth), labelWidth };
  });
  const rows: number[] = [];
  for (let index = 0; index < facts.length; index += 2) {
    rows.push(Math.max(facts[index]?.lines.length ?? 0, facts[index + 1]?.lines.length ?? 0));
  }
  const factsHeight = rows.reduce((sum, count) => sum + count * LINE + 4, 0);
  const height = 34 + 16 + 46 + 16 + factsHeight + 20;
  return {
    height,
    draw: (c, y) => {
      c.fillStyle = '#000';
      c.textBaseline = 'top';
      c.font = font(600, 26);
      c.fillText(texts.company, MARGIN, y);
      c.font = font(700, 36);
      c.textAlign = 'center';
      c.fillText(texts.title, PAGE_W / 2, y + 50);
      c.textAlign = 'left';
      let top = y + 50 + 46 + 16;
      rows.forEach((count, row) => {
        [0, 1].forEach((side) => {
          const fact = facts[row * 2 + side];
          if (!fact) return;
          const x = MARGIN + side * (INNER / 2 + 12);
          c.font = font(400);
          c.fillStyle = '#444';
          c.fillText(`${fact.label}:`, x, top);
          c.font = font(600);
          c.fillStyle = '#000';
          fact.lines.forEach((line, n) => c.fillText(line, x + fact.labelWidth, top + n * LINE));
        });
        top += count * LINE + 4;
      });
      c.fillRect(MARGIN, y + height - 10, INNER, 2);
    },
  };
}

function signatureBlock(texts: SheetTexts): Block {
  const height = 150;
  return {
    height,
    draw: (c, y) => {
      c.fillStyle = '#000';
      c.textBaseline = 'top';
      texts.signatures.forEach((label, side) => {
        const x = MARGIN + side * (INNER / 2 + 24);
        const w = INNER / 2 - 24;
        c.font = font(400);
        c.textAlign = 'left';
        c.fillText(`${label}:`, x, y + 40);
        c.fillRect(x, y + 110, w, 2);
        c.font = font(400, 18);
        c.textAlign = 'center';
        c.fillText(texts.signature, x + w / 2, y + 118);
      });
      c.textAlign = 'left';
    },
  };
}

function textBlock(ctx: CanvasRenderingContext2D, text: string): Block {
  ctx.font = font(400);
  const lines = wrap(ctx, text, INNER);
  return {
    height: lines.length * LINE + 20,
    draw: (c, y) => {
      c.font = font(400);
      c.fillStyle = '#000';
      c.textBaseline = 'top';
      lines.forEach((line, n) => c.fillText(line, MARGIN, y + 10 + n * LINE));
    },
  };
}

const kgText = (value: Decimal) => formatQty(value.toDecimalPlaces(2).toString());

function layout(ctx: CanvasRenderingContext2D, sheet: Sheet, texts: SheetTexts) {
  const head = tableRow(ctx, texts.head, { bold: true, fill: '#eeeeee' });
  const rows = sheet.lines.map((line, index) =>
    tableRow(
      ctx,
      [
        String(index + 1),
        line.sku,
        line.name,
        line.warehouseName ?? '',
        line.unitName,
        formatQty(line.qty),
        `${formatQty(line.qtyBase)} ${line.baseUnitName}`,
        line.weightKg ? kgText(new Decimal(line.weightKg)) : '',
      ],
      {},
    ),
  );
  const pieces = sheet.lines.reduce((sum, line) => sum.plus(line.qtyBase), new Decimal(0));
  const kg = sheet.lines.reduce(
    (sum, line) => (line.weightKg ? sum.plus(line.weightKg) : sum),
    new Decimal(0),
  );
  const total =
    sheet.lines.length > 0
      ? tableRow(ctx, [texts.total, formatQty(pieces.toString()), kgText(kg)], {
          bold: true,
          span: 6,
        })
      : null;
  return {
    header: headerBlock(ctx, texts),
    head: sheet.lines.length > 0 ? head : null,
    body:
      sheet.lines.length > 0 ? [...rows, ...(total ? [total] : [])] : [textBlock(ctx, texts.empty)],
    signature: signatureBlock(texts),
  };
}

function newCanvas(height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = PAGE_W;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('no canvas');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  return [canvas, ctx];
}

/** The web font in the weights drawn, with its Cyrillic letters, before the canvas uses it. */
async function fontsReady(): Promise<void> {
  const sample = 'Аа Өө Үү Aa 0123 ₮ №';
  await Promise.all(
    [400, 600, 700].map((weight) =>
      document.fonts.load(`${weight} ${BASE}px "Inter Variable"`, sample).catch(() => []),
    ),
  );
}

/** The sheet on A4 pages: the header on the first, the table's head on each, numbered. */
export async function sheetPages(sheet: Sheet, texts: SheetTexts): Promise<HTMLCanvasElement[]> {
  await fontsReady();
  const [, measure] = newCanvas(1);
  const parts = layout(measure, sheet, texts);
  const bottom = PAGE_H - MARGIN - 40;
  const pages: Block[][] = [[parts.header, ...(parts.head ? [parts.head] : [])]];
  let used = MARGIN + parts.header.height + (parts.head?.height ?? 0);
  for (const block of [...parts.body, parts.signature]) {
    if (used + block.height > bottom && pages[pages.length - 1]!.length > 0) {
      const page: Block[] = block === parts.signature || !parts.head ? [] : [parts.head];
      pages.push(page);
      used = MARGIN + page.reduce((sum, b) => sum + b.height, 0);
    }
    pages[pages.length - 1]!.push(block);
    used += block.height;
  }
  return pages.map((blocks, index) => {
    const [canvas, ctx] = newCanvas(PAGE_H);
    let y = MARGIN;
    for (const block of blocks) {
      block.draw(ctx, y);
      y += block.height;
    }
    if (pages.length > 1) {
      ctx.font = font(400, 18);
      ctx.fillStyle = '#444';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'top';
      ctx.fillText(texts.page(index + 1, pages.length), PAGE_W - MARGIN, PAGE_H - MARGIN);
    }
    return canvas;
  });
}

/** The whole sheet as one tall picture, for pasting into a chat. */
export async function sheetPicture(sheet: Sheet, texts: SheetTexts): Promise<Blob> {
  await fontsReady();
  const [, measure] = newCanvas(1);
  const parts = layout(measure, sheet, texts);
  const blocks = [
    parts.header,
    ...(parts.head ? [parts.head] : []),
    ...parts.body,
    parts.signature,
  ];
  const height = MARGIN * 2 + blocks.reduce((sum, block) => sum + block.height, 0);
  const [canvas, ctx] = newCanvas(height);
  let y = MARGIN;
  for (const block of blocks) {
    block.draw(ctx, y);
    y += block.height;
  }
  return toBlob(canvas, 'image/png');
}

function toBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('no blob'))), type, quality),
  );
}

/** A PDF of A4 pages, each one JPEG picture filling the page (DCTDecode needs no encoder). */
export async function pdfOfPages(pages: HTMLCanvasElement[], title: string): Promise<Blob> {
  const jpegs = await Promise.all(
    pages.map(
      async (page) => new Uint8Array(await (await toBlob(page, 'image/jpeg', 0.9)).arrayBuffer()),
    ),
  );
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let length = 0;
  const push = (part: Uint8Array | string) => {
    const bytes = typeof part === 'string' ? encoder.encode(part) : part;
    chunks.push(bytes);
    length += bytes.length;
  };
  const object = (id: number, body: (Uint8Array | string)[]) => {
    offsets[id] = length;
    push(`${id} 0 obj\n`);
    body.forEach(push);
    push('\nendobj\n');
  };
  // 1 catalog, 2 pages, 3 info; then per page: page, content, image.
  const pageIds = jpegs.map((_, index) => 4 + index * 3);
  push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  object(1, ['<< /Type /Catalog /Pages 2 0 R >>']);
  object(2, [
    `<< /Type /Pages /Count ${jpegs.length} /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] >>`,
  ]);
  object(3, [`<< /Title <${utf16Hex(title)}> /Producer (Bto) >>`]);
  const width = 595.28;
  const height = 841.89;
  jpegs.forEach((jpeg, index) => {
    const id = pageIds[index]!;
    object(id, [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] ` +
        `/Resources << /XObject << /Im0 ${id + 2} 0 R >> >> /Contents ${id + 1} 0 R >>`,
    ]);
    const content = `q ${width} 0 0 ${height} 0 0 cm /Im0 Do Q`;
    object(id + 1, [`<< /Length ${content.length} >>\nstream\n${content}\nendstream`]);
    object(id + 2, [
      `<< /Type /XObject /Subtype /Image /Width ${PAGE_W} /Height ${PAGE_H} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`,
      jpeg,
      '\nendstream',
    ]);
  });
  const count = 4 + jpegs.length * 3;
  const xref = length;
  push(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let id = 1; id < count; id += 1) push(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`);
  push(`trailer\n<< /Size ${count} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(chunks as BlobPart[], { type: 'application/pdf' });
}

/** A PDF text string in UTF-16BE with its byte-order mark, as hex. */
function utf16Hex(text: string): string {
  let hex = 'FEFF';
  for (let index = 0; index < text.length; index += 1) {
    hex += text.charCodeAt(index).toString(16).padStart(4, '0').toUpperCase();
  }
  return hex;
}
