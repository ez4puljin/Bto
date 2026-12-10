import { Inject, Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { notFound } from '../../../common/errors/app-error';
import {
  AuditQueryService,
  type AuditRow,
  CustomerAccountsService,
  UserNamesService,
} from '../../identity';
import { customers } from '../schema';

/**
 * What changed on one customer and who changed it (owner 2026-12-08, «Өөрчлөлтийн түүх»): the
 * audit rows of the customer itself (its facts and its credit), its delivery addresses, its
 * contacts and its «Bto300» account (linked, phone changed, opened or closed, a code issued),
 * newest first. Every change already writes its row in its own transaction; this only reads them.
 */
@Injectable()
export class CustomerHistoryService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditQueryService,
    private readonly names: UserNamesService,
    private readonly accounts: CustomerAccountsService,
  ) {}

  async list(
    customerId: number,
    page: { cursor?: string; limit?: number },
  ): Promise<{ data: (AuditRow & { actorName: string | null })[]; nextCursor: string | null }> {
    const [customer] = await this.db
      .select({ id: customers.id })
      .from(customers)
      .where(eq(customers.id, customerId));
    if (!customer) throw notFound('customer', customerId);
    const accountId = await this.accounts.accountIdOf(customerId, this.db);
    const result = await this.audit.entriesOf({
      targets: [
        { entity: 'customers', ids: [customerId] },
        { entity: 'customer_users', ids: accountId === null ? [] : [accountId] },
      ],
      naming: [
        { entity: 'customer_addresses', field: 'customerId', values: [customerId] },
        { entity: 'customer_contacts', field: 'customerId', values: [customerId] },
      ],
      ...(page.cursor === undefined ? {} : { cursor: page.cursor }),
      limit: page.limit ?? 20,
    });
    // A wrong password typed in the app is the sign-in's noise, not a change to the customer.
    const rows = result.data.filter((row) => row.action !== 'LOGIN_FAILED');
    const staff = rows.flatMap((row) =>
      row.actorKind === 'STAFF' && row.actorId !== null ? [row.actorId] : [],
    );
    const names = await this.names.namesOf(staff);
    return {
      data: rows.map((row) => ({
        ...row,
        actorName: row.actorId === null ? null : (names.get(row.actorId) ?? null),
      })),
      nextCursor: result.nextCursor,
    };
  }
}
