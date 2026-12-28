import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, gt, isNull, sql } from 'drizzle-orm';
import { idIn } from '../../../common/db/days';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { JobsService } from '../../../common/jobs/jobs.service';
import { type AuthContext, OrgService } from '../../identity';
import {
  type PaperFacts,
  SalesOrderQueryService,
  type TransferPaperNotice,
  type TransferPaperPrinter,
} from '../../sales';
import { PRINT_LIMITS, type TransferPaperKind, type TransferPaperTarget } from '../printing.rules';
import { printJobs, transferPapers } from '../schema';
import { PickPrintsService } from './pick-prints.service';
import { PrintJobsService } from './print-jobs.service';

/**
 * Where a paper stands. It waits for the warehouse lead's PC when it is the lead's own (`lead`), or
 * when the warehouse's printer did not print it: none (`no_printer`), not answering (`not_ready`),
 * the job failed (`failed`), or nothing came of it in a minute (`late`). Otherwise the warehouse's
 * printer has it (`printing`, `printed`), or the lead's PC took it (`taken`).
 */
export const WAITING_STATES = ['lead', 'no_printer', 'not_ready', 'failed', 'late'] as const;
export const PAPER_STATES = [...WAITING_STATES, 'printing', 'printed', 'taken'] as const;
export type PaperState = (typeof PAPER_STATES)[number];
const WAITING: ReadonlySet<PaperState> = new Set(WAITING_STATES);

export interface TransferPaper {
  id: number;
  kind: TransferPaperKind;
  orderId: number;
  orderNumber: string | null;
  /** ADR-0413: the paper is the whole batch's; `orderId` is one of its orders. */
  batchId: number | null;
  /** The orders on it. */
  orders: number;
  pipelineId: number | null;
  urgent: boolean;
  warehouseId: number;
  warehouseName: string;
  /** The hall the goods go to. */
  hallName: string | null;
  /** Null on a batch's paper: it names each of its people. */
  orderedByName: string | null;
  target: TransferPaperTarget;
  state: PaperState;
  /** The movement ended: every warehouse is done. */
  closed: boolean;
  createdAt: Date;
  /** When it left the warehouse's printer, or the lead's PC took it. */
  printedAt: Date | null;
}

/**
 * A hall movement's papers printing by themselves (ADR-0411). Sales calls for them inside its own
 * transaction (`request`) and says where they print: on the warehouse's own printer through the worker
 * (`print`), or on the warehouse lead's PC (a movement document follows its pick list), which reads what waits (`list`), takes it once
 * (`take`) and prints it in the browser. Whatever a warehouse's printer did not print waits there too,
 * so no paper is lost and none is printed by itself twice.
 */
@Injectable()
export class TransferPapersPrintService implements TransferPaperPrinter {
  private readonly logger = new Logger(TransferPapersPrintService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly queue: JobsService,
    private readonly prints: PickPrintsService,
    private readonly jobs: PrintJobsService,
    private readonly orders: SalesOrderQueryService,
    private readonly org: OrgService,
  ) {}

  async request(tx: Tx, userId: number, asked: readonly TransferPaperNotice[]): Promise<void> {
    const papers: TransferPaperNotice[] = [];
    for (const paper of asked) {
      if (!paper.once || !(await this.wasAsked(tx, paper))) papers.push(paper);
    }
    if (papers.length === 0) return;
    // A part opened and prepared again calls for its paper anew: the older one is worth nothing.
    for (const paper of papers) {
      await tx
        .update(transferPapers)
        .set({ takenAt: sql`now()`, takenBy: userId })
        .where(
          and(
            this.sameThing(paper),
            eq(transferPapers.warehouseId, paper.warehouseId),
            eq(transferPapers.kind, paper.kind),
            isNull(transferPapers.takenAt),
          ),
        );
    }
    const values = [];
    for (const paper of papers) {
      values.push({
        orderId: paper.orderId,
        batchId: paper.batchId,
        warehouseId: paper.warehouseId,
        kind: paper.kind,
        target: paper.target ?? (await this.pickListTarget(tx, paper)),
        createdBy: userId,
      });
    }
    const rows = await tx
      .insert(transferPapers)
      .values(values)
      .returning({ id: transferPapers.id, target: transferPapers.target });
    const ids = rows.flatMap((row) => (row.target === 'WAREHOUSE' ? [row.id] : []));
    if (ids.length > 0) await this.queue.enqueue(tx, 'printing.transferPapers', { ids });
  }

  private async wasAsked(tx: Tx, paper: TransferPaperNotice): Promise<boolean> {
    const [found] = await tx
      .select({ id: transferPapers.id })
      .from(transferPapers)
      .where(
        and(
          this.sameThing(paper),
          eq(transferPapers.warehouseId, paper.warehouseId),
          eq(transferPapers.kind, paper.kind),
        ),
      )
      .limit(1);
    return found !== undefined;
  }

  /** The papers of the same order, or of the same batch. */
  private sameThing(paper: TransferPaperNotice) {
    return paper.batchId === null
      ? and(eq(transferPapers.orderId, paper.orderId), isNull(transferPapers.batchId))
      : eq(transferPapers.batchId, paper.batchId);
  }

  /** ADR-0413: a document prints where that warehouse's pick list did, on the lead's PC without one. */
  private async pickListTarget(tx: Tx, paper: TransferPaperNotice): Promise<TransferPaperTarget> {
    const [list] = await tx
      .select({ target: transferPapers.target })
      .from(transferPapers)
      .where(
        and(
          this.sameThing(paper),
          eq(transferPapers.warehouseId, paper.warehouseId),
          eq(transferPapers.kind, 'PICK_LIST'),
        ),
      )
      .orderBy(desc(transferPapers.id))
      .limit(1);
    return list?.target ?? 'LEAD';
  }

  /** The worker: each paper claimed once, then queued on its warehouse's printer. */
  async print(ids: readonly number[]): Promise<{ sent: number; missed: number }> {
    let sent = 0;
    let missed = 0;
    for (const id of ids) {
      const [paper] = await this.db
        .update(transferPapers)
        .set({ claimedAt: sql`now()` })
        .where(
          and(
            eq(transferPapers.id, id),
            isNull(transferPapers.claimedAt),
            isNull(transferPapers.takenAt),
          ),
        )
        .returning();
      if (!paper) continue;
      try {
        const result = await this.prints.printPaper({ userId: paper.createdBy }, paper);
        await this.db
          .update(transferPapers)
          .set(result ?? { takenAt: sql`now()`, takenBy: paper.createdBy })
          .where(eq(transferPapers.id, id));
        if (result && 'jobId' in result) sent += 1;
        else if (result) missed += 1;
      } catch (error: unknown) {
        // The lead's list shows it in a minute; the other warehouses' papers go on.
        missed += 1;
        this.logger.error({ err: error, paperId: id }, 'a transfer paper was not printed');
      }
    }
    return { sent, missed };
  }

  /**
   * The papers of the orders the caller sees, the newest first: the warehouse lead follows every one
   * of them, also after the movement ended (its last document prints then). `waiting`: only those the lead's PC is to print.
   */
  async list(ctx: AuthContext, waiting = false): Promise<TransferPaper[]> {
    await this.jobs.expire();
    const rows = await this.db
      .select({
        paper: transferPapers,
        job: { status: printJobs.status, at: printJobs.finishedAt },
      })
      .from(transferPapers)
      .leftJoin(printJobs, eq(printJobs.id, transferPapers.jobId))
      .where(
        and(
          gt(
            transferPapers.createdAt,
            sql`now() - make_interval(hours => ${PRINT_LIMITS.paperHours}::int)`,
          ),
          waiting ? isNull(transferPapers.takenAt) : undefined,
          waiting
            ? sql`(${printJobs.status} IS NULL OR ${printJobs.status} = 'FAILED')`
            : undefined,
        ),
      )
      .orderBy(desc(transferPapers.id))
      .limit(PRINT_LIMITS.paperList);
    if (rows.length === 0) return [];
    const facts = await this.orders.paperFacts(
      ctx,
      [...new Set(rows.flatMap(({ paper }) => (paper.batchId === null ? [paper.orderId] : [])))],
      [...new Set(rows.flatMap(({ paper }) => paper.batchId ?? []))],
    );
    const byOrder = new Map(facts.map((order) => [order.orderId, order]));
    const byBatch = Map.groupBy(facts, (order) => order.batchId);
    const ordersOf = (paper: { orderId: number; batchId: number | null; warehouseId: number }) => {
      const only = byOrder.get(paper.orderId);
      const all = paper.batchId === null ? (only ? [only] : []) : byBatch.get(paper.batchId);
      return (all ?? []).filter((order) => order.warehouseIds.has(paper.warehouseId));
    };
    const names = await this.org.warehouseNames([
      ...new Set([
        ...rows.map((row) => row.paper.warehouseId),
        ...facts.flatMap((order) => (order.hallId === null ? [] : [order.hallId])),
      ]),
    ]);
    return rows.flatMap(({ paper, job }) => {
      const orders = ordersOf(paper);
      const [order] = orders;
      if (!order) return [];
      // A pick list is of use until its part is prepared, a movement document from then on.
      if (isDone(orders, paper.warehouseId) !== (paper.kind === 'MOVEMENT')) return [];
      const state = stateOf(paper, job?.status ?? null);
      if (waiting && !WAITING.has(state)) return [];
      return [
        {
          id: paper.id,
          kind: paper.kind,
          orderId: order.orderId,
          orderNumber: order.number,
          batchId: paper.batchId,
          orders: orders.length,
          pipelineId: order.pipelineId,
          urgent: orders.some((entry) => entry.urgent),
          warehouseId: paper.warehouseId,
          warehouseName: names.get(paper.warehouseId) ?? String(paper.warehouseId),
          hallName: order.hallId === null ? null : (names.get(order.hallId) ?? null),
          orderedByName: paper.batchId === null ? order.createdByName : null,
          target: paper.target,
          state,
          closed: orders.every((entry) => entry.closed),
          createdAt: paper.createdAt,
          printedAt: state === 'printed' ? (job?.at ?? null) : paper.takenAt,
        },
      ];
    });
  }

  /**
   * These papers are this PC's to print: the ones nobody took before. Two PCs that ask together share
   * them, so none comes out twice.
   */
  async take(ctx: AuthContext, ids: readonly number[]): Promise<TransferPaper[]> {
    const asked = new Set(ids);
    const papers = (await this.list(ctx, true)).filter((paper) => asked.has(paper.id));
    if (papers.length === 0) return [];
    const taken = await this.db
      .update(transferPapers)
      .set({ takenAt: sql`now()`, takenBy: ctx.userId })
      .where(
        and(
          idIn(
            transferPapers.id,
            papers.map((paper) => paper.id),
          ),
          isNull(transferPapers.takenAt),
        ),
      )
      .returning({ id: transferPapers.id });
    const mine = new Set(taken.map((row) => row.id));
    return papers.filter((paper) => mine.has(paper.id));
  }
}

const isDone = (orders: readonly PaperFacts[], warehouseId: number) =>
  orders.every((order) => order.doneWarehouseIds.has(warehouseId));

function stateOf(paper: typeof transferPapers.$inferSelect, job: string | null): PaperState {
  if (paper.takenAt) return 'taken';
  if (paper.target === 'LEAD') return 'lead';
  if (paper.miss) return paper.miss === 'NOT_READY' ? 'not_ready' : 'no_printer';
  if (job === 'FAILED') return 'failed';
  if (job === 'DONE') return 'printed';
  const late = Date.now() - paper.createdAt.getTime() > PRINT_LIMITS.paperLateSeconds * 1000;
  return job === null && late ? 'late' : 'printing';
}
