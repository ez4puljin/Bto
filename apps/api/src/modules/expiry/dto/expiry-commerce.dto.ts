import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  EXPIRY_CHANNELS,
  EXPIRY_LOSS_BASES,
  EXPIRY_MARKDOWN_STATES,
  EXPIRY_QTY_PATTERN,
  type ExpiryChannel,
  type ExpiryLossBasis,
  type ExpiryMarkdownState,
} from '@tugeel/shared/expiry';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsPositive,
  IsString,
  Matches,
  Max,
  Min,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { PageQueryDto } from '../../../common/pagination/page';

export class ExpirySourceRequestDto {
  @ApiProperty({ description: 'sourceVersion, zero when no source is linked' })
  @IsInt()
  @Min(0)
  expectedVersion: number;
  @ApiProperty() @IsInt() @IsPositive() receiptLineId: number;
  @ApiProperty() @IsString() @Matches(EXPIRY_QTY_PATTERN) qtyBase: string;
}
export class ExpiryMarkdownRequestDto {
  @ApiProperty({ description: 'Expiry item editVersion' }) @IsInt() @Min(1) expectedVersion: number;
  @ApiProperty({ description: 'sourceVersion; zero for a record on the system cost (ADR-0345)' })
  @IsInt()
  @Min(0)
  expectedSourceVersion: number;
  @ApiPropertyOptional({
    description: 'Only for a record linked to a receipt line before ADR-0345',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  expectedCostingVersion?: number;
  @ApiProperty() @Matches(/^[a-f0-9]{64}$/) expectedLiabilityFingerprint: string;
  @ApiPropertyOptional({
    description: 'Only for a record linked to a receipt line before ADR-0345',
  })
  @IsOptional()
  @IsInt()
  @IsPositive()
  receiptLineId?: number;
  @ApiProperty() @IsString() @Matches(EXPIRY_QTY_PATTERN) qtyBase: string;
  @ApiProperty() @IsInt() @IsPositive() warehouseId: number;
  @ApiProperty({ enum: EXPIRY_CHANNELS, enumName: 'ExpiryChannel' })
  @IsIn(EXPIRY_CHANNELS)
  channel: ExpiryChannel;
  @ApiProperty({ description: 'Retail till or wholesale pipeline ID' })
  @IsInt()
  @IsPositive()
  contextId: number;
  @ApiPropertyOptional({
    description:
      'Fixed gross price per paid base unit; omitted uses current ordinary context price',
  })
  @IsOptional()
  @IsString()
  @Matches(/^(?=.*[1-9])\d{1,10}(\.\d{1,2})?$/)
  unitPrice?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Matches(/^[1-9]\d{0,8}$/) buyQty?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Matches(/^[1-9]\d{0,8}$/) freeQty?: string;
  @ApiPropertyOptional({
    description: 'Charge employees for realized loss. Omitted uses the legacy approval rules.',
  })
  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsBoolean()
  chargeEmployees?: boolean;
  @ApiPropertyOptional({ description: 'Explicit payroll month for future sold losses' })
  @IsOptional()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/)
  payrollMonth?: string;
  @ApiPropertyOptional({
    description:
      'ADR-0358 #5: percent off the context’s ordinary price; the fixed price is rounded to a whole tögrög. Not with unitPrice or buy/get.',
    minimum: 1,
    maximum: 99,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(99)
  discountPercent?: number;
  @ApiPropertyOptional({
    type: [Number],
    description:
      'ADR-0358 #6: the people charged, picked in the form (chargeEmployees true); saved as the record’s liability',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsInt({ each: true })
  @IsPositive({ each: true })
  liableUserIds?: number[];
}
export class ExpiryExceptionResolutionDto {
  @ApiProperty({ description: 'Explicit reason for closing without an employee charge' })
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  note: string;
}
export class ExpiryBarcodeQueryDto {
  @ApiProperty() @Type(() => Number) @IsInt() @IsPositive() pipelineId: number;
}

export class ExpiryFirstCostingDto {
  @ApiProperty() version: number;
  @ApiProperty() qtyBase: string;
  @ApiProperty({ type: String, nullable: true }) grossAmount: string | null;
  @ApiProperty({ type: String, nullable: true }) discountAmount: string | null;
  @ApiProperty() freeGoods: boolean;
}
export class ExpiryCurrentCostingDto {
  @ApiProperty() version: number;
  @ApiProperty() accountingAmount: string;
  @ApiProperty() unitCost: string;
  @ApiProperty({ type: String, nullable: true }) grossAmount: string | null;
  @ApiProperty({ type: String, nullable: true }) discountAmount: string | null;
  @ApiProperty({ type: String, nullable: true }) supplierNetAmount: string | null;
  @ApiProperty() freeGoods: boolean;
}
export class ExpiryReceiptSourceDto {
  @ApiProperty() receiptLineId: number;
  @ApiProperty() receiptId: number;
  @ApiProperty() receiptNumber: string;
  @ApiProperty() receiptDate: string;
  @ApiProperty() warehouseId: number;
  @ApiProperty() qtyBase: string;
  @ApiProperty({ type: ExpiryFirstCostingDto, nullable: true }) first: ExpiryFirstCostingDto | null;
  @ApiProperty({ type: ExpiryCurrentCostingDto, nullable: true })
  current: ExpiryCurrentCostingDto | null;
  @ApiProperty({ enum: ['FREE_GOODS', 'DISCOUNT', 'NONE', 'UNAVAILABLE'] }) promotionEvidence:
    'FREE_GOODS' | 'DISCOUNT' | 'NONE' | 'UNAVAILABLE';
}
export class ExpiryReceiptSourcesDto {
  @ApiProperty({ type: [ExpiryReceiptSourceDto] }) data: ExpiryReceiptSourceDto[];
}
/** Cashier-safe contract: acquisition values, responsible staff and payroll metadata are absent. */
export class ExpirySaleOfferDto {
  @ApiProperty() id: number;
  @ApiProperty() itemId: number;
  @ApiProperty() barcode: string;
  @ApiProperty() expiryDate: string;
  @ApiProperty() productId: number;
  @ApiProperty() productUnitId: number;
  @ApiProperty() warehouseId: number;
  @ApiProperty({ enum: EXPIRY_CHANNELS, enumName: 'ExpiryChannel' }) channel: ExpiryChannel;
  @ApiProperty() contextId: number;
  @ApiProperty() unitPrice: string;
  @ApiProperty({ enum: ['FIXED', 'ORDINARY'] }) priceMode: 'FIXED' | 'ORDINARY';
  @ApiProperty({ type: String, nullable: true }) buyQty: string | null;
  @ApiProperty({ type: String, nullable: true }) freeQty: string | null;
  @ApiProperty() qtyAvailable: string;
  @ApiProperty({ format: 'date-time' }) startsAt: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) stoppedAt: string | null;
}
export class ExpiryMarkdownDto extends ExpirySaleOfferDto {
  @ApiProperty() revision: number;
  @ApiProperty() qtyBudget: string;
  @ApiProperty() qtySold: string;
  @ApiProperty({ type: Number, nullable: true, description: 'Null: the system cost (ADR-0345)' })
  receiptLineId: number | null;
  @ApiProperty() costingVersion: number;
  @ApiProperty() accountingUnitCost: string;
  @ApiProperty({
    type: String,
    enum: EXPIRY_LOSS_BASES,
    enumName: 'ExpiryLossBasis',
    nullable: true,
    description:
      'UNIT_PRICE: per unit from the catalogue unit price (ADR-0358); PRICE: from the system selling price (ADR-0356); null: older cost basis',
  })
  lossBasis: ExpiryLossBasis | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The catalogue unit price frozen at publication; UNIT_PRICE only',
  })
  lossUnitPrice: string | null;
  @ApiProperty({ type: Number, nullable: true, description: 'Percent that set a fixed price' })
  discountPercent: number | null;
  @ApiProperty({
    type: Boolean,
    nullable: true,
    description: 'Null for legacy approvals or without expiry.liability.manage',
  })
  chargeEmployees: boolean | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Redacted without expiry.liability.manage',
  })
  payrollMonth: string | null;
  @ApiProperty({ type: [Number], description: 'Redacted without expiry.liability.manage' })
  liableUserIds: number[];
}
export class ExpirySaleExceptionDto {
  @ApiProperty() id: number;
  @ApiProperty() markdownId: number;
  @ApiProperty({ enum: ['POS', 'WHOLESALE'] }) sourceKind: 'POS' | 'WHOLESALE';
  @ApiProperty() saleId: string;
  @ApiProperty() lineId: string;
  @ApiProperty() reason: string;
  @ApiProperty() qtyBase: string;
  @ApiProperty({ format: 'date-time' }) soldAt: string;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) resolvedAt: string | null;
  @ApiProperty({ type: String, nullable: true }) resolutionNote: string | null;
}
export class ExpiryLiablePreviewDto {
  @ApiProperty() id: number;
  @ApiProperty() fullName: string;
}
export class ExpiryCommerceDto {
  @ApiProperty() itemVersion: number;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Draft concurrency token; redacted without liability permission',
  })
  liabilityFingerprint: string | null;
  @ApiProperty({ type: [ExpiryLiablePreviewDto] }) liableUsers: ExpiryLiablePreviewDto[];
  @ApiProperty() sourceVersion: number;
  @ApiProperty({ type: String, nullable: true }) sourceQtyBase: string | null;
  @ApiProperty({ type: ExpiryReceiptSourceDto, nullable: true })
  source: ExpiryReceiptSourceDto | null;
  @ApiProperty({ type: [ExpiryMarkdownDto] }) markdowns: ExpiryMarkdownDto[];
  @ApiProperty({ type: [ExpirySaleExceptionDto] }) exceptions: ExpirySaleExceptionDto[];
}
export class ExpiryContextPriceDto {
  @ApiProperty() warehouseId: number;
  @ApiProperty({ enum: EXPIRY_CHANNELS, enumName: 'ExpiryChannel' }) channel: ExpiryChannel;
  @ApiProperty() contextId: number;
  @ApiProperty() name: string;
  @ApiProperty({ type: String, nullable: true }) unitPrice: string | null;
  @ApiProperty({ type: String, nullable: true }) netUnitPrice: string | null;
}
export class ExpiryContextPricesDto {
  @ApiProperty({ type: Number, nullable: true }) productUnitId: number | null;
  @ApiProperty({ description: 'One base unit, quoted on its own cart' }) qty: string;
  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'ADR-0358 #4: the catalogue base price per base unit in force today, which a new approval counts its loss from; null: none set',
  })
  catalogUnitPrice: string | null;
  @ApiProperty({ type: [ExpiryContextPriceDto] }) data: ExpiryContextPriceDto[];
}

export class ExpiryExceptionAcknowledgementDto {
  @ApiProperty({ enum: ['SALE_EXCEPTION', 'POS_EXCEPTION'] })
  @IsIn(['SALE_EXCEPTION', 'POS_EXCEPTION'])
  origin: 'SALE_EXCEPTION' | 'POS_EXCEPTION';
  @ApiProperty({ description: 'Acknowledgement only; no employee charge or reversal is created' })
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  note: string;
}
export class ExpiryExceptionViewDto {
  @ApiProperty({ enum: ['SALE_EXCEPTION', 'POS_EXCEPTION'] }) origin:
    'SALE_EXCEPTION' | 'POS_EXCEPTION';
  @ApiProperty() id: number;
  @ApiProperty({ enum: ['SALE', 'RETURN'] }) operation: 'SALE' | 'RETURN';
  @ApiProperty() documentId: string;
  @ApiProperty() lineId: string;
  @ApiProperty({ type: String, nullable: true }) originalSaleId: string | null;
  @ApiProperty({ type: String, nullable: true }) originalLineId: string | null;
  @ApiProperty() barcode: string;
  @ApiProperty() productId: number;
  @ApiProperty() warehouseId: number;
  @ApiProperty() reason: string;
  @ApiProperty() qtyBase: string;
  @ApiProperty() occurredAt: string;
  @ApiProperty() createdAt: string;
  @ApiProperty({ type: String, nullable: true }) acknowledgedAt: string | null;
  @ApiProperty({ type: String, nullable: true }) acknowledgementNote: string | null;
  @ApiProperty({ enum: ['SALE_UNALLOCATED', 'RETURN_REVERSAL_UNRESOLVED'] }) financialEffect:
    'SALE_UNALLOCATED' | 'RETURN_REVERSAL_UNRESOLVED';
}
export class ExpiryExceptionsDto {
  @ApiProperty({ type: [ExpiryExceptionViewDto] }) data: ExpiryExceptionViewDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor: string | null;
}

export class ExpirySalesRowDto {
  @ApiProperty() id: number;
  @ApiProperty({ enum: ['SALE', 'RETURN'] }) kind: 'SALE' | 'RETURN';
  @ApiProperty({ format: 'date-time' }) occurredAt: string;
  @ApiProperty() qtyBase: string;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Realized gross sale amount per base unit; not a refund quote',
  })
  unitPrice: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Persisted gross sale amount; actual refund amount is unavailable',
  })
  totalAmount: string | null;
  @ApiProperty() warehouseId: number;
  @ApiProperty({ type: String, nullable: true }) warehouseName: string | null;
  @ApiProperty({ enum: EXPIRY_CHANNELS, enumName: 'ExpiryChannel' }) channel: ExpiryChannel;
  @ApiProperty() contextId: number;
  @ApiProperty({ type: String, nullable: true }) contextName: string | null;
  @ApiProperty() saleId: string;
}
export class ExpirySalesPageDto {
  @ApiProperty({ type: [ExpirySalesRowDto] }) data: ExpirySalesRowDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor: string | null;
}

// ── «Хугацаанаас үүссэн» (ADR-0358 #1) ──────────────────────────────────────

export class ExpiryMarkdownListQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ enum: EXPIRY_MARKDOWN_STATES, enumName: 'ExpiryMarkdownState' })
  @IsOptional()
  @IsIn(EXPIRY_MARKDOWN_STATES)
  state?: ExpiryMarkdownState;
  @ApiPropertyOptional({ enum: EXPIRY_CHANNELS, enumName: 'ExpiryChannel' })
  @IsOptional()
  @IsIn(EXPIRY_CHANNELS)
  channel?: ExpiryChannel;
  @ApiPropertyOptional({ description: 'Product name, code or barcode' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;
}
export class ExpiryMarkdownProductDto {
  @ApiProperty() id: number;
  @ApiProperty() sku: string;
  @ApiProperty() name: string;
}
export class ExpiryLiablePersonDto {
  @ApiProperty() id: number;
  @ApiProperty() fullName: string;
}
export class ExpiryMarkdownListRowDto {
  @ApiProperty() id: number;
  @ApiProperty() itemId: number;
  @ApiProperty() revision: number;
  @ApiProperty() barcode: string;
  @ApiProperty() expiryDate: string;
  @ApiProperty({ type: ExpiryMarkdownProductDto }) product: ExpiryMarkdownProductDto;
  @ApiProperty() warehouseId: number;
  @ApiProperty({ type: String, nullable: true }) warehouseName: string | null;
  @ApiProperty({ enum: EXPIRY_CHANNELS, enumName: 'ExpiryChannel' }) channel: ExpiryChannel;
  @ApiProperty() contextId: number;
  @ApiProperty({ type: String, nullable: true }) contextName: string | null;
  @ApiProperty({ enum: ['FIXED', 'ORDINARY'] }) priceMode: 'FIXED' | 'ORDINARY';
  @ApiProperty() unitPrice: string;
  @ApiProperty({ type: String, nullable: true }) buyQty: string | null;
  @ApiProperty({ type: String, nullable: true }) freeQty: string | null;
  @ApiProperty() qtyBudget: string;
  @ApiProperty() qtySold: string;
  @ApiProperty() qtyAvailable: string;
  @ApiProperty({ enum: EXPIRY_MARKDOWN_STATES, enumName: 'ExpiryMarkdownState' })
  state: ExpiryMarkdownState;
  @ApiProperty({ format: 'date-time' }) startsAt: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) stoppedAt: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Sale losses less returns; null without inventory.costs.manage',
  })
  lossAmount: string | null;
  @ApiProperty({
    type: String,
    enum: EXPIRY_LOSS_BASES,
    enumName: 'ExpiryLossBasis',
    nullable: true,
  })
  lossBasis: ExpiryLossBasis | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Frozen catalogue unit price; null without inventory.costs.manage',
  })
  lossUnitPrice: string | null;
  @ApiProperty({ type: Number, nullable: true }) discountPercent: number | null;
  @ApiProperty({
    type: Boolean,
    nullable: true,
    description: 'Null on legacy approvals or without expiry.liability.manage',
  })
  chargeEmployees: boolean | null;
  @ApiProperty({ type: [ExpiryLiablePersonDto] }) liableUsers: ExpiryLiablePersonDto[];
}
export class ExpiryMarkdownPageDto {
  @ApiProperty({ type: [ExpiryMarkdownListRowDto] }) data: ExpiryMarkdownListRowDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor: string | null;
}

/** ADR-0358 #3: «Заал руу шилжүүлэх». */
export class ExpiryMoveRequestDto {
  @ApiProperty({ description: 'Base units, at most what the warehouse still has of the record' })
  @IsString()
  @Matches(EXPIRY_QTY_PATTERN)
  qty: string;
  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: 'The hall; may be left out when there is only one',
  })
  @IsOptional()
  @IsInt()
  @IsPositive()
  hallWarehouseId?: number | null;
}
export class ExpiryMoveTransferDto {
  @ApiProperty() id: number;
  @ApiProperty() number: string;
}
export class ExpiryMoveDto {
  @ApiProperty() id: number;
  @ApiProperty() hallWarehouseId: number;
  @ApiProperty() hallName: string;
  @ApiProperty({ description: 'Asked for, base units' }) qty: string;
  @ApiProperty({ enum: ['WAITING', 'MOVED', 'CANCELLED'] }) state:
    'WAITING' | 'MOVED' | 'CANCELLED';
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'What the transfer moved (corrections included); null until moved',
  })
  movedQty: string | null;
  @ApiProperty() orderId: number;
  @ApiProperty({ type: String, nullable: true }) orderNumber: string | null;
  @ApiProperty({ type: [ExpiryMoveTransferDto] }) transfers: ExpiryMoveTransferDto[];
  @ApiProperty() createdAt: string;
  @ApiProperty() createdByName: string;
}
export class ExpiryHallDto {
  @ApiProperty() warehouseId: number;
  @ApiProperty() name: string;
}
export class ExpiryPlacesDto {
  @ApiProperty() warehouseLeft: string;
  @ApiProperty() hallLeft: string;
  @ApiProperty() moved: string;
  @ApiProperty() waiting: string;
  @ApiProperty() soldRetail: string;
  @ApiProperty() soldWholesale: string;
  @ApiProperty() movable: string;
  @ApiProperty({ description: 'The hall has none left, the warehouse has, nothing on its way' })
  hallEmpty: boolean;
  @ApiProperty({ type: [ExpiryHallDto] }) halls: ExpiryHallDto[];
  @ApiProperty({ type: [ExpiryMoveDto] }) moves: ExpiryMoveDto[];
}
