/**
 * A PDF whose every page is one JPEG picture (DCTDecode needs no encoder, so no PDF library),
 * with optional clickable areas: a jump to another page or an outside link (`tel:`, `https:`).
 * Used where a page is drawn on a canvas in the web font (the order sheet, the received-goods list).
 */

/** A clickable area in PDF points from the page's top left corner. */
export interface PdfLink {
  x: number;
  y: number;
  w: number;
  h: number;
  /** A page index (0 based) to jump to, at `top` points from its top; or an outside address. */
  to: { page: number; top?: number } | { uri: string };
}

export interface PdfPage {
  canvas: HTMLCanvasElement;
  links?: PdfLink[];
}

export interface PdfOptions {
  title: string;
  author?: string;
  /** The page size in points; A4 when absent. */
  width?: number;
  height?: number;
  /** JPEG quality, 0..1. */
  quality?: number;
  /** Called after each page is turned into its picture, with how many are done. */
  onPage?: (done: number) => void;
  /** Stops between two pages: the promise then rejects with the signal's reason. */
  signal?: AbortSignal;
}

export function canvasBlob(
  canvas: HTMLCanvasElement,
  type: string,
  quality?: number,
): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('no blob'))), type, quality),
  );
}

/** A PDF text string in UTF-16BE with its byte-order mark, as hex. */
function utf16Hex(text: string): string {
  let hex = 'FEFF';
  for (let index = 0; index < text.length; index += 1) {
    hex += text.charCodeAt(index).toString(16).padStart(4, '0').toUpperCase();
  }
  return hex;
}

/** An outside address as a PDF literal string (only printable ASCII is kept). */
function pdfAscii(text: string): string {
  return text.replace(/[^\x20-\x7e]/g, '').replace(/[\\()]/g, (c) => `\\${c}`);
}

const num = (value: number) => (Math.round(value * 100) / 100).toString();

export async function picturePdf(pages: PdfPage[], options: PdfOptions): Promise<Blob> {
  const width = options.width ?? 595.28;
  const height = options.height ?? 841.89;
  // One page at a time: a long list keeps the window answering, and can be stopped.
  const jpegs: Uint8Array[] = [];
  for (const page of pages) {
    options.signal?.throwIfAborted();
    const jpeg = await canvasBlob(page.canvas, 'image/jpeg', options.quality ?? 0.9);
    jpegs.push(new Uint8Array(await jpeg.arrayBuffer()));
    options.onPage?.(jpegs.length);
  }
  options.signal?.throwIfAborted();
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
  // 1 catalog, 2 pages, 3 info; then per page: page, content, image; then the links.
  const pageIds = jpegs.map((_, index) => 4 + index * 3);
  let nextId = 4 + jpegs.length * 3;
  const linkIds = pages.map((page) => (page.links ?? []).map(() => nextId++));
  push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  object(1, ['<< /Type /Catalog /Pages 2 0 R >>']);
  object(2, [
    `<< /Type /Pages /Count ${jpegs.length} /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] >>`,
  ]);
  const author = options.author ? ` /Author <${utf16Hex(options.author)}>` : '';
  object(3, [`<< /Title <${utf16Hex(options.title)}>${author} /Producer (Bto) >>`]);
  jpegs.forEach((jpeg, index) => {
    const id = pageIds[index]!;
    const canvas = pages[index]!.canvas;
    const annots = linkIds[index]!.length
      ? ` /Annots [${linkIds[index]!.map((link) => `${link} 0 R`).join(' ')}]`
      : '';
    object(id, [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${num(width)} ${num(height)}] ` +
        `/Resources << /XObject << /Im0 ${id + 2} 0 R >> >> /Contents ${id + 1} 0 R${annots} >>`,
    ]);
    const content = `q ${num(width)} 0 0 ${num(height)} 0 0 cm /Im0 Do Q`;
    object(id + 1, [`<< /Length ${content.length} >>\nstream\n${content}\nendstream`]);
    object(id + 2, [
      `<< /Type /XObject /Subtype /Image /Width ${canvas.width} /Height ${canvas.height} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`,
      jpeg,
      '\nendstream',
    ]);
  });
  pages.forEach((page, index) => {
    (page.links ?? []).forEach((link, n) => {
      const rect = `[${num(link.x)} ${num(height - link.y - link.h)} ${num(link.x + link.w)} ${num(height - link.y)}]`;
      const target =
        'uri' in link.to
          ? `/A << /S /URI /URI (${pdfAscii(link.to.uri)}) >>`
          : `/Dest [${pageIds[Math.min(link.to.page, pageIds.length - 1)]} 0 R /XYZ 0 ${num(height - (link.to.top ?? 0))} null]`;
      object(linkIds[index]![n]!, [
        `<< /Type /Annot /Subtype /Link /Rect ${rect} /Border [0 0 0] ${target} >>`,
      ]);
    });
  });
  const count = nextId;
  const xref = length;
  push(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let id = 1; id < count; id += 1) push(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`);
  push(`trailer\n<< /Size ${count} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(chunks as BlobPart[], { type: 'application/pdf' });
}
