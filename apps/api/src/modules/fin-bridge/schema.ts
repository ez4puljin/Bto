import { sql } from 'drizzle-orm';
import { bigint, check, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import { users } from '../identity/schema';

// The table owned by the fin-bridge module (docs/modules/fin-bridge.md, ADR-0383).

/** Limits of the letterhead details, shared by the DTO and the CHECK. */
export const PROFILE_LIMITS = {
  address: 300,
  phone: 100,
  email: 200,
  city: 100,
  directorTitle: 100,
  directorName: 100,
  accountantName: 100,
} as const;

/**
 * What an official paper needs beside the legal identity `fin.companies` keeps (ADR-0383): the
 * address and contacts of the letterhead and the people who sign. One row per installation's
 * company, missing until it is first saved. The Finance Core knows nothing of it.
 */
export const companyProfiles = pgTable(
  'company_profiles',
  {
    /** The Finance Core company code (`bto.company_code`). */
    companyCode: text('company_code').primaryKey(),
    address: text('address'),
    phone: text('phone'),
    email: text('email'),
    city: text('city'),
    directorTitle: text('director_title'),
    directorName: text('director_name'),
    accountantName: text('accountant_name'),
    updatedBy: bigint('updated_by', { mode: 'number' }).references(() => users.id),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check(
      'company_profiles_values',
      sql.join(
        (Object.keys(PROFILE_LIMITS) as (keyof typeof PROFILE_LIMITS)[]).map(
          (key) =>
            sql`(${t[key]} IS NULL OR length(${t[key]}) BETWEEN 1 AND ${sql.raw(String(PROFILE_LIMITS[key]))})`,
        ),
        sql` AND `,
      ),
    ),
  ],
);
