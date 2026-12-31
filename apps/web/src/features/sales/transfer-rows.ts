import type { TransferBoardData, TransferCell, TransferRow } from './transfer-board-api';
import { paperWaits, type TransferPaper } from './transfer-papers-api';

// What the table of hall movements says (ADR-0413), apart from the screen.

/** What is looked for on the table. */
export interface TransferFilters {
  /** One hall's pipeline; null: every hall. */
  hall: number | null;
  /** Who entered the order. */
  author: number | undefined;
  /** A number of an order or a batch, or a part of a person's name. */
  q: string;
}

/** The table's two windows (owner 2026-12-28): the main load, and the urgent orders. */
export const TRANSFER_WINDOWS = ['LOAD', 'URGENT'] as const;
export type TransferWindow = (typeof TRANSFER_WINDOWS)[number];
/** Beside the two windows: the documents of the days gone by (ADR-0432), `?window=documents`. */
export const DOCUMENTS_WINDOW = 'DOCUMENTS';
/** What narrows them, in the address: the days, the warehouse. */
export const DOCUMENT_PARAMS = ['docFrom', 'docTo', 'docWarehouse'] as const;
export const windowParam = (window: TransferWindow | typeof DOCUMENTS_WINDOW) =>
  window.toLowerCase();
export const windowOf = (value: unknown): TransferWindow | undefined =>
  TRANSFER_WINDOWS.find((window) => window === value || windowParam(window) === value);

/** What a window holds. A batch is the load, also when an urgent order was put into it by hand. */
export function inWindow(board: TransferBoardData, window: TransferWindow): TransferBoardData {
  const urgent = window === 'URGENT';
  const here = (row: TransferRow) => (row.batchId === null && row.urgent) === urgent;
  return {
    ...board,
    waiting: board.waiting.filter((order) => order.urgent === urgent),
    open: board.open.filter(here),
    doneToday: board.doneToday.filter(here),
  };
}

/** The orders not finished yet. */
export const ordersOn = (shown: Pick<TransferBoardData, 'waiting' | 'open'>) =>
  shown.waiting.length + shown.open.reduce((sum, row) => sum + row.orders.length, 0);

/** A person who entered orders, with how many of theirs stand on the table. */
export interface TransferAuthor {
  id: number;
  name: string;
  orders: number;
}

type Named = { number: string | null; createdById: number | null; createdByName: string | null };

const matches = (order: Named, { author, q }: TransferFilters) =>
  (author === undefined || order.createdById === author) &&
  (q === '' || [order.number, order.createdByName].some((text) => text?.toLowerCase().includes(q)));

/** What the filters leave: a batch stays whole when one of its orders is found, or its own number. */
export function narrowBoard(board: TransferBoardData, given: TransferFilters) {
  const filters = { ...given, q: given.q.trim().toLowerCase() };
  const here = (entry: { pipelineId: number }) =>
    filters.hall === null || entry.pipelineId === filters.hall;
  const found = (row: TransferRow) =>
    here(row) &&
    (row.orders.some((order) => matches(order, filters)) ||
      (filters.author === undefined && row.batchId !== null && String(row.batchId) === filters.q));
  return {
    waiting: board.waiting.filter((order) => here(order) && matches(order, filters)),
    open: board.open.filter(found),
    doneToday: board.doneToday.filter(found),
  };
}

/** The people whose unfinished orders stand on the table, by name. */
export function authorsOf(board: TransferBoardData, hall: number | null): TransferAuthor[] {
  const { waiting, open } = narrowBoard(board, { hall, author: undefined, q: '' });
  const people = new Map<number, TransferAuthor>();
  for (const order of [...waiting, ...open.flatMap((row) => row.orders)]) {
    if (order.createdById === null) continue;
    const person = people.get(order.createdById) ?? {
      id: order.createdById,
      name: order.createdByName ?? String(order.createdById),
      orders: 0,
    };
    person.orders += 1;
    people.set(person.id, person);
  }
  return [...people.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** The warehouses' columns: only those these rows take goods from. */
export function columnsOf(board: TransferBoardData, rows: readonly TransferRow[]) {
  const used = new Set(rows.flatMap((row) => row.cells.map((cell) => cell.warehouseId)));
  return board.warehouses.filter((warehouse) => used.has(warehouse.id));
}

/** A row's papers of one warehouse: the batch's own, or those of its orders. */
export function papersOf(
  papers: readonly TransferPaper[],
  row: TransferRow,
  warehouseId: number,
  kind: TransferPaper['kind'],
): TransferPaper[] {
  const mine = papers.filter((paper) => paper.warehouseId === warehouseId && paper.kind === kind);
  const together = mine.filter((paper) => row.batchId !== null && paper.batchId === row.batchId);
  if (together.length > 0) return together;
  const ids = new Set(row.orders.map((order) => order.id));
  return mine.filter((paper) => paper.batchId === null && ids.has(paper.orderId));
}

/**
 * How a warehouse stands with a row, in the words of the owner's outline: its pick list printed, on
 * its way or not printed; being prepared; moved to the hall (`EMPTY`: it had nothing to send).
 */
export type CellState =
  'NOT_STARTED' | 'PRINTING' | 'NOT_PRINTED' | 'PRINTED' | 'PICKING' | 'MOVED' | 'EMPTY';

export interface CellView {
  state: CellState;
  /** The papers of the state that no printer took: this PC may print them. */
  waiting: TransferPaper[];
}

/** A movement that ended, with a document of it still to be printed: it stays in sight. */
export const waitsForPaper = (row: TransferRow, papers: readonly TransferPaper[]) =>
  row.cells.some((cell) => cellView(row, cell, papers).waiting.length > 0);

export function cellView(
  row: TransferRow,
  cell: TransferCell,
  papers: readonly TransferPaper[],
): CellView {
  const done = cell.status === 'DONE';
  const own = papersOf(papers, row, cell.warehouseId, done ? 'MOVEMENT' : 'PICK_LIST');
  const waiting = own.filter(paperWaits);
  if (done) return { state: cell.sent ? 'MOVED' : 'EMPTY', waiting };
  if (cell.status === 'PICKING') return { state: 'PICKING', waiting };
  if (own.length === 0) return { state: 'NOT_STARTED', waiting };
  if (waiting.length > 0) return { state: 'NOT_PRINTED', waiting };
  return {
    state: own.some((paper) => paper.state === 'printing') ? 'PRINTING' : 'PRINTED',
    waiting,
  };
}
