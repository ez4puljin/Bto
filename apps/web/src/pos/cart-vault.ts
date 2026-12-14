import type { EdgeMember } from '@tugeel/shared/pos';
import type { CartLine } from './cart';

/**
 * The sale on screen as the till PC keeps it on its own disk (owner 2026-12-14): a power cut, a
 * closed browser or a reload brings the same cashier's sale back on that PC and that POS after
 * they sign in again. It never travels: another PC, another POS or another cashier never sees it.
 */
export interface SavedSale {
  /** The business day (Ulaanbaatar) it was kept on; a sale of an earlier day is not brought back. */
  day: string;
  lines: CartLine[];
  /** ADR-0110: the coupons and partner vouchers taken. */
  codes: string[];
  /** ADR-0112: the bonus card attached. */
  member: EdgeMember | null;
  /**
   * The payment that was opened for this cart: the id the edge knows the sale and its card
   * charges by. A sale the edge already holds under it was paid; it is never sold again.
   */
  pending: { key: string; clientId: string } | null;
}

export interface CartVault {
  load(owner: string): Promise<SavedSale | null>;
  /** Keeps the sale; a newer save of the same owner replaces it. */
  save(owner: string, sale: SavedSale): Promise<void>;
  drop(owner: string): Promise<void>;
}

/** The vault's key for one cashier on one POS of this PC. */
export function vaultOwner(tillCode: string, cashierId: number): string {
  return `${tillCode}:${cashierId}`;
}

const DB_NAME = 'bto-pos';
const STORE = 'open-sales';

function opened(factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = factory.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) {
        request.result.createObjectStore(STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('indexedDB open failed'));
  });
}

/**
 * IndexedDB with `strict` durability: each write is on the disk (flushed) before it reports done,
 * so a power cut a moment after a scan keeps that scan. localStorage writes later, in batches.
 */
export function indexedDbVault(factory: IDBFactory): CartVault {
  let db: Promise<IDBDatabase> | null = null;
  const database = () => {
    db ??= opened(factory).catch((error: unknown) => {
      db = null;
      throw error;
    });
    return db;
  };
  const run = async <T>(
    mode: IDBTransactionMode,
    work: (store: IDBObjectStore) => IDBRequest<T>,
  ): Promise<T> => {
    const handle = await database();
    return new Promise<T>((resolve, reject) => {
      const tx = handle.transaction(STORE, mode, { durability: 'strict' });
      const request = work(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = () => reject(tx.error ?? new Error('indexedDB write failed'));
      tx.onabort = () => reject(tx.error ?? new Error('indexedDB write aborted'));
    });
  };
  return {
    load: async (owner) => {
      const value = await run<unknown>('readonly', (store) => store.get(owner));
      return isSavedSale(value) ? value : null;
    },
    save: async (owner, sale) => {
      await run('readwrite', (store) => store.put(sale, owner));
    },
    drop: async (owner) => {
      await run('readwrite', (store) => store.delete(owner));
    },
  };
}

/** A vault in this page's memory only (tests, and a browser without IndexedDB). */
export function memoryVault(): CartVault & { kept: Map<string, SavedSale> } {
  const kept = new Map<string, SavedSale>();
  return {
    kept,
    load: (owner) => Promise.resolve(structuredClone(kept.get(owner) ?? null)),
    save: (owner, sale) => {
      kept.set(owner, structuredClone(sale));
      return Promise.resolve();
    },
    drop: (owner) => {
      kept.delete(owner);
      return Promise.resolve();
    },
  };
}

/** The browser's vault: IndexedDB on the till PC's disk, else nothing kept past the page. */
export function browserVault(): CartVault | undefined {
  try {
    return typeof indexedDB === 'undefined' ? undefined : indexedDbVault(indexedDB);
  } catch {
    return undefined;
  }
}

function isSavedSale(value: unknown): value is SavedSale {
  if (typeof value !== 'object' || value === null) return false;
  const sale = value as Partial<SavedSale>;
  return (
    typeof sale.day === 'string' &&
    Array.isArray(sale.lines) &&
    Array.isArray(sale.codes) &&
    sale.member !== undefined &&
    sale.pending !== undefined
  );
}
