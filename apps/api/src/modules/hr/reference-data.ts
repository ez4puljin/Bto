import mn from '@tugeel/shared/i18n/mn.json';
import { sql } from 'drizzle-orm';
import type { Tx } from '../../common/db/db.types';

/** Serialises concurrent boots (api replicas) while they give system roles their positions. */
const POSITION_SYNC_LOCK = 72_026_272;

const SYSTEM_LABELS: Record<string, string> = mn.roles.system;

/**
 * ADR-0275: a position is how a person gets rights, so every system role the code adds (ADMIN,
 * Кассчин, a new one in a later release) appears as a position named by its label. A role a position
 * already owns, or one whose label another active position already uses, is left alone: the latter
 * stays an unused set of defaults rather than a second position with the same name. Idempotent;
 * never changes an existing position, its staff or anyone's access.
 */
export async function syncSystemRolePositions(tx: Tx): Promise<number> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(${POSITION_SYNC_LOCK})`);
  const missing = await tx.execute<{ id: number; code: string; name: string | null }>(sql`
    SELECT r.id::int AS id, r.code, r.name FROM roles r
    WHERE r.is_system AND NOT EXISTS (SELECT 1 FROM hr_positions p WHERE p.role_id = r.id)
    ORDER BY r.id`);
  let created = 0;
  for (const role of missing.rows) {
    const name = (role.name ?? SYSTEM_LABELS[role.code] ?? role.code).trim().slice(0, 80);
    const inserted = await tx.execute(sql`
      INSERT INTO hr_positions (name, role_id)
      SELECT ${name}, ${role.id}
      WHERE NOT EXISTS (SELECT 1 FROM hr_positions p
        WHERE lower(p.name) = lower(${name}) AND p.archived_at IS NULL)
      RETURNING id`);
    if (inserted.rows.length === 0) continue;
    await tx.execute(sql`
      INSERT INTO hr_position_roles (position_id, role_id)
      SELECT id, role_id FROM hr_positions WHERE role_id = ${role.id}`);
    created += 1;
  }
  return created;
}
