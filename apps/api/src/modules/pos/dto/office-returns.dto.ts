import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import {
  OFFICE_RETURN_LIMITS,
  OFFICE_RETURN_MODES,
  OFFICE_RETURN_RECEIPT_STATES,
  OFFICE_RETURN_RECEIPT_VIEWS,
  OFFICE_RETURN_SALE_KINDS,
  OFFICE_RETURN_SIDES,
  type OfficeReturnMode,
  type OfficeReturnReceiptState,
  type OfficeReturnReceiptView,
  type OfficeReturnSaleKind,
  type OfficeReturnSide,
} from '@tugeel/shared/pos';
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
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { PageQueryDto } from '../../../common/pagination/page';

// «Супермаркетын буцаалт» (ADR-0350).

/** Up to 11 whole digits and 3 decimals, as the quantity columns hold. */
const QTY = /^\d{1,11}(\.\d{1,3})?$/;
const trimmed = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() || null : value;

@ApiSchema({ name: 'PosOfficeReturnSettings' })
export class OfficeReturnSettingsDto {
  @ApiProperty({ type: Number, nullable: true }) moneyAccountId: number | null;
  @ApiProperty({ type: String, nullable: true }) moneyAccountCode: string | null;
  @ApiProperty({ type: String, nullable: true }) moneyAccountName: string | null;
  @ApiProperty() windowDays: number;
}

@ApiSchema({ name: 'PosOfficeReturnSettingsRequest' })
export class OfficeReturnSettingsRequestDto {
  @ApiProperty({ type: Number, nullable: true, description: 'An active CASH money account' })
  @IsOptional()
  @IsInt()
  @Min(1)
  moneyAccountId: number | null;

  @ApiProperty({ minimum: 0, maximum: OFFICE_RETURN_LIMITS.maxWindowDays })
  @IsInt()
  @Min(0)
  @Max(OFFICE_RETURN_LIMITS.maxWindowDays)
  windowDays: number;
}

@ApiSchema({ name: 'PosOfficeReturnSaleQuery' })
export class OfficeReturnSaleQueryDto {
  @ApiProperty({ description: 'The receipt number as printed, or a part of it' })
  @Transform(trimmed)
  @IsString()
  @MinLength(1)
  @MaxLength(40)
  number: string;
}

@ApiSchema({ name: 'PosOfficeReturnableLine' })
export class OfficeReturnableLineDto {
  @ApiProperty() saleLineId: number;
  @ApiProperty() lineNo: number;
  @ApiProperty() productId: number;
  @ApiProperty() productUnitId: number;
  @ApiProperty() sku: string;
  @ApiProperty() name: string;
  @ApiProperty() uomName: string;
  @ApiProperty() qty: string;
  @ApiProperty() unitPrice: string;
  @ApiProperty() total: string;
  @ApiProperty({ description: 'In the sold unit' }) returnableQty: string;
  @ApiProperty() returnableAmount: string;
}

@ApiSchema({ name: 'PosOfficeReturnableSale' })
export class OfficeReturnableSaleDto {
  @ApiProperty() saleId: number;
  @ApiProperty() number: string;
  @ApiProperty() soldAt: string;
  @ApiProperty() soldDay: string;
  @ApiProperty() tillName: string;
  @ApiProperty() warehouseId: number;
  @ApiProperty({ type: String, nullable: true }) warehouseName: string | null;
  @ApiProperty() total: string;
  @ApiProperty() ebarimtStatus: string;
  @ApiProperty() windowDays: number;
  @ApiProperty() withinWindow: boolean;
  @ApiProperty({
    enum: OFFICE_RETURN_SALE_KINDS,
    isArray: true,
    description: 'What the return settles beside money (ADR-0417)',
  })
  kinds: OfficeReturnSaleKind[];
  @ApiProperty({ description: 'No exchange: the return is for money alone' }) moneyOnly: boolean;
  @ApiProperty({
    description: 'Sold wholly on credit: returned in mode CREDIT only, off the customer debt',
  })
  creditOnly: boolean;
  @ApiProperty({ type: String, nullable: true }) creditCustomerName: string | null;
  @ApiProperty({ type: [OfficeReturnableLineDto] }) lines: OfficeReturnableLineDto[];
  @ApiProperty({
    type: [String],
    description: 'Other receipts whose number contains what was typed, newest first',
  })
  others: string[];
}

@ApiSchema({ name: 'PosOfficeReturnLineRequest' })
export class OfficeReturnLineRequestDto {
  @ApiProperty() @IsInt() @Min(1) saleLineId: number;
  @ApiProperty({ example: '1', description: 'In the sold unit' })
  @IsString()
  @Matches(QTY)
  qty: string;
  @ApiPropertyOptional({ description: 'Goes to DAMAGED instead of back onto the shelf' })
  @IsOptional()
  @IsBoolean()
  damaged?: boolean;
}

@ApiSchema({ name: 'PosOfficeReturnGivenRequest' })
export class OfficeReturnGivenRequestDto {
  @ApiProperty() @IsInt() @Min(1) productUnitId: number;
  @ApiProperty({ example: '1', description: 'In the unit' }) @IsString() @Matches(QTY) qty: string;
}

@ApiSchema({ name: 'PosOfficeReturnRequest' })
export class OfficeReturnRequestDto {
  @ApiProperty() @IsInt() @Min(1) saleId: number;
  @ApiProperty({ enum: OFFICE_RETURN_MODES }) @IsIn(OFFICE_RETURN_MODES) mode: OfficeReturnMode;

  @ApiProperty({ type: [OfficeReturnLineRequestDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(OFFICE_RETURN_LIMITS.maxLines)
  @ValidateNested({ each: true })
  @Type(() => OfficeReturnLineRequestDto)
  lines: OfficeReturnLineRequestDto[];

  @ApiPropertyOptional({ type: [OfficeReturnGivenRequestDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(OFFICE_RETURN_LIMITS.maxLines)
  @ValidateNested({ each: true })
  @Type(() => OfficeReturnGivenRequestDto)
  given?: OfficeReturnGivenRequestDto[];

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: OFFICE_RETURN_LIMITS.maxNote })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(OFFICE_RETURN_LIMITS.maxNote)
  note?: string | null;
}

@ApiSchema({ name: 'PosOfficeReturnLine' })
export class OfficeReturnLineDto {
  @ApiProperty({ enum: OFFICE_RETURN_SIDES }) side: OfficeReturnSide;
  @ApiProperty({ type: Number, nullable: true }) saleLineId: number | null;
  @ApiProperty() productId: number;
  @ApiProperty() productUnitId: number;
  @ApiProperty() sku: string;
  @ApiProperty() name: string;
  @ApiProperty() uomName: string;
  @ApiProperty() qty: string;
  @ApiProperty() unitPrice: string;
  @ApiProperty() total: string;
  @ApiProperty() vatAmount: string;
  @ApiProperty() damaged: boolean;
}

@ApiSchema({ name: 'PosOfficeReturnQuote' })
export class OfficeReturnQuoteDto {
  @ApiProperty({ type: [OfficeReturnLineDto] }) returned: OfficeReturnLineDto[];
  @ApiProperty({ type: [OfficeReturnLineDto] }) given: OfficeReturnLineDto[];
  @ApiProperty() returnedTotal: string;
  @ApiProperty() givenTotal: string;
  @ApiProperty({ description: 'Positive: paid to the customer; negative: taken from them' })
  difference: string;
  @ApiProperty({ description: 'Off the debt of a sale partly on credit' }) creditTotal: string;
  @ApiProperty({ description: 'Points back onto the bonus card' }) pointsTotal: string;
}

/** The sale's VAT receipt after a money return (ADR-0417). */
@ApiSchema({ name: 'PosOfficeReturnReceipt' })
export class OfficeReturnReceiptDto {
  @ApiProperty({ enum: OFFICE_RETURN_RECEIPT_VIEWS }) view: OfficeReturnReceiptView;
  @ApiProperty({ type: String, nullable: true }) ddtd: string | null;
  @ApiProperty({ type: String, nullable: true }) total: string | null;
  @ApiProperty({ type: String, nullable: true }) message: string | null;
  @ApiProperty() printable: boolean;
}

@ApiSchema({ name: 'PosOfficeReturn' })
export class OfficeReturnDto {
  @ApiProperty() id: number;
  @ApiProperty() number: string;
  @ApiProperty() saleId: number;
  @ApiProperty() saleNumber: string;
  @ApiProperty() warehouseId: number;
  @ApiProperty({ type: String, nullable: true }) warehouseName: string | null;
  @ApiProperty({ enum: OFFICE_RETURN_MODES }) mode: OfficeReturnMode;
  @ApiProperty() returnedDay: string;
  @ApiProperty() returnedTotal: string;
  @ApiProperty() givenTotal: string;
  @ApiProperty({
    description: 'The money that moved: positive out of the cash box, negative into it',
  })
  difference: string;
  @ApiProperty({ type: String, nullable: true }) moneyAccountName: string | null;
  @ApiProperty({ type: Number, nullable: true }) paymentId: number | null;
  @ApiProperty({ type: String, nullable: true }) paymentNumber: string | null;
  @ApiProperty({ type: String, nullable: true }) journalNumber: string | null;
  @ApiProperty({ type: Number, nullable: true, description: 'The credit note of a CREDIT return' })
  creditNoteId: number | null;
  @ApiProperty({ type: String, nullable: true }) creditNoteNumber: string | null;
  @ApiProperty({ description: 'Off the debt of a sale partly on credit' }) creditTotal: string;
  @ApiProperty({ description: 'Points back onto the bonus card' }) pointsTotal: string;
  @ApiProperty({ enum: OFFICE_RETURN_RECEIPT_STATES }) receiptState: OfficeReturnReceiptState;
  @ApiProperty({ type: OfficeReturnReceiptDto, nullable: true })
  receipt: OfficeReturnReceiptDto | null;
  @ApiProperty({ type: String, nullable: true }) note: string | null;
  @ApiProperty({ type: String, nullable: true }) createdByName: string | null;
  @ApiProperty() createdAt: string;
}

@ApiSchema({ name: 'PosOfficeReturnDetail' })
export class OfficeReturnDetailDto extends OfficeReturnDto {
  @ApiProperty() returnedVat: string;
  @ApiProperty() givenVat: string;
  @ApiProperty({ type: [OfficeReturnLineDto] }) lines: OfficeReturnLineDto[];
}

@ApiSchema({ name: 'PosOfficeReturnPage' })
export class OfficeReturnPageDto {
  @ApiProperty({ type: [OfficeReturnDto] }) data: OfficeReturnDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor: string | null;
}

@ApiSchema({ name: 'PosOfficeReturnListQuery' })
export class OfficeReturnListQueryDto extends PageQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  saleId?: number;
}
