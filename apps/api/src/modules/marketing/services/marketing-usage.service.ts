import { Inject, Injectable } from '@nestjs/common';
import { Decimal } from '@tugeel/shared/money';
import { addDays, businessDate, businessMonthStart } from '@tugeel/shared/time';
import { sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { UserNamesService } from '../../identity';
import { marketingImages } from '../schema';

/** The periods the usage page shows, in days ending today. */
export const USAGE_PERIODS = [7, 30, 90] as const;
export type UsagePeriod = (typeof USAGE_PERIODS)[number];
const RECENT = 30;

export interface UsageTotals {
  pictures: number;
  done: number;
  failed: number;
  /** The estimated cost in USD, 4 decimals. */
  costUsd: string;
}

export interface UsageDay {
  date: string;
  done: number;
  failed: number;
  costUsd: string;
}

export interface UsageByUser extends UsageTotals {
  userId: number | null;
  name: string | null;
  lastAt: Date | null;
}

export interface UsageBySkill extends UsageTotals {
  skillId: string;
}

export interface UsageRow {
  id: number;
  at: Date;
  userName: string | null;
  skillId: string;
  model: string;
  quality: string;
  size: string;
  withPhoto: boolean;
  status: string;
  failureReason: string | null;
  providerCode: string | null;
  costUsd: string | null;
}

export interface MarketingUsage {
  days: UsagePeriod;
  today: UsageTotals;
  month: UsageTotals;
  period: UsageTotals;
  byDay: UsageDay[];
  byUser: UsageByUser[];
  bySkill: UsageBySkill[];
  recent: UsageRow[];
}

interface TotalsRow extends Record<string, unknown> {
  pictures: number | string;
  done: number | string;
  failed: number | string;
  cost: string | null;
}

const UB = sql.raw(`'Asia/Ulaanbaatar'`);
const startOf = (date: string) => sql`((${date}::date)::timestamp AT TIME ZONE ${UB})`;
const TOTALS = sql`
  count(*) AS pictures,
  count(*) FILTER (WHERE status = 'DONE') AS done,
  count(*) FILTER (WHERE status = 'FAILED') AS failed,
  coalesce(sum(cost_usd), 0)::text AS cost`;

/**
 * «Маркетингийн зураг»'s usage (ADR-0262): how many pictures, by whom, with which skill and at what
 * estimated cost, today, this month and over a period by day. Reads only marketing_images.
 */
@Injectable()
export class MarketingUsageService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly names: UserNamesService,
  ) {}

  async usage(days: UsagePeriod): Promise<MarketingUsage> {
    const today = businessDate();
    const from = addDays(today, -(days - 1));
    const tomorrow = startOf(addDays(today, 1));
    const totals = async (since: string): Promise<UsageTotals> => {
      const rows = await this.db.execute<TotalsRow>(sql`
        SELECT ${TOTALS} FROM ${marketingImages}
        WHERE created_at >= ${startOf(since)} AND created_at < ${tomorrow}`);
      return totalsOf(rows.rows[0]);
    };

    const byDay = await this.db.execute<TotalsRow & { date: string }>(sql`
      SELECT (d.date::date)::text AS date, ${TOTALS}
      FROM generate_series(${from}::timestamp, ${today}::timestamp, interval '1 day') AS d(date)
      LEFT JOIN ${marketingImages} m
        ON (m.created_at AT TIME ZONE ${UB})::date = d.date::date
      GROUP BY d.date ORDER BY d.date`);
    // An empty day has one joined row of NULLs: its status counts are 0, which is what is shown.
    const days_ = byDay.rows.map((row) => ({
      date: row.date,
      done: int(row.done),
      failed: int(row.failed),
      costUsd: usd(row.cost),
    }));

    const byUser = await this.db.execute<
      TotalsRow & { user_id: number | string | null; last_at: Date | string | null }
    >(sql`
      SELECT user_id, ${TOTALS}, max(created_at) AS last_at FROM ${marketingImages}
      WHERE created_at >= ${startOf(from)} AND created_at < ${tomorrow}
      GROUP BY user_id ORDER BY count(*) DESC`);
    const bySkill = await this.db.execute<TotalsRow & { skill_id: string }>(sql`
      SELECT skill_id, ${TOTALS} FROM ${marketingImages}
      WHERE created_at >= ${startOf(from)} AND created_at < ${tomorrow}
      GROUP BY skill_id ORDER BY count(*) DESC`);
    const recent = await this.db
      .select()
      .from(marketingImages)
      .orderBy(sql`${marketingImages.createdAt} DESC, ${marketingImages.id} DESC`)
      .limit(RECENT);

    const userIds = [
      ...new Set(
        [
          ...byUser.rows.map((row) => (row.user_id === null ? null : int(row.user_id))),
          ...recent.map((row) => row.userId),
        ].filter((id): id is number => id !== null),
      ),
    ];
    const names = await this.names.namesOf(userIds);

    return {
      days,
      today: await totals(today),
      month: await totals(businessMonthStart()),
      period: await totals(from),
      byDay: days_,
      byUser: byUser.rows.map((row) => {
        const userId = row.user_id === null ? null : int(row.user_id);
        return {
          userId,
          name: userId === null ? null : (names.get(userId) ?? null),
          lastAt: row.last_at === null ? null : new Date(row.last_at),
          ...totalsOf(row),
        };
      }),
      bySkill: bySkill.rows.map((row) => ({ skillId: row.skill_id, ...totalsOf(row) })),
      recent: recent.map((row) => ({
        id: row.id,
        at: row.createdAt,
        userName: row.userId === null ? null : (names.get(row.userId) ?? null),
        skillId: row.skillId,
        model: row.model,
        quality: row.quality,
        size: row.size,
        withPhoto: row.withPhoto,
        status: row.status,
        failureReason: row.failureReason,
        providerCode: row.providerCode,
        costUsd: row.costUsd === null ? null : row.costUsd.toFixed(4),
      })),
    };
  }
}

function int(value: number | string | null | undefined): number {
  if (typeof value === 'number') return value;
  return value ? Number.parseInt(value, 10) : 0;
}

function usd(value: string | null | undefined): string {
  return new Decimal(value ?? 0).toFixed(4);
}

function totalsOf(row: TotalsRow | undefined): UsageTotals {
  return {
    pictures: int(row?.pictures),
    done: int(row?.done),
    failed: int(row?.failed),
    costUsd: usd(row?.cost),
  };
}
