import { columnName, escapeXml, type WorkbookSheet, workbookBlob } from '@/lib/xlsx';
import { MINUS } from './book-format';

/**
 * The Excel of a report's paper as it stands on screen (owner 2026-12-28 «яг энэ харагдаж байгаагаар
 * нь эксэл файл татагдагддаг болго»): the title, the company, the period and the conditions, the
 * head with its merged cells, the groups, the rows with the detail that is open, the total and the
 * lines to sign. It is read off the paper itself, so a row opened or closed on screen is open or
 * closed in the file; what only works the screen (the ▸ buttons) stays out, as it does in print.
 * Amounts are numbers, so Excel sums them; a cut text is written whole.
 *
 * The paper is marked for it: `data-paper`, `data-row`, `data-indent`
 * (`book-kit.tsx`).
 */

export type BookExcelResult =
  | { status: 'ok'; blob: Blob }
  /** A row's detail could not be read: a file would lack its lines. */
  | { status: 'failed' }
  /** The report was left or its conditions changed while its detail was loading. */
  | { status: 'left' };

const POLL_MS = 200;

/** Whether some rows of the paper are still being read. */
export function bookLoading(paper: HTMLElement): boolean {
  return paper.querySelector('[data-row="loading"]') !== null;
}

/** The paper as an .xlsx file, once every open row's detail is there. */
export async function bookExcel(paper: HTMLElement): Promise<BookExcelResult> {
  const heading = () =>
    ['title', 'period', 'filters'].map((part) => partText(paper, part)).join('\n');
  const asked = heading();
  while (bookLoading(paper)) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    if (!paper.isConnected || heading() !== asked) return { status: 'left' };
  }
  const table = paper.querySelector('table');
  if (!table || paper.querySelector('[role="alert"]')) return { status: 'failed' };
  return { status: 'ok', blob: paperWorkbook(paper, table) };
}

/** A piece of a cell's text, bold where the screen has it so. */
export interface Run {
  text: string;
  bold: boolean;
}

type Align = 'left' | 'center' | 'right';
type Line = 'hair' | 'group' | 'head' | 'rule' | 'double' | 'mark';

export interface Style {
  size: number;
  bold?: boolean;
  muted?: boolean;
  fill?: string;
  align?: Align;
  valign?: 'center' | 'bottom';
  indent?: number;
  wrap?: boolean;
  /** Decimals of an amount; null for a text. */
  decimals?: number;
  left?: Line;
  right?: Line;
  top?: Line;
  bottom?: Line;
}

export interface Cell {
  /** 0-based. */
  column: number;
  span: number;
  rows: number;
  runs: Run[];
  /** The amount's exact decimal text. */
  number?: string;
  style: Style;
}

export interface Row {
  cells: Cell[];
  /** Folded under the row above it by Excel's own «+» / «−» (an outline). */
  folds?: boolean;
  /** In points; worked out of the longest wrapped text when left out. */
  height?: number;
}

/** The screen's colours (`index.css`) as Excel writes them. */
export const COLOURS = {
  text: 'FF1D1D1F',
  muted: 'FF636366',
  head: 'FFF2F2F7',
  open: 'FFF0F0F5',
  detail: 'FFF9F9FB',
} as const;

/** The lines of the paper: Excel's line and its colour. */
const LINES: Record<Line, { style: string; colour: string }> = {
  hair: { style: 'thin', colour: 'FFE3E6EB' },
  group: { style: 'thin', colour: 'FFBFC4CC' },
  head: { style: 'thin', colour: 'FF8E8E93' },
  rule: { style: 'thin', colour: 'FF1D1D1F' },
  double: { style: 'double', colour: 'FF1D1D1F' },
  mark: { style: 'medium', colour: 'FF0071E3' },
};

const FONT = 'Arial';
export const SIZE = 10;
export const SMALL = 9;
/** Column widths in characters. */
const MIN_WIDTH = 11;
const MONEY_WIDTH = 17;
const TEXT_WIDTH = 64;

/** What the screen shows of an element: its text without buttons and screen-reader words. */
function runsOf(element: Element): Run[] {
  const runs: Run[] = [];
  const walk = (node: Node, bold: boolean) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = (node.textContent ?? '').replace(/\s+/g, ' ');
      const last = runs[runs.length - 1];
      if (!text) return;
      if (last && last.bold === bold) last.text += text;
      else runs.push({ text, bold });
      return;
    }
    if (!(node instanceof Element)) return;
    if (node !== element && node.matches('button, svg, .sr-only')) return;
    for (const child of node.childNodes) walk(child, bold || node.tagName === 'STRONG');
  };
  walk(element, false);
  const first = runs[0];
  const last = runs[runs.length - 1];
  if (first) first.text = first.text.trimStart();
  if (last) last.text = last.text.trimEnd();
  return runs.filter((run) => run.text !== '');
}

const textOf = (runs: readonly Run[]) => runs.map((run) => run.text).join('');

function partText(paper: HTMLElement, part: string): string {
  const element = paper.querySelector(`[data-paper="${part}"]`);
  return element ? textOf(runsOf(element)) : '';
}

/** «−1,234.50» as «-1234.50», or null when the text is not an amount of the paper. */
function amountOf(text: string): string | null {
  const plain = text.replace(MINUS, '-');
  return /^-?\d{1,3}(,\d{3})*(\.\d+)?$/.test(plain) ? plain.replace(/,/g, '') : null;
}

/** The look of a table row's cells, before each cell's own. */
function rowStyle(row: HTMLTableRowElement): Style {
  const small = row.classList.contains('text-xs');
  switch (row.dataset.row) {
    case 'group':
      return { size: SIZE, bold: true, top: 'group' };
    case 'total':
      return { size: SIZE, bold: true, top: 'rule', bottom: 'double' };
    case 'detail':
      return { size: SMALL, muted: true, fill: COLOURS.detail };
    case 'note':
      return { size: SMALL, muted: true };
    case 'drill':
      return {
        size: small ? SMALL : SIZE,
        ...(row.getAttribute('aria-expanded') === 'true' ? { fill: COLOURS.open } : {}),
      };
    default:
      return { size: small ? SMALL : SIZE };
  }
}

/** The cells of a table row; `taken` are the columns a cell of a row above still fills. */
function rowCells(row: HTMLTableRowElement, taken: Map<number, number>): Cell[] {
  const base = rowStyle(row);
  const cells: Cell[] = [];
  let column = 0;
  for (const cell of row.cells) {
    while ((taken.get(column) ?? 0) > 0) column += 1;
    const head = cell.tagName === 'TH';
    const span = cell.colSpan;
    const style: Style = head
      ? {
          size: SMALL,
          bold: true,
          fill: COLOURS.head,
          valign: 'bottom',
          wrap: true,
          bottom: cell.rowSpan > 1 || row.nextElementSibling === null ? 'head' : 'hair',
        }
      : { ...base, valign: 'center', wrap: true, bottom: base.bottom ?? 'hair' };
    style.align = cell.classList.contains('text-right')
      ? 'right'
      : cell.classList.contains('text-center')
        ? 'center'
        : 'left';
    style.right = cell.classList.contains('border-r-border!') ? 'group' : 'hair';
    if (column === 0) style.left = row.dataset.row === 'detail' ? 'mark' : 'group';
    const indent = Number.parseInt(cell.dataset.indent ?? '', 10);
    if (indent) style.indent = indent;
    const runs = runsOf(cell);
    const number = head || style.align !== 'right' ? null : amountOf(textOf(runs));
    if (number !== null) style.decimals = number.split('.')[1]?.length ?? 0;
    cells.push({
      column,
      span,
      rows: cell.rowSpan,
      runs,
      ...(number === null ? {} : { number }),
      style,
    });
    if (cell.rowSpan > 1) {
      for (let at = column; at < column + span; at += 1) taken.set(at, cell.rowSpan);
    }
    column += span;
  }
  for (const [at, left] of taken) taken.set(at, left - 1);
  return cells;
}

/** What stands above and below a paper's table. */
export interface PaperParts {
  title: string;
  company: string;
  companyNote: string;
  period: string;
  currency: string;
  filters: string;
  /** The lines to sign. */
  signatures: string[];
}

/** The parts of the paper on screen. */
export function paperParts(paper: HTMLElement): PaperParts {
  return {
    title: partText(paper, 'title'),
    company: partText(paper, 'company'),
    companyNote: partText(paper, 'company-note'),
    period: partText(paper, 'period'),
    currency: partText(paper, 'currency'),
    filters: partText(paper, 'filters'),
    signatures: [...paper.querySelectorAll('[data-paper="signature"]')].map((signature) =>
      [...signature.children]
        .map((child) => (child.hasAttribute('aria-hidden') ? '_'.repeat(24) : child.textContent))
        .join(' '),
    ),
  };
}

function paperWorkbook(paper: HTMLElement, table: HTMLTableElement): Blob {
  const headTaken = new Map<number, number>();
  const bodyTaken = new Map<number, number>();
  const styles = new StyleBook();
  const sheet = paperSheet(
    paperParts(paper),
    {
      columns: table.querySelectorAll('colgroup > col').length,
      landscape: paper.dataset.orientation === 'landscape',
      head: [...(table.tHead?.rows ?? [])].map((row) => ({
        height: 18,
        cells: rowCells(row, headTaken),
      })),
      body: [...table.tBodies].flatMap((body) =>
        [...body.rows].map((row) => ({ cells: rowCells(row, bodyTaken) })),
      ),
    },
    styles,
  );
  return workbookBlob({ ...sheet, styles: styles.xml() });
}

/** A paper as a sheet: its parts around a table of `head` and `body` rows. */
export function paperSheet(
  parts: PaperParts,
  table: {
    columns: number;
    landscape: boolean;
    head: readonly Row[];
    body: readonly Row[];
    /** The tab's name, the title when left out. */
    name?: string;
  },
  styles: StyleBook,
): WorkbookSheet {
  const { columns, landscape } = table;
  const lastTwo = Math.max(1, columns - 2);
  const line = (column: number, span: number, text: string, style: Style): Cell => ({
    column,
    span,
    rows: 1,
    runs: text ? [{ text, bold: false }] : [],
    style: { valign: 'center', ...style },
  });
  const rows: Row[] = [
    {
      height: 26,
      cells: [line(0, columns, parts.title, { size: 14, bold: true, align: 'center' })],
    },
    {
      height: 16,
      cells: [
        line(0, 2, parts.company, { size: SIZE, bold: true, bottom: 'head' }),
        line(lastTwo, columns - lastTwo, parts.period, { size: SIZE, align: 'right' }),
      ],
    },
    {
      height: 14,
      cells: [
        line(0, 2, parts.companyNote, { size: SMALL, muted: true }),
        line(lastTwo, columns - lastTwo, parts.currency, {
          size: SMALL,
          muted: true,
          align: 'right',
        }),
      ],
    },
  ];
  if (parts.filters) {
    rows.push({ cells: [line(0, columns, parts.filters, { size: SIZE, wrap: true })] });
  }
  rows.push({ height: 6, cells: [] });

  const headFrom = rows.length;
  rows.push(...table.head);
  const headTo = rows.length;
  for (const row of table.body) rows.push(row);
  const tableTo = rows.length;
  const folds = table.body.some((row) => row.folds);

  if (parts.signatures.length > 0) rows.push({ height: 24, cells: [] });
  for (const text of parts.signatures) {
    rows.push({ height: 22, cells: [line(0, columns, text, { size: SIZE })] });
  }

  const widths = columnWidths(rows.slice(headFrom, tableTo), columns);
  const merges: string[] = [];
  const body = rows.map((row, at) => rowXml(row, at, widths, styles, merges)).join('');
  const range = `A1:${columnName(columns - 1)}${rows.length}`;
  const xml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    `<sheetPr>${folds ? '<outlinePr summaryBelow="0"/>' : ''}<pageSetUpPr fitToPage="1"/></sheetPr>` +
    `<dimension ref="${range}"/>` +
    '<sheetViews><sheetView showGridLines="0" workbookViewId="0">' +
    `<pane ySplit="${headTo}" topLeftCell="A${headTo + 1}" activePane="bottomLeft" state="frozen"/>` +
    `</sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"${folds ? ' outlineLevelRow="1"' : ''}/>` +
    `<cols>${widths
      .map((width, at) => `<col min="${at + 1}" max="${at + 1}" width="${width}" customWidth="1"/>`)
      .join('')}</cols>` +
    `<sheetData>${body}</sheetData>` +
    (merges.length > 0
      ? `<mergeCells count="${merges.length}">${merges.map((ref) => `<mergeCell ref="${ref}"/>`).join('')}</mergeCells>`
      : '') +
    '<pageMargins left="0.3" right="0.3" top="0.4" bottom="0.5" header="0.2" footer="0.25"/>' +
    `<pageSetup paperSize="9" orientation="${landscape ? 'landscape' : 'portrait'}" fitToWidth="1" fitToHeight="0"/>` +
    '<headerFooter><oddFooter>&amp;R&amp;P / &amp;N</oddFooter></headerFooter>' +
    // An account's or a party's code is a text, as it is on screen; Excel need not point at it.
    `<ignoredErrors><ignoredError sqref="${range}" numberStoredAsText="1"/></ignoredErrors>` +
    '</worksheet>';
  return {
    name: table.name ?? parts.title,
    xml,
    titleRows: { from: headFrom + 1, to: headTo },
  };
}

/** How many characters wide a cell's text runs, its indent with it. */
function lengthOf(cell: Cell): number {
  const text = textOf(cell.runs).length * (cell.style.size / SIZE);
  return text * (cell.style.bold ? 1.15 : 1.08) + 2 + (cell.style.indent ?? 0) * 1.5;
}

/** Codes and amounts as wide as they are, the text columns up to `TEXT_WIDTH` (then they wrap). */
function columnWidths(rows: readonly Row[], columns: number): number[] {
  const widths = Array<number>(columns).fill(MIN_WIDTH);
  const raise = (column: number, width: number) => {
    widths[column] = Math.min(TEXT_WIDTH, Math.max(widths[column] ?? 0, width));
  };
  for (const { cells } of rows) {
    for (const cell of cells) {
      if (cell.span !== 1) continue;
      // The amounts' columns are one width, an empty one too.
      const right = cell.style.align === 'right';
      const width = Math.max(right ? MONEY_WIDTH : 0, lengthOf(cell));
      // The other side's accounts may be many: they take two amounts' room, then wrap.
      const wraps = right && cell.number === undefined;
      raise(cell.column, wraps ? Math.min(width, 2 * MONEY_WIDTH) : width);
    }
  }
  // A line's text runs over the code and the name: the name's column gives it the room.
  for (const { cells } of rows) {
    for (const cell of cells) {
      if (cell.column === 0 && cell.span === 2) raise(1, lengthOf(cell) - (widths[0] ?? 0));
    }
  }
  return widths.map((width) => Math.ceil(width));
}

function rowXml(
  row: Row,
  at: number,
  widths: readonly number[],
  styles: StyleBook,
  merges: string[],
): string {
  const ref = (column: number, line: number) => `${columnName(column)}${line + 1}`;
  let lines = 1;
  const out: string[] = [];
  for (const cell of row.cells) {
    if (cell.span > 1 || cell.rows > 1) {
      merges.push(
        `${ref(cell.column, at)}:${ref(cell.column + cell.span - 1, at + cell.rows - 1)}`,
      );
    }
    const width = widths.slice(cell.column, cell.column + cell.span).reduce((a, b) => a + b, 0);
    if (cell.style.wrap && cell.rows === 1) {
      const length = textOf(cell.runs).length * (cell.style.size / SIZE);
      const room = width - (cell.style.indent ?? 0) * 1.5;
      // Lines break between words, so a text of several takes a little more.
      if (length > room) lines = Math.max(lines, Math.ceil((length * 1.12) / room));
    }
    const style = styles.of(cell.style);
    const attributes = `r="${ref(cell.column, at)}" s="${style}"`;
    if (cell.number !== undefined) out.push(`<c ${attributes}><v>${cell.number}</v></c>`);
    else if (cell.runs.length === 0) out.push(`<c ${attributes}/>`);
    else {
      out.push(`<c ${attributes} t="inlineStr"><is>${runsXml(cell)}</is></c>`);
    }
    // The rest of a merged cell carries its lines and its ground.
    for (let more = 1; more < cell.span; more += 1) {
      out.push(`<c r="${ref(cell.column + more, at)}" s="${style}"/>`);
    }
  }
  const height = row.height ?? 5.5 + 12 * lines;
  const outline = row.folds ? ' outlineLevel="1"' : '';
  return `<row r="${at + 1}" ht="${height}" customHeight="1"${outline}>${out.join('')}</row>`;
}

function runsXml(cell: Cell): string {
  const text = (value: string) => `<t xml:space="preserve">${escapeXml(value)}</t>`;
  if (!cell.runs.some((run) => run.bold)) return text(textOf(cell.runs));
  return cell.runs
    .map(
      (run) =>
        `<r><rPr>${run.bold ? '<b/>' : ''}<sz val="${cell.style.size}"/>` +
        `<color rgb="${run.bold ? COLOURS.text : COLOURS.muted}"/><rFont val="${FONT}"/></rPr>` +
        `${text(run.text)}</r>`,
    )
    .join('');
}

/** The looks the sheet's cells use, each written once. */
export class StyleBook {
  private readonly fonts = new Listed(`<font><sz val="${SIZE}"/><name val="${FONT}"/></font>`);
  // Excel keeps the first two fills for itself.
  private readonly fills = new Listed(
    '<fill><patternFill patternType="none"/></fill>',
    '<fill><patternFill patternType="gray125"/></fill>',
  );
  private readonly borders = new Listed(
    '<border><left/><right/><top/><bottom/><diagonal/></border>',
  );
  private readonly looks = new Listed(
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>',
  );

  of(style: Style): number {
    const font = this.fonts.at(
      `<font>${style.bold ? '<b/>' : ''}<sz val="${style.size}"/>` +
        `<color rgb="${style.muted ? COLOURS.muted : COLOURS.text}"/><name val="${FONT}"/></font>`,
    );
    const fill = style.fill
      ? this.fills.at(
          `<fill><patternFill patternType="solid"><fgColor rgb="${style.fill}"/><bgColor indexed="64"/></patternFill></fill>`,
        )
      : 0;
    const side = (name: 'left' | 'right' | 'top' | 'bottom') => {
      const line = style[name];
      return line
        ? `<${name} style="${LINES[line].style}"><color rgb="${LINES[line].colour}"/></${name}>`
        : `<${name}/>`;
    };
    const border = this.borders.at(
      `<border>${side('left')}${side('right')}${side('top')}${side('bottom')}<diagonal/></border>`,
    );
    // Built-in formats: 3 is «#,##0», 4 is «#,##0.00».
    const format = style.decimals === undefined ? 0 : style.decimals > 0 ? 4 : 3;
    const alignment =
      `<alignment horizontal="${style.align ?? 'left'}" vertical="${style.valign ?? 'center'}"` +
      `${style.wrap && style.decimals === undefined ? ' wrapText="1"' : ''}` +
      `${style.indent ? ` indent="${style.indent}"` : ''}/>`;
    return this.looks.at(
      `<xf numFmtId="${format}" fontId="${font}" fillId="${fill}" borderId="${border}" xfId="0"` +
        ' applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">' +
        `${alignment}</xf>`,
    );
  }

  xml(): string {
    return (
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      this.fonts.xml('fonts') +
      this.fills.xml('fills') +
      this.borders.xml('borders') +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      this.looks.xml('cellXfs') +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
      '</styleSheet>'
    );
  }
}

/** A numbered list where equal entries share a number. */
class Listed {
  private readonly items = new Map<string, number>();

  constructor(...first: string[]) {
    for (const item of first) this.items.set(item, this.items.size);
  }

  at(item: string): number {
    const known = this.items.get(item);
    if (known !== undefined) return known;
    this.items.set(item, this.items.size);
    return this.items.size - 1;
  }

  xml(name: string): string {
    return `<${name} count="${this.items.size}">${[...this.items.keys()].join('')}</${name}>`;
  }
}
