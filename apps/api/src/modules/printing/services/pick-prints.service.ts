import { Injectable } from '@nestjs/common';
import { NO_SHELF_CODE } from '@tugeel/shared/inventory';
import { documentLayoutFor } from '@tugeel/shared/sales';
import type { Actor, AuthContext } from '../../identity';
import { OrgService } from '../../identity';
import {
  SalesAccessService,
  SalesBatchesService,
  SalesDocumentTemplatesService,
  SalesOrderQueryService,
} from '../../sales';
import { labelEscPos } from '../label/escpos';
import { PRINT_LIMITS, type TransferPaperKind, type TransferPaperMiss } from '../printing.rules';
import { batchMovementSlip, movementSlip } from '../slip/movement-slip';
import { batchSlip, orderSlip } from '../slip/pick-slip';
import { renderSlip, type SlipBlock } from '../slip/slip-render';
import { PrintJobsService } from './print-jobs.service';
import { type PrintStation, PrintStationsService } from './print-stations.service';

/** What the board asks for: some orders' pick lists, or a batch's sheets. */
export type PickPrintAsk =
  | { orderIds: readonly number[] }
  /** `warehouseId`: that warehouse's sheet alone. */
  | { batchId: number; warehouseId: number | null };

/** Slips sent to a warehouse's printer; GET /print-jobs/{jobId} says how they went. */
export interface PickPrintJob {
  jobId: number;
  warehouseId: number;
  warehouseName: string;
  stationName: string;
  /** The orders on it; empty for a batch's sheet. */
  orderIds: number[];
}

/**
 * Why a warehouse's part is left for the browser: `no_printer` (none, or switched off),
 * `not_ready` (its printer does not answer, is off or out of paper), `door` (the paper carries the
 * door lock's barcode, ADR-0381, and goes with whoever moves the goods).
 */
export type PickPrintLeftReason = 'no_printer' | 'not_ready' | 'door';

export interface PickPrintLeft {
  warehouseId: number;
  warehouseName: string;
  reason: PickPrintLeftReason;
  orderIds: number[];
}

export interface PickPrintResult {
  jobs: PickPrintJob[];
  left: PickPrintLeft[];
}

/** One warehouse's slips, not drawn yet. */
interface Part {
  warehouseId: number;
  warehouseName: string;
  slips: { orderId: number | null; blocks: SlipBlock[] }[];
}

/**
 * The board's pick lists on each warehouse's own 80 mm printer (ADR-0410): what the caller sees of
 * the orders or the batch, cut by warehouse, drawn here and queued on the warehouse's print station.
 * What no printer takes comes back as `left` and the browser prints it, so no part is lost.
 */
@Injectable()
export class PickPrintsService {
  constructor(
    private readonly stations: PrintStationsService,
    private readonly jobs: PrintJobsService,
    private readonly orders: SalesOrderQueryService,
    private readonly batches: SalesBatchesService,
    private readonly templates: SalesDocumentTemplatesService,
    private readonly access: SalesAccessService,
    private readonly org: OrgService,
  ) {}

  async print(ctx: AuthContext, ask: PickPrintAsk): Promise<PickPrintResult> {
    const printers = await this.stations.byWarehouse();
    const { parts, door } =
      'orderIds' in ask
        ? await this.orderParts(ctx, ask.orderIds)
        : { parts: await this.batchParts(ctx, ask.batchId, ask.warehouseId), door: [] };
    const left: PickPrintLeft[] = [...door];
    const drawn: { part: Part; station: PrintStation; orderIds: number[]; payload: Buffer }[] = [];
    // Every slip is drawn before the first is queued: a slip that cannot be drawn sends nothing.
    for (const part of parts) {
      const station = printers.get(part.warehouseId);
      const reason = refusal(station);
      if (!station || reason) {
        left.push({
          warehouseId: part.warehouseId,
          warehouseName: part.warehouseName,
          reason: reason ?? 'no_printer',
          orderIds: ordersOf(part.slips),
        });
        continue;
      }
      for (let from = 0; from < part.slips.length; from += PRINT_LIMITS.slipsPerJob) {
        const slips = part.slips.slice(from, from + PRINT_LIMITS.slipsPerJob);
        const bytes: Buffer[] = [];
        for (const slip of slips) {
          bytes.push(labelEscPos(await renderSlip(slip.blocks, station.widthDots)));
        }
        drawn.push({
          part: { ...part, slips },
          station,
          orderIds: ordersOf(slips),
          payload: Buffer.concat(bytes),
        });
      }
    }
    const jobs: PickPrintJob[] = [];
    for (const { part, station, orderIds, payload } of drawn) {
      const job = await this.jobs.create(ctx, {
        station,
        tillId: null,
        warehouseId: part.warehouseId,
        payload,
        labels: part.slips.length,
      });
      jobs.push({
        jobId: job.id,
        warehouseId: part.warehouseId,
        warehouseName: part.warehouseName,
        stationName: station.name,
        orderIds,
      });
    }
    return { jobs, left };
  }

  /**
   * One paper of a hall movement on its warehouse's printer (ADR-0411), asked by the system on behalf
   * of whoever sent the order or prepared the part: the queued job, or why no printer takes it; null
   * when there is nothing to print.
   */
  async printPaper(
    by: { userId: number },
    paper: {
      orderId: number;
      batchId: number | null;
      warehouseId: number;
      kind: TransferPaperKind;
    },
  ): Promise<{ jobId: number } | { miss: TransferPaperMiss } | null> {
    const actor: Actor = { kind: 'STAFF', userId: by.userId };
    const station = (await this.stations.byWarehouse()).get(paper.warehouseId);
    const reason = refusal(station);
    if (!station || reason) return { miss: reason === 'not_ready' ? 'NOT_READY' : 'NO_PRINTER' };
    const blocks =
      paper.batchId === null
        ? await this.orderPaper(actor, paper)
        : await this.batchPaper(actor, { ...paper, batchId: paper.batchId });
    if (!blocks) return null;
    const job = await this.jobs.create(by, {
      station,
      tillId: null,
      warehouseId: paper.warehouseId,
      payload: labelEscPos(await renderSlip(blocks, station.widthDots)),
      labels: 1,
    });
    return { jobId: job.id };
  }

  /** The batch's paper of one warehouse (ADR-0413); null when it has nothing there. */
  private async batchPaper(
    actor: Actor,
    paper: { batchId: number; warehouseId: number; kind: TransferPaperKind },
  ): Promise<SlipBlock[] | null> {
    if (paper.kind === 'PICK_LIST') {
      const [part] = await this.batchParts(actor, paper.batchId, paper.warehouseId);
      return part?.slips[0]?.blocks ?? null;
    }
    const [batch, access] = await Promise.all([
      this.batches.detail(actor, paper.batchId),
      this.access.load(actor),
    ]);
    const warehouse = batch.warehouses.find((entry) => entry.warehouseId === paper.warehouseId);
    if (!warehouse) return null;
    const hallId = access.pipeline(batch.pipelineId)?.transferWarehouseId ?? null;
    const hallName = await this.nameOf(hallId);
    return batchMovementSlip({ batch, warehouse, hallName, at: new Date() });
  }

  private async nameOf(warehouseId: number | null): Promise<string | null> {
    if (warehouseId === null) return null;
    return (await this.org.warehouseNames([warehouseId])).get(warehouseId) ?? null;
  }

  /** One order's paper of one warehouse; null when it has nothing there. */
  private async orderPaper(
    actor: Actor,
    paper: { orderId: number; warehouseId: number; kind: TransferPaperKind },
  ): Promise<SlipBlock[] | null> {
    const order = await this.orders.detail(actor, paper.orderId);
    const [access, name] = await Promise.all([
      this.access.load(actor),
      this.nameOf(paper.warehouseId),
    ]);
    const warehouse = { id: paper.warehouseId, name: name ?? String(paper.warehouseId) };
    const pipeline = order.pipelineId === null ? undefined : access.pipeline(order.pipelineId);
    const at = new Date();
    if (paper.kind === 'MOVEMENT') {
      const hallName = await this.nameOf(pipeline?.transferWarehouseId ?? null);
      return movementSlip({ order, warehouse, hallName, at });
    }
    const { templates } = await this.templates.forPrint(pipeline ? [pipeline.id] : []);
    return orderSlip({
      order,
      warehouse,
      layout: documentLayoutFor(templates, 'PICK_LIST', pipeline?.pickListTemplateId),
      at,
    });
  }

  /** The orders cut by warehouse, in the order asked, and the parts whose paper opens a door. */
  private async orderParts(
    ctx: AuthContext,
    ids: readonly number[],
  ): Promise<{ parts: Part[]; door: PickPrintLeft[] }> {
    const orders = await this.orders.batch(ctx, ids);
    const [{ templates, pipelines }, access, names] = await Promise.all([
      this.templates.forPrint(
        orders.flatMap((order) => (order.pipelineId === null ? [] : [order.pipelineId])),
      ),
      this.access.load(ctx),
      this.org.warehouseNames(
        orders.flatMap((order) => order.lines.map((line) => line.warehouseId)),
      ),
    ]);
    const at = new Date();
    const parts = new Map<number, Part>();
    const door = new Map<number, PickPrintLeft>();
    for (const order of orders) {
      const place = order.stageId === null ? undefined : access.stage(order.stageId);
      const opensDoor = place?.pipeline.kind === 'TRANSFER' && place.stage.action === 'TRANSFER';
      const layout = documentLayoutFor(
        templates,
        'PICK_LIST',
        pipelines.find((pipeline) => pipeline.id === order.pipelineId)?.pickListTemplateId,
      );
      for (const id of new Set(order.lines.map((line) => line.warehouseId))) {
        const name = names.get(id) ?? String(id);
        if (opensDoor) {
          const entry = door.get(id) ?? {
            warehouseId: id,
            warehouseName: name,
            reason: 'door' as const,
            orderIds: [],
          };
          entry.orderIds.push(order.id);
          door.set(id, entry);
          continue;
        }
        const blocks = orderSlip({ order, warehouse: { id, name }, layout, at });
        if (!blocks) continue;
        const part = parts.get(id) ?? { warehouseId: id, warehouseName: name, slips: [] };
        part.slips.push({ orderId: order.id, blocks });
        parts.set(id, part);
      }
    }
    return { parts: [...parts.values()], door: [...door.values()] };
  }

  /** The batch's sheet of each warehouse, or of the one asked, in the order of the A4 sheet. */
  private async batchParts(
    ctx: Actor | AuthContext,
    batchId: number,
    warehouseId: number | null,
  ): Promise<Part[]> {
    const batch = await this.batches.detail(ctx, batchId);
    const at = new Date();
    const parts: Part[] = [];
    for (const warehouse of batch.warehouses) {
      if (warehouseId !== null && warehouse.warehouseId !== warehouseId) continue;
      const shelves = new Map(
        (await this.batches.pickInfo(ctx, batchId, warehouse.warehouseId)).map((info) => [
          info.productId,
          info.bins.find((bin) => bin.id === info.proposedBinId)?.code ?? '',
        ]),
      );
      const shelfOf = (productId: number) => {
        const code = shelves.get(productId) ?? '';
        return code === NO_SHELF_CODE ? '' : code;
      };
      parts.push({
        warehouseId: warehouse.warehouseId,
        warehouseName: warehouse.warehouseName,
        slips: [{ orderId: null, blocks: batchSlip({ batch, warehouse, shelfOf, at }) }],
      });
    }
    return parts;
  }
}

/**
 * Why nothing is sent to this printer; null when it takes slips. A LAN printer is tried without
 * asking first: the send itself tells at once whether it answers.
 */
function refusal(station: PrintStation | undefined): PickPrintLeftReason | null {
  if (!station || station.status !== 'ACTIVE') return 'no_printer';
  if (station.kind === 'NETWORK') return null;
  return station.health === 'ok' ? null : 'not_ready';
}

const ordersOf = (slips: Part['slips']) =>
  slips.flatMap((slip) => (slip.orderId === null ? [] : [slip.orderId]));
