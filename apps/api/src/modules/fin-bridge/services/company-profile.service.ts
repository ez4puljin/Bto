import { Inject, Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { type Actor, actorUserId, AuditService } from '../../identity';
import { companyProfiles } from '../schema';
import { FinContexts } from './contexts.service';

/** The letterhead's address and contacts and the people who sign (ADR-0383); null: not given. */
export interface CompanyProfile {
  address: string | null;
  phone: string | null;
  email: string | null;
  city: string | null;
  directorTitle: string | null;
  directorName: string | null;
  accountantName: string | null;
}

const COLUMNS = {
  address: companyProfiles.address,
  phone: companyProfiles.phone,
  email: companyProfiles.email,
  city: companyProfiles.city,
  directorTitle: companyProfiles.directorTitle,
  directorName: companyProfiles.directorName,
  accountantName: companyProfiles.accountantName,
};

const KEYS = Object.keys(COLUMNS) as (keyof CompanyProfile)[];

function toProfile(values: Partial<CompanyProfile> | undefined): CompanyProfile {
  return Object.fromEntries(
    KEYS.map((key) => [key, values?.[key]?.trim() || null]),
  ) as unknown as CompanyProfile;
}

/**
 * The organisation's details every official paper and report header reads (owner 2026-12-22, ADR-0383): kept
 * once on the server beside the legal identity of «Компани», never typed per computer.
 */
@Injectable()
export class CompanyProfileService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly contexts: FinContexts,
    private readonly audit: AuditService,
  ) {}

  async get(executor: Db | Tx = this.db): Promise<CompanyProfile> {
    const [row] = await executor
      .select(COLUMNS)
      .from(companyProfiles)
      .where(eq(companyProfiles.companyCode, await this.contexts.companyCode()));
    return toProfile(row);
  }

  /** Replaces every detail; a blank one is cleared. Nothing changed writes nothing. */
  async save(actor: Actor, input: CompanyProfile): Promise<CompanyProfile> {
    const companyCode = await this.contexts.companyCode();
    const after = toProfile(input);
    return inTransaction(this.db, async (tx) => {
      const [row] = await tx
        .select(COLUMNS)
        .from(companyProfiles)
        .where(eq(companyProfiles.companyCode, companyCode))
        .for('update');
      const before = toProfile(row);
      if (KEYS.every((key) => before[key] === after[key])) return after;
      const written = { ...after, updatedBy: actorUserId(actor) };
      await tx
        .insert(companyProfiles)
        .values({ companyCode, ...written })
        .onConflictDoUpdate({
          target: companyProfiles.companyCode,
          set: { ...written, updatedAt: sql`now()` },
        });
      await this.audit.record(tx, actor, {
        action: row ? 'UPDATE' : 'CREATE',
        entity: 'company_profiles',
        entityId: companyCode,
        ...(row ? { before } : {}),
        after,
      });
      return after;
    });
  }
}
