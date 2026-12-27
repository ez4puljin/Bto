import { Inject, Injectable } from '@nestjs/common';
import { businessDate, businessInstant } from '@tugeel/shared/time';
import { and, eq, gte, isNotNull, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { OrgService } from '../../identity';
import type { PrinterHealth } from '../printing.rules';
import { printJobs } from '../schema';
import { PrintJobsService } from './print-jobs.service';
import { PrintStationsService } from './print-stations.service';

/** A warehouse and its 80 mm printer, as the warehouse lead sees them. */
export interface WarehousePrinter {
  warehouseId: number;
  warehouseName: string;
  health: PrinterHealth;
  /** The printer's name in Bto; null without one. */
  stationName: string | null;
  lastSeenAt: Date | null;
  /** Today's slips (Ulaanbaatar's day). */
  printedToday: number;
  failedToday: number;
  lastPrintedAt: Date | null;
}

/** The warehouse lead's view of the warehouses' printers (ADR-0410 #4). */
@Injectable()
export class WarehousePrintersService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly stations: PrintStationsService,
    private readonly jobs: PrintJobsService,
    private readonly org: OrgService,
  ) {}

  /** Every active warehouse goods are picked from, those with a printer first, by code. */
  async list(): Promise<WarehousePrinter[]> {
    await Promise.all([this.stations.probe(), this.jobs.expire()]);
    const [warehouses, printers, today] = await Promise.all([
      this.org.listWarehouses(),
      this.stations.byWarehouse(),
      this.today(),
    ]);
    return warehouses
      .filter(
        (warehouse) =>
          printers.has(warehouse.id) ||
          (warehouse.status === 'ACTIVE' && warehouse.kind === 'WHOLESALE'),
      )
      .map((warehouse): WarehousePrinter => {
        const station = printers.get(warehouse.id);
        const counts = today.get(warehouse.id);
        return {
          warehouseId: warehouse.id,
          warehouseName: warehouse.name,
          health: station?.health ?? 'none',
          stationName: station?.name ?? null,
          lastSeenAt: station?.lastSeenAt ?? null,
          printedToday: counts?.printed ?? 0,
          failedToday: counts?.failed ?? 0,
          lastPrintedAt: counts?.lastAt ?? null,
        };
      })
      .sort((a, b) => (a.health === 'none' ? 1 : 0) - (b.health === 'none' ? 1 : 0));
  }

  private async today(): Promise<
    Map<number, { printed: number; failed: number; lastAt: Date | null }>
  > {
    const rows = await this.db
      .select({
        warehouseId: printJobs.warehouseId,
        printed: sql<number>`coalesce(sum(${printJobs.labels}) FILTER (WHERE ${printJobs.status} = 'DONE'), 0)::int`,
        failed: sql<number>`coalesce(sum(${printJobs.labels}) FILTER (WHERE ${printJobs.status} = 'FAILED'), 0)::int`,
        lastAt: sql<
          string | null
        >`max(${printJobs.finishedAt}) FILTER (WHERE ${printJobs.status} = 'DONE')`,
      })
      .from(printJobs)
      .where(
        and(
          eq(printJobs.kind, 'PICK_LIST'),
          isNotNull(printJobs.warehouseId),
          gte(printJobs.createdAt, businessInstant(`${businessDate()} 00:00:00`)),
        ),
      )
      .groupBy(printJobs.warehouseId);
    return new Map(
      rows.flatMap((row) =>
        row.warehouseId === null
          ? []
          : [
              [
                row.warehouseId,
                {
                  printed: row.printed,
                  failed: row.failed,
                  lastAt: row.lastAt === null ? null : new Date(row.lastAt),
                },
              ],
            ],
      ),
    );
  }
}
