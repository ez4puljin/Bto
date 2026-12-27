import type { LabelChange } from '../services/label-follow-up.service';
import type { PrintJobView } from '../services/print-jobs.service';
import type { PrintStation } from '../services/print-stations.service';
import type { LabelItem } from '../services/till-prices.service';
import type { WarehousePrinter } from '../services/warehouse-printers.service';
import type {
  PriceLabelChangeDto,
  PriceLabelItemDto,
  PrintJobDto,
  PrintStationChoiceDto,
  PrintStationDto,
  WarehousePrinterDto,
  WireJobStatus,
  WireLabelStatus,
  WirePriceCause,
} from './printing.dto';

// Whole tugriks and whole quantities as JSON numbers: the staff app's contract (ADR-0226 #1).

export function itemDto(item: LabelItem): PriceLabelItemDto {
  return {
    productId: item.productId,
    name: item.name,
    code: item.code,
    barcodes: item.barcodes,
    unit: item.unit,
    price: item.price.toNumber(),
    bulkQty: item.bulkQty ? item.bulkQty.toNumber() : null,
    bulkPrice: item.bulkPrice ? item.bulkPrice.toNumber() : null,
    regularPrice: item.regularPrice ? item.regularPrice.toNumber() : null,
    discountPercent: item.percent ? item.percent.toNumber() : null,
    bonusBuy: item.bonus ? item.bonus.n.toNumber() : null,
    bonusFree: item.bonus ? item.bonus.m.toNumber() : null,
  };
}

export function stationChoiceDto(station: PrintStation): PrintStationChoiceDto {
  return {
    id: station.id,
    name: station.name,
    kind: station.kind === 'BRIDGE' ? 'bridge' : 'network',
    online: station.online,
  };
}

export function stationDto(station: PrintStation): PrintStationDto {
  return {
    ...stationChoiceDto(station),
    host: station.host,
    port: station.port,
    printerName: station.printerName,
    widthDots: station.widthDots,
    status: station.status === 'ACTIVE' ? 'active' : 'disabled',
    lastSeenAt: station.lastSeenAt?.toISOString() ?? null,
    health: station.health,
    warehouses: station.warehouses,
    createdAt: station.createdAt.toISOString(),
  };
}

export function warehousePrinterDto(row: WarehousePrinter): WarehousePrinterDto {
  return {
    ...row,
    lastSeenAt: row.lastSeenAt?.toISOString() ?? null,
    lastPrintedAt: row.lastPrintedAt?.toISOString() ?? null,
  };
}

export function jobDto(job: PrintJobView): PrintJobDto {
  return {
    id: job.id,
    status: job.status.toLowerCase() as WireJobStatus,
    error: job.error,
    detail: job.detail,
    labels: job.labels,
  };
}

export function changeDto(row: LabelChange): PriceLabelChangeDto {
  return {
    productId: row.productId,
    code: row.code,
    name: row.name,
    eventId: row.eventId,
    cause: row.cause.toLowerCase() as WirePriceCause,
    oldPrice: row.oldPrice,
    newPrice: row.newPrice,
    changedAt: row.changedAt,
    receiptId: row.receiptId,
    receiptNumber: row.receiptNumber,
    changes: row.changes,
    status: row.status.toLowerCase() as WireLabelStatus,
    printedAt: row.printedAt?.toISOString() ?? null,
    printedByName: row.printedByName,
    tillCode: row.tillCode,
  };
}
