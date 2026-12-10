import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  MAX_PO_CHANGES,
  PO_SUPPLIER_STATUSES,
  REORDER_REASON_MAX,
} from '@tugeel/shared/procurement';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { NEVER_PAGE } from '../services/reorder-decisions.service';
import { REORDER_PAGE } from '../services/reorder-control.service';
import { PRODUCT_ALERT_KINDS } from '../services/reorder-alerts.service';

const QTY = /^\d{1,11}(\.\d{1,3})?$/;
const PRODUCT_STATUSES = ['ACTIVE', 'INACTIVE'] as const;
const REFUSALS = ['SCOPE', 'NO_HOME', 'NOT_SUPPLIER', 'NO_LINE', 'SKIPPED'] as const;
const trimmed = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

const STATUS_FILTERS = ['ATTENTION', 'ALL', 'OUT', 'LOW', 'OK'] as const;
const STATUSES = ['OUT', 'LOW', 'OK'] as const;
const KINDS = ['WHOLESALE', 'STORE'] as const;

const queryBoolean = ({ value }: { value: unknown }) => {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return value;
};

export class ReorderQueryDto {
  @ApiPropertyOptional({ description: 'One location; absent: every location of the scope' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  warehouseId?: number;
  @ApiPropertyOptional({ description: 'The supermarket’s locations only (kind STORE)' })
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean()
  storesOnly?: boolean;
  @ApiPropertyOptional({
    enum: STATUS_FILTERS,
    description: 'ATTENTION (default): out of stock and running low together',
  })
  @IsOptional()
  @IsIn(STATUS_FILTERS)
  status?: (typeof STATUS_FILTERS)[number];
  @ApiPropertyOptional({ description: 'Products whose main supplier this is' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  supplierId?: number;
  @ApiPropertyOptional({ description: 'Products in this category or under it' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  categoryId?: number;
  @ApiPropertyOptional({ description: 'Product code, name or barcode' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;
  @ApiPropertyOptional({
    enum: PRODUCT_ALERT_KINDS,
    description: 'Only the products of this alert line (ADR-0260; an answer up to 30 s old)',
  })
  @IsOptional()
  @IsIn(PRODUCT_ALERT_KINDS)
  alert?: (typeof PRODUCT_ALERT_KINDS)[number];
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) cursor?: string;
  @ApiPropertyOptional({ maximum: REORDER_PAGE })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(REORDER_PAGE)
  limit?: number;
}

@ApiSchema({ name: 'ReorderFigures' })
export class ReorderFiguresDto {
  @ApiProperty({ description: 'On hand, base units' }) onHand: string;
  @ApiProperty({ description: 'Reserved by submitted sales orders being prepared' })
  reserved: string;
  @ApiProperty({ description: 'Σ per location of sellable − reserved, each never below 0' })
  available: string;
  @ApiProperty({ description: 'On open purchase orders, to the product’s home' })
  onTheWay: string;
  @ApiProperty({ type: String, nullable: true, description: 'Σ of the minimums set' })
  minQty: string | null;
  @ApiProperty({
    description:
      'Forecast sales per 30 days: the window’s sales over the days in stock × trend × season',
  })
  monthlySales: string;
  @ApiProperty({ type: String, nullable: true, description: 'Days of cover; null without sales' })
  daysLeft: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Days of cover with what is on the way; null without sales',
  })
  daysWithIncoming: string | null;
  @ApiProperty({ enum: STATUSES }) status: (typeof STATUSES)[number];
}

@ApiSchema({ name: 'ReorderLocationRow' })
export class ReorderLocationRowDto extends ReorderFiguresDto {
  @ApiProperty() warehouseId: number;
}

@ApiSchema({ name: 'ReorderUnit' })
export class ReorderUnitDto {
  @ApiProperty() id: number;
  @ApiProperty() name: string;
  @ApiProperty({ description: 'Base units per unit' }) factor: string;
}

@ApiSchema({ name: 'ReorderSuggestion' })
export class ReorderSuggestionDto {
  @ApiProperty({ description: 'The stock to reach over every location, base units' })
  target: string;
  @ApiProperty({ description: 'The days of sales the target is: delivery + cycle + safety' })
  targetDays: number;
  @ApiProperty({ description: 'The sales need more than the summed maximum (ADR-0266)' })
  overMax: boolean;
  @ApiProperty({ description: 'Whole units of `unit` to order; 0: nothing suggested' })
  qty: string;
  @ApiProperty({ description: 'The same in base units' }) base: string;
  @ApiProperty({
    type: ReorderUnitDto,
    nullable: true,
    description: 'The default purchase unit (the base unit when none); null when nothing',
  })
  unit: ReorderUnitDto | null;
}

@ApiSchema({ name: 'ReorderSkip' })
export class ReorderSkipDto {
  @ApiProperty() orderId: number;
  @ApiProperty() orderNumber: string;
  @ApiProperty() supplierId: number;
  @ApiProperty() reason: string;
}

@ApiSchema({ name: 'ReorderLead' })
export class ReorderLeadDto {
  @ApiProperty({ description: 'The main supplier’s delivery days (ADR-0259)' }) days: number;
  @ApiProperty({ description: 'Deliveries it was learned from; 0: the default' }) samples: number;
  @ApiProperty({ description: 'The usual days between its orders (ADR-0266)' }) cycleDays: number;
  @ApiProperty({ description: 'Gaps between orders it was learned from; 0: the default' })
  cycleSamples: number;
  @ApiProperty({ description: 'Safety days against a late delivery (ADR-0266)' })
  safetyDays: number;
}

@ApiSchema({ name: 'ReorderRate' })
export class ReorderRateDto {
  @ApiProperty({ description: 'The days its sales are divided by (in stock, at least 14)' })
  days: string;
  @ApiProperty({ description: 'The days of the window it had stock or sold' })
  stockedDays: number;
  @ApiProperty({ description: 'The recent four weeks against the window; 1: steady' })
  trend: string;
  @ApiProperty({ description: 'Last year’s next 30 days against its window; 1: none known' })
  season: string;
  @ApiProperty({ description: 'trend × season' }) factor: string;
}

@ApiSchema({ name: 'ReorderArrival' })
export class ReorderArrivalDto {
  @ApiProperty({ type: String, format: 'date-time' }) expectedAt: string;
  @ApiProperty({ description: '«Хоцорсон»: the time has passed before «Ирсэн»' }) late: boolean;
}

@ApiSchema({ name: 'ReorderRow' })
export class ReorderRowDto extends ReorderFiguresDto {
  @ApiProperty() productId: number;
  @ApiProperty() sku: string;
  @ApiProperty() name: string;
  @ApiProperty() baseUnitName: string;
  @ApiProperty({ type: Number, nullable: true }) homeWarehouseId: number | null;
  @ApiProperty({ type: Number, nullable: true }) mainSupplierId: number | null;
  @ApiProperty({ type: String, nullable: true }) mainSupplierName: string | null;
  @ApiProperty({
    type: [ReorderLocationRowDto],
    description: 'One line per location of a scope of several where the product has anything',
  })
  locations: ReorderLocationRowDto[];
  @ApiProperty({ type: ReorderSuggestionDto, description: 'Over every location (ADR-0258)' })
  suggestion: ReorderSuggestionDto;
  @ApiProperty({
    type: ReorderSkipDto,
    nullable: true,
    description: '«Энэ удаа захиалахгүй» on an open order (the newest)',
  })
  skip: ReorderSkipDto | null;
  @ApiProperty({ type: ReorderLeadDto }) lead: ReorderLeadDto;
  @ApiProperty({ type: ReorderRateDto, description: 'How the sales are forecast (ADR-0266)' })
  rate: ReorderRateDto;
  @ApiProperty({
    type: ReorderArrivalDto,
    nullable: true,
    description: 'The earliest expected delivery of the goods on the way (ADR-0259)',
  })
  arrival: ReorderArrivalDto | null;
}

@ApiSchema({ name: 'ReorderLocation' })
export class ReorderLocationDto {
  @ApiProperty() id: number;
  @ApiProperty() code: string;
  @ApiProperty() name: string;
  @ApiProperty({ enum: KINDS }) kind: (typeof KINDS)[number];
}

@ApiSchema({ name: 'ReorderCounts' })
export class ReorderCountsDto {
  @ApiProperty() OUT: number;
  @ApiProperty() LOW: number;
  @ApiProperty() OK: number;
}

@ApiSchema({ name: 'ReorderPage' })
export class ReorderPageDto {
  @ApiProperty({ type: [ReorderRowDto] }) data: ReorderRowDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor: string | null;
  @ApiProperty({ description: 'Rows the filters keep, the status included' }) total: number;
  @ApiProperty({ type: ReorderCountsDto, description: 'Rows per status under the other filters' })
  counts: ReorderCountsDto;
  @ApiProperty({
    description:
      'Out or running low but not ordered this time on an open order (left out of counts)',
  })
  skipped: number;
  @ApiProperty({ type: [ReorderLocationDto], description: 'The locations of the scope' })
  locations: ReorderLocationDto[];
  @ApiProperty({ description: 'First day of the sales window (YYYY-MM-DD)' }) salesFrom: string;
  @ApiProperty({ description: 'Last day of the sales window (YYYY-MM-DD)' }) salesTo: string;
  @ApiProperty() salesDays: number;
  @ApiProperty({ description: 'First day of the recent weeks weighed for the trend' })
  recentFrom: string;
  @ApiProperty({ description: 'Days of cover below which a product is running low' })
  attentionDays: number;
  @ApiProperty({ description: 'Days of sales a suggested order brings the stock up to' })
  targetDays: number;
  @ApiProperty({ type: String, format: 'date-time' }) refreshedAt: string;
}

@ApiSchema({ name: 'ReorderDecisionUnit' })
export class DecisionUnitDto {
  @ApiProperty() id: number;
  @ApiProperty() name: string;
  @ApiProperty() factor: string;
  @ApiProperty() isBase: boolean;
}

@ApiSchema({ name: 'ReorderDecisionLine' })
export class DecisionLineDto {
  @ApiProperty() productUnitId: number;
  @ApiProperty() qty: string;
}

@ApiSchema({ name: 'ReorderDecisionOrder' })
export class DecisionOrderDto {
  @ApiProperty() orderId: number;
  @ApiProperty() orderNumber: string;
  @ApiProperty({ type: String, format: 'date' }) orderDate: string;
  @ApiProperty({ enum: PO_SUPPLIER_STATUSES }) status: (typeof PO_SUPPLIER_STATUSES)[number];
  @ApiProperty({ type: DecisionLineDto, nullable: true }) line: DecisionLineDto | null;
  @ApiProperty({ type: String, nullable: true }) skipReason: string | null;
  @ApiProperty({ description: 'May the caller change the product’s cell in this order' })
  canEdit: boolean;
}

@ApiSchema({ name: 'ReorderDecisionOptions' })
export class DecisionOptionsDto {
  @ApiProperty() productId: number;
  @ApiProperty() sku: string;
  @ApiProperty() name: string;
  @ApiProperty({ type: Number, nullable: true }) mainSupplierId: number | null;
  @ApiProperty({ type: String, nullable: true }) mainSupplierName: string | null;
  @ApiProperty({ type: Number, nullable: true }) homeWarehouseId: number | null;
  @ApiProperty({ type: [DecisionUnitDto] }) units: DecisionUnitDto[];
  @ApiProperty({ description: 'The default purchase unit' }) defaultUnitId: number;
  @ApiProperty({ type: ReorderSuggestionDto }) suggestion: ReorderSuggestionDto;
  @ApiProperty({
    type: [DecisionOrderDto],
    description: 'Open orders with the main supplier in an editable status, newest first',
  })
  orders: DecisionOrderDto[];
}

@ApiSchema({ name: 'ReorderOrderRequest' })
export class DecisionOrderRequestDto {
  @ApiProperty() @IsInt() @Min(1) orderId: number;
  @ApiProperty() @IsInt() @Min(1) productUnitId: number;
  @ApiProperty({ description: 'The quantity in that unit, above 0' }) @Matches(QTY) qty: string;
  @ApiProperty({ type: Number, nullable: true, description: 'The line’s unit the dialog showed' })
  @IsOptional()
  @IsInt()
  @Min(1)
  previousUnitId: number | null;
  @ApiProperty({ type: String, nullable: true, description: 'The line’s quantity it showed' })
  @IsOptional()
  @Matches(QTY)
  previousQty: string | null;
}

@ApiSchema({ name: 'ReorderSkipRequest' })
export class DecisionSkipRequestDto {
  @ApiProperty() @IsInt() @Min(1) orderId: number;
  @ApiProperty({ maxLength: REORDER_REASON_MAX })
  @Transform(trimmed)
  @IsString()
  @MinLength(1)
  @MaxLength(REORDER_REASON_MAX)
  reason: string;
  @ApiProperty({ type: Number, nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  previousUnitId: number | null;
  @ApiProperty({ type: String, nullable: true })
  @IsOptional()
  @Matches(QTY)
  previousQty: string | null;
}

export class DecisionUnskipQueryDto {
  @ApiProperty() @Type(() => Number) @IsInt() @Min(1) orderId: number;
}

@ApiSchema({ name: 'ReorderNeverRequest' })
export class NeverRequestDto {
  @ApiProperty({ maxLength: REORDER_REASON_MAX })
  @Transform(trimmed)
  @IsString()
  @MinLength(1)
  @MaxLength(REORDER_REASON_MAX)
  reason: string;
}

@ApiSchema({ name: 'ReorderDecisionConflict' })
export class DecisionLineConflictDto {
  @ApiProperty({ type: Number, nullable: true }) productUnitId: number | null;
  @ApiProperty({ type: String, nullable: true }) qty: string | null;
}

@ApiSchema({ name: 'ReorderDecisionResult' })
export class DecisionResultDto {
  @ApiProperty() applied: boolean;
  @ApiProperty({
    type: DecisionLineConflictDto,
    nullable: true,
    description: 'Changed since the dialog opened: what the line holds now (nothing written)',
  })
  conflict: DecisionLineConflictDto | null;
  @ApiProperty({ enum: REFUSALS, nullable: true }) refused: (typeof REFUSALS)[number] | null;
}

export class NeverQueryDto {
  @ApiPropertyOptional({ description: 'Product code, name or barcode' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) cursor?: string;
  @ApiPropertyOptional({ maximum: NEVER_PAGE })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(NEVER_PAGE)
  limit?: number;
}

@ApiSchema({ name: 'ReorderNeverLocation' })
export class NeverLocationDto {
  @ApiProperty() warehouseId: number;
  @ApiProperty() warehouseName: string;
  @ApiProperty() onHand: string;
  @ApiProperty() reserved: string;
  @ApiProperty() available: string;
}

@ApiSchema({ name: 'ReorderNeverRow' })
export class NeverRowDto {
  @ApiProperty() productId: number;
  @ApiProperty() sku: string;
  @ApiProperty() name: string;
  @ApiProperty({ enum: PRODUCT_STATUSES }) status: (typeof PRODUCT_STATUSES)[number];
  @ApiProperty() baseUnitName: string;
  @ApiProperty() reason: string;
  @ApiProperty({ type: Number, nullable: true }) createdBy: number | null;
  @ApiProperty({ type: String, nullable: true }) createdByName: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt: string;
  @ApiProperty() onHand: string;
  @ApiProperty() reserved: string;
  @ApiProperty() available: string;
  @ApiProperty({ type: [NeverLocationDto] }) locations: NeverLocationDto[];
  @ApiProperty({ description: 'Nothing on hand anywhere and still active' })
  canDeactivate: boolean;
}

@ApiSchema({ name: 'ReorderNeverPage' })
export class NeverPageDto {
  @ApiProperty({ type: [NeverRowDto] }) data: NeverRowDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor: string | null;
  @ApiProperty() total: number;
}

// ---- Alerts (ADR-0260) --------------------------------------------------------------------

export class AlertsQueryDto {
  @ApiPropertyOptional({ description: 'Products in this category or under it only' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  categoryId?: number;
}

@ApiSchema({ name: 'ReorderAlertCounts' })
export class AlertCountsDto {
  @ApiProperty({ description: 'ADR-0330: the home warehouse at its own minimum' }) MIN: number;
  @ApiProperty() OUT: number;
  @ApiProperty() LATE: number;
  @ApiProperty() SURGE: number;
  @ApiProperty() OVERSTOCK: number;
  @ApiProperty() TRANSFER: number;
  @ApiProperty() NO_SUPPLIER: number;
  @ApiProperty({ description: '0 without procurement.prices.read' }) PLAN: number;
}

@ApiSchema({ name: 'ReorderAlertProduct' })
export class AlertProductDto {
  @ApiProperty() productId: number;
  @ApiProperty() sku: string;
  @ApiProperty() name: string;
  @ApiProperty() baseUnitName: string;
  @ApiProperty({ type: String, nullable: true }) mainSupplierName: string | null;
  @ApiProperty({ description: 'Free over every location, base units' }) available: string;
  @ApiProperty() monthlySales: string;
  @ApiProperty({ type: String, nullable: true }) daysLeft: string | null;
}

@ApiSchema({ name: 'ReorderAlertSurge' })
export class AlertSurgeDto extends AlertProductDto {
  @ApiProperty({ description: 'Sales of the last 7 days, today included, base units' })
  lastDays: string;
  @ApiProperty({ description: 'The usual 7 days: the window’s daily average × 7' })
  usualDays: string;
}

@ApiSchema({ name: 'ReorderAlertTransfer' })
export class AlertTransferDto {
  @ApiProperty() productId: number;
  @ApiProperty() sku: string;
  @ApiProperty() name: string;
  @ApiProperty({ description: 'The base unit a transfer request line takes' }) baseUnitId: number;
  @ApiProperty() baseUnitName: string;
  @ApiProperty() storeId: number;
  @ApiProperty() storeName: string;
  @ApiProperty({ enum: ['OUT', 'LOW'] }) storeStatus: 'OUT' | 'LOW';
  @ApiProperty() storeAvailable: string;
  @ApiProperty({ description: 'The wholesale location with the most free' }) sourceId: number;
  @ApiProperty() sourceName: string;
  @ApiProperty() sourceAvailable: string;
  @ApiProperty({ description: 'What a request would ask for, base units' }) qty: string;
}

@ApiSchema({ name: 'ReorderAlertLate' })
export class AlertLateDto {
  @ApiProperty() orderId: number;
  @ApiProperty() orderNumber: string;
  @ApiProperty() supplierId: number;
  @ApiProperty() supplierName: string;
  @ApiProperty({ enum: PO_SUPPLIER_STATUSES }) status: (typeof PO_SUPPLIER_STATUSES)[number];
  @ApiProperty({ type: String, format: 'date-time' }) expectedAt: string;
}

@ApiSchema({ name: 'ReorderAlertPlan' })
export class AlertPlanDto {
  @ApiProperty() supplierId: number;
  @ApiProperty() supplierName: string;
  @ApiProperty() plan: string;
  @ApiProperty({ description: 'Received + ordered this month' }) total: string;
  @ApiProperty({ type: String, nullable: true }) totalPct: string | null;
}

@ApiSchema({ name: 'ReorderAlerts' })
export class AlertsDto {
  @ApiProperty({ type: AlertCountsDto }) counts: AlertCountsDto;
  @ApiProperty({ description: 'Σ of the counts: the menu’s badge' }) total: number;
  @ApiProperty({
    type: [AlertProductDto],
    description: 'ADR-0330: the home warehouse at or below its own minimum, on the way counted',
  })
  atMin: AlertProductDto[];
  @ApiProperty({ type: [AlertProductDto], description: 'At most 200 per line' })
  out: AlertProductDto[];
  @ApiProperty({ type: [AlertLateDto] }) late: AlertLateDto[];
  @ApiProperty({ type: [AlertSurgeDto] }) surge: AlertSurgeDto[];
  @ApiProperty({ type: [AlertProductDto] }) overstock: AlertProductDto[];
  @ApiProperty({ type: [AlertTransferDto], description: 'One line per product and store' })
  transfers: AlertTransferDto[];
  @ApiProperty({
    type: [AlertProductDto],
    description: 'Out or running low without a main supplier (ADR-0266)',
  })
  noSupplier: AlertProductDto[];
  @ApiProperty({
    type: [AlertPlanDto],
    nullable: true,
    description: 'Null without procurement.prices.read',
  })
  plan: AlertPlanDto[] | null;
  @ApiProperty({ type: String, format: 'date-time' }) computedAt: string;
}

@ApiSchema({ name: 'ReorderAlertTotal' })
export class AlertTotalDto {
  @ApiProperty({ description: 'The alerts’ total (an answer up to 30 s old)' }) total: number;
}

// ---- «Саналыг захиалгад нэмэх» (ADR-0260) -----------------------------------------------

const BLOCKS = ['NO_HOME', 'SCOPE', 'NOT_EDITABLE'] as const;
const BULK_SKIPS = ['EXISTS', 'SKIPPED', 'NEVER_ORDER'] as const;
const BULK_REFUSALS = ['SCOPE', 'NO_HOME', 'NOT_SUPPLIER', 'CHANGED'] as const;

export class BulkQueryDto {
  @ApiPropertyOptional({ description: 'The order to read; absent: the newest open one' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  orderId?: number;
}

@ApiSchema({ name: 'ReorderBulkOrder' })
export class BulkOrderDto {
  @ApiProperty() orderId: number;
  @ApiProperty() orderNumber: string;
  @ApiProperty({ type: String, format: 'date' }) orderDate: string;
  @ApiProperty({ enum: PO_SUPPLIER_STATUSES }) status: (typeof PO_SUPPLIER_STATUSES)[number];
  @ApiProperty({ description: 'May the caller type this supplier’s quantities there' })
  canEdit: boolean;
}

@ApiSchema({ name: 'ReorderBulkLine' })
export class BulkCurrentLineDto {
  @ApiProperty() productUnitId: number;
  @ApiProperty() unitName: string;
  @ApiProperty() qty: string;
}

@ApiSchema({ name: 'ReorderBulkItem' })
export class BulkItemDto {
  @ApiProperty() productId: number;
  @ApiProperty() sku: string;
  @ApiProperty() name: string;
  @ApiProperty({ enum: ['OUT', 'LOW'] }) status: 'OUT' | 'LOW';
  @ApiProperty({ type: String, nullable: true }) daysLeft: string | null;
  @ApiProperty({ type: ReorderSuggestionDto }) suggestion: ReorderSuggestionDto;
  @ApiProperty({ type: BulkCurrentLineDto, nullable: true, description: 'Its line there now' })
  line: BulkCurrentLineDto | null;
  @ApiProperty({ enum: BLOCKS, nullable: true, description: 'Why the caller may not write it' })
  blocked: (typeof BLOCKS)[number] | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Last purchase price of one suggested unit, MNT; price readers only (ADR-0266)',
  })
  unitPrice: string | null;
}

@ApiSchema({ name: 'ReorderBulkMoney' })
export class BulkMoneyDto {
  @ApiProperty({ type: String, nullable: true, description: 'This month’s plan, MNT' })
  plan: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'plan − (received + ordered) this month; null without a plan',
  })
  planLeft: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'The supplier’s smallest order' })
  minOrder: string | null;
}

@ApiSchema({ name: 'ReorderBulkPreview' })
export class BulkPreviewDto {
  @ApiProperty() supplierId: number;
  @ApiProperty() supplierName: string;
  @ApiProperty({ type: [BulkOrderDto] }) orders: BulkOrderDto[];
  @ApiProperty({ type: Number, nullable: true }) orderId: number | null;
  @ApiProperty({ type: [BulkItemDto] }) items: BulkItemDto[];
  @ApiProperty({
    type: BulkMoneyDto,
    nullable: true,
    description: 'Null without procurement.prices.read',
  })
  money: BulkMoneyDto | null;
}

@ApiSchema({ name: 'ReorderBulkRequestLine' })
export class BulkRequestLineDto {
  @ApiProperty() @IsInt() @Min(1) productId: number;
  @ApiProperty() @IsInt() @Min(1) productUnitId: number;
  @ApiProperty({ description: 'The quantity in that unit, above 0' }) @Matches(QTY) qty: string;
  @ApiProperty({ type: Number, nullable: true, description: 'The line’s unit the dialog showed' })
  @IsOptional()
  @IsInt()
  @Min(1)
  previousUnitId: number | null;
  @ApiProperty({ type: String, nullable: true, description: 'The line’s quantity it showed' })
  @IsOptional()
  @Matches(QTY)
  previousQty: string | null;
}

@ApiSchema({ name: 'ReorderBulkRequest' })
export class BulkRequestDto {
  @ApiProperty() @IsInt() @Min(1) orderId: number;
  @ApiProperty({ description: '«Одоогийн тоог солих»: replace the lines the dialog showed' })
  @IsBoolean()
  replace: boolean;
  @ApiProperty({ type: [BulkRequestLineDto], maxItems: MAX_PO_CHANGES })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_PO_CHANGES)
  @ValidateNested({ each: true })
  @Type(() => BulkRequestLineDto)
  lines: BulkRequestLineDto[];
}

@ApiSchema({ name: 'ReorderBulkSkipped' })
export class BulkSkippedDto {
  @ApiProperty() productId: number;
  @ApiProperty({ enum: BULK_SKIPS }) reason: (typeof BULK_SKIPS)[number];
}

@ApiSchema({ name: 'ReorderBulkRefused' })
export class BulkRefusedDto {
  @ApiProperty() productId: number;
  @ApiProperty({ enum: BULK_REFUSALS }) reason: (typeof BULK_REFUSALS)[number];
  @ApiProperty({
    type: DecisionLineConflictDto,
    nullable: true,
    description: 'CHANGED: what the line holds now',
  })
  current: DecisionLineConflictDto | null;
}

@ApiSchema({ name: 'ReorderBulkResult' })
export class BulkResultDto {
  @ApiProperty({ type: [Number] }) added: number[];
  @ApiProperty({ type: [Number] }) replaced: number[];
  @ApiProperty({ type: [BulkSkippedDto] }) skipped: BulkSkippedDto[];
  @ApiProperty({ type: [BulkRefusedDto] }) refused: BulkRefusedDto[];
}
