import { ApiProperty, ApiPropertyOptional, ApiSchema, IntersectionType } from '@nestjs/swagger';
import { PRICE_BASES, type PriceBasis } from '@tugeel/shared/pricing';
import {
  FULFILMENTS,
  type Fulfilment,
  ORDER_CHANNELS,
  ORDER_LIMITS,
  LINE_EDIT_LIMIT,
  ORDER_STATUSES,
  PICK_STATUSES,
  type PickStatus,
  type OrderChannel,
  type OrderStatus,
  PAYMENT_METHODS,
  type PaymentMethod,
  PRINT_KINDS,
  type PrintKind,
} from '@tugeel/shared/sales';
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
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { PageQueryDto } from '../../../common/pagination/page';
import { SalesCustomerOverdueDto, SalesOrderFiltersQueryDto } from './sales-boards.dto';
import { SalesOrderLoadingDto } from './sales-loading.dto';
import { IsDateOnly } from '../../../common/validation/date-only';

/** Up to 11 whole digits and 3 decimals, as the quantity columns hold. */
const QTY = /^\d{1,11}(\.\d{1,3})?$/;
const trimmed = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

@ApiSchema({ name: 'SalesOrderLineRequest' })
export class SalesOrderLineRequestDto {
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @Matches(/^BTOEXP-[1-9]\d{0,15}$/)
  expiryBarcode?: string | null;
  @ApiProperty() @IsInt() @Min(1) productUnitId: number;
  @ApiProperty({ example: '2', description: 'In the unit' }) @IsString() @Matches(QTY) qty: string;
}

@ApiSchema({ name: 'SalesOrderRequest' })
export class SalesOrderRequestDto {
  @ApiProperty() @IsInt() @Min(1) customerId: number;
  @ApiPropertyOptional({
    type: String,
    format: 'date-time',
    description:
      "The order's updatedAt as the client read it (ADR-0130): a save over a newer change answers 409 ORDER_CHANGED",
  })
  @IsOptional()
  @IsString()
  expectedUpdatedAt?: string;
  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: "A new order's pipeline; null = the channel's default (ADR-0057)",
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  pipelineId?: number | null;
  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: "A stage without an action of that pipeline; null = the pipeline's landing stage",
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  stageId?: number | null;
  @ApiProperty({ enum: FULFILMENTS }) @IsIn(FULFILMENTS) fulfilment: Fulfilment;
  @ApiProperty({ format: 'date', description: 'Today or later (Ulaanbaatar)' })
  @IsDateOnly()
  deliveryDate: string;
  @ApiPropertyOptional({ type: Number, nullable: true, description: 'Required for DELIVERY' })
  @IsOptional()
  @IsInt()
  @Min(1)
  addressId?: number | null;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(ORDER_LIMITS.maxContactName)
  contactName?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, example: '99112233' })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(30)
  contactPhone?: string | null;
  @ApiProperty({ enum: PAYMENT_METHODS }) @IsIn(PAYMENT_METHODS) paymentMethod: PaymentMethod;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(ORDER_LIMITS.maxNote)
  note?: string | null;
  @ApiProperty({ type: [SalesOrderLineRequestDto] })
  @IsArray()
  @ArrayMaxSize(ORDER_LIMITS.maxLines)
  @ValidateNested({ each: true })
  @Type(() => SalesOrderLineRequestDto)
  lines: SalesOrderLineRequestDto[];
}

@ApiSchema({ name: 'SalesOrderLineQtyChange' })
export class SalesOrderLineQtyChangeDto {
  @ApiProperty() @IsInt() @Min(1) lineId: number;
  @ApiProperty({ example: '40', description: "In the line's unit" })
  @IsString()
  @Matches(QTY)
  qty: string;
}

@ApiSchema({ name: 'SalesOrderLineRestore' })
export class SalesOrderLineRestoreDto {
  @ApiProperty() @IsInt() @Min(1) excludedId: number;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'A new quantity in the unit; null = the quantity it was taken off at',
  })
  @IsOptional()
  @IsString()
  @Matches(QTY)
  qty?: string | null;
}

/** An order's place in the work (ADR-0409): both as they are to be, not a change of one. */
@ApiSchema({ name: 'SalesOrderPriorityRequest' })
export class SalesOrderPriorityRequestDto {
  @ApiProperty({ description: 'Prepared before the others' }) @IsBoolean() urgent: boolean;
  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description: 'When the goods were promised; null takes the promise off',
  })
  @ValidateIf((body: SalesOrderPriorityRequestDto) => body.promisedAt !== null)
  @IsISO8601({ strict: true })
  promisedAt: string | null;
}

/** The accountant's change of an order's customer and payment method (ADR-0180). */
@ApiSchema({ name: 'SalesOrderPartyRequest' })
export class SalesOrderPartyRequestDto {
  @ApiProperty({
    format: 'date-time',
    description: "The order's updatedAt as read: a newer change answers 409 ORDER_CHANGED",
  })
  @IsString()
  expectedUpdatedAt: string;
  @ApiProperty() @IsInt() @Min(1) customerId: number;
  @ApiProperty({ enum: PAYMENT_METHODS }) @IsIn(PAYMENT_METHODS) paymentMethod: PaymentMethod;
  @ApiPropertyOptional({ enum: FULFILMENTS, description: 'Unchanged when absent' })
  @IsOptional()
  @IsIn(FULFILMENTS)
  fulfilment?: Fulfilment;
  @ApiPropertyOptional({
    format: 'date',
    description: 'The delivery day, a past one too; unchanged when absent',
  })
  @IsOptional()
  @IsString()
  deliveryDate?: string;
  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description:
      "One of the customer's addresses; required when a delivery changes customer or a pickup becomes a delivery",
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  addressId?: number | null;
}

/** The board's «Засвар» (ADR-0175): lines changed in place by a keeper or the office. */
@ApiSchema({ name: 'SalesOrderLineEditRequest' })
export class SalesOrderLineEditRequestDto {
  @ApiProperty({
    format: 'date-time',
    description: "The order's updatedAt as read: a newer change answers 409 ORDER_CHANGED",
  })
  @IsString()
  expectedUpdatedAt: string;
  @ApiProperty({ type: [SalesOrderLineQtyChangeDto], description: 'New quantities' })
  @IsArray()
  @ArrayMaxSize(LINE_EDIT_LIMIT)
  @ValidateNested({ each: true })
  @Type(() => SalesOrderLineQtyChangeDto)
  lines: SalesOrderLineQtyChangeDto[];
  @ApiProperty({ type: [Number], description: 'Lines taken off (kept in red)' })
  @IsArray()
  @ArrayMaxSize(LINE_EDIT_LIMIT)
  @IsInt({ each: true })
  @Min(1, { each: true })
  exclude: number[];
  @ApiProperty({ type: [SalesOrderLineRestoreDto], description: 'Taken-off lines put back' })
  @IsArray()
  @ArrayMaxSize(LINE_EDIT_LIMIT)
  @ValidateNested({ each: true })
  @Type(() => SalesOrderLineRestoreDto)
  restore: SalesOrderLineRestoreDto[];
  @ApiProperty({ type: [SalesOrderLineRequestDto], description: "Products added, today's prices" })
  @IsArray()
  @ArrayMaxSize(LINE_EDIT_LIMIT)
  @ValidateNested({ each: true })
  @Type(() => SalesOrderLineRequestDto)
  add: SalesOrderLineRequestDto[];
}

/** «Шинэ байршлаас бэлдэх» (ADR-0357): lines moved to their product's current home warehouse. */
@ApiSchema({ name: 'SalesOrderRehomeRequest' })
export class SalesOrderRehomeRequestDto {
  @ApiProperty({
    format: 'date-time',
    description: "The order's updatedAt as read: a newer change answers 409 ORDER_CHANGED",
  })
  @IsString()
  expectedUpdatedAt: string;
  @ApiProperty({
    type: [Number],
    description: 'The lines to move; empty moves every line whose product has a new home',
  })
  @IsArray()
  @ArrayMaxSize(LINE_EDIT_LIMIT)
  @IsInt({ each: true })
  @Min(1, { each: true })
  lineIds: number[];
}

/** A line taken off the order (ADR-0175 #2). */
@ApiSchema({ name: 'SalesOrderExcludedLine' })
export class SalesOrderExcludedLineDto {
  @ApiPropertyOptional({ type: String, nullable: true }) expiryBarcode?: string | null;
  @ApiProperty() id: number;
  @ApiProperty() productId: number;
  @ApiProperty() productSku: string;
  @ApiProperty() productName: string;
  @ApiProperty() productUnitId: number;
  @ApiProperty() unitName: string;
  @ApiProperty({ description: 'In the unit' }) qty: string;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The first ordered quantity, in the unit (ADR-0178); null when added later',
  })
  originalQty: string | null;
  @ApiProperty() qtyBase: string;
  @ApiProperty() baseUnitName: string;
  @ApiProperty() warehouseId: number;
  @ApiProperty({ type: String, nullable: true, description: 'Its frozen total, whole MNT' })
  total: string | null;
  @ApiProperty({ type: String, nullable: true }) excludedByName: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) excludedAt: string;
}

@ApiSchema({ name: 'SalesOrderCancelRequest' })
export class SalesOrderCancelDto {
  @ApiProperty()
  @Transform(trimmed)
  @IsString()
  @MaxLength(ORDER_LIMITS.maxCancelReason)
  reason: string;
}

export const ARCHIVED_SCOPES = ['exclude', 'include', 'only'] as const;

@ApiSchema({ name: 'SalesOrderListQuery' })
export class SalesOrderListQueryDto extends IntersectionType(
  PageQueryDto,
  SalesOrderFiltersQueryDto,
) {
  @ApiPropertyOptional({ description: "A pipeline's id, or 'none' for orders without one" })
  @IsOptional()
  @Matches(/^(none|\d{1,18})$/)
  pipeline?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) stageId?: number;
  @ApiPropertyOptional({ enum: ORDER_STATUSES })
  @IsOptional()
  @IsIn(ORDER_STATUSES)
  status?: OrderStatus;
  @ApiPropertyOptional({ enum: ARCHIVED_SCOPES, description: 'Archived orders; default exclude' })
  @IsOptional()
  @IsIn(ARCHIVED_SCOPES)
  archived?: (typeof ARCHIVED_SCOPES)[number];
}

@ApiSchema({ name: 'SalesOrderPaperQuery' })
export class SalesOrderPaperQueryDto {
  @ApiPropertyOptional({
    enum: PRINT_KINDS,
    description:
      "The document it is for: a sales document (DELIVERY_NOTE) has every warehouse's goods, " +
      'anything else those the caller sees (ADR-0415)',
  })
  @IsOptional()
  @IsIn(PRINT_KINDS)
  kind?: PrintKind;
}

@ApiSchema({ name: 'SalesOrderBatchQuery' })
export class SalesOrderBatchQueryDto extends SalesOrderPaperQueryDto {
  @ApiProperty({ description: 'Order ids, comma separated (at most 100)', example: '12,15' })
  @IsString()
  @Matches(/^\d+(,\d+){0,99}$/)
  ids: string;
}

@ApiSchema({ name: 'SalesOrderProductInfoQuery' })
export class SalesOrderProductInfoQueryDto {
  @ApiProperty({ description: 'Product ids, comma separated (at most 200)', example: '12,15' })
  @IsString()
  @Matches(/^\d+(,\d+){0,199}$/)
  productIds: string;
}

@ApiSchema({ name: 'SalesOrderApplied' })
export class SalesOrderAppliedDto {
  @ApiProperty() programId: number;
  @ApiProperty() name: string;
  @ApiProperty() scope: string;
  @ApiProperty() effect: string;
  @ApiProperty() threshold: string;
  @ApiProperty() value: string;
  @ApiProperty({ type: String, nullable: true }) amount: string | null;
}

@ApiSchema({ name: 'SalesOrderPart' })
export class SalesOrderPartDto {
  @ApiProperty() productUnitId: number;
  @ApiProperty() uomName: string;
  @ApiProperty({ enum: PRICE_BASES }) basis: PriceBasis;
  @ApiProperty() qty: string;
  @ApiProperty() factorSnapshot: string;
  @ApiProperty() qtyBase: string;
  @ApiProperty() listPrice: string;
  @ApiProperty() unitPrice: string;
  @ApiProperty() subtotal: string;
  @ApiProperty() discountAmount: string;
  @ApiProperty() total: string;
  @ApiProperty({ type: [SalesOrderAppliedDto] }) applied: SalesOrderAppliedDto[];
}

@ApiSchema({ name: 'SalesOrderLine' })
export class SalesOrderLineDto {
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      'Frozen base units per BOX from the sold unit or an unambiguous priced BOX part; null when unknown',
  })
  boxFactorSnapshot?: string | null;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      'Expiry variant barcode, otherwise the current ordered-unit barcode (primary first), falling back to the base unit; null when none is registered',
  })
  barcode?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) expiryBarcode?: string | null;
  @ApiProperty() id: number;
  @ApiProperty() lineNo: number;
  @ApiProperty() productId: number;
  @ApiProperty() productSku: string;
  @ApiProperty() productName: string;
  @ApiProperty() productUnitId: number;
  @ApiProperty({ example: 'хайрцаг' }) unitName: string;
  @ApiProperty({ description: 'In the unit' }) qty: string;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The first ordered quantity, in the unit (ADR-0178); null when added later',
  })
  originalQty: string | null;
  @ApiProperty() factorSnapshot: string;
  @ApiProperty() qtyBase: string;
  @ApiProperty({ example: 'ш' }) baseUnitName: string;
  @ApiProperty({ description: "The product's home warehouse" }) warehouseId: number;
  @ApiProperty({ description: 'Base units reserved' }) qtyApproved: string;
  @ApiProperty({ description: 'Base units backordered' }) qtyBackordered: string;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Base units picked; null until picked',
  })
  qtyPicked: string | null;
  @ApiProperty({
    required: false,
    type: String,
    nullable: true,
    description:
      'Base units confirmed before the part was opened again: the first figure of the next pick; null when never confirmed',
  })
  qtyPickedBefore?: string | null;
  @ApiProperty({ type: Number, nullable: true }) pickBinId: number | null;
  @ApiProperty({ type: String, nullable: true }) pickBinCode: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'Base units issued by the sale' })
  qtyDelivered: string | null;
  @ApiProperty({ type: String, nullable: true }) subtotal: string | null;
  @ApiProperty({ type: String, nullable: true }) discountAmount: string | null;
  @ApiProperty({ type: String, nullable: true }) total: string | null;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      'Of qtyBase, the base units an N+M gave free at the frozen prices (ADR-0217); null when none',
  })
  freeQtyBase?: string | null;
  @ApiProperty({ type: [SalesOrderPartDto] }) parts: SalesOrderPartDto[];
}

@ApiSchema({ name: 'SalesOrderEvent' })
export class SalesOrderEventDto {
  @ApiProperty({ enum: ORDER_STATUSES, nullable: true }) fromStatus: OrderStatus | null;
  @ApiProperty({ enum: ORDER_STATUSES }) toStatus: OrderStatus;
  @ApiProperty({ type: String, nullable: true }) reason: string | null;
  @ApiProperty({ type: Number, nullable: true }) actorId: number | null;
  @ApiProperty({ type: String, nullable: true, description: 'Who did it (ADR-0059)' })
  actorName: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt: string;
}

@ApiSchema({ name: 'SalesOrderMove' })
export class SalesOrderMoveDto {
  @ApiProperty({ type: Number, nullable: true }) fromStageId: number | null;
  @ApiProperty() toStageId: number;
  @ApiProperty({ type: String, nullable: true, description: 'Archived stages keep their name' })
  fromStageName: string | null;
  @ApiProperty({ type: String, nullable: true }) toStageName: string | null;
  @ApiProperty({ type: Number, nullable: true }) actorId: number | null;
  @ApiProperty({ type: String, nullable: true }) actorName: string | null;
  @ApiProperty({ description: 'ADR-0399: the card moved by itself, by what the actor did' })
  auto: boolean;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt: string;
}

@ApiSchema({ name: 'SalesOrderMoveRequest' })
export class SalesOrderMoveRequestDto {
  @ApiProperty({ description: "A stage of the order's pipeline" }) @IsInt() @Min(1) stageId: number;
  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description:
      'ADR-0399: the stage the caller saw the card on; a move back from a stage it reached meanwhile answers 409 STAGE_CHANGED',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  fromStageId?: number | null;
  @ApiPropertyOptional({ type: String, nullable: true, description: 'For a CANCEL stage' })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(ORDER_LIMITS.maxCancelReason)
  reason?: string | null;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      "ADR-0302: for a stage issuing an organisation's VAT receipt, the buyer's register number (7 digits, a citizen's 2 letters and 8 digits, or the TIN)",
  })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(20)
  ebarimtBuyerNo?: string | null;
}

@ApiSchema({ name: 'SalesPickListsPrintedRequest' })
export class SalesPickListsPrintedRequestDto {
  @ApiProperty({ type: [Number], description: 'The orders whose pick lists were printed' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @IsInt({ each: true })
  @Min(1, { each: true })
  orderIds: number[];
}

@ApiSchema({ name: 'SalesPickListsPrinted' })
export class SalesPickListsPrintedDto {
  @ApiProperty({ type: [Number], description: 'The orders whose cards moved' })
  movedIds: number[];
}

@ApiSchema({ name: 'SalesEbarimtBuyerQuery' })
export class SalesEbarimtBuyerQueryDto {
  @ApiProperty({ description: 'A register number or a TIN' })
  @Transform(trimmed)
  @IsString()
  @MaxLength(20)
  no: string;
}

@ApiSchema({ name: 'SalesEbarimtBuyer' })
export class SalesEbarimtBuyerDto {
  @ApiProperty() tin: string;
  @ApiProperty() name: string;
  @ApiProperty() vatPayer: boolean;
}

@ApiSchema({ name: 'SalesOrderPickLineRequest' })
export class SalesOrderPickLineRequestDto {
  @ApiProperty() @IsInt() @Min(1) lineId: number;
  @ApiProperty({ example: '24', description: 'Base units picked, 0 for none' })
  @IsString()
  @Matches(QTY)
  qty: string;
  @ApiProperty({
    description: 'The shelf picked from; 0 when nothing was picked (no stock, no shelf)',
  })
  @IsInt()
  @Min(0)
  binId: number;
}

@ApiSchema({ name: 'SalesOrderPickRequest' })
export class SalesOrderPickRequestDto {
  @ApiProperty({
    type: [SalesOrderPickLineRequestDto],
    description: 'Every line of the order once',
  })
  @IsArray()
  @ArrayMaxSize(ORDER_LIMITS.maxLines)
  @ValidateNested({ each: true })
  @Type(() => SalesOrderPickLineRequestDto)
  lines: SalesOrderPickLineRequestDto[];
}

@ApiSchema({ name: 'SalesOrderPickBin' })
export class SalesOrderPickBinDto {
  @ApiProperty() id: number;
  @ApiProperty() code: string;
  @ApiProperty({ description: 'Base units on the shelf' }) onHand: string;
}

@ApiSchema({ name: 'SalesOrderPickLineInfo' })
export class SalesOrderPickLineInfoDto {
  @ApiProperty() lineId: number;
  @ApiProperty() warehouseId: number;
  @ApiProperty({ type: Number, nullable: true, description: 'The fixed shelf, else the fullest' })
  proposedBinId: number | null;
  @ApiProperty({ type: [SalesOrderPickBinDto] }) bins: SalesOrderPickBinDto[];
}

@ApiSchema({ name: 'SalesOrderPickPart' })
export class SalesOrderPickPartDto {
  @ApiProperty() orderId: number;
  @ApiProperty() warehouseId: number;
  @ApiProperty() warehouseName: string;
  @ApiProperty({ enum: PICK_STATUSES }) status: PickStatus;
  @ApiProperty({ type: Number, nullable: true }) pickerId: number | null;
  @ApiProperty({ type: String, nullable: true }) pickerName: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) startedAt: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) doneAt: string | null;
}

@ApiSchema({ name: 'SalesPickWorkQuery' })
export class SalesPickWorkQueryDto {
  @ApiPropertyOptional({ description: 'One warehouse only' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  warehouseId?: number;
}

/** A part on the keeper's work list (the staff app, ADR-0132). */
@ApiSchema({ name: 'SalesPickWork' })
export class SalesPickWorkDto extends SalesOrderPickPartDto {
  @ApiProperty({ type: String, nullable: true }) orderNumber: string | null;
  @ApiProperty({ enum: ORDER_STATUSES }) orderStatus: OrderStatus;
  @ApiProperty() customerName: string;
  @ApiProperty({ type: String, format: 'date' }) deliveryDate: string;
  @ApiProperty({ description: 'Prepared before the others (ADR-0409)' }) urgent: boolean;
  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description: 'When the goods were promised (ADR-0409)',
  })
  promisedAt: string | null;
  @ApiProperty({ description: "The order's lines in this warehouse" }) lines: number;
  @ApiProperty({ type: Number, nullable: true, description: 'The batch (ADR-0280)' })
  batchId: number | null;
}

@ApiSchema({ name: 'SalesPickAssignRequest' })
export class SalesPickAssignRequestDto {
  @ApiProperty({ description: 'The picker the part goes to' }) @IsInt() @Min(1) userId: number;
}

@ApiSchema({ name: 'SalesPicker' })
export class SalesPickerDto {
  @ApiProperty() id: number;
  @ApiProperty() fullName: string;
}

@ApiSchema({ name: 'SalesOrderFieldChange' })
export class SalesOrderFieldChangeDto {
  @ApiProperty() field: string;
  @ApiProperty({ type: String, nullable: true }) before: string | null;
  @ApiProperty({ type: String, nullable: true }) after: string | null;
}

@ApiSchema({ name: 'SalesOrderLineChange' })
export class SalesOrderLineChangeDto {
  @ApiProperty({ enum: ['ADDED', 'REMOVED', 'CHANGED', 'PICKED', 'UNPICKED', 'MOVED'] }) kind:
    'ADDED' | 'REMOVED' | 'CHANGED' | 'PICKED' | 'UNPICKED' | 'MOVED';
  @ApiProperty() productName: string;
  @ApiProperty() unitName: string;
  @ApiProperty() warehouseId: number;
  @ApiPropertyOptional({
    description: 'MOVED (ADR-0357): the warehouse the line left for warehouseId',
  })
  fromWarehouseId?: number;
  @ApiProperty({ type: String, nullable: true }) qtyBefore: string | null;
  @ApiProperty({ type: String, nullable: true }) qtyAfter: string | null;
  @ApiProperty({ type: String, nullable: true }) totalBefore: string | null;
  @ApiProperty({ type: String, nullable: true }) totalAfter: string | null;
}

@ApiSchema({ name: 'SalesOrderChange' })
export class SalesOrderChangeDto {
  @ApiProperty() version: number;
  @ApiProperty({ enum: ORDER_STATUSES }) status: OrderStatus;
  @ApiProperty({ type: [SalesOrderFieldChangeDto] }) fields: SalesOrderFieldChangeDto[];
  @ApiProperty({ type: [SalesOrderLineChangeDto] }) lines: SalesOrderLineChangeDto[];
  @ApiProperty({ type: String, nullable: true }) totalBefore: string | null;
  @ApiProperty({ type: String, nullable: true }) totalAfter: string | null;
  @ApiProperty({ type: String, nullable: true }) actorName: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt: string;
}

@ApiSchema({ name: 'SalesOrderDetail' })
export class SalesOrderDetailDto {
  @ApiProperty() id: number;
  @ApiProperty({ type: String, nullable: true, example: '20261015_0001' }) number: string | null;
  @ApiProperty({ enum: ORDER_CHANNELS }) channel: OrderChannel;
  @ApiProperty({ enum: ORDER_STATUSES }) status: OrderStatus;
  @ApiProperty() customerId: number;
  @ApiProperty() customerCode: string;
  @ApiProperty() customerName: string;
  @ApiProperty({
    type: SalesCustomerOverdueDto,
    nullable: true,
    description: "The customer's overdue receivable: a red reminder, never a block (ADR-0101)",
  })
  customerOverdue: SalesCustomerOverdueDto | null;
  @ApiProperty({ enum: FULFILMENTS }) fulfilment: Fulfilment;
  @ApiProperty({ format: 'date' }) deliveryDate: string;
  @ApiProperty({ description: 'Prepared before the others (ADR-0409)' }) urgent: boolean;
  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description: 'When the goods were promised (ADR-0409)',
  })
  promisedAt: string | null;
  @ApiProperty({ type: Number, nullable: true }) addressId: number | null;
  @ApiProperty({ type: String, nullable: true }) addressText: string | null;
  @ApiProperty({ type: String, nullable: true }) addressLat: string | null;
  @ApiProperty({ type: String, nullable: true }) addressLng: string | null;
  @ApiProperty({ type: String, nullable: true }) contactName: string | null;
  @ApiProperty({ type: String, nullable: true }) contactPhone: string | null;
  @ApiProperty({ enum: PAYMENT_METHODS }) paymentMethod: PaymentMethod;
  @ApiProperty({ type: String, nullable: true }) note: string | null;
  @ApiProperty({ type: String, format: 'date', nullable: true }) priceDate: string | null;
  @ApiProperty({ type: String, nullable: true }) subtotal: string | null;
  @ApiProperty({ type: String, nullable: true }) discountTotal: string | null;
  @ApiProperty({ type: String, nullable: true }) total: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) submittedAt: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) confirmedAt: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) cancelledAt: string | null;
  @ApiProperty({ type: String, nullable: true }) cancelReason: string | null;
  @ApiProperty({ type: Number, nullable: true }) boardId: number | null;
  @ApiProperty({ type: String, nullable: true }) boardName: string | null;
  @ApiProperty({ type: Number, nullable: true }) pipelineId: number | null;
  @ApiProperty({ type: String, nullable: true }) pipelineName: string | null;
  @ApiProperty({ type: Number, nullable: true }) stageId: number | null;
  @ApiProperty({ type: String, nullable: true }) stageName: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) stageEnteredAt: string | null;
  @ApiProperty({ type: Number, nullable: true, description: 'The batch (ADR-0280)' })
  batchId: number | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) pickedAt: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) deliveredAt: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) archivedAt: string | null;
  @ApiProperty({ type: String, nullable: true }) createdByName: string | null;
  @ApiProperty({ description: "The caller may edit or archive the order (the stage's EDIT)" })
  canEdit: boolean;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt: string;
  @ApiProperty({ type: String, format: 'date-time' }) updatedAt: string;
  @ApiProperty({ type: [SalesOrderLineDto] }) lines: SalesOrderLineDto[];
  @ApiProperty({ type: [SalesOrderPickPartDto], description: "Each warehouse's part (ADR-0126)" })
  picks: SalesOrderPickPartDto[];
  @ApiProperty({
    type: [SalesOrderExcludedLineDto],
    description: 'The lines taken off (ADR-0175), the caller’s warehouses only',
  })
  excludedLines: SalesOrderExcludedLineDto[];
  @ApiProperty({
    type: SalesOrderLoadingDto,
    nullable: true,
    description: 'Who loaded the order onto a truck and when (ADR-0179)',
  })
  loading: SalesOrderLoadingDto | null;
  @ApiProperty({ type: [SalesOrderEventDto] }) events: SalesOrderEventDto[];
  @ApiProperty({ type: [SalesOrderMoveDto] }) moves: SalesOrderMoveDto[];
  @ApiProperty({ type: [SalesOrderChangeDto] }) changes: SalesOrderChangeDto[];
}

@ApiSchema({ name: 'SalesOrderSummary' })
export class SalesOrderSummaryDto {
  @ApiProperty() id: number;
  @ApiProperty({ type: String, nullable: true }) number: string | null;
  @ApiProperty({ enum: ORDER_STATUSES }) status: OrderStatus;
  @ApiProperty({ enum: ORDER_CHANNELS }) channel: OrderChannel;
  @ApiProperty() customerId: number;
  @ApiProperty() customerCode: string;
  @ApiProperty() customerName: string;
  @ApiProperty({
    type: SalesCustomerOverdueDto,
    nullable: true,
    description: "The customer's overdue receivable: a red reminder, never a block (ADR-0101)",
  })
  customerOverdue: SalesCustomerOverdueDto | null;
  @ApiProperty({ enum: FULFILMENTS }) fulfilment: Fulfilment;
  @ApiProperty({ enum: PAYMENT_METHODS }) paymentMethod: PaymentMethod;
  @ApiProperty({ format: 'date' }) deliveryDate: string;
  @ApiProperty({ type: String, nullable: true }) total: string | null;
  @ApiProperty() lineCount: number;
  @ApiProperty({ type: Number, nullable: true }) pipelineId: number | null;
  @ApiProperty({ type: String, nullable: true }) pipelineName: string | null;
  @ApiProperty({ type: Number, nullable: true }) stageId: number | null;
  @ApiProperty({ type: String, nullable: true }) stageName: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) archivedAt: string | null;
  @ApiProperty({ type: String, nullable: true }) createdByName: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt: string;
}

@ApiSchema({ name: 'SalesOrderPage' })
export class SalesOrderPageDto {
  @ApiProperty({ type: [SalesOrderSummaryDto] }) data: SalesOrderSummaryDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor: string | null;
  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'Orders the filters keep (first page)',
  })
  total: number | null;
}

@ApiSchema({ name: 'SalesOrderProductInfo' })
export class SalesOrderProductInfoDto {
  @ApiProperty() productId: number;
  @ApiProperty({ type: Number, nullable: true }) homeWarehouseId: number | null;
  @ApiProperty({ description: 'Active and complete (ADR-0044)' }) sellable: boolean;
  @ApiProperty({ description: 'Base units available in the home warehouse' }) available: string;
}
