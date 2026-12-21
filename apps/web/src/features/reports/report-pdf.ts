import { pdfOfPages } from '@/features/procurement/order-sheet-file';

/**
 * A report table as an A4 PDF (owner 2026-12-21, «Милко нийлүүлэгч»: «Бүх тайланг Pdf файлаар
 * татах … PDF толгой дээр байгууллагын мэдээлэл … Сонгосон огноо нөхцөл … гаргасан хүний нэр»):
 * the organisation's details at the top left, the title, the chosen conditions, who made the file
 * and when, then the table with its head on every page and the total row; drawn on a canvas in
 * Inter like the purchase order sheet and saved through its `pdfOfPages`.
 */

export interface PdfColumn {
  label: string;
  /** Width in mm; the columns share the 186 mm inside the margins in proportion. */
  mm: number;
  right?: boolean;
}

export interface ReportPdf {
  /** The organisation's lines: the name first (bold), then numbers, address, phone. */
  org: string[];
  title: string;
  /** The chosen conditions, «label: value». */
  facts: [string, string][];
  /** «Гаргасан: name, time». */
  madeBy: string;
  columns: PdfColumn[];
  rows: string[][];
  /** The total row: its label spans the leading columns up to the first value. */
  total?: { label: string; cells: string[] } | undefined;
  empty: string;
  page: (page: number, pages: number) => string;
}

const PAGE_W = 1654;
const PAGE_H = 2339;
const MM = PAGE_W / 210;
const MARGIN = Math.round(12 * MM);
const INNER = PAGE_W - 2 * MARGIN;
const FONT = '"Inter Variable", Inter, Arial, sans-serif';
const BASE = 21;
const LINE = 28;
const PAD = 8;

interface Block {
  height: number;
  draw: (ctx: CanvasRenderingContext2D, y: number) => void;
}

const font = (weight: number, size = BASE) => `${weight} ${size}px ${FONT}`;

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

interface Box {
  x: number;
  w: number;
  right: boolean;
}

function boxesOf(columns: readonly PdfColumn[]): Box[] {
  const total = columns.reduce((sum, column) => sum + column.mm, 0);
  let x = MARGIN;
  return columns.map((column) => {
    const w = (column.mm / total) * INNER;
    const box = { x, w, right: column.right ?? false };
    x += w;
    return box;
  });
}

function rowBlock(
  ctx: CanvasRenderingContext2D,
  boxes: readonly Box[],
  cells: readonly string[],
  options: { bold?: boolean; fill?: string },
): Block {
  ctx.font = font(options.bold ? 600 : 400);
  const wrapped = boxes.map((box, index) => wrap(ctx, cells[index] ?? '', box.w - 2 * PAD));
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
        c.textAlign = box.right ? 'right' : 'left';
        const tx = box.right ? box.x + box.w - PAD : box.x + PAD;
        (wrapped[index] ?? []).forEach((line, n) => c.fillText(line, tx, y + PAD + n * LINE + 3));
      });
      c.textAlign = 'left';
    },
  };
}

function headerBlock(ctx: CanvasRenderingContext2D, report: ReportPdf): Block {
  const orgLines = report.org.filter(Boolean);
  ctx.font = font(400);
  const facts = report.facts.map(([label, value]) => {
    ctx.font = font(400);
    const labelWidth = ctx.measureText(`${label}: `).width;
    ctx.font = font(600);
    return { label, labelWidth, lines: wrap(ctx, value, INNER - labelWidth) };
  });
  const orgHeight = orgLines.length * LINE;
  const factsHeight = facts.reduce((sum, fact) => sum + fact.lines.length * LINE + 2, 0);
  const titleTop = orgHeight + 24;
  const factsTop = titleTop + 50 + 14;
  const height = factsTop + factsHeight + LINE + 24;
  return {
    height,
    draw: (c, y) => {
      c.textBaseline = 'top';
      c.fillStyle = '#000';
      orgLines.forEach((line, n) => {
        c.font = n === 0 ? font(700, 24) : font(400, 19);
        c.fillStyle = n === 0 ? '#000' : '#333';
        c.fillText(line, MARGIN, y + n * LINE);
      });
      c.fillStyle = '#000';
      c.font = font(700, 34);
      c.textAlign = 'center';
      c.fillText(report.title, PAGE_W / 2, y + titleTop);
      c.textAlign = 'left';
      let top = y + factsTop;
      for (const fact of facts) {
        c.font = font(400);
        c.fillStyle = '#444';
        c.fillText(`${fact.label}:`, MARGIN, top);
        c.font = font(600);
        c.fillStyle = '#000';
        fact.lines.forEach((line, n) => c.fillText(line, MARGIN + fact.labelWidth, top + n * LINE));
        top += fact.lines.length * LINE + 2;
      }
      c.font = font(400, 18);
      c.fillStyle = '#444';
      c.fillText(report.madeBy, MARGIN, top + 4);
      c.fillStyle = '#000';
      c.fillRect(MARGIN, y + height - 10, INNER, 2);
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

async function fontsReady(): Promise<void> {
  const sample = 'Аа Өө Үү Aa 0123 ₮ №';
  await Promise.all(
    [400, 600, 700].map((weight) =>
      document.fonts.load(`${weight} ${BASE}px "Inter Variable"`, sample).catch(() => []),
    ),
  );
}

/** The report on A4 pages: the header on the first, the table's head on each, numbered. */
async function reportPages(report: ReportPdf): Promise<HTMLCanvasElement[]> {
  await fontsReady();
  const [, measure] = newCanvas(1);
  const boxes = boxesOf(report.columns);
  const header = headerBlock(measure, report);
  const hasRows = report.rows.length > 0;
  const head = hasRows
    ? rowBlock(
        measure,
        boxes,
        report.columns.map((column) => column.label),
        { bold: true, fill: '#eeeeee' },
      )
    : null;
  const body: Block[] = hasRows
    ? report.rows.map((cells) => rowBlock(measure, boxes, cells, {}))
    : [textBlock(measure, report.empty)];
  if (hasRows && report.total) {
    const span = boxes.length - report.total.cells.length;
    const first = boxes[0];
    const merged: Box[] = first
      ? [
          {
            x: first.x,
            w: boxes.slice(0, span).reduce((sum, box) => sum + box.w, 0),
            right: false,
          },
          ...boxes.slice(span),
        ]
      : [];
    body.push(
      rowBlock(measure, merged, [report.total.label, ...report.total.cells], { bold: true }),
    );
  }
  const bottom = PAGE_H - MARGIN - 40;
  const pages: Block[][] = [[header, ...(head ? [head] : [])]];
  let used = MARGIN + header.height + (head?.height ?? 0);
  for (const block of body) {
    if (used + block.height > bottom) {
      const page = head ? [head] : [];
      pages.push(page);
      used = MARGIN + (head?.height ?? 0);
    }
    pages[pages.length - 1]?.push(block);
    used += block.height;
  }
  return pages.map((blocks, index) => {
    const [canvas, ctx] = newCanvas(PAGE_H);
    let y = MARGIN;
    for (const block of blocks) {
      block.draw(ctx, y);
      y += block.height;
    }
    ctx.font = font(400, 18);
    ctx.fillStyle = '#444';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'top';
    ctx.fillText(report.page(index + 1, pages.length), PAGE_W - MARGIN, PAGE_H - MARGIN);
    return canvas;
  });
}

export async function reportPdf(report: ReportPdf): Promise<Blob> {
  return pdfOfPages(await reportPages(report), report.title);
}
