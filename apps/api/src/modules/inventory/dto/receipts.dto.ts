import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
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
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import {
  RECEIPT_DISCOUNT_KINDS,
  RECEIPT_ORIGINS,
  RECEIPT_PAYMENT_METHODS,
  type ReceiptDiscountKind,
  type ReceiptOrigin,
  type ReceiptPaymentMethod,
} from '@tugeel/shared/inventory';
import { PageQueryDto, queryIds } from '../../../common/pagination/page';
import { COSTING_STATUSES, RECEIPT_STATUSES } from '../schema';
import { QTY, queryBoolean, trimmed } from './bins.dto';
import { IssueRevisionDto } from './revisions.dto';

export const MONEY = /^\d{1,12}(\.\d{1,2})?$/;
/** A percentage with up to two decimals (the service keeps it in (0, 100]). */
export const PERCENT = /^\d{1,3}(\.\d{1,2})?$/;
/** A warehouse price: whole tugriks. */
export const WHOLE_MNT = /^\d{1,12}$/;
export const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

type ReceiptStatus = (typeof RECEIPT_STATUSES)[number];
type CostingStatus = (typeof COSTING_STATUSES)[number];

@ApiSchema({ name: 'ReceiptLineBox' })
export class ReceiptLineBoxDto {
  @ApiProperty({ example: '24', description: 'Base units in one box' }) factor: string;
  @ApiProperty({ example: 'ш' }) baseUnitName: string;
}

@ApiSchema({ name: 'ReceiptLineUnit' })
export class ReceiptLineUnitDto {
  @ApiProperty() id: number;
  @ApiProperty({ example: 'ш' }) name: string;
  @ApiProperty({ example: '1', description: 'Base units in one' }) factor: string;
}

@ApiSchema({ name: 'ReceiptLine' })
export class ReceiptLineDto {
  @ApiProperty() id: number;
  @ApiProperty() productId: number;
  @ApiProperty() productSku: string;
  @ApiProperty() productName: string;
  @ApiProperty() productUnitId: number;
  @ApiProperty({ example: 'хайрцаг' }) unitName: string;
  @ApiPropertyOptional({
    description: 'Piece unit for counting a boxed order line on a draft receipt',
  })
  pieceUnitId?: number;
  @ApiProperty({
    type: String,
    nullable: true,
    required: false,
    description: 'The unit’s primary barcode, else its oldest',
  })
  barcode?: string | null;
  @ApiProperty({
    type: () => ReceiptLineBoxDto,
    nullable: true,
    required: false,
    description: 'The product’s current box unit, to show the line in boxes; null when it has none',
  })
  box?: ReceiptLineBoxDto | null;
  @ApiPropertyOptional({
    type: () => [ReceiptLineUnitDto],
    description: 'The product’s current units, base first: what an edit may write the line in',
  })
  units?: ReceiptLineUnitDto[];
  @ApiProperty({ example: '2' }) enteredQty: string;
  @ApiProperty({ example: '24' }) factorSnapshot: string;
  @ApiProperty({ example: '48', description: 'Base units' }) qtyBase: string;
  @ApiProperty({
    description: 'Its product’s home (ADR-0099) or the place chosen on the line (ADR-0412)',
  })
  warehouseId: number;
  @ApiProperty() warehouseName: string;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The product’s home when the line goes elsewhere; null at home or without one',
  })
  homeWarehouseName: string | null;
  @ApiProperty() binId: number;
  @ApiProperty({ example: 'A-01-03' }) binCode: string;
  @ApiProperty({ type: Number, nullable: true }) lotId: number | null;
  @ApiProperty({ type: String, nullable: true, description: 'kg per base unit' })
  weightKg: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'New warehouse price per base unit, in force from the posting',
  })
  salePrice: string | null;
  // Cost data (ADR-0078): present only for holders of inventory.costs.manage.
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Delivery-note price per unit',
  })
  docUnitPrice?: string | null;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      'Preserved printed supplier amount; divide by printedPriceFactor for the exact base-unit source',
  })
  @IsOptional()
  @Matches(MONEY)
  printedUnitPrice?: string | null;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Delivery-note amount, VAT in',
  })
  docAmount?: string | null;
  @ApiPropertyOptional() freeGoods?: boolean;
  @ApiPropertyOptional({ type: String, nullable: true, description: 'Share of the discount' })
  discountAmount?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, description: 'Amount less the discount' })
  netAmount?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) vatAmount?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, description: 'Net amount less VAT' })
  costAmount?: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'What the purchase order expected, in the line’s unit (ADR-0115)',
  })
  expectedQty: string | null;
  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description: 'When the keeper checked the count; null while it waits',
  })
  checkedAt: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The keeper’s note on a difference (ADR-0118)',
  })
  note: string | null;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Base units represented by the preserved printed reference amount',
  })
  printedPriceFactor?: string | null;
  @ApiProperty({
    description: 'The goods are not here yet (ADR-0421); warehouseId is where they go on arrival',
  })
  awaited: boolean;
  @ApiProperty({
    type: String,
    format: 'date',
    nullable: true,
    description: 'The day the goods are awaited on, or were until they arrived',
  })
  expectedOn: string | null;
  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description: 'When awaited goods were confirmed here',
  })
  arrivedAt: string | null;
}

@ApiSchema({ name: 'ReceiptConfirmation' })
export class ReceiptConfirmationDto {
  @ApiProperty() warehouseId: number;
  @ApiProperty({ type: String, nullable: true }) confirmedBy: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) confirmedAt: string;
}

@ApiSchema({ name: 'ReceiptTotals' })
export class ReceiptTotalsDto {
  @ApiProperty({ description: 'Σ delivery-note amounts, VAT in' }) docTotal: string;
  @ApiProperty({ description: 'The receipt’s discounts' }) discountTotal: string;
  @ApiProperty({ description: 'A discount exceeds its lines; the posting will refuse it' })
  discountTooLarge: boolean;
  @ApiProperty({ description: 'The payable: docTotal less the discount' }) netTotal: string;
  @ApiProperty() vatTotal: string;
  @ApiProperty() costTotal: string;
  @ApiProperty({ description: 'Lines priced or free' }) pricedLines: number;
}

/** A receipt's discount (ADR-0103): on chosen lines or on the whole note. Cost data. */
@ApiSchema({ name: 'ReceiptDiscount' })
export class ReceiptDiscountDto {
  @ApiProperty() id: number;
  @ApiProperty({ enum: RECEIPT_DISCOUNT_KINDS }) kind: ReceiptDiscountKind;
  @ApiProperty({ type: String, nullable: true, example: '5' }) pct: string | null;
  @ApiProperty({ type: String, nullable: true }) amount: string | null;
  @ApiProperty({ type: [Number], description: 'LINES: the lines it applies to' }) lineIds: number[];
  @ApiProperty({
    description: 'NOTE: reckoned on the lines before the chosen products’ discounts (ADR-0374)',
  })
  onGross: boolean;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'In tugriks on the lines priced so far; null while it exceeds them',
  })
  total: string | null;
}

@ApiSchema({ name: 'ReceiptDiscountRequest' })
export class ReceiptDiscountRequestDto {
  @ApiProperty({ enum: RECEIPT_DISCOUNT_KINDS })
  @IsIn(RECEIPT_DISCOUNT_KINDS)
  kind: ReceiptDiscountKind;
  @ApiPropertyOptional({ type: String, nullable: true, description: 'A percentage, or …' })
  @IsOptional()
  @Matches(PERCENT)
  pct?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, description: '… an amount' })
  @IsOptional()
  @Matches(MONEY)
  amount?: string | null;
  @ApiPropertyOptional({ type: [Number], description: 'LINES only' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @IsInt({ each: true })
  @Min(1, { each: true })
  lineIds?: number[];
  @ApiPropertyOptional({
    description: 'NOTE only: on the lines before the chosen products’ discounts (ADR-0374)',
  })
  @IsOptional()
  @IsBoolean()
  onGross?: boolean;
}

@ApiSchema({ name: 'ReceiptDiscountsRequest' })
export class ReceiptDiscountsDto {
  @ApiProperty({ type: [ReceiptDiscountRequestDto], description: 'Replaces the receipt’s list' })
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => ReceiptDiscountRequestDto)
  discounts: ReceiptDiscountRequestDto[];
}

@ApiSchema({ name: 'ReceiptWarehouse' })
export class ReceiptWarehouseDto {
  @ApiProperty() id: number;
  @ApiProperty() name: string;
}

@ApiSchema({ name: 'ReceiptCounterAccount' })
export class ReceiptCounterAccountDto {
  @ApiProperty() code: string;
  @ApiProperty() name: string;
  @ApiProperty({
    description: 'The payable’s own account: what a receipt without a choice credits',
  })
  isDefault: boolean;
}

@ApiSchema({ name: 'ReceiptPaymentAccount' })
export class ReceiptPaymentAccountDto {
  @ApiProperty() id: number;
  @ApiProperty() code: string;
  @ApiProperty() name: string;
  @ApiProperty({ enum: ['CASH', 'BANK'] }) kind: 'CASH' | 'BANK';
}

/** A receipt without any cost: what every user sees (ADR-0033 #8). */
@ApiSchema({ name: 'ReceiptDetail' })
export class ReceiptDetailDto {
  @ApiProperty() id: number;
  @ApiProperty({ type: String, nullable: true, example: 'GR-2026-000001' }) number: string | null;
  @ApiProperty({ type: [ReceiptWarehouseDto], description: 'The warehouses of its lines' })
  warehouses: ReceiptWarehouseDto[];
  @ApiProperty() supplierId: number;
  @ApiProperty() supplierCode: string;
  @ApiProperty() supplierName: string;
  @ApiProperty({ type: String, nullable: true, description: 'The supplier’s delivery note number' })
  supplierDocNo: string | null;
  @ApiProperty({ type: String, format: 'date', nullable: true }) supplierDocDate: string | null;
  @ApiProperty({ enum: RECEIPT_STATUSES }) status: ReceiptStatus;
  @ApiProperty({ enum: COSTING_STATUSES, nullable: true }) costingStatus: CostingStatus | null;
  @ApiProperty() costingVersion: number;
  @ApiProperty({ type: String, format: 'date', nullable: true }) recostUntil: string | null;
  @ApiProperty({
    type: String,
    format: 'date',
    nullable: true,
    description: 'The day typed for goods that come later (ADR-0421); null: they were here',
  })
  expectedOn: string | null;
  @ApiProperty({ type: String, nullable: true }) note: string | null;
  @ApiProperty({ enum: RECEIPT_PAYMENT_METHODS }) paymentMethod: ReceiptPaymentMethod;
  @ApiProperty({ type: Number, nullable: true }) moneyAccountId: number | null;
  @ApiProperty({ type: String, nullable: true }) moneyAccountName: string | null;
  @ApiProperty({ type: String, nullable: true }) counterAccountCode: string | null;
  @ApiProperty({ type: String, nullable: true }) counterAccountName: string | null;
  @ApiProperty() supplierVatPayer: boolean;
  @ApiProperty({ example: '10', description: 'VAT inside the delivery-note prices' })
  vatRatePct: string;
  @ApiProperty({ type: String, format: 'date', nullable: true }) effectiveDate: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) postedAt: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt: string;
  @ApiPropertyOptional({ type: String, nullable: true, description: 'Who made the receipt' })
  createdByName?: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) updatedAt: string;
  @ApiProperty({ type: [ReceiptLineDto] }) lines: ReceiptLineDto[];
  @ApiProperty({ description: 'Σ base qty × weight, kg (lines with a weight)' }) weightKg: string;
  @ApiProperty({ description: 'Lines whose product has no weight' }) weightMissing: number;
  @ApiProperty({ description: 'Σ base quantity: checked against the note’s pieces' })
  qtyBase: string;
  @ApiProperty({ description: 'Lines waiting for the keeper’s check' }) uncheckedLines: number;
  @ApiProperty({ type: String, nullable: true, description: 'The delivery note’s total pieces' })
  noteTotalQty: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'The delivery note’s total amount' })
  noteTotalAmount: string | null;
  @ApiProperty() hasNotePhoto: boolean;
  @ApiProperty({ enum: RECEIPT_ORIGINS }) origin: ReceiptOrigin;
  @ApiProperty({ type: String, nullable: true, description: 'The purchase order’s number' })
  originRef: string | null;
  @ApiProperty({
    type: [ReceiptConfirmationDto],
    description: 'Warehouses whose keepers confirmed their lines',
  })
  confirmations: ReceiptConfirmationDto[];
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The accountant who last confirmed the prices; null while they wait',
  })
  costedBy: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) costedAt: string | null;
  @ApiProperty({ type: [IssueRevisionDto], description: 'The edits of the posted receipt' })
  revisions: IssueRevisionDto[];
  // Cost data: present only for holders of inventory.costs.manage.
  @ApiPropertyOptional({ type: [ReceiptDiscountDto], description: 'Cost holders only' })
  discounts?: ReceiptDiscountDto[];
  @ApiPropertyOptional({ type: ReceiptTotalsDto, description: 'Cost holders only' })
  totals?: ReceiptTotalsDto;
}

@ApiSchema({ name: 'ReceiptSummary' })
export class ReceiptSummaryDto {
  @ApiPropertyOptional({ type: String, nullable: true }) counterAccountCode?: string | null;
  @ApiProperty() id: number;
  @ApiProperty({ type: String, nullable: true }) number: string | null;
  @ApiProperty() supplierId: number;
  @ApiProperty() supplierName: string;
  @ApiProperty({ type: String, nullable: true }) supplierDocNo: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'The receipt note' })
  note: string | null;
  @ApiProperty({ type: String, format: 'date', nullable: true }) supplierDocDate: string | null;
  @ApiProperty({ enum: RECEIPT_STATUSES }) status: ReceiptStatus;
  @ApiProperty({ enum: COSTING_STATUSES, nullable: true }) costingStatus: CostingStatus | null;
  @ApiProperty({ enum: RECEIPT_PAYMENT_METHODS }) paymentMethod: ReceiptPaymentMethod;
  @ApiProperty({ enum: RECEIPT_ORIGINS }) origin: ReceiptOrigin;
  @ApiProperty({ type: String, nullable: true }) originRef: string | null;
  @ApiProperty() lineCount: number;
  @ApiProperty({ description: 'Σ base quantity × product weight, kg (lines with a weight)' })
  weightKg: string;
  @ApiProperty({ description: 'Lines whose product has no weight' }) weightMissing: number;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'The payable (cost holders only)',
  })
  netAmount?: string | null;
  @ApiProperty({ type: String, format: 'date', nullable: true }) effectiveDate: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt: string;
  @ApiPropertyOptional({ type: String, nullable: true, description: 'Who made the receipt' })
  createdByName?: string | null;
  @ApiProperty({
    type: String,
    format: 'date',
    nullable: true,
    description: 'The draft’s expected day, else the earliest day its goods are awaited on',
  })
  expectedOn: string | null;
  @ApiProperty({ description: 'Lines whose goods have not arrived yet (ADR-0421)' })
  awaitedLines: number;
}

@ApiSchema({ name: 'ReceiptPage' })
export class ReceiptPageDto {
  @ApiProperty({ type: [ReceiptSummaryDto] }) data: ReceiptSummaryDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor: string | null;
}

export class ReceiptListQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ description: 'Receipts with a line in this warehouse' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  warehouseId?: number;
  @ApiPropertyOptional({ description: 'Receipts with a line of this product' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  productId?: number;
  @ApiPropertyOptional({
    type: String,
    format: 'date',
    description: 'Delivery-note date (else the posting date) from',
  })
  @IsOptional()
  @Matches(ISO_DATE)
  from?: string;
  @ApiPropertyOptional({ type: String, format: 'date', description: '… until (inclusive)' })
  @IsOptional()
  @Matches(ISO_DATE)
  to?: string;
  @ApiPropertyOptional({ enum: RECEIPT_STATUSES })
  @IsOptional()
  @IsIn(RECEIPT_STATUSES)
  status?: ReceiptStatus;
  @ApiPropertyOptional({ description: 'Posted receipts waiting for the accountant' })
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean()
  costingPending?: boolean;
  @ApiPropertyOptional({ description: 'Posted receipts some of whose goods are awaited' })
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean()
  awaited?: boolean;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) supplierId?: number;
  @ApiPropertyOptional({ description: 'Receipt or delivery note number' })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  q?: string;
}

@ApiSchema({ name: 'ReceiptLineRequest' })
export class ReceiptLineRequestDto {
  @ApiProperty() @IsInt() @Min(1) productUnitId: number;
  @ApiProperty({ example: '2', description: 'In the product unit' })
  @Matches(QTY)
  enteredQty: string;
  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description:
      'The warehouse or hall the goods go into; absent, the product’s home. A product without a home takes it as its home (ADR-0412)',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  warehouseId?: number | null;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Delivery-note price per unit',
  })
  @IsOptional()
  @Matches(MONEY)
  docUnitPrice?: string | null;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Printed supplier reference per entered unit, independent of free-goods cost',
  })
  @IsOptional()
  @Matches(MONEY)
  printedUnitPrice?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, description: 'Or the line amount, VAT in' })
  @IsOptional()
  @Matches(MONEY)
  docAmount?: string | null;
  @ApiPropertyOptional({ description: 'Free goods (бонус)' })
  @IsOptional()
  @IsBoolean()
  freeGoods?: boolean;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'New warehouse price per base unit (price holders)',
  })
  @IsOptional()
  @Matches(WHOLE_MNT)
  salePrice?: string | null;
}

class ReceiptHeaderFieldsDto {
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 50 })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(50)
  supplierDocNo?: string | null;

  @ApiPropertyOptional({ type: String, format: 'date', nullable: true })
  @IsOptional()
  @Matches(ISO_DATE)
  supplierDocDate?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 500 })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(500)
  note?: string | null;

  @ApiPropertyOptional({ enum: RECEIPT_PAYMENT_METHODS, description: 'Default CREDIT' })
  @IsOptional()
  @IsIn(RECEIPT_PAYMENT_METHODS)
  paymentMethod?: ReceiptPaymentMethod;

  @ApiPropertyOptional({ type: Number, nullable: true, description: 'Cash box or bank account' })
  @IsOptional()
  @IsInt()
  @Min(1)
  moneyAccountId?: number | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'The account the bill credits, from GET /receipts/counter-accounts (ADR-0154)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(16)
  counterAccountCode?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'The delivery note’s total pieces (Σ base quantity), ADR-0115',
  })
  @IsOptional()
  @Matches(QTY)
  noteTotalQty?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'The delivery note’s total amount, VAT in',
  })
  @IsOptional()
  @Matches(MONEY)
  noteTotalAmount?: string | null;
  @ApiPropertyOptional({
    type: String,
    format: 'date',
    nullable: true,
    description:
      'The day the goods are expected when they come later (ADR-0421); null: they are here',
  })
  @IsOptional()
  @Matches(ISO_DATE)
  expectedOn?: string | null;
}

@ApiSchema({ name: 'ReceiptCreateRequest' })
export class CreateReceiptDto extends ReceiptHeaderFieldsDto {
  @ApiProperty() @IsInt() @Min(1) supplierId: number;
  @ApiPropertyOptional({ type: [ReceiptLineRequestDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => ReceiptLineRequestDto)
  lines?: ReceiptLineRequestDto[];
}

@ApiSchema({ name: 'ReceiptUpdateRequest' })
export class UpdateReceiptDto extends ReceiptHeaderFieldsDto {
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) supplierId?: number;
  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description:
      'An uploaded photo of the delivery note (kind inventory.receipt_note); null removes',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  notePhotoFileId?: number | null;
}

@ApiSchema({ name: 'ReceiptLineUpdateRequest' })
export class UpdateReceiptLineDto {
  @ApiPropertyOptional({
    example: '3',
    description: 'The counted quantity; marks the line checked; 0 = did not arrive (order lines)',
  })
  @IsOptional()
  @Matches(QTY)
  enteredQty?: string;
  @ApiPropertyOptional({
    example: '50',
    description:
      'The counted quantity in base units (boxes × pieces, ADR-0118); marks the line checked. Not with enteredQty',
  })
  @IsOptional()
  @Matches(QTY)
  arrivedQtyBase?: string;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: 500,
    description: 'The keeper’s note on a difference; null clears it',
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(500)
  note?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, description: 'null clears the price' })
  @IsOptional()
  @Matches(MONEY)
  docUnitPrice?: string | null;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Printed supplier reference per entered unit, independent of free-goods cost',
  })
  @IsOptional()
  @Matches(MONEY)
  printedUnitPrice?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, description: 'null clears the price' })
  @IsOptional()
  @Matches(MONEY)
  docAmount?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() freeGoods?: boolean;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'New warehouse price per base unit; null clears it (price holders)',
  })
  @IsOptional()
  @Matches(WHOLE_MNT)
  salePrice?: string | null;
  @ApiPropertyOptional({
    description: 'The warehouse or hall the line’s goods go into instead (ADR-0412)',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  warehouseId?: number;
}

@ApiSchema({ name: 'ReceiptCostLineRequest' })
export class CostLineRequestDto {
  @ApiProperty() @IsInt() @Min(1) lineId: number;
  @ApiPropertyOptional({
    example: '48000',
    description: 'Line amount as on the delivery note (VAT in)',
  })
  @IsOptional()
  @Matches(MONEY)
  amount?: string;
  @ApiPropertyOptional({
    example: '24000',
    description: 'Price per entered unit as on the delivery note',
  })
  @IsOptional()
  @Matches(MONEY)
  unitPrice?: string;
  @ApiPropertyOptional({ description: 'Free bonus goods (amount 0)' })
  @IsOptional()
  @IsBoolean()
  freeGoods?: boolean;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Printed reference per entered unit, first costing only',
  })
  @IsOptional()
  @Matches(MONEY)
  printedUnitPrice?: string | null;
}

@ApiSchema({ name: 'ReceiptCostRequest' })
export class CostReceiptDto {
  @ApiPropertyOptional({
    type: [ReceiptDiscountRequestDto],
    description: 'Given, replaces the receipt’s discounts (ADR-0103)',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => ReceiptDiscountRequestDto)
  discounts?: ReceiptDiscountRequestDto[];
  @ApiProperty({ description: 'The costing version the form was opened at' })
  @IsInt()
  @Min(0)
  costingVersion: number;
  @ApiPropertyOptional({
    description: 'Corrects the delivery note’s total amount; the payable must match it within 1₮',
  })
  @IsOptional()
  @Matches(MONEY)
  noteTotalAmount?: string;
  @ApiProperty({ type: [CostLineRequestDto] })
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => CostLineRequestDto)
  lines: CostLineRequestDto[];
}

@ApiSchema({ name: 'ReceiptCostingLine' })
export class CostedReceiptLineDto {
  @ApiProperty() lineId: number;
  @ApiProperty() productId: number;
  @ApiProperty() productName: string;
  @ApiProperty() unitName: string;
  @ApiProperty() enteredQty: string;
  @ApiProperty() qtyBase: string;
  @ApiProperty({ description: 'Cost per base unit the goods went in at' })
  provisionalUnitCost: string;
  @ApiProperty({ type: String, nullable: true, description: 'Cost: the amount less VAT' })
  amount: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'As typed, VAT in' })
  docAmount: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'Share of the discount' })
  discountAmount: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'Per base unit' }) unitCost:
    string | null;
  @ApiProperty() freeGoods: boolean;
  @ApiProperty({ type: String, nullable: true, description: 'The draft’s price per unit' })
  docUnitPrice: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The product’s price per this unit on the receipt posted before (ADR-0115)',
  })
  previousUnitPrice: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'The same per base unit' })
  previousBasePrice: string | null;
  @ApiProperty({ type: String, format: 'date', nullable: true }) previousDate: string | null;
  @ApiProperty({ type: String, nullable: true }) previousSupplierName: string | null;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      'Preserved printed supplier amount; divide by printedPriceFactor for the exact base-unit source',
  })
  printedUnitPrice?: string | null;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Base units represented by the preserved printed reference amount',
  })
  printedPriceFactor?: string | null;
}

@ApiSchema({ name: 'ReceiptPayableStep' })
export class ReceiptPayableStepDto {
  @ApiProperty() version: number;
  @ApiProperty({ type: String, format: 'date-time' }) at: string;
  @ApiProperty({ type: String, nullable: true }) byName: string | null;
  @ApiProperty({ example: '3298040.00' }) payable: string;
}

/** Costs of a receipt: only for holders of inventory.costs.manage. */
@ApiSchema({ name: 'ReceiptCosting' })
export class ReceiptCostingDto {
  @ApiProperty() receiptId: number;
  @ApiProperty({ type: String, nullable: true }) number: string | null;
  @ApiProperty({ enum: RECEIPT_STATUSES }) status: ReceiptStatus;
  @ApiProperty({ enum: COSTING_STATUSES, nullable: true }) costingStatus: CostingStatus | null;
  @ApiProperty() costingVersion: number;
  @ApiProperty({ type: String, format: 'date', nullable: true }) recostUntil: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) costedAt: string | null;
  @ApiProperty({ example: '10' }) vatRatePct: string;
  @ApiProperty({ type: [ReceiptDiscountDto] }) discounts: ReceiptDiscountDto[];
  @ApiProperty({ type: String, nullable: true, description: 'Σ cost' }) total: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'Σ as typed' }) docTotal: string | null;
  @ApiProperty({ type: String, nullable: true }) noteTotalQty: string | null;
  @ApiProperty({ type: String, nullable: true }) noteTotalAmount: string | null;
  @ApiProperty() hasNotePhoto: boolean;
  @ApiProperty({ type: [CostedReceiptLineDto], description: 'The arrived lines' })
  lines: CostedReceiptLineDto[];
  @ApiProperty({
    type: [ReceiptPayableStepDto],
    description: 'What it came to at first and after each correction that changed it',
  })
  payableHistory: ReceiptPayableStepDto[];
}

export class LastReceiptPricesQueryDto {
  @ApiProperty({ type: [Number], maxItems: 50, description: 'Repeated: productIds=1&productIds=2' })
  @Transform(queryIds)
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @IsInt({ each: true })
  @Min(1, { each: true })
  productIds: number[];
}

/** A product's latest delivery-note price (ADR-0099 #3): cost data. */
@ApiSchema({ name: 'LastReceiptPrice' })
export class LastReceiptPriceDto {
  @ApiProperty() productId: number;
  @ApiProperty() receiptId: number;
  @ApiProperty() receiptNumber: string;
  @ApiProperty({ type: String, format: 'date', description: 'The delivery note’s date' })
  date: string;
  @ApiProperty() supplierName: string;
  @ApiProperty() unitName: string;
  @ApiProperty({ description: 'Per entered unit, VAT in, before the discount' }) unitPrice: string;
  @ApiProperty({ description: 'Per base unit' }) basePrice: string;
}

/** One line of the new content of a posted receipt (ADR-0336). */
@ApiSchema({ name: 'ReceiptReviseLine' })
export class ReviseReceiptLineDto {
  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: 'The live line kept or changed',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  lineId?: number | null;
  @ApiProperty() @IsInt() @Min(1) productUnitId: number;
  @ApiProperty({ example: '3' }) @Matches(QTY) enteredQty: string;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      'The note’s price per entered unit, VAT included (cost holders); absent keeps it. In another unit absent keeps the line’s amount when the goods or the typed number stay, else its price per base unit',
  })
  @IsOptional()
  @Matches(MONEY)
  unitPrice?: string | null;
  @ApiPropertyOptional({
    description:
      'The line’s whole amount, VAT included, instead of a price (cost holders); its price per unit follows it',
  })
  @IsOptional()
  @Matches(MONEY)
  amount?: string;
  @ApiPropertyOptional({ description: 'Free goods (бонус); absent keeps the line’s' })
  @IsOptional()
  @IsBoolean()
  freeGoods?: boolean;
  @ApiPropertyOptional({
    description: 'The warehouse or store the line’s goods move to; absent keeps the line’s',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  warehouseId?: number;
}

/** Why a posted receipt is deleted for good (ADR-0362). */
@ApiSchema({ name: 'ReceiptDeleteRequest' })
export class DeleteReceiptDto {
  @ApiProperty({ type: String, maxLength: 500 })
  @Transform(trimmed)
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  reason: string;

  @ApiPropertyOptional({
    description:
      'ADR-0434: delete it though some of its goods were sold or moved on; the stock may go below zero',
  })
  @IsOptional()
  @IsBoolean()
  goodsUsed?: boolean;
}

@ApiSchema({ name: 'ReceiptDeletionProduct' })
export class ReceiptDeletionProductDto {
  @ApiProperty() productId: number;
  @ApiProperty() productSku: string;
  @ApiProperty() productName: string;
  @ApiProperty({ description: 'The base unit every quantity counts' }) unitName: string;
  @ApiProperty() warehouseId: number;
  @ApiProperty() warehouseName: string;
  @ApiProperty({ description: 'What the receipt brought there' }) qty: string;
  @ApiProperty() onHand: string;
  @ApiProperty({ description: 'What stays once the receipt is deleted' }) onHandAfter: string;
  @ApiProperty({ description: 'Some of it was sold or moved on' }) used: boolean;
  @ApiProperty({ description: 'What counts and adjustments changed since the receipt, signed' })
  corrected: string;
}

/** What deleting a posted receipt does to the stock, before it is done (ADR-0434). */
@ApiSchema({ name: 'ReceiptDeletion' })
export class ReceiptDeletionDto {
  @ApiProperty() goodsUsed: boolean;
  @ApiProperty({ type: [ReceiptDeletionProductDto] }) products: ReceiptDeletionProductDto[];
}

@ApiSchema({ name: 'ReceiptDeleted' })
export class ReceiptDeletedDto {
  @ApiProperty() id: number;
  @ApiProperty() number: string;
  @ApiProperty({ description: 'Its row in «Архив»' }) archiveId: number;
}

/** The whole new content of a posted receipt, saved at once (ADR-0336). */
@ApiSchema({ name: 'ReceiptReviseRequest' })
export class ReviseReceiptDto {
  @ApiProperty({ type: [ReviseReceiptLineDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => ReviseReceiptLineDto)
  lines: ReviseReceiptLineDto[];
  /** Always asked for (owner 2026-12-28 «засварын шалтгаан заавал бичдэг болгох»). */
  @ApiProperty({ type: String, maxLength: 500, description: 'Why it was edited' })
  @Transform(trimmed)
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  reason: string;
  /** The receipt's «Гүйлгээний утга»; left out keeps it, null or '' clears it. */
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 500 })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(500)
  note?: string | null;
  /** The delivery note's date; left out keeps it. A priced receipt's bill moves with it (ADR-0419). */
  @ApiPropertyOptional({ type: String, format: 'date', nullable: true })
  @IsOptional()
  @Matches(ISO_DATE)
  supplierDocDate?: string | null;
  /** The supplier the goods came from; left out keeps it. A priced receipt's bill moves to it (ADR-0430). */
  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(1)
  supplierId?: number;
}

/** One line of an arrival (ADR-0421): all of it, or the part that came. */
@ApiSchema({ name: 'ReceiptArrivalLineRequest' })
export class ReceiptArrivalLineDto {
  @ApiProperty() @IsInt() @Min(1) lineId: number;
  @ApiPropertyOptional({ example: '2', description: 'What came, in the line’s unit; else all' })
  @IsOptional()
  @Matches(QTY)
  enteredQty?: string;
  @ApiPropertyOptional({ description: 'Another warehouse or hall than the line’s' })
  @IsOptional()
  @IsInt()
  @Min(1)
  warehouseId?: number;
}

/** Awaited goods that are here (ADR-0421). */
@ApiSchema({ name: 'ReceiptArrivalRequest' })
export class ReceiptArrivalDto {
  @ApiProperty({ type: [ReceiptArrivalLineDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => ReceiptArrivalLineDto)
  lines: ReceiptArrivalLineDto[];
  @ApiPropertyOptional({
    type: String,
    format: 'date',
    nullable: true,
    description: 'The new day for the rest of the lines that came in part; else theirs stays',
  })
  @IsOptional()
  @Matches(ISO_DATE)
  restExpectedOn?: string | null;
}

/** Awaited goods that did not come: another day (ADR-0421). */
@ApiSchema({ name: 'ReceiptPostponeRequest' })
export class ReceiptPostponeDto {
  @ApiProperty({ type: [Number] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @IsInt({ each: true })
  @Min(1, { each: true })
  lineIds: number[];
  @ApiProperty({ type: String, format: 'date' }) @Matches(ISO_DATE) expectedOn: string;
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 500 })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(500)
  reason?: string | null;
}

export class AwaitedReceiptsQueryDto {
  @ApiPropertyOptional({ description: 'Goods on their way to this warehouse' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  warehouseId?: number;
}

/** A posted receipt with its lines whose goods are awaited. */
@ApiSchema({ name: 'AwaitedReceipt' })
export class AwaitedReceiptDto {
  @ApiProperty() receiptId: number;
  @ApiProperty({ type: String, nullable: true }) number: string | null;
  @ApiProperty() supplierId: number;
  @ApiProperty() supplierName: string;
  @ApiProperty({ type: String, nullable: true }) note: string | null;
  @ApiProperty({ type: String, format: 'date', description: 'The earliest awaited day' })
  expectedOn: string;
  @ApiProperty({ type: String, nullable: true }) createdByName: string | null;
  @ApiProperty({ type: [ReceiptLineDto] }) lines: ReceiptLineDto[];
}
