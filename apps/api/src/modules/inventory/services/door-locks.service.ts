import { createHash, randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, lt, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { invalid, notFound } from '../../../common/errors/app-error';
import {
  DEFAULT_PAGE_LIMIT,
  decodeCursor,
  invalidCursor,
  toPage,
} from '../../../common/pagination/page';
import { actorUserId, type AuthContext, AuditService, OrgService } from '../../identity';
import { DOOR_DOC_KINDS, doorAccessLog, doorDevices } from '../schema';

// Door locks (ADR-0381): an ESP32 beside a warehouse's door reads the barcode of a movement document
// and asks `GET /api/door/verify`; the door opens once per document, while the document is fresh.

export const DOOR_REFUSALS = [
  'TOKEN_INVALID',
  'DEVICE_INACTIVE',
  'CODE_EMPTY',
  'NOT_FOUND',
  'NOT_CONFIRMED',
  'CANCELLED',
  'OTHER_WAREHOUSE',
  'EXPIRED',
  'USED',
] as const;
export type DoorRefusal = (typeof DOOR_REFUSALS)[number];
export type DoorDocKind = (typeof DOOR_DOC_KINDS)[number];

export type DoorVerdict =
  { ok: true; doc: string; sec: number } | { ok: false; reason: DoorRefusal };

export interface DoorDeviceView {
  id: number;
  name: string;
  warehouseId: number;
  warehouseName: string;
  tokenHint: string;
  tokenIssuedAt: Date;
  validHours: number;
  openSeconds: number;
  active: boolean;
  lastSeenAt: Date | null;
  createdAt: Date;
}

export interface DoorLogView {
  id: number;
  deviceId: number | null;
  deviceName: string | null;
  code: string;
  docKind: DoorDocKind | null;
  docNumber: string | null;
  ok: boolean;
  reason: string | null;
  ip: string | null;
  createdAt: Date;
}

export interface DoorDeviceInput {
  name: string;
  warehouseId: number;
  validHours?: number | undefined;
  openSeconds?: number | undefined;
  active?: boolean | undefined;
}

/** A document the scanned code named: its warehouses and when it was confirmed. */
interface FoundDoc {
  kind: DoorDocKind;
  number: string;
  state: 'CONFIRMED' | 'PENDING' | 'CANCELLED';
  /** Each confirmed movement: its two warehouses and when the goods left. */
  moves: { source: number; dest: number; at: Date }[];
}

const TOKEN_PREFIX = 'door_';
const MAX_CODE = 100;
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

/** What the scanner sent, as the documents spell their numbers: trimmed, upper case, no controls. */
export function normaliseDoorCode(raw: string | undefined): string {
  return [...(raw ?? '')]
    .filter((char) => char.charCodeAt(0) >= 32 && char.charCodeAt(0) !== 127)
    .join('')
    .trim()
    .toUpperCase()
    .slice(0, MAX_CODE);
}

@Injectable()
export class DoorLocksService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly org: OrgService,
  ) {}

  // ------------------------------------------------------------------------------------------
  // The device's question

  /**
   * Whether the code opens the door the token names. Every attempt is written down; a let-in row is
   * unique by door and document, so two scans at once let in only one.
   */
  async verify(
    token: string | null,
    rawCode: string | undefined,
    ip: string | null,
  ): Promise<DoorVerdict> {
    const code = normaliseDoorCode(rawCode);
    const shortIp = ip ? ip.slice(0, 64) : null;
    const device = token ? await this.deviceByToken(token) : null;
    if (!device) {
      await this.log({ deviceId: null, code, ok: false, reason: 'TOKEN_INVALID', ip: shortIp });
      return { ok: false, reason: 'TOKEN_INVALID' };
    }
    await this.db
      .update(doorDevices)
      .set({ lastSeenAt: sql`now()` })
      .where(eq(doorDevices.id, device.id));
    const refuse = async (reason: DoorRefusal, doc?: FoundDoc): Promise<DoorVerdict> => {
      await this.log({
        deviceId: device.id,
        code,
        docKind: doc?.kind ?? null,
        docNumber: doc?.number ?? null,
        ok: false,
        reason,
        ip: shortIp,
      });
      return { ok: false, reason };
    };
    if (!device.active) return refuse('DEVICE_INACTIVE');
    if (code === '') return refuse('CODE_EMPTY');
    const doc = await this.findDoc(code);
    if (!doc) return refuse('NOT_FOUND');
    if (doc.state === 'CANCELLED') return refuse('CANCELLED', doc);
    if (doc.state === 'PENDING') return refuse('NOT_CONFIRMED', doc);
    const here = doc.moves.filter(
      (move) => move.source === device.warehouseId || move.dest === device.warehouseId,
    );
    if (here.length === 0) return refuse('OTHER_WAREHOUSE', doc);
    const confirmedAt = Math.max(...here.map((move) => move.at.getTime()));
    if (Date.now() - confirmedAt > device.validHours * 3_600_000) return refuse('EXPIRED', doc);
    const [row] = await this.db
      .insert(doorAccessLog)
      .values({
        deviceId: device.id,
        code,
        docKind: doc.kind,
        docNumber: doc.number,
        ok: true,
        ip: shortIp,
      })
      .onConflictDoNothing()
      .returning({ id: doorAccessLog.id });
    if (!row) return refuse('USED', doc);
    return { ok: true, doc: doc.number, sec: device.openSeconds };
  }

  private async deviceByToken(token: string) {
    if (!token.startsWith(TOKEN_PREFIX) || token.length > 200) return null;
    const [row] = await this.db
      .select()
      .from(doorDevices)
      .where(eq(doorDevices.tokenHash, sha256(token)))
      .limit(1);
    return row ?? null;
  }

  private async log(entry: typeof doorAccessLog.$inferInsert): Promise<void> {
    await this.db.insert(doorAccessLog).values(entry);
  }

  /**
   * The document a code names: a transfer (TR-…), a «Хөдөлгөөн» (MV-…, ADR-0371) or a transfer
   * order by its number, whose warehouse parts went into the hall as pushes noted with it
   * (ADR-0125, ADR-0376).
   */
  private async findDoc(code: string): Promise<FoundDoc | null> {
    const transfer = await this.db.execute<{
      status: string;
      source: string;
      dest: string;
      shipped_at: Date | string | null;
    }>(sql`
      SELECT status, source_warehouse_id::text AS source, dest_warehouse_id::text AS dest, shipped_at
        FROM transfers WHERE number = ${code} LIMIT 1`);
    const one = transfer.rows[0];
    if (one) {
      const confirmed = ['SHIPPED', 'COUNTED', 'RECEIVED'].includes(one.status);
      return {
        kind: 'TR',
        number: code,
        state: one.status === 'CANCELLED' ? 'CANCELLED' : confirmed ? 'CONFIRMED' : 'PENDING',
        moves:
          confirmed && one.shipped_at
            ? [
                {
                  source: Number.parseInt(one.source, 10),
                  dest: Number.parseInt(one.dest, 10),
                  at: new Date(one.shipped_at),
                },
              ]
            : [],
      };
    }
    const move = await this.db.execute<{
      status: string;
      posted_at: Date | string | null;
      source: string;
      dest: string;
    }>(sql`
      SELECT m.status, m.posted_at, l.source_warehouse_id::text AS source,
             l.dest_warehouse_id::text AS dest
        FROM location_moves m JOIN location_move_lines l ON l.move_id = m.id
       WHERE m.number = ${code}`);
    const first = move.rows[0];
    if (first) {
      const posted = first.status === 'POSTED' && first.posted_at !== null;
      return {
        kind: 'MV',
        number: code,
        state: first.status === 'CANCELLED' ? 'CANCELLED' : posted ? 'CONFIRMED' : 'PENDING',
        moves: posted
          ? move.rows.map((row) => ({
              source: Number.parseInt(row.source, 10),
              dest: Number.parseInt(row.dest, 10),
              at: new Date(first.posted_at ?? 0),
            }))
          : [],
      };
    }
    const pushes = await this.db.execute<{
      source: string;
      dest: string;
      shipped_at: Date | string;
    }>(sql`
      SELECT source_warehouse_id::text AS source, dest_warehouse_id::text AS dest, shipped_at
        FROM transfers
       WHERE origin = 'PUSH' AND note = ${code}
         AND status IN ('SHIPPED', 'COUNTED', 'RECEIVED') AND shipped_at IS NOT NULL`);
    if (pushes.rows.length > 0) {
      return {
        kind: 'ORDER',
        number: code,
        state: 'CONFIRMED',
        moves: pushes.rows.map((row) => ({
          source: Number.parseInt(row.source, 10),
          dest: Number.parseInt(row.dest, 10),
          at: new Date(row.shipped_at),
        })),
      };
    }
    return null;
  }

  // ------------------------------------------------------------------------------------------
  // The admin's screen

  async devices(): Promise<DoorDeviceView[]> {
    const rows = await this.db.select().from(doorDevices).orderBy(doorDevices.name, doorDevices.id);
    const names = await this.org.warehouseNames(rows.map((row) => row.warehouseId));
    return rows.map((row) => toView(row, names.get(row.warehouseId) ?? ''));
  }

  /** A new door and its token, shown this once. */
  create(
    ctx: AuthContext,
    input: DoorDeviceInput,
  ): Promise<{ device: DoorDeviceView; token: string }> {
    const values = checked(input);
    return inTransaction(this.db, async (tx) => {
      await this.org.getWarehouse(values.warehouseId, tx);
      const token = newToken();
      const [row] = await tx
        .insert(doorDevices)
        .values({
          ...values,
          tokenHash: sha256(token),
          tokenHint: token.slice(0, TOKEN_PREFIX.length + 4),
          createdBy: actorUserId(ctx),
        })
        .returning();
      if (!row) throw new Error('door device insert returned no row');
      await this.audit.record(tx, ctx, {
        action: 'CREATE',
        entity: 'door_devices',
        entityId: row.id,
        after: auditable(row),
      });
      return { device: await this.view(tx, row.id), token };
    });
  }

  update(ctx: AuthContext, id: number, input: DoorDeviceInput): Promise<DoorDeviceView> {
    const values = checked(input);
    return inTransaction(this.db, async (tx) => {
      const [before] = await tx
        .select()
        .from(doorDevices)
        .where(eq(doorDevices.id, id))
        .for('update');
      if (!before) throw notFound('door device', id);
      await this.org.getWarehouse(values.warehouseId, tx);
      const [row] = await tx
        .update(doorDevices)
        .set({ ...values, updatedAt: sql`now()` })
        .where(eq(doorDevices.id, id))
        .returning();
      if (!row) throw notFound('door device', id);
      await this.audit.record(tx, ctx, {
        action: 'UPDATE',
        entity: 'door_devices',
        entityId: id,
        before: auditable(before),
        after: auditable(row),
      });
      return this.view(tx, id);
    });
  }

  /** A new token for the door; the old one stops working at once. */
  renewToken(ctx: AuthContext, id: number): Promise<{ device: DoorDeviceView; token: string }> {
    return inTransaction(this.db, async (tx) => {
      const token = newToken();
      const [row] = await tx
        .update(doorDevices)
        .set({
          tokenHash: sha256(token),
          tokenHint: token.slice(0, TOKEN_PREFIX.length + 4),
          tokenIssuedAt: sql`now()`,
          updatedAt: sql`now()`,
        })
        .where(eq(doorDevices.id, id))
        .returning();
      if (!row) throw notFound('door device', id);
      await this.audit.record(tx, ctx, {
        action: 'UPDATE',
        entity: 'door_devices',
        entityId: id,
        after: { tokenRenewed: true },
      });
      return { device: await this.view(tx, id), token };
    });
  }

  /** The attempts, newest first; by door and by outcome. */
  async logPage(query: {
    deviceId?: number | undefined;
    ok?: boolean | undefined;
    cursor?: string | undefined;
    limit?: number | undefined;
  }): Promise<{ data: DoorLogView[]; nextCursor: string | null }> {
    const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
    const after = decodeCursor(query.cursor);
    if (after !== undefined && typeof after.id !== 'number') throw invalidCursor();
    const rows = await this.db
      .select({ log: doorAccessLog, deviceName: doorDevices.name })
      .from(doorAccessLog)
      .leftJoin(doorDevices, eq(doorDevices.id, doorAccessLog.deviceId))
      .where(
        and(
          query.deviceId !== undefined ? eq(doorAccessLog.deviceId, query.deviceId) : undefined,
          query.ok !== undefined ? eq(doorAccessLog.ok, query.ok) : undefined,
          after !== undefined ? lt(doorAccessLog.id, after.id as number) : undefined,
        ),
      )
      .orderBy(desc(doorAccessLog.id))
      .limit(limit + 1);
    const page = toPage(rows, limit, (row) => ({ id: row.log.id }));
    return {
      data: page.data.map((row) => ({ ...row.log, deviceName: row.deviceName })),
      nextCursor: page.nextCursor,
    };
  }

  private async view(executor: Tx, id: number): Promise<DoorDeviceView> {
    const [row] = await executor.select().from(doorDevices).where(eq(doorDevices.id, id));
    if (!row) throw notFound('door device', id);
    const names = await this.org.warehouseNames([row.warehouseId], executor);
    return toView(row, names.get(row.warehouseId) ?? '');
  }
}

function newToken(): string {
  return `${TOKEN_PREFIX}${randomBytes(24).toString('base64url')}`;
}

function checked(input: DoorDeviceInput) {
  const name = input.name.trim();
  if (name.length < 1 || name.length > 60)
    throw invalid('name', 'length', 'a name of 1-60 characters');
  const validHours = input.validHours ?? 24;
  if (!Number.isInteger(validHours) || validHours < 1 || validHours > 720) {
    throw invalid('validHours', 'range', 'between 1 and 720 hours');
  }
  const openSeconds = input.openSeconds ?? 5;
  if (!Number.isInteger(openSeconds) || openSeconds < 1 || openSeconds > 60) {
    throw invalid('openSeconds', 'range', 'between 1 and 60 seconds');
  }
  return {
    name,
    warehouseId: input.warehouseId,
    validHours,
    openSeconds,
    active: input.active ?? true,
  };
}

type DeviceRow = typeof doorDevices.$inferSelect;

function auditable(row: DeviceRow) {
  const { tokenHash: _hash, ...rest } = row;
  return rest;
}

function toView(row: DeviceRow, warehouseName: string): DoorDeviceView {
  return {
    id: row.id,
    name: row.name,
    warehouseId: row.warehouseId,
    warehouseName,
    tokenHint: row.tokenHint,
    tokenIssuedAt: row.tokenIssuedAt,
    validHours: row.validHours,
    openSeconds: row.openSeconds,
    active: row.active,
    lastSeenAt: row.lastSeenAt,
    createdAt: row.createdAt,
  };
}
