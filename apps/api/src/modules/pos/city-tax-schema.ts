import { sql } from 'drizzle-orm';
import { bigint, pgTable, check } from 'drizzle-orm/pg-core';
import { money, percent } from '../../common/db/types';
import { posSaleLines } from './schema';

/** Only taxed lines need a snapshot. A later product change must never reprice a refund. */
export const posLineCityTax = pgTable(
  'pos_sale_line_city_tax',
  {
    saleLineId: bigint('sale_line_id', { mode: 'number' })
      .primaryKey()
      .references(() => posSaleLines.id, { onDelete: 'cascade' }),
    ratePct: percent('rate_pct').notNull(),
    amount: money('amount').notNull(),
  },
  (t) => [
    check('pos_sale_line_city_tax_rate', sql`${t.ratePct} > 0`),
    check('pos_sale_line_city_tax_amount', sql`${t.amount} >= 0`),
  ],
);
