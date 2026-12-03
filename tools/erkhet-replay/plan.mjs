/**
 * The October replay's plan (tools/erkhet-replay/README.md): Erkhet's inventory lines of one day
 * grouped into the documents Bto will make. Pure: no network, no files.
 */

/** Warehouses of the Kharkhorin company (its own TIN and installation, ADR-0084): left out. */
export const isKharkhorin = (location) => /хархорин/i.test(location);

/** Erkhet's document kinds as its inventory list shows them. */
export const KIND = { SALE: -29, RECEIPT: -4, MOVE: -5, RETURN: -26 };

/** A name compared loosely: case, spaces, quotes and the «01 - » prefix of a location. */
export function nameKey(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/^\s*\d+\s*-\s*/, '')
    .replace(/["'«»“”]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The store a move goes to: «Заал-1 у/тос,…» → «заал». */
export function moveTarget(party) {
  const match = /^\s*([^-\d,]+?)\s*-\s*\d+/.exec(party ?? '');
  return match ? nameKey(match[1]) : nameKey(party);
}

/** A till sale: Erkhet writes «Pos …» or «… пос …» in its description. */
export const isPosSale = (line) => /(^|\s)pos(\s|$)|(^|\s)пос(\s|$)/i.test(line.description);

/**
 * The day's documents: receipts, moves and sales, each its Erkhet document's lines of the
 * company's warehouses, in Erkhet's order; and what was left out, counted by reason.
 */
export function planDay(lines) {
  const docs = new Map();
  const skipped = {};
  const skip = (reason) => {
    skipped[reason] = (skipped[reason] ?? 0) + 1;
  };
  for (const line of lines) {
    if (isKharkhorin(line.location)) {
      skip('kharkhorin');
      continue;
    }
    let type;
    if (line.kind === KIND.RECEIPT && line.accountCode === '150101' && line.debit !== '0.00') {
      type = 'RECEIPT';
    } else if (line.kind === KIND.MOVE && line.accountCode === '150101' && line.credit !== '0.00') {
      type = 'MOVE';
    } else if (line.kind === KIND.SALE && line.accountCode === '510101') {
      type = isPosSale(line) ? 'POS_SALE' : 'WHOLESALE';
    } else if (line.kind === KIND.RETURN) {
      skip('return');
      continue;
    } else {
      skip(`other ${line.kind} ${line.accountCode}`);
      continue;
    }
    const key = `${type}:${line.trId}:${line.location}`;
    let doc = docs.get(key);
    if (!doc) {
      doc = {
        key,
        type,
        trId: line.trId,
        date: line.date,
        location: line.location,
        party: line.party,
        description: line.description,
        billNumber: line.billNumber,
        lines: [],
      };
      docs.set(key, doc);
    }
    doc.lines.push({
      recordId: line.recordId,
      itemCode: line.itemCode,
      itemName: line.itemName,
      count: line.count,
      unitPrice: line.unitPrice,
      amount: type === 'RECEIPT' ? line.debit : line.credit,
      discount: line.discount,
      totalWithVat: line.totalWithVat,
    });
  }
  return { docs: [...docs.values()], skipped };
}

/** Counts and amounts per type and warehouse, as the owner compares them with Erkhet. */
export function summarize(docs) {
  const rows = new Map();
  for (const doc of docs) {
    const key = `${doc.type}|${doc.location}`;
    const row = rows.get(key) ?? {
      type: doc.type,
      location: doc.location,
      documents: 0,
      lines: 0,
      amountCents: 0n,
    };
    row.documents += 1;
    row.lines += doc.lines.length;
    for (const line of doc.lines) row.amountCents += cents(line.amount);
    rows.set(key, row);
  }
  return [...rows.values()]
    .sort((a, b) => a.type.localeCompare(b.type) || a.location.localeCompare(b.location))
    .map((row) => ({ ...row, amount: fromCents(row.amountCents), amountCents: undefined }));
}

/** `1234.50` → 123450n. */
export function cents(amount) {
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(String(amount));
  if (!match) throw new Error(`not an amount: ${amount}`);
  const value = BigInt(`${match[2]}${(match[3] ?? '').padEnd(2, '0')}`);
  return match[1] === '-' ? -value : value;
}

export function fromCents(value) {
  const negative = value < 0n;
  const digits = (negative ? -value : value).toString().padStart(3, '0');
  return `${negative ? '-' : ''}${digits.slice(0, -2)}.${digits.slice(-2)}`;
}
