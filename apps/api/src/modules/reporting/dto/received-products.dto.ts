import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsIn, IsInt, IsOptional, IsPositive } from 'class-validator';
import { queryIds } from '../../../common/pagination/page';
import { IsDateOnly } from '../../../common/validation/date-only';
import {
  MAX_RECEIPTS,
  RECEIVED_PRICE_FILTERS,
  RECEIVED_PRICE_STATUSES,
  type ReceivedPriceFilter,
  type ReceivedPriceStatus,
} from '../services/received-products.service';

/** «1,2,3»: up to a thousand ids stay short enough for an address. */
const idsOfText = ({ value }: { value: unknown }): unknown =>
  queryIds({ value: typeof value === 'string' ? value.split(',') : value });

@ApiSchema({ name: 'ReceivedReceiptsQuery' })
export class ReceivedReceiptsQueryDto {
  @ApiProperty({ example: '2026-11-22' }) @IsDateOnly() from: string;
  @ApiProperty({ example: '2026-12-21' }) @IsDateOnly() to: string;
  @ApiPropertyOptional({
    type: [Number],
    description: 'Warehouses or halls (repeated); every location when absent',
  })
  @IsOptional()
  @Transform(queryIds)
  @ArrayMaxSize(100)
  @IsInt({ each: true })
  warehouseIds?: number[];
}

@ApiSchema({ name: 'ReceivedProductsQuery' })
export class ReceivedProductsQueryDto extends ReceivedReceiptsQueryDto {
  @ApiPropertyOptional({
    type: String,
    example: '101,102',
    description: 'Only these receipts, comma separated; every receipt of the period when absent',
  })
  @IsOptional()
  @Transform(idsOfText)
  @ArrayMaxSize(MAX_RECEIPTS)
  @IsInt({ each: true })
  receiptIds?: number[];
}

@ApiSchema({ name: 'ReceivedProduct' })
export class ReceivedProductDto {
  @ApiProperty() productId: number;
  @ApiProperty() sku: string;
  @ApiProperty() name: string;
  @ApiProperty({ type: Number, nullable: true }) categoryId: number | null;
  @ApiProperty({ type: String, nullable: true }) unit: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: "Today's warehouse price of one base unit",
  })
  price: string | null;
  @ApiProperty({ type: String, nullable: true }) thumbUrl: string | null;
  @ApiProperty({ description: 'The last receipt date in the period' }) receivedOn: string;
}

@ApiSchema({ name: 'ReceivedProductsCategory' })
export class ReceivedProductsCategoryDto {
  @ApiProperty({ type: Number, nullable: true }) id: number | null;
  @ApiProperty({ type: String, nullable: true }) name: string | null;
  @ApiProperty() count: number;
}

@ApiSchema({ name: 'ReceivedProductsReport' })
export class ReceivedProductsReportDto {
  @ApiProperty() from: string;
  @ApiProperty() to: string;
  @ApiProperty({ type: [ReceivedProductsCategoryDto] }) categories: ReceivedProductsCategoryDto[];
  @ApiProperty({ type: [ReceivedProductDto] }) products: ReceivedProductDto[];
  @ApiProperty() truncated: boolean;
}

@ApiSchema({ name: 'ReceivedName' })
export class ReceivedNameDto {
  @ApiProperty() id: number;
  @ApiProperty() name: string;
}

@ApiSchema({ name: 'ReceivedReceipt' })
export class ReceivedReceiptDto {
  @ApiProperty() id: number;
  @ApiProperty({ type: String, nullable: true }) number: string | null;
  @ApiProperty() date: string;
  @ApiProperty({ type: String, nullable: true }) supplierName: string | null;
  @ApiProperty({ type: [ReceivedNameDto] }) warehouses: ReceivedNameDto[];
  @ApiProperty({ type: [ReceivedNameDto], description: 'Who confirmed the goods there' })
  receivers: ReceivedNameDto[];
  @ApiProperty({ description: 'Different products it brought to the chosen locations' })
  products: number;
  @ApiProperty({ enum: RECEIVED_PRICE_STATUSES }) priceStatus: ReceivedPriceStatus;
  @ApiProperty({ description: 'Prices that still wait for a review' }) waitingPrices: number;
}

@ApiSchema({ name: 'ReceivedReceiptsReport' })
export class ReceivedReceiptsReportDto {
  @ApiProperty() from: string;
  @ApiProperty() to: string;
  @ApiProperty({ type: [ReceivedReceiptDto] }) receipts: ReceivedReceiptDto[];
  @ApiProperty() truncated: boolean;
}

@ApiSchema({ name: 'ReceivedPdfRequest' })
export class ReceivedPdfRequestDto {
  @ApiProperty() @IsDateOnly() from: string;
  @ApiProperty() @IsDateOnly() to: string;
  @ApiPropertyOptional({ type: [Number] })
  @IsOptional()
  @ArrayMaxSize(100)
  @IsInt({ each: true })
  warehouseIds?: number[];
  @ApiProperty({ type: [Number], description: 'The ticked receipts' })
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_RECEIPTS)
  @IsInt({ each: true })
  receiptIds: number[];
  @ApiPropertyOptional({ type: Number }) @IsOptional() @IsInt() @IsPositive() receiverId?: number;
  @ApiPropertyOptional({ enum: RECEIVED_PRICE_FILTERS })
  @IsOptional()
  @IsIn(RECEIVED_PRICE_FILTERS)
  price?: ReceivedPriceFilter;
}

@ApiSchema({ name: 'ReceivedPdfReceipt' })
export class ReceivedPdfReceiptDto {
  @ApiProperty() id: number;
  @ApiProperty({ type: String, nullable: true }) number: string | null;
}

@ApiSchema({ name: 'ReceivedPdf' })
export class ReceivedPdfDto {
  @ApiProperty() id: number;
  @ApiProperty({ format: 'date-time' }) downloadedAt: string;
  @ApiProperty({ type: Number, nullable: true }) userId: number | null;
  @ApiProperty() userName: string;
  @ApiProperty() from: string;
  @ApiProperty() to: string;
  @ApiProperty({ type: [ReceivedNameDto], description: 'Empty: every location' })
  warehouses: ReceivedNameDto[];
  @ApiProperty({ type: ReceivedNameDto, nullable: true }) receiver: ReceivedNameDto | null;
  @ApiProperty({ enum: RECEIVED_PRICE_FILTERS, nullable: true }) price: ReceivedPriceFilter | null;
  @ApiProperty({ type: [ReceivedPdfReceiptDto] }) receipts: ReceivedPdfReceiptDto[];
  @ApiProperty() products: number;
}

@ApiSchema({ name: 'ReceivedPdfList' })
export class ReceivedPdfListDto {
  @ApiProperty({ type: [ReceivedPdfDto] }) data: ReceivedPdfDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor: string | null;
}
