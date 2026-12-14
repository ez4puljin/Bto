// The CSV and the row checks of the Erkhet last-receipt-price loader (ADR-0353). Pure: no file,
// no database. load.mjs reads the file and asks the database; rules.test.mjs proves this part.

export const HEADER = [
  'product_id',
  'sku',
  'erkhet_code',
  'unit_price',
  'receipt_date',
  'doc_number',
  'partner_code',
  'partner_name',
  'location_code',
  'location_name',
  'method',
];

/** Why a row is not loaded. */
export const REFUSALS = [
  'COLUMNS',
  'PRODUCT_ID',
  'DUPLICATE_PRODUCT',
  'PRICE',
  'DATE',
  'CODE_MISSING',
  'DOC_MISSING',
  'PRODUCT_NOT_FOUND',
  'SKU_MISMATCH',
  'PRODUCT_NOT_ACTIVE',
];

/**
 * RFC 4180 CSV: fields in double quotes may hold commas, line breaks and doubled quotes; lines end
 * in LF or CRLF; a leading BOM is dropped. Returns records of `{ line, fields }`, `line` being the
 * file's line where the record starts. A blank last line is not a record.
 */
export function parseCsv(text) {
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const records = [];
  let fields = [];
  let field = '';
  let quoted = false;
  let line = 1;
  let start = 1;
  let touched = false;
  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    if (quoted) {
      if (char === '"') {
        if (source[i + 1] === '"') {
          field += '"';
          i += 1;
        } else quoted = false;
      } else {
        if (char === '\n') line += 1;
        field += char;
      }
      continue;
    }
    if (char === '"' && field === '') {
      quoted = true;
      touched = true;
    } else if (char === ',') {
      fields.push(field);
      field = '';
      touched = true;
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[i + 1] === '\n') i += 1;
      if (touched || field !== '') {
        fields.push(field);
        records.push({ line: start, fields });
      }
      fields = [];
      field = '';
      touched = false;
      line += 1;
      start = line;
    } else {
      field += char;
      touched = true;
    }
  }
  if (quoted) throw new Error(`a quoted field starting on line ${start} is never closed`);
  if (touched || field !== '') {
    fields.push(field);
    records.push({ line: start, fields });
  }
  return records;
}

/** The header must be exactly HEADER, in that order. */
export function checkHeader(fields) {
  const got = fields.map((name) => name.trim());
  if (got.length !== HEADER.length || got.some((name, i) => name !== HEADER[i])) {
    throw new Error(`the header must be: ${HEADER.join(',')}`);
  }
}

const PRICE = /^(\d{1,10})(?:\.(\d{1,4}))?$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A positive price with at most 10 whole digits and 4 decimals, as `1850.4754`; else null. */
export function normalPrice(text) {
  const match = PRICE.exec(text.trim());
  if (!match) return null;
  const whole = match[1].replace(/^0+(?=\d)/, '');
  const decimals = (match[2] ?? '').padEnd(4, '0');
  if (/^0+$/.test(whole + decimals)) return null;
  return `${whole}.${decimals}`;
}

/** A real calendar day written `YYYY-MM-DD`. */
export function isIsoDate(text) {
  const match = DATE.exec(text);
  if (!match) return false;
  const [, y, m, d] = match.map(Number);
  const day = new Date(Date.UTC(y, m - 1, d));
  return day.getUTCFullYear() === y && day.getUTCMonth() === m - 1 && day.getUTCDate() === d;
}

const orNull = (text) => (text.trim() === '' ? null : text.trim());

/**
 * The rows' own checks, before the database is asked: `{ rows, refused }`, where `rows` are the
 * values to store and `refused` is `[{ line, productId, reason }]`. A product named on two rows
 * refuses all its rows.
 */
export function readRows(records) {
  const rows = [];
  const refused = [];
  for (const { line, fields } of records) {
    const refuse = (reason) => refused.push({ line, productId: fields[0]?.trim() || null, reason });
    if (fields.length !== HEADER.length) {
      refuse('COLUMNS');
      continue;
    }
    const value = Object.fromEntries(HEADER.map((name, i) => [name, fields[i]]));
    if (!/^[1-9]\d{0,14}$/.test(value.product_id.trim())) {
      refuse('PRODUCT_ID');
      continue;
    }
    const unitPrice = normalPrice(value.unit_price);
    if (unitPrice === null) {
      refuse('PRICE');
      continue;
    }
    if (!isIsoDate(value.receipt_date.trim())) {
      refuse('DATE');
      continue;
    }
    if (value.erkhet_code.trim() === '') {
      refuse('CODE_MISSING');
      continue;
    }
    if (value.doc_number.trim() === '') {
      refuse('DOC_MISSING');
      continue;
    }
    rows.push({
      line,
      productId: value.product_id.trim(),
      sku: value.sku.trim(),
      erkhetCode: value.erkhet_code.trim(),
      unitPrice,
      receiptDate: value.receipt_date.trim(),
      docNumber: value.doc_number.trim(),
      partnerCode: orNull(value.partner_code),
      partnerName: orNull(value.partner_name),
      locationCode: orNull(value.location_code),
      locationName: orNull(value.location_name),
      method: value.method.trim(),
    });
  }
  const seen = new Map();
  for (const row of rows) seen.set(row.productId, (seen.get(row.productId) ?? 0) + 1);
  const single = [];
  for (const row of rows) {
    if (seen.get(row.productId) > 1) {
      refused.push({ line: row.line, productId: row.productId, reason: 'DUPLICATE_PRODUCT' });
    } else single.push(row);
  }
  return { rows: single, refused };
}

/**
 * Against what the database holds: `products` maps id → `{ sku, status }`, `stored` maps id → the
 * stored row (`unitPrice` with four decimals, `receiptDate` as text). Returns the plan
 * `{ insert, update, unchanged, refused }`.
 */
export function plan(rows, products, stored) {
  const out = { insert: [], update: [], unchanged: [], refused: [] };
  for (const row of rows) {
    const product = products.get(row.productId);
    const refuse = (reason) =>
      out.refused.push({ line: row.line, productId: row.productId, reason });
    if (!product) refuse('PRODUCT_NOT_FOUND');
    else if (product.sku !== row.sku) refuse('SKU_MISMATCH');
    else if (product.status !== 'ACTIVE') refuse('PRODUCT_NOT_ACTIVE');
    else {
      const held = stored.get(row.productId);
      if (!held) out.insert.push(row);
      else if (sameValues(held, row)) out.unchanged.push(row);
      else out.update.push(row);
    }
  }
  return out;
}

const VALUES = [
  'erkhetCode',
  'unitPrice',
  'receiptDate',
  'docNumber',
  'partnerCode',
  'partnerName',
  'locationCode',
  'locationName',
];

/** The stored row says what the file says (the source label and load time aside). */
export function sameValues(held, row) {
  return VALUES.every((name) => (held[name] ?? null) === (row[name] ?? null));
}

/** Counts by reason, and the first `limit` refusals of each reason. */
export function refusalReport(refused, limit = 20) {
  const byReason = new Map();
  for (const item of refused) {
    const list = byReason.get(item.reason) ?? [];
    list.push(item);
    byReason.set(item.reason, list);
  }
  return [...byReason.entries()]
    .sort(([a], [b]) => REFUSALS.indexOf(a) - REFUSALS.indexOf(b))
    .map(([reason, items]) => ({ reason, count: items.length, first: items.slice(0, limit) }));
}
