import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import {
  CUSTOMER_RETURN_BLOCKS,
  CUSTOMER_RETURN_FILTERS,
  CUSTOMER_RETURN_LIMITS,
  CUSTOMER_RETURN_PART_STATUSES,
  CUSTOMER_RETURN_STATUSES,
  type CustomerReturnBlock,
  type CustomerReturnFilter,
  type CustomerReturnPartStatus,
  type CustomerReturnStatus,
} from '@tugeel/shared/finance';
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
  ValidateNested,
} from 'class-validator';
import { PageQueryDto } from '../../../common/pagination/page';

// «Агуулах → Агуулахын буцаалт» (ADR-0351).

const QTY = /^\d{1,11}(\.\d{1,3})?$/;
const trimmed = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

@ApiSchema({ name: 'CustomerReturnSaleQuery' })
export class CustomerReturnSaleQueryDto {
  @ApiPropertyOptional({ description: "The sale's own number or its order's" })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  number?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) invoiceId?: number;
}

@ApiSchema({ name: 'CustomerReturnSalesQuery' })
export class CustomerReturnSalesQueryDto {
  @ApiProperty() @Type(() => Number) @IsInt() @Min(1) customerId: number;
}

@ApiSchema({ name: 'ReturnableSaleSummary' })
export class ReturnableSaleSummaryDto {
  @ApiProperty() invoiceId: number;
  @ApiProperty({ example: 'Н-20261212-0001' }) number: string;
  @ApiProperty({ type: String, nullable: true, example: '20261212_0001' })
  orderNumber: string | null;
  @ApiProperty() customerId: number;
  @ApiProperty() customerCode: string;
  @ApiProperty() customerName: string;
  @ApiProperty({ example: '2026-12-12' }) saleDate: string;
  @ApiProperty({ example: '2027-01-12', description: 'The last day it may be returned' })
  deadline: string;
  @ApiProperty({ example: '120000.00' }) total: string;
  @ApiProperty({
    enum: CUSTOMER_RETURN_BLOCKS,
    nullable: true,
    description: 'Why the sale cannot be returned here; null when it can',
  })
  block: CustomerReturnBlock | null;
}

@ApiSchema({ name: 'ReturnableSaleList' })
export class ReturnableSaleListDto {
  @ApiProperty({ type: [ReturnableSaleSummaryDto] }) data: ReturnableSaleSummaryDto[];
}

@ApiSchema({ name: 'ReturnableLine' })
export class ReturnableLineDto {
  @ApiProperty() invoiceLineId: number;
  @ApiProperty() lineNo: number;
  @ApiProperty() productId: number;
  @ApiProperty() productSku: string;
  @ApiProperty() productName: string;
  @ApiProperty({ example: 'ш', description: 'The base unit: every quantity here counts in it' })
  uomName: string;
  @ApiProperty({ example: '120', description: 'Sold, in base units' }) qty: string;
  @ApiProperty({ example: '10', description: "Sold, in the line's own unit" }) soldQty: string;
  @ApiProperty({ example: 'хайрцаг' }) soldUomName: string;
  @ApiProperty({ example: '12', description: "Base units in one of the line's unit" })
  factor: string;
  @ApiProperty({ example: '2', description: 'Taken back by posted returns' }) returned: string;
  @ApiProperty({ example: '1', description: 'On returns waiting for the keeper' })
  pending: string;
  @ApiProperty({ example: '7', description: 'What may still be put on a return' })
  available: string;
  @ApiProperty({ example: '1000.00', description: 'Of one base unit' }) unitPrice: string;
  @ApiProperty({ example: '120000.00' }) total: string;
  @ApiProperty({ type: Number, nullable: true }) warehouseId: number | null;
  @ApiProperty({ type: String, nullable: true }) warehouseName: string | null;
}

@ApiSchema({ name: 'ReturnableSale' })
export class ReturnableSaleDto extends ReturnableSaleSummaryDto {
  @ApiProperty({ type: [ReturnableLineDto] }) lines: ReturnableLineDto[];
}

@ApiSchema({ name: 'CustomerReturnLineRequest' })
export class CustomerReturnLineRequestDto {
  @ApiProperty() @IsInt() @Min(1) invoiceLineId: number;
  @ApiProperty({ example: '2', description: "In the sold line's unit" })
  @IsString()
  @Matches(QTY)
  qty: string;
  @ApiPropertyOptional({
    description: "«Нярвын алдаа»: the keeper's own mistake; left out = the customer's complaint",
  })
  @IsOptional()
  @IsBoolean()
  keeperError?: boolean;
}

@ApiSchema({ name: 'CustomerReturnRequest' })
export class CustomerReturnRequestDto {
  @ApiProperty() @IsInt() @Min(1) invoiceId: number;
  @ApiProperty({ maxLength: CUSTOMER_RETURN_LIMITS.maxReason })
  @Transform(trimmed)
  @IsString()
  @MinLength(1)
  @MaxLength(CUSTOMER_RETURN_LIMITS.maxReason)
  reason: string;
  @ApiProperty({
    type: [CustomerReturnLineRequestDto],
    description: "Lines of any of the sale's warehouses: each warehouse becomes a part",
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(CUSTOMER_RETURN_LIMITS.maxLines)
  @ValidateNested({ each: true })
  @Type(() => CustomerReturnLineRequestDto)
  lines: CustomerReturnLineRequestDto[];
}

@ApiSchema({ name: 'CustomerReturnReceivedLine' })
export class CustomerReturnReceivedLineDto {
  @ApiProperty({ description: "The return line's id" }) @IsInt() @Min(1) lineId: number;
  @ApiProperty({ example: '2', description: 'Received; never more than recorded, zero allowed' })
  @IsString()
  @Matches(QTY)
  qty: string;
}

@ApiSchema({ name: 'CustomerReturnConfirmRequest' })
export class CustomerReturnConfirmRequestDto {
  @ApiProperty({
    type: [CustomerReturnReceivedLineDto],
    description: "Lines of the warehouse's part; one left out was received as recorded",
  })
  @IsArray()
  @ArrayMaxSize(CUSTOMER_RETURN_LIMITS.maxLines)
  @ValidateNested({ each: true })
  @Type(() => CustomerReturnReceivedLineDto)
  lines: CustomerReturnReceivedLineDto[];
}

@ApiSchema({ name: 'CustomerReturnListQuery' })
export class CustomerReturnListQueryDto extends PageQueryDto {
  @ApiPropertyOptional({
    enum: CUSTOMER_RETURN_FILTERS,
    description:
      'WAITING: what still waits for the reader (a keeper: their own warehouses; else every open return); default ALL',
  })
  @IsOptional()
  @IsIn(CUSTOMER_RETURN_FILTERS)
  filter?: CustomerReturnFilter;
  @ApiPropertyOptional({
    enum: ['true', 'false'],
    description: 'true: only returns with a line marked «Нярвын алдаа»',
  })
  @IsOptional()
  @IsIn(['true', 'false'])
  keeperError?: 'true' | 'false';
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) customerId?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) warehouseId?: number;
}

@ApiSchema({ name: 'CustomerReturnPart' })
export class CustomerReturnPartDto {
  @ApiProperty() warehouseId: number;
  @ApiProperty() warehouseName: string;
  @ApiProperty({ enum: CUSTOMER_RETURN_PART_STATUSES }) status: CustomerReturnPartStatus;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) closedAt: string | null;
  @ApiProperty({ type: String, nullable: true }) closedByName: string | null;
  @ApiProperty({ type: Number, nullable: true }) creditNoteId: number | null;
  @ApiProperty({ type: String, nullable: true }) creditNoteNumber: string | null;
  @ApiProperty() lineCount: number;
  @ApiProperty({ example: '24000.00' }) amount: string;
  @ApiProperty({ description: 'The reader may confirm or mark this part not arrived now' })
  mayClose: boolean;
}

@ApiSchema({ name: 'CustomerReturn' })
export class CustomerReturnDto {
  @ApiProperty() id: number;
  @ApiProperty({ enum: CUSTOMER_RETURN_STATUSES }) status: CustomerReturnStatus;
  @ApiProperty() invoiceId: number;
  @ApiProperty({ example: 'Н-20261212-0001' }) invoiceNumber: string;
  @ApiProperty({ type: String, nullable: true }) orderNumber: string | null;
  @ApiProperty({ example: '2026-12-12' }) saleDate: string;
  @ApiProperty() customerId: number;
  @ApiProperty() customerCode: string;
  @ApiProperty() customerName: string;
  @ApiProperty() reason: string;
  @ApiProperty({
    example: '24000.00',
    description: 'Of the parts the reader sees: received once closed, recorded before',
  })
  amount: string;
  @ApiProperty() lineCount: number;
  @ApiProperty({ description: 'Lines marked «Нярвын алдаа»' }) keeperErrorCount: number;
  @ApiProperty({
    type: [CustomerReturnPartDto],
    description: "Every warehouse's part for who records; a keeper's own warehouses only",
  })
  parts: CustomerReturnPartDto[];
  @ApiProperty({ type: String, format: 'date-time' }) createdAt: string;
  @ApiProperty({ type: String, nullable: true }) createdByName: string | null;
  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description: 'When the last part was closed: the receivable fell then',
  })
  closedAt: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) cancelledAt: string | null;
  @ApiProperty({ type: String, nullable: true }) cancelledByName: string | null;
}

@ApiSchema({ name: 'CustomerReturnLine' })
export class CustomerReturnLineDto {
  @ApiProperty() id: number;
  @ApiProperty() lineNo: number;
  @ApiProperty() invoiceLineId: number;
  @ApiProperty() warehouseId: number;
  @ApiProperty() productId: number;
  @ApiProperty() productSku: string;
  @ApiProperty() productName: string;
  @ApiProperty({ example: 'ш', description: 'The base unit: the quantities count in it' })
  uomName: string;
  @ApiProperty({ example: '10', description: "Sold, in the line's own unit" }) soldQty: string;
  @ApiProperty({ example: 'хайрцаг' }) soldUomName: string;
  @ApiProperty({ example: '12', description: "Base units in one of the line's unit" })
  factor: string;
  @ApiProperty({ example: '2', description: 'Recorded by the accountant' }) qty: string;
  @ApiProperty({ type: String, nullable: true, example: '2', description: 'Received' })
  qtyReceived: string | null;
  @ApiProperty({ description: "«Нярвын алдаа»: the keeper's own mistake" }) keeperError: boolean;
  @ApiProperty({ example: '1000.00', description: 'Of one base unit' }) unitPrice: string;
  @ApiProperty({ example: '24000.00' }) amount: string;
}

@ApiSchema({ name: 'CustomerReturnDetail' })
export class CustomerReturnDetailDto extends CustomerReturnDto {
  @ApiProperty({ type: [CustomerReturnLineDto] }) lines: CustomerReturnLineDto[];
}

@ApiSchema({ name: 'CustomerReturnPage' })
export class CustomerReturnPageDto {
  @ApiProperty({ type: [CustomerReturnDto] }) data: CustomerReturnDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor: string | null;
}
