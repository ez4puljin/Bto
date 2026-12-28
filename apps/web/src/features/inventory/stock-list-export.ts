/**
 * The ticked rows of the stock list as a sheet (owner 2026-12-03): an Excel file built in the
 * browser (a stored zip of the five parts a workbook needs; inline strings, no styles) and a print
 * of the same table through a hidden frame. The table is what the list shows: code, name, each
 * warehouse's quantity, the balance, the balance in boxes and pieces, what is available and, for
 * cost holders, the value.
 */

import { columnName, escapeXml, workbookBlob } from '@/lib/xlsx';

/**
 * A cell: `{ n }` is a number written as its exact decimal text (Excel sums it; never a float), a
 * string is text.
 */
export type SheetCell = string | { n: string } | null;

export interface Sheet {
  title: string;
  header: readonly string[];
  rows: readonly (readonly SheetCell[])[];
  /** The columns that hold numbers, right-aligned in print. */
  numeric: readonly boolean[];
}

/** The cell as the print shows it: numbers grouped by thousands. */
function cellText(cell: SheetCell): string {
  if (cell === null) return '';
  if (typeof cell === 'string') return cell;
  const [whole = '0', fraction = ''] = cell.n.split('.');
  const sign = whole.startsWith('-') ? '-' : '';
  const grouped = whole.slice(sign.length).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${sign}${grouped}${fraction ? `.${fraction}` : ''}`;
}

function cellXml(cell: SheetCell, ref: string): string {
  if (cell === null || cell === '') return '';
  if (typeof cell !== 'string') return `<c r="${ref}"><v>${cell.n}</v></c>`;
  return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(cell)}</t></is></c>`;
}

function sheetXml(sheet: Sheet): string {
  const all = [sheet.header, ...sheet.rows];
  const widths = sheet.header.map((_, column) =>
    Math.min(60, Math.max(8, ...all.map((row) => cellText(row[column] ?? null).length + 2))),
  );
  const cols = widths
    .map((width, at) => `<col min="${at + 1}" max="${at + 1}" width="${width}" customWidth="1"/>`)
    .join('');
  const body = all
    .map(
      (row, r) =>
        `<row r="${r + 1}">${row.map((cell, c) => cellXml(cell, `${columnName(c)}${r + 1}`)).join('')}</row>`,
    )
    .join('');
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' +
    `<cols>${cols}</cols><sheetData>${body}</sheetData></worksheet>`
  );
}

/** The sheet as an .xlsx file. */
export function sheetToXlsx(sheet: Sheet): Blob {
  return workbookBlob({ name: sheet.title, xml: sheetXml(sheet) });
}

const escapeHtml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Prints the sheet as an A4 table through a hidden frame, so no window is opened. */
export function printSheet(sheet: Sheet, subtitle: string): void {
  const align = (at: number) => (sheet.numeric[at] ? ' class="n"' : '');
  const html =
    '<!doctype html><html><head><meta charset="utf-8"><title>' +
    escapeHtml(sheet.title) +
    '</title><style>' +
    '@page{size:A4 landscape;margin:10mm}' +
    'body{font-family:Inter,"Noto Sans",Arial,sans-serif;font-size:10pt;color:#000;margin:0}' +
    'h1{font-size:13pt;margin:0 0 2mm}p{margin:0 0 4mm;font-size:9pt}' +
    'table{border-collapse:collapse;width:100%}' +
    'th,td{border:1px solid #888;padding:1.2mm 2mm;vertical-align:top}' +
    'th{background:#eee;font-weight:600;text-align:center}' +
    'td.n{text-align:center;white-space:nowrap}thead{display:table-header-group}tr{break-inside:avoid}' +
    '</style></head><body><h1>' +
    escapeHtml(sheet.title) +
    '</h1><p>' +
    escapeHtml(subtitle) +
    '</p><table><thead><tr>' +
    sheet.header.map((head) => `<th>${escapeHtml(head)}</th>`).join('') +
    '</tr></thead><tbody>' +
    sheet.rows
      .map(
        (row) =>
          '<tr>' +
          row.map((cell, at) => `<td${align(at)}>${escapeHtml(cellText(cell))}</td>`).join('') +
          '</tr>',
      )
      .join('') +
    '</tbody></table></body></html>';
  const frame = document.createElement('iframe');
  frame.style.position = 'fixed';
  frame.style.width = '0';
  frame.style.height = '0';
  frame.style.border = '0';
  document.body.appendChild(frame);
  const target = frame.contentWindow;
  if (!target) {
    frame.remove();
    return;
  }
  target.document.open();
  target.document.write(html);
  target.document.close();
  const cleanup = () => setTimeout(() => frame.remove(), 1000);
  target.addEventListener('afterprint', cleanup);
  setTimeout(() => {
    target.focus();
    target.print();
  }, 50);
}
