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
import { PageQueryDto } from '../../../common/pagination/page';
import { STORE_RECEIVING_BATCH_STATUSES, STORE_RECEIVING_STATUSES } from '../schema';
import {
  STORE_RECEIVING_DELETE_REASONS,
  type StoreReceivingBatchStatus,
  type StoreReceivingDeleteReason,
} from '@tugeel/shared/inventory';
import type { StoreReceivingStatus } from '../services/store-receivings.service';
import { QTY, queryBoolean, trimmed } from './bins.dto';
import { MONEY } from './receipts.dto';

@ApiSchema({ name: 'StoreReceivingWarehouse' })
export class StoreReceivingWarehouseDto {
  @ApiProperty() id: number;
  @ApiProperty() name: string;
}

@ApiSchema({ name: 'StoreReceivingContext' })
export class StoreReceivingContextDto {
  @ApiProperty({ type: [StoreReceivingWarehouseDto] })
  storeWarehouses: StoreReceivingWarehouseDto[];
  @ApiProperty() mayManage: boolean;
  @ApiProperty() mayApprove: boolean;
  @ApiProperty({ description: 'Whether the previous receipt prices are shown' })
  maySeePrices: boolean;
}

@ApiSchema({ name: 'StoreReceivingCounts' })
export class StoreReceivingCountsDto {
  @ApiProperty({ description: 'Waiting for the floor organizer (organizers only)' })
  submitted: number;
  @ApiProperty({ description: 'Returned to the sellers to fix (sellers only)' })
  returned: number;
}

export class StoreReceivingListQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ enum: STORE_RECEIVING_STATUSES })
  @IsOptional()
  @IsIn(STORE_RECEIVING_STATUSES)
  status?: StoreReceivingStatus;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) warehouseId?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) supplierId?: number;
  @ApiPropertyOptional({ description: 'Only what the caller created' })
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean()
  mine?: boolean;
  @ApiPropertyOptional({
    description: 'Only this batch’s suppliers; without it, sellers’ own notes',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  batchId?: number;
}

export class CreateStoreReceivingDto {
  @ApiProperty({ description: 'The STORE warehouse' }) @IsInt() @Min(1) warehouseId: number;
  @ApiProperty() @IsInt() @Min(1) supplierId: number;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(50)
  supplierDocNo?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(500)
  note?: string | null;
}

export class UpdateStoreReceivingDto {
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) supplierId?: number;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @Transform(trimmed)
  @IsString()
  @MaxLength(50)
  supplierDocNo?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @Transform(trimmed)
  @IsString()
  @MaxLength(500)
  note?: string | null;
  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description:
      'An uploaded photo of the delivery note (kind inventory.receipt_note); null removes',
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(1)
  notePhotoFileId?: number | null;
}

export class PutStoreReceivingLineDto {
  @ApiProperty({ description: 'The unit scanned or chosen' })
  @IsInt()
  @Min(1)
  productUnitId: number;
  @ApiProperty({ example: '12', description: 'Quantity in that unit' })
  @IsString()
  @Matches(QTY)
  qty: string;
  @ApiProperty({ example: '2500', description: 'The note’s price per that unit, VAT included' })
  @IsString()
  @Matches(MONEY)
  unitPrice: string;
}

export class DeleteStoreReceivingLineQueryDto {
  @ApiPropertyOptional({
    enum: STORE_RECEIVING_DELETE_REASONS,
    enumName: 'StoreReceivingDeleteReason',
    description: 'Why the organizer deletes a seller’s line; SELLER_ERROR counts in their KPI',
  })
  @IsOptional()
  @IsIn(STORE_RECEIVING_DELETE_REASONS)
  reason?: StoreReceivingDeleteReason;
}

export class ReturnStoreReceivingDto {
  @ApiProperty({ description: 'What the sellers should fix' })
  @Transform(trimmed)
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  reason: string;
}

@ApiSchema({ name: 'StoreReceivingPrevious' })
export class StoreReceivingPreviousDto {
  @ApiProperty({ example: '2500.00', description: 'Per the line’s unit' }) unitPrice: string;
  @ApiProperty({ type: String, format: 'date' }) date: string;
  @ApiProperty() receiptNumber: string;
  @ApiProperty() supplierName: string;
}

@ApiSchema({ name: 'StoreReceivingLine' })
export class StoreReceivingLineDto {
  @ApiProperty() id: number;
  @ApiProperty() productId: number;
  @ApiProperty() productSku: string;
  @ApiProperty() productName: string;
  @ApiProperty() productUnitId: number;
  @ApiProperty() unitName: string;
  @ApiProperty({ type: String, nullable: true }) barcode: string | null;
  @ApiProperty() enteredQty: string;
  @ApiProperty() qtyBase: string;
  @ApiProperty() unitPrice: string;
  @ApiProperty() amount: string;
  @ApiProperty({ type: StoreReceivingPreviousDto, nullable: true })
  previous: StoreReceivingPreviousDto | null;
  @ApiProperty() priceChanged: boolean;
  @ApiProperty({ type: Number, nullable: true }) enteredById: number | null;
  @ApiProperty({ type: String, nullable: true }) enteredByName: string | null;
  @ApiProperty({ description: 'Times the floor organizer corrected it' }) correctionCount: number;
  @ApiProperty({ type: String, format: 'date-time' }) enteredAt: string;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The quantity before the organizer first changed it',
  })
  qtyBefore: string | null;
  @ApiProperty({ description: 'Another person’s line: the caller says why they delete it' })
  deletionAsksReason: boolean;
}

@ApiSchema({ name: 'StoreReceivingSummary' })
export class StoreReceivingSummaryDto {
  @ApiProperty() id: number;
  @ApiProperty() warehouseId: number;
  @ApiProperty() warehouseName: string;
  @ApiProperty({
    type: Number,
    nullable: true,
    description: "Null: a day's goods without a supplier",
  })
  supplierId: number | null;
  @ApiProperty() supplierName: string;
  @ApiProperty({ enum: STORE_RECEIVING_STATUSES }) status: StoreReceivingStatus;
  @ApiProperty({ type: String, nullable: true }) supplierDocNo: string | null;
  @ApiProperty({ type: String, nullable: true }) note: string | null;
  @ApiProperty({ type: String, nullable: true }) returnNote: string | null;
  @ApiProperty() hasPhoto: boolean;
  @ApiProperty() lineCount: number;
  @ApiProperty() totalAmount: string;
  @ApiProperty({ type: String, nullable: true }) createdByName: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) submittedAt: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) approvedAt: string | null;
  @ApiProperty({ type: String, nullable: true }) approvedByName: string | null;
  @ApiProperty({ type: Number, nullable: true }) receiptId: number | null;
  @ApiProperty({ type: String, nullable: true }) receiptNumber: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) updatedAt: string;
  @ApiProperty({ type: Number, nullable: true, description: 'The day’s receiving (ADR-0307)' })
  batchId: number | null;
}

@ApiSchema({ name: 'StoreReceivingPage' })
export class StoreReceivingPageDto {
  @ApiProperty({ type: [StoreReceivingSummaryDto] }) data: StoreReceivingSummaryDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor: string | null;
}

@ApiSchema({ name: 'StoreReceivingDetail' })
export class StoreReceivingDetailDto extends StoreReceivingSummaryDto {
  @ApiProperty() totalQtyBase: string;
  @ApiProperty() priceChangedCount: number;
  @ApiProperty({ type: [StoreReceivingLineDto] }) lines: StoreReceivingLineDto[];
}

// ---- The day's receivings (ADR-0307) --------------------------------------------------------

export class StoreReceivingBatchListQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ enum: STORE_RECEIVING_BATCH_STATUSES })
  @IsOptional()
  @IsIn(STORE_RECEIVING_BATCH_STATUSES)
  status?: StoreReceivingBatchStatus;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) warehouseId?: number;
  @ApiPropertyOptional({
    description: 'Only the archive; without it the archived days are left out',
  })
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean()
  archived?: boolean;
}

export class CreateStoreReceivingBatchDto {
  @ApiProperty({ description: 'The STORE warehouse' }) @IsInt() @Min(1) warehouseId: number;
  @ApiProperty({ type: String, format: 'date', example: '2026-12-09' })
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  businessDate: string;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @Transform(trimmed)
  @IsString()
  @MaxLength(500)
  note?: string | null;
}

export class OpenBatchSupplierDto {
  @ApiProperty() @IsInt() @Min(1) supplierId: number;
  @ApiPropertyOptional({
    description: 'One more delivery note of the supplier beside its others (organizers)',
  })
  @IsOptional()
  @IsBoolean()
  separate?: boolean;
  @ApiPropertyOptional({ type: String, nullable: true, description: 'The new note’s number' })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @Transform(trimmed)
  @IsString()
  @MaxLength(50)
  supplierDocNo?: string | null;
}

export class MoveStoreReceivingLinesDto {
  @ApiProperty({ type: [Number], description: 'Lines of one OPEN delivery note of the day' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @IsInt({ each: true })
  @Min(1, { each: true })
  lineIds: number[];
  @ApiPropertyOptional({ description: 'The OPEN note they go to; without it a new note is made' })
  @IsOptional()
  @IsInt()
  @Min(1)
  toReceivingId?: number;
  @ApiPropertyOptional({ description: 'The open day of the new note; this day when absent' })
  @IsOptional()
  @IsInt()
  @Min(1)
  toBatchId?: number;
  @ApiPropertyOptional({ description: 'The new note’s supplier; the lines’ own when absent' })
  @IsOptional()
  @IsInt()
  @Min(1)
  supplierId?: number;
  @ApiPropertyOptional({ type: String, nullable: true, description: 'The new note’s number' })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @Transform(trimmed)
  @IsString()
  @MaxLength(50)
  supplierDocNo?: string | null;
}

@ApiSchema({ name: 'StoreReceivingLinesMoved' })
export class StoreReceivingLinesMovedDto {
  @ApiProperty({ description: 'The day they are in now' }) batchId: number;
  @ApiProperty({ description: 'The note they are on now' }) receivingId: number;
}

export class MoveStoreReceivingNotesDto {
  @ApiProperty({ type: [Number], description: 'OPEN delivery notes of the day' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @IsInt({ each: true })
  @Min(1, { each: true })
  receivingIds: number[];
  @ApiPropertyOptional({ description: 'The open day they go to' })
  @IsOptional()
  @IsInt()
  @Min(1)
  toBatchId?: number;
  @ApiPropertyOptional({
    type: CreateStoreReceivingBatchDto,
    description: 'Or a day opened for them',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => CreateStoreReceivingBatchDto)
  newBatch?: CreateStoreReceivingBatchDto;
}

@ApiSchema({ name: 'StoreReceivingNotesMoved' })
export class StoreReceivingNotesMovedDto {
  @ApiProperty({ description: 'The day they are in now' }) batchId: number;
}

export class StoreReceivingHallRolesDto {
  @ApiProperty({ type: [Number], description: 'The positions that receive here; empty: every one' })
  @IsArray()
  @ArrayMaxSize(100)
  @IsInt({ each: true })
  @Min(1, { each: true })
  roleIds: number[];
}

@ApiSchema({ name: 'StoreReceivingHall' })
export class StoreReceivingHallDto {
  @ApiProperty() warehouseId: number;
  @ApiProperty() warehouseName: string;
  @ApiProperty({ type: [Number], description: 'Empty: every seller receives here' })
  roleIds: number[];
}

@ApiSchema({ name: 'StoreReceivingHallRole' })
export class StoreReceivingHallRoleDto {
  @ApiProperty() id: number;
  @ApiProperty({ type: String, nullable: true }) code: string | null;
  @ApiProperty({ type: String, nullable: true }) name: string | null;
}

@ApiSchema({ name: 'StoreReceivingHalls' })
export class StoreReceivingHallsDto {
  @ApiProperty({ type: [StoreReceivingHallDto] }) halls: StoreReceivingHallDto[];
  @ApiProperty({ type: [StoreReceivingHallRoleDto], description: 'Positions that receive goods' })
  roles: StoreReceivingHallRoleDto[];
}

@ApiSchema({ name: 'StoreReceivingBatchOpened' })
export class StoreReceivingBatchOpenedDto {
  @ApiProperty({ description: 'The store receiving holding this supplier’s goods' })
  receivingId: number;
}

export class StoreReceivingStatsQueryDto {
  @ApiProperty({ example: '2026-12' })
  @IsString()
  @Matches(/^\d{4}-\d{2}$/)
  month: string;
}

@ApiSchema({ name: 'StoreReceivingBatchSummary' })
export class StoreReceivingBatchSummaryDto {
  @ApiProperty() id: number;
  @ApiProperty() warehouseId: number;
  @ApiProperty() warehouseName: string;
  @ApiProperty({ type: String, format: 'date' }) businessDate: string;
  @ApiProperty({ type: String, nullable: true }) note: string | null;
  @ApiProperty({ enum: STORE_RECEIVING_BATCH_STATUSES }) status: StoreReceivingBatchStatus;
  @ApiProperty({ type: String, nullable: true }) createdByName: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) closedAt: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true, description: 'In the archive' })
  archivedAt: string | null;
  @ApiProperty() supplierCount: number;
  @ApiProperty() matchedCount: number;
  @ApiProperty() lineCount: number;
  @ApiProperty() totalAmount: string;
}

@ApiSchema({ name: 'StoreReceivingBatchSupplier' })
export class StoreReceivingBatchSupplierDto {
  @ApiProperty() receivingId: number;
  @ApiProperty({ type: Number, nullable: true, description: 'Null: goods without a supplier yet' })
  supplierId: number | null;
  @ApiProperty() supplierName: string;
  @ApiProperty({ enum: STORE_RECEIVING_STATUSES }) status: StoreReceivingStatus;
  @ApiProperty({ type: String, nullable: true }) supplierDocNo: string | null;
  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'Its place among the supplier’s notes of the day; null when it is the only one',
  })
  noteNo: number | null;
  @ApiProperty() lineCount: number;
  @ApiProperty() totalQtyBase: string;
  @ApiProperty() totalAmount: string;
  @ApiProperty({ type: [String] }) enteredByNames: string[];
  @ApiProperty() corrections: number;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) approvedAt: string | null;
  @ApiProperty({ type: String, nullable: true }) approvedByName: string | null;
  @ApiProperty({ type: Number, nullable: true }) receiptId: number | null;
  @ApiProperty({ type: String, nullable: true }) receiptNumber: string | null;
}

@ApiSchema({ name: 'StoreReceivingBatchLine' })
export class StoreReceivingBatchLineDto {
  @ApiProperty() receivingId: number;
  @ApiProperty() lineId: number;
  @ApiProperty() productId: number;
  @ApiProperty() productUnitId: number;
  @ApiProperty() unitName: string;
  @ApiProperty() enteredQty: string;
  @ApiProperty() unitPrice: string;
}

@ApiSchema({ name: 'StoreReceivingBatchDetail' })
export class StoreReceivingBatchDetailDto extends StoreReceivingBatchSummaryDto {
  @ApiProperty({ type: [StoreReceivingBatchSupplierDto] })
  suppliers: StoreReceivingBatchSupplierDto[];
  @ApiProperty({ type: [StoreReceivingBatchLineDto], description: "The OPEN suppliers' lines" })
  lines: StoreReceivingBatchLineDto[];
}

export class MoveStoreReceivingLineDto {
  @ApiProperty() @IsInt() @Min(1) supplierId: number;
}

@ApiSchema({ name: 'StoreReceivingBatchScan' })
export class StoreReceivingBatchScanDto {
  @ApiProperty() receivingId: number;
  @ApiProperty({ type: Number, nullable: true }) supplierId: number | null;
  @ApiProperty({ description: 'Empty when the product has no supplier yet' }) supplierName: string;
}

@ApiSchema({ name: 'StoreReceivingBatchPage' })
export class StoreReceivingBatchPageDto {
  @ApiProperty({ type: [StoreReceivingBatchSummaryDto] }) data: StoreReceivingBatchSummaryDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor: string | null;
}

@ApiSchema({ name: 'StoreReceivingStaffStat' })
export class StoreReceivingStaffStatDto {
  @ApiProperty() userId: number;
  @ApiProperty() name: string;
  @ApiProperty() linesMatched: number;
  @ApiProperty() qtyMatched: string;
  @ApiProperty() amountMatched: string;
  @ApiProperty() linesCorrected: number;
  @ApiProperty() corrections: number;
  @ApiProperty() suppliersMatched: number;
  @ApiProperty({ description: 'Matched lines whose quantity the organizer changed' })
  qtyErrors: number;
}

@ApiSchema({ name: 'StoreReceivingStatsDay' })
export class StoreReceivingStatsDayDto {
  @ApiProperty({ type: String, format: 'date' }) date: string;
  @ApiProperty() linesMatched: number;
  @ApiProperty() corrections: number;
  @ApiProperty() amountMatched: string;
}

@ApiSchema({ name: 'StoreReceivingDayStaff' })
export class StoreReceivingDayStaffDto {
  @ApiProperty() userId: number;
  @ApiProperty() name: string;
  @ApiProperty({ description: 'Lines of the day that are this person’s' }) lines: number;
  @ApiProperty() qtyBase: string;
  @ApiProperty() amount: string;
  @ApiProperty({ description: 'Of them in matched suppliers' }) linesMatched: number;
  @ApiProperty({ description: 'Lines whose quantity the organizer changed' }) qtyErrors: number;
  @ApiProperty({ description: 'Of them in matched suppliers' }) qtyErrorsMatched: number;
  @ApiProperty({ description: 'Lines the organizer removed' }) removed: number;
  @ApiProperty({ description: 'Lines whose price the organizer changed' }) priceFixes: number;
  @ApiProperty() suppliers: number;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) firstAt: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) lastAt: string | null;
}

@ApiSchema({ name: 'StoreReceivingDayCorrection' })
export class StoreReceivingDayCorrectionDto {
  @ApiProperty() id: number;
  @ApiProperty({ description: 'Whose line it was' }) userId: number;
  @ApiProperty({ enum: ['CHANGE', 'DELETE'] }) kind: 'CHANGE' | 'DELETE';
  @ApiProperty() productSku: string;
  @ApiProperty() productName: string;
  @ApiProperty() supplierName: string;
  @ApiProperty() beforeQty: string;
  @ApiProperty({ type: String, nullable: true }) afterQty: string | null;
  @ApiProperty() beforeUnitPrice: string;
  @ApiProperty({ type: String, nullable: true }) afterUnitPrice: string | null;
  @ApiProperty({ type: String, nullable: true }) correctedByName: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) at: string;
}

@ApiSchema({ name: 'StoreReceivingDayWork' })
export class StoreReceivingDayWorkDto {
  @ApiProperty({ type: [StoreReceivingDayStaffDto] }) staff: StoreReceivingDayStaffDto[];
  @ApiProperty({ type: [StoreReceivingDayCorrectionDto] })
  corrections: StoreReceivingDayCorrectionDto[];
}

@ApiSchema({ name: 'StoreReceivingStats' })
export class StoreReceivingStatsDto {
  @ApiProperty() month: string;
  @ApiProperty({ type: [StoreReceivingStaffStatDto] }) staff: StoreReceivingStaffStatDto[];
  @ApiProperty({ type: [StoreReceivingStatsDayDto] }) days: StoreReceivingStatsDayDto[];
}
