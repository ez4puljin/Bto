import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { asc, eq, inArray, or } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { invalid } from '../../../common/errors/app-error';
import { type AuthContext, AuditService, OrgService } from '../../identity';
import { reaches } from '../label/raw-socket';
import { PrintError } from '../printing.errors';
import {
  PRINT_LIMITS,
  PRINTER_STATES,
  type PrinterHealth,
  type PrinterState,
  type PrintStationKind,
  type PrintStationStatus,
  type PrintWidth,
} from '../printing.rules';
import { printStations, printStationWarehouses } from '../schema';

export interface PrintStation {
  id: number;
  name: string;
  kind: PrintStationKind;
  host: string | null;
  port: number | null;
  printerName: string | null;
  widthDots: PrintWidth;
  status: PrintStationStatus;
  lastSeenAt: Date | null;
  online: boolean;
  /** How the bridge last found its Windows printer; null when it does not say (ADR-0410 #4). */
  printerState: PrinterState | null;
  health: PrinterHealth;
  /** The warehouses whose picking slips it prints (ADR-0410), by name. */
  warehouses: { id: number; name: string }[];
  createdBy: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface PrintStationInput {
  name: string;
  kind: PrintStationKind;
  host?: string | null;
  port?: number | null;
  widthDots?: PrintWidth;
  warehouseIds?: readonly number[];
}

export interface PrintStationPatch {
  name?: string;
  host?: string | null;
  port?: number | null;
  widthDots?: PrintWidth;
  status?: PrintStationStatus;
  /** Replaces the warehouses whose picking slips it prints; one moves here from another printer. */
  warehouseIds?: readonly number[];
}

type StationRow = typeof printStations.$inferSelect;

/** `bps_<station>_<secret>`: the bridge's key, shown once (ADR-0226 #4). */
const KEY_PATTERN = /^bps_(\d{1,12})_([A-Za-z0-9_-]{20,100})$/;
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
/** A host name or an IPv4 address, nothing that could carry a path or a port. */
const HOST_PATTERN = /^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/;

/**
 * The printers price labels go to (ADR-0226 #4). The office (`pos.manage`) adds, edits and
 * disables them; a BRIDGE station gets a key, kept as a sha-256 and shown only when it is made or
 * made again. A station is online when its bridge called (or the api last reached it) within a
 * minute. A station may print the picking slips of warehouses, each warehouse's on one station at
 * most (ADR-0410).
 */
@Injectable()
export class PrintStationsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly org: OrgService,
  ) {}

  async list(options: { activeOnly?: boolean } = {}): Promise<PrintStation[]> {
    const rows = await this.db
      .select()
      .from(printStations)
      .where(options.activeOnly ? eq(printStations.status, 'ACTIVE') : undefined)
      .orderBy(asc(printStations.name), asc(printStations.id));
    const warehouses = await this.warehousesOf(rows.map((row) => row.id));
    return rows.map((row) => view(row, warehouses.get(row.id)));
  }

  async get(id: number, executor: Db | Tx = this.db): Promise<PrintStation> {
    const [row] = await executor.select().from(printStations).where(eq(printStations.id, id));
    if (!row) throw new PrintError('PRINT_STATION_NOT_FOUND', `print station ${id}`, { id });
    return view(row, (await this.warehousesOf([id], executor)).get(id));
  }

  /** Each warehouse's printer, by the warehouse's id; a warehouse without one is left out. */
  async byWarehouse(): Promise<Map<number, PrintStation>> {
    const stations = await this.list();
    return new Map(
      stations.flatMap((station) =>
        station.warehouses.map((warehouse): [number, PrintStation] => [warehouse.id, station]),
      ),
    );
  }

  /**
   * Asks the warehouses' LAN printers not heard of lately whether they answer: nothing else calls
   * in for them as a bridge does. Never inside a transaction.
   */
  async probe(): Promise<void> {
    const quietSince = Date.now() - (PRINT_LIMITS.onlineSeconds * 1000) / 2;
    const stations = (await this.list({ activeOnly: true })).filter(
      (station) =>
        station.kind === 'NETWORK' &&
        station.warehouses.length > 0 &&
        (station.lastSeenAt?.getTime() ?? 0) < quietSince,
    );
    await Promise.all(
      stations.map(async ({ id, host, port }) => {
        if (!host || !port) return;
        if (await reaches(host, port, PRINT_LIMITS.probeTimeoutMs)) await this.touch(id);
      }),
    );
  }

  /** An active station, or PRINT_STATION_NOT_FOUND. */
  async active(id: number, executor: Db | Tx = this.db): Promise<PrintStation> {
    const station = await this.get(id, executor);
    if (station.status !== 'ACTIVE') {
      throw new PrintError('PRINT_STATION_NOT_FOUND', `print station ${id} is disabled`, { id });
    }
    return station;
  }

  async create(
    ctx: AuthContext,
    input: PrintStationInput,
  ): Promise<{ station: PrintStation; key: string | null }> {
    const name = checkedName(input.name);
    const network = input.kind === 'NETWORK' ? checkedAddress(input.host, input.port) : null;
    const secret = input.kind === 'BRIDGE' ? randomBytes(24).toString('base64url') : null;
    return inTransaction(this.db, async (tx) => {
      const [row] = await tx
        .insert(printStations)
        .values({
          name,
          kind: input.kind,
          host: network?.host ?? null,
          port: network?.port ?? null,
          // Replaced below, once the id is known: the hash covers the whole key.
          keyHash: secret ? 'pending' : null,
          widthDots: input.widthDots ?? 576,
          createdBy: ctx.userId,
        })
        .returning();
      if (!row) throw new Error('print station not inserted');
      let key: string | null = null;
      let saved = row;
      if (secret) {
        key = `bps_${row.id}_${secret}`;
        const [updated] = await tx
          .update(printStations)
          .set({ keyHash: sha256(key) })
          .where(eq(printStations.id, row.id))
          .returning();
        if (updated) saved = updated;
      }
      const warehouses = await this.setWarehouses(tx, ctx, row.id, input.warehouseIds ?? []);
      await this.audit.record(tx, ctx, {
        action: 'CREATE',
        entity: 'print_stations',
        entityId: row.id,
        after: auditable(saved, warehouses),
      });
      return { station: view(saved, warehouses), key };
    });
  }

  async update(ctx: AuthContext, id: number, patch: PrintStationPatch): Promise<PrintStation> {
    return inTransaction(this.db, async (tx) => {
      const [before] = await tx
        .select()
        .from(printStations)
        .where(eq(printStations.id, id))
        .for('update');
      if (!before) throw new PrintError('PRINT_STATION_NOT_FOUND', `print station ${id}`, { id });
      const changes: Partial<typeof printStations.$inferInsert> = { updatedAt: new Date() };
      if (patch.name !== undefined) changes.name = checkedName(patch.name);
      if (before.kind === 'NETWORK' && (patch.host !== undefined || patch.port !== undefined)) {
        const address = checkedAddress(
          patch.host === undefined ? before.host : patch.host,
          patch.port === undefined ? before.port : patch.port,
        );
        changes.host = address.host;
        changes.port = address.port;
      }
      if (patch.widthDots !== undefined) changes.widthDots = patch.widthDots;
      if (patch.status !== undefined) changes.status = patch.status;
      const [after] = await tx
        .update(printStations)
        .set(changes)
        .where(eq(printStations.id, id))
        .returning();
      if (!after) throw new Error('print station not updated');
      const had = (await this.warehousesOf([id], tx)).get(id) ?? [];
      const warehouses =
        patch.warehouseIds === undefined
          ? had
          : await this.setWarehouses(tx, ctx, id, patch.warehouseIds);
      await this.audit.record(tx, ctx, {
        action: 'UPDATE',
        entity: 'print_stations',
        entityId: id,
        before: auditable(before, had),
        after: auditable(after, warehouses),
      });
      return view(after, warehouses);
    });
  }

  /** A BRIDGE station's new key; the old one stops working at once. */
  async newKey(ctx: AuthContext, id: number): Promise<{ station: PrintStation; key: string }> {
    return inTransaction(this.db, async (tx) => {
      const [row] = await tx
        .select()
        .from(printStations)
        .where(eq(printStations.id, id))
        .for('update');
      if (!row) throw new PrintError('PRINT_STATION_NOT_FOUND', `print station ${id}`, { id });
      if (row.kind !== 'BRIDGE') throw invalid('kind', 'bridge', 'only a bridge has a key');
      const key = `bps_${id}_${randomBytes(24).toString('base64url')}`;
      const [after] = await tx
        .update(printStations)
        .set({ keyHash: sha256(key), updatedAt: new Date() })
        .where(eq(printStations.id, id))
        .returning();
      if (!after) throw new Error('print station not updated');
      await this.audit.record(tx, ctx, {
        action: 'TOKEN_ISSUED',
        entity: 'print_stations',
        entityId: id,
      });
      return { station: view(after, (await this.warehousesOf([id], tx)).get(id)), key };
    });
  }

  /**
   * The ACTIVE BRIDGE station whose key this is, marked seen now; PRINT_KEY_INVALID otherwise.
   * `printer`: the Windows printer the bridge names, when it names one, and how it finds it (null
   * from a bridge installed before ADR-0410).
   */
  async authenticate(
    key: string,
    printer?: { name: string | null; state: string | null },
  ): Promise<PrintStation> {
    const match = KEY_PATTERN.exec(key.trim());
    const refuse = () => new PrintError('PRINT_KEY_INVALID', 'print bridge key refused');
    if (!match?.[1]) throw refuse();
    const id = Number.parseInt(match[1], 10);
    const [row] = await this.db.select().from(printStations).where(eq(printStations.id, id));
    if (!row?.keyHash || row.kind !== 'BRIDGE' || row.status !== 'ACTIVE') throw refuse();
    const presented = Buffer.from(sha256(key.trim()), 'hex');
    const stored = Buffer.from(row.keyHash, 'hex');
    if (presented.length !== stored.length || !timingSafeEqual(presented, stored)) throw refuse();
    const name = printer?.name?.trim().slice(0, 200) || null;
    const state = PRINTER_STATES.find((known) => known === printer?.state) ?? null;
    const [seen] = await this.db
      .update(printStations)
      .set({
        lastSeenAt: new Date(),
        ...(name ? { printerName: name } : {}),
        ...(printer ? { printerState: state } : {}),
      })
      .where(eq(printStations.id, id))
      .returning();
    return view(seen ?? row);
  }

  /** The api reached a NETWORK printer. */
  async touch(id: number): Promise<void> {
    await this.db
      .update(printStations)
      .set({ lastSeenAt: new Date() })
      .where(eq(printStations.id, id));
  }

  /** The warehouses of these stations, by name, by the station's id. */
  private async warehousesOf(
    stationIds: readonly number[],
    executor: Db | Tx = this.db,
  ): Promise<Map<number, PrintStation['warehouses']>> {
    const found = new Map<number, PrintStation['warehouses']>();
    if (stationIds.length === 0) return found;
    const rows = await executor
      .select({
        stationId: printStationWarehouses.stationId,
        warehouseId: printStationWarehouses.warehouseId,
      })
      .from(printStationWarehouses)
      .where(inArray(printStationWarehouses.stationId, [...stationIds]));
    const names = await this.org.warehouseNames(
      rows.map((row) => row.warehouseId),
      executor,
    );
    for (const { stationId, warehouseId } of rows) {
      found.set(stationId, [
        ...(found.get(stationId) ?? []),
        { id: warehouseId, name: names.get(warehouseId) ?? String(warehouseId) },
      ]);
    }
    for (const list of found.values()) list.sort((a, b) => a.name.localeCompare(b.name, 'en'));
    return found;
  }

  private async setWarehouses(
    tx: Tx,
    ctx: AuthContext,
    stationId: number,
    warehouseIds: readonly number[],
  ): Promise<PrintStation['warehouses']> {
    const ids = [...new Set(warehouseIds)].sort((a, b) => a - b);
    const known = await this.org.warehouseNames(ids, tx);
    const unknown = ids.find((id) => !known.has(id));
    if (unknown !== undefined) throw invalid('warehouseIds', 'exists', `warehouse ${unknown}`);
    await tx
      .delete(printStationWarehouses)
      .where(
        or(
          eq(printStationWarehouses.stationId, stationId),
          ids.length > 0 ? inArray(printStationWarehouses.warehouseId, ids) : undefined,
        ),
      );
    if (ids.length > 0) {
      await tx
        .insert(printStationWarehouses)
        .values(ids.map((warehouseId) => ({ warehouseId, stationId, createdBy: ctx.userId })));
    }
    return (await this.warehousesOf([stationId], tx)).get(stationId) ?? [];
  }
}

function checkedName(value: string): string {
  const name = value.trim();
  if (name.length < 1 || name.length > PRINT_LIMITS.nameMax) {
    throw invalid('name', 'length', `1 to ${PRINT_LIMITS.nameMax} characters`);
  }
  return name;
}

function checkedAddress(
  host: string | null | undefined,
  port: number | null | undefined,
): { host: string; port: number } {
  const trimmed = host?.trim() ?? '';
  if (!HOST_PATTERN.test(trimmed)) throw invalid('host', 'pattern', 'an IP address or host name');
  const chosen = port ?? PRINT_LIMITS.defaultPort;
  if (!Number.isInteger(chosen) || chosen < 1 || chosen > 65535) {
    throw invalid('port', 'range', '1 to 65535');
  }
  return { host: trimmed, port: chosen };
}

/** The row without its key hash, with the warehouses it prints for. */
function auditable(
  row: StationRow,
  warehouses: PrintStation['warehouses'],
): Record<string, unknown> {
  const { keyHash: _hash, ...rest } = row;
  return { ...rest, warehouses: warehouses.map((warehouse) => warehouse.name) };
}

const STATE_HEALTHS: Record<PrinterState, PrinterHealth> = {
  OK: 'ok',
  OFFLINE: 'printer_off',
  MISSING: 'printer_off',
  NO_PAPER: 'no_paper',
  ERROR: 'printer_error',
};

export function view(row: StationRow, warehouses: PrintStation['warehouses'] = []): PrintStation {
  const seen = row.lastSeenAt;
  const online =
    row.status === 'ACTIVE' &&
    seen !== null &&
    Date.now() - seen.getTime() < PRINT_LIMITS.onlineSeconds * 1000;
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    host: row.host,
    port: row.port,
    printerName: row.printerName,
    widthDots: row.widthDots === 384 ? 384 : 576,
    status: row.status,
    lastSeenAt: seen,
    online,
    printerState: row.printerState,
    health:
      row.status !== 'ACTIVE'
        ? 'disabled'
        : !online
          ? 'offline'
          : row.printerState === null
            ? 'ok'
            : STATE_HEALTHS[row.printerState],
    warehouses,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
