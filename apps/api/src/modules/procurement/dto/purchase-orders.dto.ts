import {
  ApiProperty,
  ApiPropertyOptional,
  ApiSchema,
  OmitType,
  PartialType,
} from '@nestjs/swagger';
import {
  MAX_PO_CHANGES,
  MAX_PO_SUPPLIERS,
  PO_GRID_PAGE,
  PO_HISTORY_KINDS,
  PO_HISTORY_PAGE,
  PO_SUPPLIER_STATUSES,
  type PoHistoryKind,
  type PoSupplierStatus,
} from '@tugeel/shared/procurement';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { PageQueryDto } from '../../../common/pagination/page';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const QTY = /^\d{1,11}(\.\d{1,3})?$/;

const trimmed = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

/** "true"/"false" query strings as booleans (other values fail @IsBoolean). */
const queryBoolean = ({ value }: { value: unknown }) => {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return value;
};

const GRID_FILTERS = ['ALL', 'ORDERED', 'BELOW_MIN'] as const;
const GRID_FIELDS = ['ORDERED', 'SHIPPED'] as const;
const GRID_REFUSALS = ['SCOPE', 'NO_HOME', 'NOT_SUPPLIER', 'NO_LINE', 'SKIPPED'] as const;
const ARRIVAL_REFUSALS = ['SCOPE', 'CONFIRMED', 'NOT_FOUND'] as const;

@ApiSchema({ name: 'PurchaseOrderSupplier' })
export class PurchaseOrderSupplierDto {
  @ApiProperty() supplierId: number;
  @ApiProperty() supplierCode: string;
  @ApiProperty() supplierName: string;
  @ApiProperty({ enum: PO_SUPPLIER_STATUSES }) status: PoSupplierStatus;
  @ApiProperty({ type: String, format: 'date-time' }) statusChangedAt: string;
  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description: '«Хүргэх огноо, цаг» (ADR-0259); null: not said',
  })
  expectedDeliveryAt: string | null;
  @ApiProperty({ description: '«Хоцорсон»: the time passed before «Ирсэн»' }) late: boolean;
  @ApiProperty({ type: Number, nullable: true }) ordererId: number | null;
  @ApiProperty({ type: String, nullable: true }) ordererName: string | null;
  @ApiProperty() lineCount: number;
  @ApiProperty({ description: 'Σ ordered quantity in the lines’ own unit (boxes)' }) boxes: string;
  @ApiProperty({ description: 'Σ ordered base quantity' }) qtyBase: string;
  @ApiProperty({ description: 'Σ weight, kg (products with a weight)' }) weightKg: string;
  @ApiProperty({ description: 'Σ shipped quantity, base units (lines typed at «Ачигдаж»)' })
  shippedBase: string;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Σ counted base quantity of the receipt (null before the receipt)',
  })
  arrivedBase: string | null;
  @ApiProperty({ description: 'Receipt lines not yet counted' }) uncheckedLines: number;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Σ ordered × last price per base unit (price readers)',
  })
  estimatedCost: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The receipt’s payable so far (price readers; null before the receipt)',
  })
  finalAmount: string | null;
  @ApiProperty({
    type: Number,
    nullable: true,
    description:
      'Lines priced differently from the product’s previous price (posted receipt, price readers)',
  })
  priceDiffCount: number | null;
  @ApiProperty({ type: String, nullable: true }) noteTotalQty: string | null;
  @ApiProperty({ type: String, nullable: true }) noteTotalAmount: string | null;
  @ApiProperty({ type: Number, nullable: true }) receiptId: number | null;
  @ApiProperty({ type: String, nullable: true }) receiptNumber: string | null;
  @ApiProperty({ type: [Number], description: 'The loads (trucks) its lines ride on (ADR-0122)' })
  loadIds: number[];
  @ApiProperty({ description: 'Σ quantity on the loads, in the lines’ own unit (boxes)' })
  loadedBoxes: string;
  @ApiProperty() canEdit: boolean;
  @ApiProperty({ description: 'May set or change the expected delivery now (ADR-0259)' })
  canSetDelivery: boolean;
  @ApiProperty({ description: 'May type the shipped quantities now' }) canShip: boolean;
  @ApiProperty({ description: 'May type a count on at least one line now' }) canCount: boolean;
  @ApiProperty({ description: 'May run the price check now' }) canPrice: boolean;
  @ApiProperty() canMoveNext: boolean;
  @ApiProperty() canMoveBack: boolean;
}

@ApiSchema({ name: 'Truck' })
export class TruckDto {
  @ApiProperty() id: number;
  @ApiProperty() name: string;
  @ApiProperty({ type: String, nullable: true }) plate: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'What it carries, kg' })
  capacityKg: string | null;
  @ApiProperty() isActive: boolean;
}

export class CreateTruckDto {
  @ApiProperty() @Transform(trimmed) @IsString() @MaxLength(80) name: string;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @Transform(trimmed)
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(20)
  plate?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, description: 'kg, up to 3 decimals' })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @Matches(QTY)
  capacityKg?: string | null;
}

export class UpdateTruckDto extends PartialType(CreateTruckDto) {
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isActive?: boolean;
}

@ApiSchema({ name: 'PurchaseOrderLoadItem' })
export class OrderLoadItemDto {
  @ApiProperty() lineId: number;
  @ApiProperty() supplierId: number;
  @ApiProperty() productId: number;
  @ApiProperty({ description: 'In the line’s own unit (boxes)' }) qty: string;
}

@ApiSchema({ name: 'TruckDayPlan' })
export class TruckDayPlanDto {
  @ApiProperty({
    type: String,
    format: 'date',
    nullable: true,
    description: 'The Ulaanbaatar delivery day; null: this order’s suppliers without one',
  })
  date: string | null;
  @ApiProperty({ type: String, nullable: true, description: '«Даац», kg' })
  capacityKg: string | null;
  @ApiProperty({ description: '«Төлөвлөгдсөн»: kg on the truck that day across all orders' })
  plannedKg: string;
  @ApiProperty({ type: String, nullable: true, description: '«Үлдэх»: capacity − planned, kg' })
  leftKg: string | null;
  @ApiProperty({ description: '«Даац хэтэрсэн»' }) over: boolean;
  @ApiProperty({ description: '«Жингүй бараа»: products counted as 0 kg' }) unweighted: number;
}

@ApiSchema({ name: 'SupplierTruckPlan' })
export class SupplierTruckPlanDto extends TruckDayPlanDto {
  @ApiProperty() truckId: number;
  @ApiProperty() truckName: string;
  @ApiProperty({ description: '«Энэ нийлүүлэгч»: what it would carry once chosen, kg' })
  supplierKg: string;
}

export class SupplierTruckPlanQueryDto {
  @ApiProperty() @Type(() => Number) @IsInt() @Min(1) truckId: number;
  @ApiPropertyOptional({ type: String, format: 'date', description: 'The delivery day' })
  @IsOptional()
  @Matches(ISO_DATE)
  date?: string;
  @ApiPropertyOptional({ description: 'The trip (load) of that truck on this order (ADR-0308)' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  loadId?: number;
}

@ApiSchema({ name: 'PurchaseOrderTruckRequest' })
export class PlaceSupplierDto {
  @ApiProperty({ description: 'The truck the supplier delivers on (ADR-0259)' })
  @IsInt()
  @Min(1)
  truckId: number;
  @ApiPropertyOptional({ description: 'The trip (load) of that truck on this order (ADR-0308)' })
  @IsOptional()
  @IsInt()
  @Min(1)
  loadId?: number;
}

@ApiSchema({ name: 'PurchaseOrderLoad' })
export class OrderLoadDto {
  @ApiProperty() id: number;
  @ApiProperty() truckId: number;
  @ApiProperty() truckName: string;
  @ApiProperty({ description: 'The truck’s trip on this order, 1, 2, … (ADR-0308)' }) trip: number;
  @ApiProperty({ type: String, nullable: true }) plate: string | null;
  @ApiProperty({ type: String, nullable: true }) capacityKg: string | null;
  @ApiProperty({ description: 'The truck is still active' }) truckActive: boolean;
  @ApiProperty({ description: 'What this load carries, kg (ADR-0308)' }) kg: string;
  @ApiProperty({ description: 'Its products without a weight' }) unweighted: number;
  @ApiProperty({ type: String, nullable: true }) note: string | null;
  @ApiProperty({ type: [OrderLoadItemDto], description: 'What rides on this load, by line' })
  items: OrderLoadItemDto[];
  @ApiProperty({
    type: [TruckDayPlanDto],
    description: 'The truck’s weight on each delivery day of its suppliers (ADR-0259)',
  })
  days: TruckDayPlanDto[];
}

export class LoadLineInputDto {
  @ApiProperty() @IsInt() @Min(1) supplierId: number;
  @ApiProperty() @IsInt() @Min(1) productId: number;
  @ApiProperty({ description: 'In the line’s unit; 0 takes the line off this load' })
  @Matches(QTY)
  qty: string;
}

export class SetLoadLinesDto {
  @ApiProperty({ type: [LoadLineInputDto] })
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => LoadLineInputDto)
  lines: LoadLineInputDto[];
}

export class LoadLinesQueryDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) q?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) supplierId?: number;
  @ApiPropertyOptional({ description: 'Only lines with something off every truck' })
  @IsOptional()
  @IsIn(['true', 'false'])
  unassigned?: string;
  @ApiPropertyOptional({
    enum: ['NAME', 'URGENCY'],
    description: 'URGENCY: the shelves’ most urgent first (ADR-0308)',
  })
  @IsOptional()
  @IsIn(['NAME', 'URGENCY'])
  sort?: 'NAME' | 'URGENCY';
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(10) cursor?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}

@ApiSchema({ name: 'StockUrgency' })
export class StockUrgencyDto {
  @ApiProperty({ enum: ['OUT', 'LOW', 'OK'] }) status: 'OUT' | 'LOW' | 'OK';
  @ApiProperty({ description: 'Available over every location, base units' }) available: string;
  @ApiProperty({ description: 'Forecast daily sales, base units' }) daily: string;
  @ApiProperty({ type: String, nullable: true, description: 'Days of cover; null without sales' })
  daysLeft: string | null;
}

@ApiSchema({ name: 'PurchaseOrderLoadLineLoad' })
export class LoadLineLoadDto {
  @ApiProperty() loadId: number;
  @ApiProperty({ description: 'On this load, in the line’s unit' }) qty: string;
}

@ApiSchema({ name: 'PurchaseOrderLoadLine' })
export class LoadLineDto {
  @ApiProperty() lineId: number;
  @ApiProperty() supplierId: number;
  @ApiProperty() supplierName: string;
  @ApiProperty() productId: number;
  @ApiProperty() sku: string;
  @ApiProperty() productName: string;
  @ApiProperty() unitName: string;
  @ApiProperty({ description: 'Ordered, in the line’s unit' }) qty: string;
  @ApiProperty({ description: 'Base units per line unit' }) factor: string;
  @ApiProperty({ type: String, nullable: true, description: 'kg of one line unit' })
  unitWeightKg: string | null;
  @ApiProperty({ type: [LoadLineLoadDto], description: 'What rides on which load' })
  loads: LoadLineLoadDto[];
  @ApiProperty({ description: 'Still off every truck, in the line’s unit' }) remaining: string;
  @ApiProperty({ type: StockUrgencyDto, nullable: true, description: 'ADR-0308' })
  urgency: StockUrgencyDto | null;
}

@ApiSchema({ name: 'PurchaseOrderLoadLinesPage' })
export class LoadLinesPageDto {
  @ApiProperty({ type: [LoadLineDto] }) data: LoadLineDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor: string | null;
  @ApiProperty() total: number;
}

export class AddLoadDto {
  @ApiProperty() @IsInt() @Min(1) truckId: number;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @Transform(trimmed)
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(300)
  note?: string | null;
}

export class AssignLoadDto {
  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'The load, or null to take the supplier off',
  })
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(1)
  loadId: number | null;
}

export const INVOICE_LINE_STATUS_VALUES = [
  'MATCH',
  'QTY_DIFF',
  'PRICE_DIFF',
  'NOT_ORDERED',
  'MISSING',
  'UNREADABLE',
] as const;

@ApiSchema({ name: 'PurchaseOrderInvoiceCheckLine' })
export class InvoiceCheckLineDto {
  @ApiProperty({ type: Number, nullable: true }) productId: number | null;
  @ApiProperty({ type: String, nullable: true }) sku: string | null;
  @ApiProperty({ description: 'The name as printed on the invoice' }) invoiceName: string;
  @ApiProperty({ type: String, nullable: true }) invoiceQty: string | null;
  @ApiProperty({ type: String, nullable: true }) invoiceUnitPrice: string | null;
  @ApiProperty({ type: String, nullable: true }) invoiceAmount: string | null;
  @ApiProperty({ type: String, nullable: true }) orderedQty: string | null;
  @ApiProperty({ type: String, nullable: true }) orderedUnit: string | null;
  @ApiProperty({ enum: INVOICE_LINE_STATUS_VALUES })
  status: (typeof INVOICE_LINE_STATUS_VALUES)[number];
  @ApiProperty() note: string;
}

@ApiSchema({ name: 'PurchaseOrderInvoiceCheckResult' })
export class InvoiceCheckResultDto {
  @ApiProperty({ type: String, nullable: true }) invoiceTotal: string | null;
  @ApiProperty({ type: Number, nullable: true }) invoiceLineCount: number | null;
  @ApiProperty() totalsMatch: boolean;
  @ApiProperty({ type: [InvoiceCheckLineDto] }) lines: InvoiceCheckLineDto[];
  @ApiProperty({ description: 'The model’s explanation, in Mongolian' }) summary: string;
}

@ApiSchema({ name: 'PurchaseOrderInvoiceCheck' })
export class InvoiceCheckDto {
  @ApiProperty() id: number;
  @ApiProperty() orderId: number;
  @ApiProperty() supplierId: number;
  @ApiProperty({ enum: ['PENDING', 'DONE', 'FAILED'] }) status: 'PENDING' | 'DONE' | 'FAILED';
  @ApiProperty({ type: String, nullable: true }) model: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'The invoice total the model read' })
  invoiceTotal: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'The order’s estimate at the time' })
  orderedTotal: string | null;
  @ApiProperty({ type: InvoiceCheckResultDto, nullable: true })
  result: InvoiceCheckResultDto | null;
  @ApiProperty({ type: String, nullable: true }) errorReason: string | null;
  @ApiProperty({ type: String, nullable: true }) createdBy: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) finishedAt: string | null;
}

export class RunInvoiceCheckDto {
  @ApiProperty({ description: 'An uploaded photo of kind procurement.invoice_image' })
  @IsInt()
  @Min(1)
  fileId: number;
}

@ApiSchema({ name: 'PurchaseOrderDetail' })
export class PurchaseOrderDetailDto {
  @ApiProperty() id: number;
  @ApiProperty({ example: 'PO-2026-000001' }) number: string;
  @ApiProperty({ type: String, format: 'date' }) orderDate: string;
  @ApiProperty({ type: String, nullable: true }) note: string | null;
  @ApiProperty({ enum: PO_SUPPLIER_STATUSES, description: 'The lowest supplier status' })
  status: PoSupplierStatus;
  @ApiProperty({ type: String, nullable: true }) createdBy: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt: string;
  @ApiProperty({ type: String, format: 'date-time' }) updatedAt: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) archivedAt: string | null;
  @ApiProperty({ type: String, nullable: true }) archivedBy: string | null;
  @ApiProperty({ description: 'A manager may archive it now' }) canArchive: boolean;
  @ApiProperty({ type: [PurchaseOrderSupplierDto] }) suppliers: PurchaseOrderSupplierDto[];
  @ApiProperty({ type: [OrderLoadDto], description: 'The trucks named on the order (ADR-0121)' })
  loads: OrderLoadDto[];
}

@ApiSchema({ name: 'PurchaseOrderVersion' })
export class PurchaseOrderVersionDto {
  @ApiProperty({ type: String, format: 'date-time' }) updatedAt: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  receiptsUpdatedAt: string | null;
}

@ApiSchema({ name: 'PurchaseOrderStatusCount' })
export class PurchaseOrderStatusCountDto {
  @ApiProperty({ enum: PO_SUPPLIER_STATUSES }) status: PoSupplierStatus;
  @ApiProperty() count: number;
}

@ApiSchema({ name: 'PurchaseOrderSummary' })
export class PurchaseOrderSummaryDto {
  @ApiProperty() id: number;
  @ApiProperty() number: string;
  @ApiProperty({ type: String, format: 'date' }) orderDate: string;
  @ApiProperty({ type: String, nullable: true }) note: string | null;
  @ApiProperty({ enum: PO_SUPPLIER_STATUSES }) status: PoSupplierStatus;
  @ApiProperty() supplierCount: number;
  @ApiProperty({ type: [String] }) supplierNames: string[];
  @ApiProperty({
    type: [PurchaseOrderStatusCountDto],
    description: 'Suppliers per status, zeros left out',
  })
  statusCounts: PurchaseOrderStatusCountDto[];
  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description: 'The earliest expected delivery of a supplier before «Ирсэн» (ADR-0259)',
  })
  nextDeliveryAt: string | null;
  @ApiProperty({ description: 'Suppliers late («Хоцорсон»)' }) lateCount: number;
  @ApiProperty({ description: 'Ordered lines' }) lineCount: number;
  @ApiProperty({ description: "Σ ordered quantity in the lines' own unit (boxes)" })
  boxes: string;
  @ApiProperty({ description: 'Σ base quantity × product weight, kg (lines with a weight)' })
  weightKg: string;
  @ApiProperty({ description: 'Lines whose product has no weight' }) weightMissing: number;
  @ApiProperty({ type: [String], description: 'Trucks with a load on the order' })
  truckNames: string[];
  @ApiProperty({ type: String, nullable: true }) createdBy: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) archivedAt: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt: string;
}

@ApiSchema({ name: 'PurchaseOrderPage' })
export class PurchaseOrderPageDto {
  @ApiProperty({ type: [PurchaseOrderSummaryDto] }) data: PurchaseOrderSummaryDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor: string | null;
}

export class PurchaseOrderListQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ enum: PO_SUPPLIER_STATUSES })
  @IsOptional()
  @IsIn(PO_SUPPLIER_STATUSES)
  status?: PoSupplierStatus;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) supplierId?: number;
  @ApiPropertyOptional({ description: 'Orders with a supplier the caller orders from' })
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean()
  mine?: boolean;
  @ApiPropertyOptional({ description: 'Archived orders only (default: the live ones)' })
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean()
  archived?: boolean;
  @ApiPropertyOptional({ description: 'Order number' })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  q?: string;
}

@ApiSchema({ name: 'PurchaseOrderCreateRequest' })
export class CreatePurchaseOrderDto {
  @ApiPropertyOptional({ type: String, format: 'date', nullable: true })
  @IsOptional()
  @Matches(ISO_DATE)
  orderDate?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 500 })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(500)
  note?: string | null;
  @ApiProperty({ type: [Number] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_PO_SUPPLIERS)
  @IsInt({ each: true })
  @Min(1, { each: true })
  supplierIds: number[];
}

@ApiSchema({ name: 'PurchaseOrderUpdateRequest' })
export class UpdatePurchaseOrderDto {
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 500 })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(500)
  note?: string | null;
}

@ApiSchema({ name: 'PurchaseOrderAddSuppliersRequest' })
export class AddSuppliersDto {
  @ApiProperty({ type: [Number] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_PO_SUPPLIERS)
  @IsInt({ each: true })
  @Min(1, { each: true })
  supplierIds: number[];
}

@ApiSchema({ name: 'PurchaseOrderMoveRequest' })
export class MoveSupplierDto {
  @ApiProperty({ enum: PO_SUPPLIER_STATUSES, description: 'The next status, or the one before' })
  @IsIn(PO_SUPPLIER_STATUSES)
  to: PoSupplierStatus;
}

@ApiSchema({ name: 'PurchaseOrderDeliveryRequest' })
export class SetDeliveryDto {
  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description: '«Хүргэх огноо, цаг» as an ISO instant; null clears it (ADR-0259)',
  })
  @ValidateIf((_, value) => value !== null)
  @IsISO8601({ strict: true })
  expectedAt: string | null;
}

export class GridQueryDto {
  @ApiPropertyOptional({ description: 'Product code, name or barcode' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;
  @ApiPropertyOptional({ enum: GRID_FILTERS })
  @IsOptional()
  @IsIn(GRID_FILTERS)
  filter?: (typeof GRID_FILTERS)[number];
  @ApiPropertyOptional({ description: 'Rows whose home warehouse is this one' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  warehouseId?: number;
  @ApiPropertyOptional({ description: 'Rows whose product is in this category or under it' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  categoryId?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) cursor?: string;
  @ApiPropertyOptional({ maximum: PO_GRID_PAGE })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(PO_GRID_PAGE)
  limit?: number;
}

/** The facets' query: the rows' filters, no page. */
export class GridFacetsQueryDto extends OmitType(GridQueryDto, ['cursor', 'limit'] as const) {
  @ApiPropertyOptional({ description: 'Only this supplier of the order' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  supplierId?: number;
  @ApiPropertyOptional({ description: 'Only the suppliers this user orders from' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  ordererId?: number;
}

@ApiSchema({ name: 'PurchaseOrderSupplierFacet' })
export class SupplierFacetDto {
  @ApiProperty() supplierId: number;
  @ApiProperty({ description: 'Rows the query keeps for this supplier' }) rowCount: number;
}

export class CategoryFacetDto {
  @ApiProperty() categoryId: number;
  @ApiProperty({ description: 'Rows in this category (the other filters applied)' })
  rowCount: number;
}

@ApiSchema({ name: 'PurchaseOrderFacets' })
export class GridFacetsDto {
  @ApiProperty({ description: "Σ of the suppliers' rowCount" }) rowCount: number;
  @ApiProperty({ type: [SupplierFacetDto] }) suppliers: SupplierFacetDto[];
  @ApiProperty({
    type: [CategoryFacetDto],
    description: 'The products’ own categories, most rows first',
  })
  categories: CategoryFacetDto[];
}

@ApiSchema({ name: 'PurchaseOrderGridUnit' })
export class GridUnitDto {
  @ApiProperty() id: number;
  @ApiProperty() name: string;
  @ApiProperty() factor: string;
  @ApiProperty() isBase: boolean;
}

@ApiSchema({ name: 'PurchaseOrderGridMonth' })
export class GridMonthDto {
  @ApiProperty({ description: 'YYYY-MM' }) month: string;
  @ApiProperty({ description: 'Outflow from the home warehouse, base units' }) qty: string;
}

@ApiSchema({ name: 'PurchaseOrderLiveStock' })
export class LiveStockDto {
  @ApiProperty({ description: 'Available in the home warehouse, base units' }) available: string;
  @ApiProperty({ description: 'Available in the supermarket («Заал»), base units' }) hall: string;
}

@ApiSchema({ name: 'PurchaseOrderLiveStockRow' })
export class LiveStockRowDto extends LiveStockDto {
  @ApiProperty() productId: number;
}

export class LiveStockQueryDto {
  @ApiProperty({ description: 'Comma-separated product ids, at most 500' })
  @IsString()
  @Matches(/^\d{1,12}(,\d{1,12}){0,499}$/)
  productIds: string;
}

@ApiSchema({ name: 'PurchaseOrderGridSuggestion' })
export class GridSuggestionDto {
  @ApiProperty({ description: 'Whole units of unitId; 0 when nothing is needed' }) qty: string;
  @ApiProperty({ type: Number, nullable: true }) unitId: number | null;
  @ApiProperty({ type: String, nullable: true }) unitName: string | null;
  @ApiProperty({ type: String, nullable: true }) factor: string | null;
  @ApiProperty() base: string;
  @ApiProperty() targetDays: number;
  @ApiProperty({ description: 'Over every location, base units' }) available: string;
  @ApiProperty() onTheWay: string;
  @ApiProperty({ description: 'Forecast daily sales, base units' }) daily: string;
  @ApiProperty({ type: String, nullable: true }) daysLeft: string | null;
  @ApiProperty({ enum: ['OUT', 'LOW', 'OK'] }) status: 'OUT' | 'LOW' | 'OK';
}

@ApiSchema({ name: 'PurchaseOrderGridLine' })
export class GridLineDto {
  @ApiProperty() productUnitId: number;
  @ApiProperty() qty: string;
  @ApiProperty() qtyBase: string;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'What the supplier shipped, in the line’s unit; null until typed',
  })
  shippedQty: string | null;
}

@ApiSchema({ name: 'PurchaseOrderGridSales' })
export class GridSalesDto {
  @ApiProperty({ description: 'Average outflow per month over the last 12 months, base units' })
  avg12: string;
  @ApiProperty({ description: 'Average over the last 3 months' }) avg3: string;
  @ApiProperty() lastMonth: string;
  @ApiProperty({ description: 'This month last year' }) sameMonthLastYear: string;
}

@ApiSchema({ name: 'PurchaseOrderGridReceiptLine' })
export class GridReceiptLineDto {
  @ApiProperty() lineId: number;
  @ApiProperty() warehouseId: number;
  @ApiProperty({ description: 'The receipt line’s unit (pieces once counted in pieces)' })
  unitName: string;
  @ApiProperty({ description: 'Pieces per that unit' }) factor: string;
  @ApiProperty({ type: String, nullable: true, description: 'Expected, base units' })
  expectedBase: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Counted, base units; null while unchecked',
  })
  arrivedBase: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) checkedAt: string | null;
  @ApiProperty({ type: String, nullable: true }) note: string | null;
  @ApiProperty({ description: 'The line’s warehouse is confirmed (frozen)' }) confirmed: boolean;
  @ApiProperty({ description: 'The caller may type this count now' }) canCount: boolean;
  @ApiPropertyOptional({ type: String, nullable: true, description: 'Cost holders only' })
  docUnitPrice?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, description: 'Cost holders only' })
  docAmount?: string | null;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      'The product’s price before this receipt, per this unit: Bto’s or Erkhet’s (cost holders, ADR-0365)',
  })
  previousUnitPrice?: string | null;
  @ApiPropertyOptional({ type: String, format: 'date', nullable: true })
  previousDate?: string | null;
  @ApiPropertyOptional({
    enum: ['BTO', 'ERKHET'],
    enumName: 'LastPriceSource',
    nullable: true,
    description: 'Whose receipt the previous price is (ADR-0365)',
  })
  previousSource?: 'BTO' | 'ERKHET' | null;
}

@ApiSchema({ name: 'PurchaseOrderGridRow' })
export class GridRowDto {
  @ApiProperty() productId: number;
  @ApiProperty() sku: string;
  @ApiProperty() name: string;
  @ApiProperty({ type: String, nullable: true, description: 'kg per base unit' })
  weightKg: string | null;
  @ApiProperty({ type: [GridUnitDto], description: 'Base first, then by factor' })
  units: GridUnitDto[];
  @ApiProperty({ type: Number, nullable: true }) homeWarehouseId: number | null;
  @ApiProperty({ type: String, nullable: true }) homeWarehouseName: string | null;
  @ApiProperty({ description: 'On hand in the home warehouse, base units' }) onHand: string;
  @ApiProperty({ type: String, nullable: true, description: 'The home warehouse’s minimum' })
  minQty: string | null;
  @ApiProperty({ description: 'Last month’s outflow from the home warehouse, base units' })
  lastMonthOut: string;
  @ApiProperty({ type: GridSalesDto }) sales: GridSalesDto;
  @ApiProperty({ type: [GridMonthDto], description: 'The twelve months of `sales`, oldest first' })
  months: GridMonthDto[];
  @ApiProperty({ type: LiveStockDto, description: '«Нөөц» when read (ADR-0308)' })
  stock: LiveStockDto;
  @ApiProperty({ type: GridSuggestionDto, nullable: true, description: 'ADR-0308' })
  suggestion: GridSuggestionDto | null;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      "Last receipt price per base unit (price readers only): Bto's or Erkhet's, the newer (ADR-0365)",
  })
  lastBasePrice?: string | null;
  @ApiPropertyOptional({ type: String, format: 'date', nullable: true })
  lastPriceDate?: string | null;
  @ApiPropertyOptional({
    enum: ['BTO', 'ERKHET'],
    enumName: 'LastPriceSource',
    nullable: true,
    description: "Whose receipt the last price is: Bto's own or Erkhet's 2026 (ADR-0365)",
  })
  lastPriceSource?: 'BTO' | 'ERKHET' | null;
  @ApiProperty({ type: GridLineDto, nullable: true }) line: GridLineDto | null;
  @ApiProperty({ description: 'May the caller change the ordered quantity now' }) editable: boolean;
  @ApiProperty({
    type: String,
    nullable: true,
    description: '«Энэ удаа захиалахгүй» in this order (ADR-0258): the reason; the cell is locked',
  })
  skipReason: string | null;
  @ApiProperty({ description: 'May the caller type the shipped quantity now' }) canShip: boolean;
  @ApiProperty({ type: GridReceiptLineDto, nullable: true }) receipt: GridReceiptLineDto | null;
  @ApiProperty({ description: 'A receipt line of a product not on the order' }) extra: boolean;
}

@ApiSchema({ name: 'PurchaseOrderGridRights' })
export class GridRightsDto {
  @ApiProperty() order: boolean;
  @ApiProperty() shipped: boolean;
  @ApiProperty() count: boolean;
  @ApiProperty() price: boolean;
}

@ApiSchema({ name: 'PurchaseOrderGridReceipt' })
export class GridReceiptDto {
  @ApiProperty() id: number;
  @ApiProperty({ type: String, nullable: true }) number: string | null;
  @ApiProperty({ enum: ['DRAFT', 'POSTED', 'CANCELLED'] }) status: 'DRAFT' | 'POSTED' | 'CANCELLED';
  @ApiProperty() costingVersion: number;
  @ApiProperty({ type: String, nullable: true }) noteTotalQty: string | null;
  @ApiProperty({ type: String, nullable: true }) noteTotalAmount: string | null;
  @ApiProperty({ type: [Number] }) confirmedWarehouseIds: number[];
}

@ApiSchema({ name: 'PurchaseOrderGridPage' })
export class GridPageDto {
  @ApiProperty({ type: [GridRowDto] }) data: GridRowDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor: string | null;
  @ApiProperty() total: number;
  @ApiProperty({ type: String, format: 'date' }) outflowFrom: string;
  @ApiProperty({ type: String, format: 'date' }) outflowTo: string;
  @ApiProperty({ description: 'YYYY-MM, the first of the 12 sales months' }) salesFrom: string;
  @ApiProperty({ description: 'YYYY-MM, the last one' }) salesTo: string;
  @ApiProperty({ type: GridRightsDto }) rights: GridRightsDto;
  @ApiProperty({ type: GridReceiptDto, nullable: true }) receipt: GridReceiptDto | null;
  @ApiProperty({
    type: [GridRowDto],
    description: 'Receipt lines of products not in the grid (first page only)',
  })
  extra: GridRowDto[];
}

@ApiSchema({ name: 'PurchaseOrderGridChange' })
export class GridChangeDto {
  @ApiProperty() @IsInt() @Min(1) productId: number;
  @ApiPropertyOptional({
    enum: GRID_FIELDS,
    description: 'ORDERED (default): the ordered quantity; SHIPPED: the shipped one («Ачигдаж»)',
  })
  @IsOptional()
  @IsIn(GRID_FIELDS)
  field?: (typeof GRID_FIELDS)[number];
  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'The unit now (null with no quantity; ignored for SHIPPED)',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  productUnitId: number | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The quantity now; null or 0 removes an ordered line, null clears a shipped one',
  })
  @IsOptional()
  @Matches(QTY)
  qty: string | null;
  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'The unit when the page opened (null: no line then; ignored for SHIPPED)',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  previousUnitId: number | null;
  @ApiProperty({ type: String, nullable: true, description: 'The quantity when the page opened' })
  @IsOptional()
  @Matches(QTY)
  previousQty: string | null;
}

@ApiSchema({ name: 'PurchaseOrderGridSaveRequest' })
export class SaveGridDto {
  @ApiProperty({ type: [GridChangeDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_PO_CHANGES)
  @ValidateNested({ each: true })
  @Type(() => GridChangeDto)
  changes: GridChangeDto[];
}

@ApiSchema({ name: 'PurchaseOrderGridConflict' })
export class GridConflictDto {
  @ApiProperty() productId: number;
  @ApiProperty({ enum: GRID_FIELDS }) field: (typeof GRID_FIELDS)[number];
  @ApiProperty({ type: Number, nullable: true }) productUnitId: number | null;
  @ApiProperty({ type: String, nullable: true }) qty: string | null;
}

@ApiSchema({ name: 'PurchaseOrderGridRefusal' })
export class GridRefusalDto {
  @ApiProperty() productId: number;
  @ApiProperty({ enum: GRID_REFUSALS })
  reason: (typeof GRID_REFUSALS)[number];
}

@ApiSchema({ name: 'PurchaseOrderGridSaveResult' })
export class GridSaveResultDto {
  @ApiProperty() applied: number;
  @ApiProperty({ type: [GridConflictDto], description: 'Changed by someone else: skipped' })
  conflicts: GridConflictDto[];
  @ApiProperty({ type: [GridRefusalDto] }) refused: GridRefusalDto[];
}

@ApiSchema({ name: 'PurchaseOrderArrivalChange' })
export class ArrivalChangeDto {
  @ApiProperty({ description: 'The receipt line' }) @IsInt() @Min(1) lineId: number;
  @ApiPropertyOptional({
    description:
      'The counted quantity in base units (boxes × pieces); absent when only the note changes',
  })
  @IsOptional()
  @Matches(QTY)
  arrivedQtyBase?: string;
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 500 })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(500)
  note?: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The count when the page opened (null while unchecked)',
  })
  @IsOptional()
  @Matches(QTY)
  previousArrivedQtyBase: string | null;
}

@ApiSchema({ name: 'PurchaseOrderArrivalsSaveRequest' })
export class SaveArrivalsDto {
  @ApiProperty({ type: [ArrivalChangeDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_PO_CHANGES)
  @ValidateNested({ each: true })
  @Type(() => ArrivalChangeDto)
  changes: ArrivalChangeDto[];
}

@ApiSchema({ name: 'PurchaseOrderArrivalConflict' })
export class ArrivalConflictDto {
  @ApiProperty() lineId: number;
  @ApiProperty({ type: String, nullable: true }) arrivedQtyBase: string | null;
  @ApiProperty({ type: String, nullable: true }) note: string | null;
}

@ApiSchema({ name: 'PurchaseOrderArrivalRefusal' })
export class ArrivalRefusalDto {
  @ApiProperty() lineId: number;
  @ApiProperty({ enum: ARRIVAL_REFUSALS }) reason: (typeof ARRIVAL_REFUSALS)[number];
}

@ApiSchema({ name: 'PurchaseOrderArrivalsSaveResult' })
export class ArrivalSaveResultDto {
  @ApiProperty() applied: number;
  @ApiProperty({ type: [ArrivalConflictDto] }) conflicts: ArrivalConflictDto[];
  @ApiProperty({ type: [ArrivalRefusalDto] }) refused: ArrivalRefusalDto[];
}

export class HistoryQueryDto {
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) userId?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) supplierId?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) productId?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) cursor?: string;
  @ApiPropertyOptional({ maximum: PO_HISTORY_PAGE })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(PO_HISTORY_PAGE)
  limit?: number;
}

@ApiSchema({ name: 'PurchaseOrderHistoryRow' })
export class HistoryRowDto {
  @ApiProperty() id: number;
  @ApiProperty({ type: String, format: 'date-time' }) at: string;
  @ApiProperty({ type: Number, nullable: true }) userId: number | null;
  @ApiProperty({ type: String, nullable: true }) userName: string | null;
  @ApiProperty({ enum: PO_HISTORY_KINDS }) kind: PoHistoryKind;
  @ApiProperty({ type: Number, nullable: true }) supplierId: number | null;
  @ApiProperty({ type: String, nullable: true }) supplierName: string | null;
  @ApiProperty({ type: Number, nullable: true }) productId: number | null;
  @ApiProperty({ type: String, nullable: true }) productSku: string | null;
  @ApiProperty({ type: String, nullable: true }) productName: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'Before (a status code for STATUS)' })
  from: string | null;
  @ApiProperty({ type: String, nullable: true }) to: string | null;
  @ApiProperty({ type: String, nullable: true }) detail: string | null;
}

@ApiSchema({ name: 'PurchaseOrderHistoryPage' })
export class HistoryPageDto {
  @ApiProperty({ type: [HistoryRowDto] }) data: HistoryRowDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor: string | null;
}

export class PrintQueryDto {
  @ApiPropertyOptional({ description: 'One supplier; all when absent' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  supplierId?: number;
}

@ApiSchema({ name: 'PurchaseOrderSheetLine' })
export class SheetLineDto {
  @ApiProperty() productId: number;
  @ApiProperty() sku: string;
  @ApiProperty() name: string;
  @ApiProperty({ type: String, nullable: true }) warehouseName: string | null;
  @ApiProperty() unitName: string;
  @ApiProperty() qty: string;
  @ApiProperty() qtyBase: string;
  @ApiProperty() baseUnitName: string;
  @ApiProperty({ type: String, nullable: true, description: 'kg of the line' })
  weightKg: string | null;
}

@ApiSchema({ name: 'PurchaseOrderSheet' })
export class SheetDto {
  @ApiProperty() supplierId: number;
  @ApiProperty() supplierName: string;
  @ApiProperty({ enum: PO_SUPPLIER_STATUSES }) status: PoSupplierStatus;
  @ApiProperty({ type: String, nullable: true }) ordererName: string | null;
  @ApiProperty({ type: [SheetLineDto] }) lines: SheetLineDto[];
}

@ApiSchema({ name: 'PurchaseOrderPrint' })
export class PrintDto {
  @ApiProperty() number: string;
  @ApiProperty({ type: String, format: 'date' }) orderDate: string;
  @ApiProperty({ type: String, nullable: true }) note: string | null;
  @ApiProperty({ type: [SheetDto] }) sheets: SheetDto[];
}

@ApiSchema({ name: 'SupplierOrderer' })
export class SupplierOrdererDto {
  @ApiProperty() supplierId: number;
  @ApiProperty({ type: Number, nullable: true }) userId: number | null;
  @ApiProperty({ type: String, nullable: true }) fullName: string | null;
}

@ApiSchema({ name: 'SupplierOrdererRequest' })
export class SetOrdererDto {
  @ApiProperty({ type: Number, nullable: true, description: 'null removes the orderer' })
  @IsOptional()
  @IsInt()
  @Min(1)
  userId: number | null;
}

export class OrdererCandidatesQueryDto {
  @ApiPropertyOptional({
    description: 'true: every holder of the edit right, not only «Захиалагч ажилтан» (ADR-0308)',
  })
  @IsOptional()
  @IsIn(['true', 'false'])
  all?: string;
}

@ApiSchema({ name: 'ProcurementBuyer' })
export class ProcurementBuyerDto {
  @ApiProperty() userId: number;
  @ApiProperty() fullName: string;
  @ApiProperty({ description: 'The suppliers whose orderer they are now' }) supplierCount: number;
  @ApiProperty({ description: 'Still holds the right to type quantities' }) canOrder: boolean;
}

@ApiSchema({ name: 'ProcurementHandoverRequest' })
export class HandoverDto {
  @ApiProperty() @IsInt() @Min(1) fromUserId: number;
  @ApiProperty() @IsInt() @Min(1) toUserId: number;
}

@ApiSchema({ name: 'ProcurementHandoverResult' })
export class HandoverResultDto {
  @ApiProperty({ description: 'Suppliers that got the new orderer' }) moved: number;
}

@ApiSchema({ name: 'PurchaseOrderSupplierCandidate' })
export class SupplierCandidateDto {
  @ApiProperty() id: number;
  @ApiProperty() code: string;
  @ApiProperty() name: string;
  @ApiProperty({ type: String, nullable: true }) phone: string | null;
  @ApiProperty({ type: String, nullable: true }) tin: string | null;
  @ApiProperty({ description: 'Active products this supplier is the main supplier of' })
  mainProductCount: number;
}

@ApiSchema({ name: 'PurchaseOrderSupplierCandidatePage' })
export class SupplierCandidatePageDto {
  @ApiProperty({ type: [SupplierCandidateDto] }) data: SupplierCandidateDto[];
  @ApiProperty({ type: String, nullable: true, description: 'Always null: one list' })
  nextCursor: string | null;
}

@ApiSchema({ name: 'OrdererCandidate' })
export class OrdererCandidateDto {
  @ApiProperty() id: number;
  @ApiProperty() fullName: string;
}
