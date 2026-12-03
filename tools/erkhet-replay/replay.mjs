#!/usr/bin/env node
/**
 * The October replay (README.md beside this file): Erkhet's stock documents of a day made again in
 * Bto through its staff API, as people would make them. Run on the centre's PC against the real
 * system, owner's decision of 2026-12-03. Nothing here writes to Erkhet.
 *
 *   node tools/erkhet-replay/replay.mjs fetch --date 2026-10-01
 *   node tools/erkhet-replay/replay.mjs plan --date 2026-10-01
 *   node tools/erkhet-replay/replay.mjs opening --file opening.json [--apply]
 *   node tools/erkhet-replay/replay.mjs run --date 2026-10-01 [--apply] [--limit 50]
 *
 * Credentials only from the environment: BTO_REPLAY_LOGIN, BTO_REPLAY_PASSWORD. The address:
 * BTO_REPLAY_URL (default http://127.0.0.1/api/v1). State: .data/erkhet-replay/ of the checkout.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nameKey, moveTarget, planDay, summarize } from './plan.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const STATE = resolve(process.env.BTO_REPLAY_STATE ?? join(HERE, '../../.data/erkhet-replay'));
const BASE = (process.env.BTO_REPLAY_URL ?? 'http://127.0.0.1/api/v1').replace(/\/$/, '');
/** Every replayed document says where it came from. */
const NOTE = 'Эрхэт 10-р сарын туршилт';
const PIPELINE = 'Эрхэт туршилт';

// ---- arguments ---------------------------------------------------------------------------------

export function parseArgs(argv) {
  const [command, ...rest] = argv;
  const options = { command, apply: false };
  for (let at = 0; at < rest.length; at += 1) {
    const arg = rest[at];
    if (arg === '--apply') options.apply = true;
    else if (arg.startsWith('--')) options[arg.slice(2)] = rest[(at += 1)];
    else throw new Error(`unknown argument ${arg}`);
  }
  if (options.date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(options.date)) {
    throw new Error('--date is YYYY-MM-DD');
  }
  return options;
}

// ---- files -------------------------------------------------------------------------------------

async function readJson(path, fallback) {
  if (!existsSync(path)) return fallback;
  return JSON.parse(await readFile(path, 'utf8'));
}

async function writeJson(path, data) {
  await mkdir(dirname(path), { recursive: true });
  const temp = `${path}.tmp`;
  await writeFile(temp, `${JSON.stringify(data, null, 1)}\n`);
  await rename(temp, path);
}

// ---- the API -----------------------------------------------------------------------------------

/** A stable UUID per operation, so a repeated request is answered from Bto's idempotency table. */
export function idempotencyKey(key) {
  const hex = createHash('sha256').update(`erkhet-replay\n${key}`).digest('hex').split('');
  hex[12] = '5';
  hex[16] = '8';
  const s = hex.slice(0, 32).join('');
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
}

export class Api {
  constructor(base = BASE, fetcher = fetch) {
    this.base = base;
    this.fetcher = fetcher;
    this.token = null;
  }

  async login() {
    const login = process.env.BTO_REPLAY_LOGIN;
    const password = process.env.BTO_REPLAY_PASSWORD;
    if (!login || !password) throw new Error('set BTO_REPLAY_LOGIN and BTO_REPLAY_PASSWORD');
    this.token = null;
    const session = await this.request('POST', '/auth/login', { login, password });
    this.token = session.accessToken;
  }

  async request(method, path, body, key, retried = false) {
    const response = await this.fetcher(`${this.base}${path}`, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(180_000),
      headers: {
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
        ...(key ? { 'Idempotency-Key': idempotencyKey(key) } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const raw = await response.text();
    let data;
    try {
      data = raw ? JSON.parse(raw) : null;
    } catch {
      throw new Error(`${method} ${path}: HTTP ${response.status}, not JSON`);
    }
    if (response.status === 401 && this.token && !retried) {
      await this.login();
      return this.request(method, path, body, key, true);
    }
    if (!response.ok) {
      const error = new Error(
        `${method} ${path}: HTTP ${response.status} ${data?.code ?? ''} ${data?.detail ?? ''}`.trim(),
      );
      error.status = response.status;
      error.code = data?.code;
      error.params = data?.params;
      throw error;
    }
    return data;
  }

  get(path) {
    return this.request('GET', path);
  }

  async all(path) {
    const rows = [];
    let cursor = null;
    do {
      const sep = path.includes('?') ? '&' : '?';
      const page = await this.get(
        cursor ? `${path}${sep}cursor=${encodeURIComponent(cursor)}` : path,
      );
      if (Array.isArray(page)) return page;
      rows.push(...page.data);
      cursor = page.nextCursor;
    } while (cursor);
    return rows;
  }
}

// ---- Erkhet ------------------------------------------------------------------------------------

async function fetchDay(api, date) {
  const lines = [];
  let page = 1;
  while (page !== null) {
    const read = await api.get(`/erkhet/inventory-lines?date=${date}&page=${page}&pages=20`);
    lines.push(...read.lines);
    page = read.nextPage;
    process.stdout.write(`\r${date}: ${lines.length} lines`);
  }
  process.stdout.write('\n');
  const ids = new Set(lines.map((line) => line.recordId));
  if (ids.size !== lines.length) throw new Error(`${date}: a line came twice; read again`);
  return lines;
}

// ---- Bto's reference data ----------------------------------------------------------------------

async function directory(api) {
  const cached = join(STATE, 'directory.json');
  const known = await readJson(cached, null);
  if (known && Date.now() - known.at < 6 * 3600_000) return known;
  console.log('reading Bto products, warehouses, suppliers and customers …');
  const products = {};
  for (const row of await api.all('/products?limit=200')) {
    const base = row.units.find((unit) => unit.isBase) ?? row.units[0];
    products[row.sku] = { id: row.id, unitId: base?.id ?? row.baseUnit.id, status: row.status };
  }
  const warehouses = {};
  for (const row of await api.all('/warehouses')) {
    if (row.status === 'ACTIVE') warehouses[nameKey(row.name)] = { id: row.id, name: row.name };
  }
  const suppliers = {};
  for (const row of await api.all('/suppliers?limit=200')) {
    suppliers[nameKey(row.name)] = row.id;
  }
  const customers = {};
  for (const row of await api.all('/customers?limit=200')) {
    if (row.status === 'ACTIVE') customers[nameKey(row.name)] = row.id;
  }
  const data = { at: Date.now(), products, warehouses, suppliers, customers };
  await writeJson(cached, data);
  return data;
}

/**
 * Erkhet's locations whose Bto warehouse has another name (the centre's warehouses, 2026-12-03).
 * Erkhet's «Гэр ахуйн барааны агуулах», «Discrepancy Control» and «Аяны барааны гадна лангуу» have
 * no Bto warehouse and are left out.
 */
export const DEFAULT_WAREHOUSES = {
  заал: 'Үндсэн заал',
  'ус ундаа архи пиво': 'Архи Ус ундаа пиво',
  'агуулахын хөргүүр': 'Хөргүүр (Агуулах)',
  'жижиглэн барааны агуулах': 'Жижиглэн агуулах',
  'гэрээт компаний агуулах': 'Гэрээт компани',
};

/** The Bto warehouse of an Erkhet location: by name, else the map above or `warehouses.json`. */
async function warehouseResolver(dir) {
  const overrides = {
    ...DEFAULT_WAREHOUSES,
    ...(await readJson(join(STATE, 'warehouses.json'), {})),
  };
  return (location) => {
    const key = nameKey(location);
    const named = overrides[key] ?? overrides[location];
    if (named !== undefined) return dir.warehouses[nameKey(named)] ?? null;
    return dir.warehouses[key] ?? null;
  };
}

/** The day's plan with Bto's ids, and what cannot be matched. */
async function mapDay(api, date) {
  const lines = await readJson(join(STATE, 'erkhet', `${date}.json`), null);
  if (!lines) throw new Error(`no Erkhet lines for ${date}: run fetch first`);
  const dir = await directory(api);
  const warehouseOf = await warehouseResolver(dir);
  const { docs, skipped } = planDay(lines);
  const missing = { warehouses: {}, products: {}, suppliers: {}, customers: {} };
  const count = (bucket, name) => {
    bucket[name] = (bucket[name] ?? 0) + 1;
  };
  for (const doc of docs) {
    doc.warehouse = warehouseOf(doc.location);
    if (!doc.warehouse) count(missing.warehouses, doc.location);
    if (doc.type === 'MOVE') {
      doc.target = warehouseOf(moveTarget(doc.party));
      if (!doc.target) count(missing.warehouses, `→ ${doc.party}`);
    }
    if (doc.type === 'RECEIPT') {
      doc.supplierId = dir.suppliers[nameKey(doc.party)] ?? null;
      if (!doc.supplierId) count(missing.suppliers, doc.party);
    }
    if (doc.type === 'WHOLESALE') {
      doc.customerId = dir.customers[nameKey(doc.party)] ?? null;
      if (!doc.customerId) count(missing.customers, doc.party);
    }
    for (const line of doc.lines) {
      const product = dir.products[line.itemCode];
      line.productUnitId = product?.unitId ?? null;
      if (!product) count(missing.products, `${line.itemCode} ${line.itemName}`);
    }
  }
  return { date, docs, skipped, missing };
}

function printPlan(mapped) {
  console.log(`\n${mapped.date}: documents by type and warehouse (amounts before VAT)`);
  for (const row of summarize(mapped.docs)) {
    console.log(
      `  ${row.type.padEnd(10)} ${row.location.padEnd(32)} ${String(row.documents).padStart(5)} docs ${String(row.lines).padStart(6)} lines ${row.amount.padStart(16)}`,
    );
  }
  console.log('  left out:', JSON.stringify(mapped.skipped));
  for (const [kind, names] of Object.entries(mapped.missing)) {
    const list = Object.entries(names).sort((a, b) => b[1] - a[1]);
    if (!list.length) continue;
    console.log(`  not in Bto, ${kind}: ${list.length}`);
    for (const [name, times] of list.slice(0, 15)) console.log(`    ${times}× ${name}`);
  }
}

// ---- writing -----------------------------------------------------------------------------------

/** The journal of finished documents: a run picks up where the last one stopped. */
class Done {
  constructor(path, data) {
    this.path = path;
    this.data = data;
  }
  static async open() {
    const path = join(STATE, 'done.json');
    return new Done(path, await readJson(path, {}));
  }
  has(key) {
    return this.data[key] !== undefined;
  }
  async mark(key, value) {
    this.data[key] = value;
    await writeJson(this.path, this.data);
  }
}

/** Today in Ulaanbaatar, as Bto's business dates are. */
const today = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ulaanbaatar' }).format(new Date());

const sum = (values) => values.reduce((a, b) => a + b, 0);
/** A decimal string in whole thousandths / hundredths, without float drift. */
const thousandths = (value) => Math.round(Number.parseFloat(value) * 1000);
const cents = (value) => Math.round(Number.parseFloat(value) * 100);
/** A count as Bto takes it: base units, three places. */
const qty = (count) => Number.parseFloat(count).toFixed(3);

async function salesPipeline(api) {
  const tree = await api.get('/sales-boards');
  const boards = Array.isArray(tree) ? tree : tree.data;
  for (const board of boards) {
    for (const pipeline of board.pipelines ?? []) {
      if (pipeline.name === PIPELINE) {
        const detail = await api.get(`/sales-pipelines/${pipeline.id}`);
        if (detail.stages.some((stage) => stage.ebarimt)) {
          throw new Error(`the pipeline «${PIPELINE}» has a stage that issues e-Barimt`);
        }
        return detail;
      }
    }
  }
  const board = boards[0];
  if (!board) throw new Error('no sales board in Bto');
  const created = await api.request(
    'POST',
    '/sales-pipelines',
    {
      boardId: board.id,
      name: PIPELINE,
      visibility: 'PUBLIC',
      ownOrdersOnly: false,
      kind: 'SALES',
      roles: { VIEW: [], MANAGE: [], ALL_ORDERS: [] },
      stages: [
        ['Ноорог', 'NONE'],
        ['Баталгаажсан', 'CONFIRM'],
        ['Бэлтгэж байна', 'PICK'],
        ['Борлуулсан', 'SALE'],
        ['Цуцалсан', 'CANCEL'],
      ].map(([name, action]) => ({
        name,
        action,
        printPickList: false,
        printDeliveryNote: false,
        ebarimt: false,
        roles: { VIEW: [], EDIT: [], MOVE: [] },
      })),
    },
    'pipeline',
  );
  return api.get(`/sales-pipelines/${created.id}`);
}

async function receipt(api, doc, key, knownId) {
  const lines = doc.lines.filter((line) => line.productUnitId);
  if (!lines.length || !doc.supplierId || !doc.warehouse) return { skipped: 'unmatched' };
  // A document made by an earlier run is taken by its id: its create request named that day's date.
  const created = knownId
    ? { id: knownId }
    : await api.request(
        'POST',
        '/receipts',
        {
          supplierId: doc.supplierId,
          supplierDocNo: doc.billNumber.slice(0, 60) || null,
          supplierDocDate: doc.date,
          paymentMethod: 'CREDIT',
          note: `${NOTE}: ${doc.description}`.slice(0, 500),
          lines: lines.map((line) => ({
            productUnitId: line.productUnitId,
            enteredQty: qty(line.count),
            warehouseId: doc.warehouse.id,
            docUnitPrice: Number.parseFloat(line.unitPrice).toFixed(2),
          })),
        },
        `${key}/create`,
      );
  // The delivery note's totals (ADR-0115): Σ base pieces and Σ line amounts, as the lines hold them.
  let detail = await api.get(`/receipts/${created.id}`);
  if (detail.status === 'DRAFT') {
    const noteQty = sum(detail.lines.map((line) => thousandths(line.qtyBase)));
    const noteAmount = sum(
      detail.lines.map((line) =>
        line.docAmount != null
          ? cents(line.docAmount)
          : Math.round(
              Number.parseFloat(line.docUnitPrice ?? '0') *
                Number.parseFloat(line.enteredQty) *
                100,
            ),
      ),
    );
    // Dated today: the books' accounts (posting rules) of an October date point at closed accounts
    // (ACCOUNT_ROLE_MISSING), and Bto books everything else of the replay today as well.
    await api.request(
      'PATCH',
      `/receipts/${created.id}`,
      {
        supplierDocDate: today(),
        noteTotalQty: detail.noteTotalQty ?? (noteQty / 1000).toFixed(3),
        noteTotalAmount: detail.noteTotalAmount ?? (noteAmount / 100).toFixed(2),
      },
      `${key}/draft-today`,
    );
    detail = await api.request('POST', `/receipts/${created.id}/post`, undefined, `${key}/post`);
  }
  if (detail.costingStatus !== 'COSTED') {
    try {
      await api.request(
        'PUT',
        `/receipts/${created.id}/costs`,
        {
          costingVersion: detail.costingVersion,
          lines: detail.lines.map((line) => ({
            lineId: line.id,
            // The line's own amount, so the costing equals the note to the tugrik.
            ...(line.docAmount != null
              ? { amount: Number.parseFloat(line.docAmount).toFixed(2) }
              : {
                  unitPrice: Number.parseFloat(
                    line.docUnitPrice ??
                      lines.find((own) => own.productUnitId === line.productUnitId)?.unitPrice ??
                      '0',
                  ).toFixed(2),
                }),
          })),
        },
        `${key}/costs`,
      );
    } catch (error) {
      // Posted by the first runs with October's date: in stock at the provisional cost, not costed.
      if (error.code === 'ACCOUNT_ROLE_MISSING') return { id: created.id, uncosted: error.code };
      throw error;
    }
  }
  return { id: created.id };
}

async function move(api, doc, key, knownId) {
  const lines = doc.lines.filter((line) => line.productUnitId);
  if (!lines.length || !doc.warehouse || !doc.target || doc.target.id === doc.warehouse.id) {
    return { skipped: 'unmatched' };
  }
  // A document made by an earlier run is taken by its id: its create request named that day's date.
  const created = knownId
    ? { id: knownId }
    : await api.request(
        'POST',
        '/transfers',
        {
          origin: 'PUSH',
          sourceWarehouseId: doc.warehouse.id,
          destWarehouseId: doc.target.id,
          note: `${NOTE}: ${doc.description}`.slice(0, 500),
          lines: mergeLines(lines).map((line) => ({
            productUnitId: line.productUnitId,
            qty: qty(line.count),
          })),
        },
        `${key}/create`,
      );
  let transfer = await api.get(`/transfers/${created.id}`);
  if (transfer.status === 'CANCELLED') return { id: created.id, cancelled: 'no stock' };
  if (transfer.status === 'DRAFT') {
    // Each line leaves the source shelf holding most of it, as much as is there (never below zero).
    const counts = [];
    let short = 0;
    for (const line of transfer.lines) {
      const want =
        Number.parseFloat(line.requestedQty) * Number.parseFloat(line.requestFactor ?? '1');
      const bin = (await shelves(api, line.productId, doc.warehouse.id))[0];
      const ship = bin ? Math.min(bin.onHand, want) : 0;
      if (ship < want) short += 1;
      counts.push(
        ship > 0
          ? {
              lineId: line.id,
              productUnitId: line.baseUnitId,
              qty: ship.toFixed(3),
              binId: bin.binId,
            }
          : { lineId: line.id, productUnitId: line.baseUnitId, qty: '0' },
      );
    }
    if (!counts.some((count) => count.qty !== '0')) {
      await api.request(
        'POST',
        `/transfers/${created.id}/cancel`,
        { reason: `${PIPELINE}: үлдэгдэл хүрэлцээгүй` },
        `${key}/cancel`,
      );
      return { id: created.id, cancelled: 'no stock' };
    }
    transfer = await api.request(
      'POST',
      `/transfers/${created.id}/ship`,
      { lines: counts },
      `${key}/ship-counted`,
    );
    transfer.short = short;
  }
  if (transfer.status === 'SHIPPED') {
    await api.request('POST', `/transfers/${created.id}/receive`, { lines: [] }, `${key}/receive`);
  }
  return { id: created.id, short: transfer.short ?? 0 };
}

/** One line per product (Bto keeps one line of a product per document). */
function mergeLines(lines) {
  const by = new Map();
  for (const line of lines) {
    const prior = by.get(line.productUnitId);
    if (prior) prior.count = String(Number.parseFloat(prior.count) + Number.parseFloat(line.count));
    else by.set(line.productUnitId, { ...line });
  }
  return [...by.values()];
}

async function wholesale(api, doc, key, pipeline, knownId) {
  const lines = mergeLines(doc.lines.filter((line) => line.productUnitId));
  if (!lines.length || !doc.customerId || !doc.warehouse) return { skipped: 'unmatched' };
  const stage = (action) => pipeline.stages.find((row) => row.action === action)?.id;
  const credit = /дт:1201/.test(doc.lines[0]?.relAccounts ?? '');
  // A document made by an earlier run is taken by its id: its create request named that day's date.
  const created = knownId
    ? { id: knownId }
    : await api.request(
        'POST',
        '/sales-orders',
        {
          customerId: doc.customerId,
          pipelineId: pipeline.id,
          fulfilment: 'PICKUP',
          deliveryDate: today(),
          paymentMethod: credit ? 'CREDIT' : 'CASH',
          note: `${NOTE}: ${doc.billNumber} ${doc.description}`.slice(0, 500),
          lines: lines.map((line) => ({ productUnitId: line.productUnitId, qty: qty(line.count) })),
        },
        `${key}/create`,
      );
  const moveTo = (action, extra = {}) =>
    api.request(
      'POST',
      `/sales-orders/${created.id}/move`,
      { stageId: stage(action), ...extra },
      `${key}/move/${action}`,
    );
  let order = await api.get(`/sales-orders/${created.id}`);
  if (order.status === 'DRAFT' || order.status === 'SUBMITTED') {
    await moveTo('CONFIRM');
    order = await api.get(`/sales-orders/${created.id}`);
  }
  if (order.status === 'CANCELLED') return { id: created.id, cancelled: 'no stock' };
  if (order.status === 'DELIVERED') return { id: created.id };
  const info = await api.get(`/sales-orders/${created.id}/pick-info`);
  const picks = [];
  for (const line of order.lines) {
    const proposal = info.find((row) => row.lineId === line.id);
    const bins = (proposal?.bins ?? []).sort(
      (a, b) => Number.parseFloat(b.onHand) - Number.parseFloat(a.onHand),
    );
    const bin = bins[0];
    const have = bin ? Number.parseFloat(bin.onHand) : 0;
    const want = Number.parseFloat(line.qtyBase);
    const qtyPicked = Math.max(0, Math.min(have, want));
    // A line with nothing to pick is still named once, at 0, on a shelf of its warehouse.
    const binId =
      qtyPicked > 0
        ? bin.id
        : (proposal?.proposedBinId ?? bin?.id ?? (await anyShelf(api, line.warehouseId)));
    picks.push({ lineId: line.id, qty: qtyPicked.toFixed(3), binId, want });
  }
  const nothing = !picks.some((pick) => Number.parseFloat(pick.qty) > 0);
  if (nothing && order.status === 'CONFIRMED') {
    // Cancelled while confirmed: a picking order can no longer be cancelled.
    await moveTo('CANCEL', { reason: `${PIPELINE}: үлдэгдэл хүрэлцээгүй` });
    return { id: created.id, cancelled: 'no stock' };
  }
  if (order.status === 'CONFIRMED') {
    await moveTo('PICK');
    order = await api.get(`/sales-orders/${created.id}`);
  }
  if (order.status === 'PICKING') {
    if (nothing) {
      // Left from the first run (picking with no stock): waits until goods come in.
      return { id: created.id, waiting: 'no stock' };
    }
    await api.request(
      'POST',
      `/sales-orders/${created.id}/pick`,
      { lines: picks.map(({ lineId, qty, binId }) => ({ lineId, qty, binId })) },
      `${key}/pick-all`,
    );
    order = await api.get(`/sales-orders/${created.id}`);
  }
  if (order.status !== 'PACKED') {
    throw new Error(`order ${created.id} is ${order.status} after picking`);
  }
  await moveTo('SALE');
  const short = picks.filter((pick) => Number.parseFloat(pick.qty) < pick.want).length;
  return { id: created.id, short };
}

/** Shelves of a warehouse holding a product, sellable, most first (base units). */
async function shelves(api, productId, warehouseId) {
  const stock = await api.get(`/stock/products/${productId}`);
  const by = new Map();
  for (const bin of stock.bins ?? []) {
    if (bin.warehouseId !== warehouseId || !bin.sellable) continue;
    by.set(bin.binId, (by.get(bin.binId) ?? 0) + Number.parseFloat(bin.onHand));
  }
  return [...by]
    .map(([binId, onHand]) => ({ binId, onHand }))
    .filter((bin) => bin.onHand > 0)
    .sort((a, b) => b.onHand - a.onHand);
}

const anyShelves = new Map();
/** Some shelf of a warehouse, for a line picked at 0. */
async function anyShelf(api, warehouseId) {
  if (!anyShelves.has(warehouseId)) {
    const page = await api.get(`/bins?warehouseId=${warehouseId}`);
    const rows = Array.isArray(page) ? page : page.data;
    if (!rows?.length) throw new Error(`warehouse ${warehouseId} has no shelf`);
    anyShelves.set(warehouseId, rows[0].id);
  }
  return anyShelves.get(warehouseId);
}

async function runDay(api, options) {
  const mapped = await mapDay(api, options.date);
  printPlan(mapped);
  if (!options.apply) {
    console.log('\nA dry run: nothing written. Add --apply to write.');
    return;
  }
  const done = await Done.open();
  const pipeline = await salesPipeline(api);
  const order = { RECEIPT: 0, MOVE: 1, WHOLESALE: 2, POS_SALE: 3 };
  const docs = [...mapped.docs].sort((a, b) => order[a.type] - order[b.type] || a.trId - b.trId);
  const limit = options.limit ? Number.parseInt(options.limit, 10) : Infinity;
  const tally = {};
  let written = 0;
  for (const doc of docs) {
    if (written >= limit) break;
    const key = `${doc.date}/${doc.key}`;
    if (done.has(key) && !done.data[key].failed && !done.data[key].waiting) continue;
    if (doc.type === 'POS_SALE') {
      tally.POS_SALE_waiting = (tally.POS_SALE_waiting ?? 0) + 1;
      continue;
    }
    let outcome;
    try {
      if (doc.type === 'RECEIPT') outcome = await receipt(api, doc, key, done.data[key]?.id);
      else if (doc.type === 'MOVE') outcome = await move(api, doc, key, done.data[key]?.id);
      else outcome = await wholesale(api, doc, key, pipeline, done.data[key]?.id);
    } catch (error) {
      outcome = { failed: `${error.code ?? ''} ${error.message}`.trim(), params: error.params };
      console.log(`  ${doc.type} ${doc.billNumber}: ${outcome.failed}`);
    }
    await done.mark(key, { type: doc.type, ...outcome });
    const name = outcome.failed
      ? 'failed'
      : outcome.skipped
        ? 'skipped'
        : outcome.cancelled
          ? 'cancelled'
          : outcome.uncosted
            ? 'uncosted'
            : outcome.waiting
              ? 'waiting'
              : outcome.short
                ? 'short'
                : 'made';
    tally[`${doc.type}_${name}`] = (tally[`${doc.type}_${name}`] ?? 0) + 1;
    written += 1;
    if (written % 25 === 0) console.log(`  … ${written}`, JSON.stringify(tally));
  }
  console.log(`\n${options.date}:`, JSON.stringify(tally));
}

// ---- the opening -------------------------------------------------------------------------------

/**
 * Each warehouse's stock on the first day as Erkhet's «Бараа материал /Өртгөөр/» shows it: the file
 * holds `{ "<location>": [[code, qty, value], …] }`. One OPENING adjustment per warehouse at
 * Erkhet's unit cost; a negative or zero quantity is left out (Bto never holds less than nothing).
 */
async function opening(api, options) {
  if (!options.file) throw new Error('--file opening.json');
  const data = JSON.parse(await readFile(options.file, 'utf8'));
  const dir = await directory(api);
  const warehouseOf = await warehouseResolver(dir);
  const done = await Done.open();
  for (const [location, rows] of Object.entries(data)) {
    const warehouse = warehouseOf(location);
    const lines = [];
    let missing = 0;
    let negative = 0;
    for (const [code, count, value] of rows) {
      const product = dir.products[code];
      const quantity = Number.parseFloat(count);
      if (!(quantity > 0)) {
        negative += 1;
        continue;
      }
      if (!product) {
        missing += 1;
        continue;
      }
      const cost = Math.max(0, Number.parseFloat(value) / quantity);
      lines.push({ productUnitId: product.unitId, enteredQty: quantity.toFixed(3), cost });
    }
    console.log(
      `${location} → ${warehouse?.name ?? 'NOT IN BTO'}: ${lines.length} products, ${missing} not in Bto, ${negative} zero or below`,
    );
    if (!options.apply || !warehouse || !lines.length) continue;
    const bins = await api.all(`/bins?warehouseId=${warehouse.id}&limit=200`);
    const bin =
      bins.find((row) => row.sellable && ['SALESFLOOR', 'STORAGE', 'PICKING'].includes(row.type)) ??
      bins.find((row) => row.type === 'RECEIVING');
    if (!bin) throw new Error(`${warehouse.name}: no bin to put the opening on`);
    // An adjustment holds at most 500 lines.
    for (let part = 0; part * 500 < lines.length; part += 1) {
      const key = `opening/${warehouse.id}/${part}`;
      if (done.has(key) && !done.data[key].failed && !done.data[key].waiting) continue;
      const chunk = lines.slice(part * 500, part * 500 + 500);
      const created = await api.request(
        'POST',
        '/adjustments',
        {
          warehouseId: warehouse.id,
          reason: 'OPENING',
          note: `${NOTE}: 10-р сарын 1-ний эхний үлдэгдэл (${part + 1})`,
          lines: chunk.map((line) => ({
            productUnitId: line.productUnitId,
            enteredQty: line.enteredQty,
            binId: bin.id,
            unitCost: line.cost.toFixed(4),
          })),
        },
        `${key}/create`,
      );
      await api.request('POST', `/adjustments/${created.id}/submit`, undefined, `${key}/submit`);
      await api.request('POST', `/adjustments/${created.id}/post`, {}, `${key}/post`);
      await done.mark(key, { id: created.id, lines: chunk.length });
      console.log(`  posted adjustment ${created.id} (${chunk.length} lines)`);
    }
  }
}

// ---- main --------------------------------------------------------------------------------------

export async function main(argv = process.argv.slice(2)) {
  const options = parseArgs(argv);
  const api = new Api();
  await api.login();
  if (options.command === 'fetch') {
    await writeJson(
      join(STATE, 'erkhet', `${options.date}.json`),
      await fetchDay(api, options.date),
    );
  } else if (options.command === 'plan') {
    const mapped = await mapDay(api, options.date);
    printPlan(mapped);
    await writeJson(join(STATE, 'plan', `${options.date}.json`), {
      summary: summarize(mapped.docs),
      skipped: mapped.skipped,
      missing: mapped.missing,
    });
  } else if (options.command === 'opening') {
    await opening(api, options);
  } else if (options.command === 'run') {
    await runDay(api, options);
  } else {
    throw new Error('commands: fetch, plan, opening, run');
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
