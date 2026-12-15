import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import { CONVERSION_LIMITS, CONVERSION_STATUSES, type ConversionStatus } from '@tugeel/shared/pos';
import { AUTO_ORDER_REASONS, type AutoOrderReason, STOCK_OUT_DAYS } from '@tugeel/shared/sales';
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
  ValidateNested,
} from 'class-validator';
import { PageQueryDto } from '../../../common/pagination/page';

// The supermarket's conversions (ADR-0309).

/** Up to 11 whole digits and 3 decimals, as the quantity columns hold. */
const QTY = /^\d{1,11}(\.\d{1,3})?$/;
const trimmed = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() || null : value;

@ApiSchema({ name: 'PosConversionLocation' })
export class ConversionLocationDto {
  @ApiProperty() warehouseId: number;
  @ApiProperty() warehouseName: string;
  @ApiProperty() pipelineId: number;
  @ApiProperty() pipelineName: string;
  @ApiProperty() stageId: number;
  @ApiProperty() stageName: string;
  @ApiProperty() customerId: number;
  @ApiProperty() customerName: string;
  @ApiProperty({ description: 'ADR-0330: the hall orders by itself from its minimums' })
  autoMin: boolean;
  @ApiProperty({ description: 'ADR-0361: the hall orders by itself what sold and ran out' })
  autoStockOut: boolean;
  @ApiProperty({ description: 'ADR-0361: how far back a till sale makes a product «sold here»' })
  stockOutDays: number;
}

@ApiSchema({ name: 'PosConversionOptionStage' })
export class ConversionOptionStageDto {
  @ApiProperty() id: number;
  @ApiProperty() name: string;
  @ApiProperty() action: string;
}

@ApiSchema({ name: 'PosConversionOptionPipeline' })
export class ConversionOptionPipelineDto {
  @ApiProperty() id: number;
  @ApiProperty() name: string;
  @ApiProperty({ description: 'The STORE warehouse its transfer stage fills' }) warehouseId: number;
  @ApiProperty({ type: [ConversionOptionStageDto] }) stages: ConversionOptionStageDto[];
}

@ApiSchema({ name: 'PosConversionOptionWarehouse' })
export class ConversionOptionWarehouseDto {
  @ApiProperty() id: number;
  @ApiProperty() name: string;
}

@ApiSchema({ name: 'PosConversionSettings' })
export class ConversionSettingsDto {
  @ApiProperty({ type: [ConversionLocationDto] }) locations: ConversionLocationDto[];
  @ApiProperty({ type: [ConversionOptionWarehouseDto] }) warehouses: ConversionOptionWarehouseDto[];
  @ApiProperty({ type: [ConversionOptionPipelineDto] }) pipelines: ConversionOptionPipelineDto[];
}

@ApiSchema({ name: 'PosConversionLocationRequest' })
export class ConversionLocationRequestDto {
  @ApiProperty() @IsInt() @Min(1) pipelineId: number;
  @ApiProperty() @IsInt() @Min(1) stageId: number;
  @ApiProperty() @IsInt() @Min(1) customerId: number;
  @ApiPropertyOptional({ description: 'ADR-0330; absent: kept' })
  @IsOptional()
  @IsBoolean()
  autoMin?: boolean;
  @ApiPropertyOptional({ description: 'ADR-0361; absent: kept (off for a new hall)' })
  @IsOptional()
  @IsBoolean()
  autoStockOut?: boolean;
  @ApiPropertyOptional({
    description: 'ADR-0361: days; absent: kept (30 for a new hall)',
    minimum: STOCK_OUT_DAYS.min,
    maximum: STOCK_OUT_DAYS.max,
  })
  @IsOptional()
  @IsInt()
  @Min(STOCK_OUT_DAYS.min)
  @Max(STOCK_OUT_DAYS.max)
  stockOutDays?: number;
}

@ApiSchema({ name: 'PosConversionOrderLineRequest' })
export class ConversionOrderLineRequestDto {
  @ApiProperty() @IsInt() @Min(1) productUnitId: number;
  @ApiProperty({ example: '2', description: 'In the unit' }) @IsString() @Matches(QTY) qty: string;
}

@ApiSchema({ name: 'PosConversionCreateRequest' })
export class ConversionCreateRequestDto {
  @ApiProperty({ description: 'The hall (STORE warehouse) that orders and converts' })
  @IsInt()
  @Min(1)
  warehouseId: number;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: CONVERSION_LIMITS.maxNote })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(CONVERSION_LIMITS.maxNote)
  note?: string | null;

  @ApiProperty({ type: [ConversionOrderLineRequestDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(CONVERSION_LIMITS.maxLines)
  @ValidateNested({ each: true })
  @Type(() => ConversionOrderLineRequestDto)
  lines: ConversionOrderLineRequestDto[];
}

@ApiSchema({ name: 'PosConversionOutputRequest' })
export class ConversionOutputRequestDto {
  @ApiProperty() @IsInt() @Min(1) productId: number;
  @ApiProperty({ example: '50', description: 'In the base unit' })
  @IsString()
  @Matches(QTY)
  qty: string;
}

@ApiSchema({ name: 'PosConversionGroupRequest' })
export class ConversionGroupRequestDto {
  @ApiProperty({ type: [Number], description: 'The ordered goods it uses' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(CONVERSION_LIMITS.maxLines)
  @IsInt({ each: true })
  @Min(1, { each: true })
  productIds: number[];

  @ApiProperty({ type: [ConversionOutputRequestDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(CONVERSION_LIMITS.maxOutputs)
  @ValidateNested({ each: true })
  @Type(() => ConversionOutputRequestDto)
  outputs: ConversionOutputRequestDto[];
}

@ApiSchema({ name: 'PosConversionGroupsRequest' })
export class ConversionGroupsRequestDto {
  @ApiProperty({ type: [ConversionGroupRequestDto] })
  @IsArray()
  @ArrayMaxSize(CONVERSION_LIMITS.maxGroups)
  @ValidateNested({ each: true })
  @Type(() => ConversionGroupRequestDto)
  groups: ConversionGroupRequestDto[];
}

@ApiSchema({ name: 'PosConversionListQuery' })
export class ConversionListQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ enum: CONVERSION_STATUSES })
  @IsOptional()
  @IsIn(CONVERSION_STATUSES)
  status?: ConversionStatus;

  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) warehouseId?: number;
}

@ApiSchema({ name: 'PosConversion' })
export class ConversionDto {
  @ApiProperty() id: number;
  @ApiProperty({ type: String, nullable: true }) number: string | null;
  @ApiProperty({ enum: CONVERSION_STATUSES }) status: ConversionStatus;
  @ApiProperty() warehouseId: number;
  @ApiProperty() warehouseName: string;
  @ApiProperty() salesOrderId: number;
  @ApiProperty({ type: String, nullable: true }) orderNumber: string | null;
  @ApiProperty() orderStatus: string;
  @ApiProperty({ type: String, nullable: true }) stageName: string | null;
  @ApiProperty() productCount: number;
  @ApiProperty() convertedCount: number;
  @ApiProperty({ type: String, nullable: true }) createdByName: string | null;
  @ApiProperty() createdAt: string;
  @ApiProperty({ type: String, nullable: true }) postedAt: string | null;
}

@ApiSchema({ name: 'PosConversionPage' })
export class ConversionPageDto {
  @ApiProperty({ type: [ConversionDto] }) data: ConversionDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor: string | null;
}

@ApiSchema({ name: 'PosConversionInput' })
export class ConversionInputDto {
  @ApiProperty() productId: number;
  @ApiProperty() sku: string;
  @ApiProperty() name: string;
  @ApiProperty() unitName: string;
  @ApiProperty({ type: String, nullable: true, description: 'First ordered, base unit' })
  orderedQty: string | null;
  @ApiProperty({ description: 'Delivered, else picked, else ordered; base unit' }) qty: string;
  @ApiProperty({ type: String, nullable: true, description: "The hall's price of one base unit" })
  price: string | null;
  @ApiProperty({ type: Number, nullable: true }) groupId: number | null;
  @ApiProperty({ type: String, nullable: true }) postedQty: string | null;
  @ApiProperty({ type: String, nullable: true }) unitCost: string | null;
}

@ApiSchema({ name: 'PosConversionOutput' })
export class ConversionOutputDto {
  @ApiProperty() id: number;
  @ApiProperty() productId: number;
  @ApiProperty() sku: string;
  @ApiProperty() name: string;
  @ApiProperty() unitName: string;
  @ApiProperty() qty: string;
  @ApiProperty({ type: String, nullable: true }) price: string | null;
  @ApiProperty({ type: String, nullable: true }) unitCost: string | null;
}

@ApiSchema({ name: 'PosConversionGroup' })
export class ConversionGroupDto {
  @ApiProperty() id: number;
  @ApiProperty({ type: [Number] }) productIds: number[];
  @ApiProperty({ type: [ConversionOutputDto] }) outputs: ConversionOutputDto[];
}

@ApiSchema({ name: 'PosConversionBalance' })
export class ConversionBalanceDto {
  @ApiProperty() ordered: string;
  @ApiProperty() converted: string;
  @ApiProperty() produced: string;
  @ApiProperty() difference: string;
}

@ApiSchema({ name: 'PosConversionDetail' })
export class ConversionDetailDto extends ConversionDto {
  @ApiProperty({ type: String, nullable: true }) note: string | null;
  @ApiProperty({ type: String, nullable: true }) postedByName: string | null;
  @ApiProperty({ type: String, nullable: true }) cancelledAt: string | null;
  @ApiProperty({ description: 'The goods reached the hall' }) arrived: boolean;
  @ApiProperty() updatedAt: string;
  @ApiProperty({ type: [ConversionInputDto] }) inputs: ConversionInputDto[];
  @ApiProperty({ type: [ConversionGroupDto] }) groups: ConversionGroupDto[];
  @ApiProperty({ type: ConversionBalanceDto }) balance: ConversionBalanceDto;
}

@ApiSchema({ name: 'PosHallMinOrder' })
export class HallMinOrderDto {
  @ApiProperty() id: number;
  @ApiProperty({ type: String, nullable: true }) number: string | null;
  @ApiProperty() lines: number;
  @ApiProperty({ enum: AUTO_ORDER_REASONS, enumName: 'AutoOrderReason' })
  reason: AutoOrderReason;
}

/** What one hall's automatic order check did (ADR-0330, ADR-0361). */
@ApiSchema({ name: 'PosHallMinResult' })
export class HallMinResultDto {
  @ApiProperty() warehouseId: number;
  @ApiProperty({ description: 'Products at or below their minimum here' }) low: number;
  @ApiProperty({ description: 'Of them, already on an open order of the hall' })
  alreadyOrdered: number;
  @ApiProperty({ description: 'Of them, nothing free in their home warehouse' })
  nothingFree: number;
  @ApiProperty({ description: 'Of them, not on sale' }) notSellable: number;
  @ApiProperty({ description: 'ADR-0361: sold here within the window, no minimum, none left' })
  soldOut: number;
  @ApiProperty({ description: 'Of them, already on an open order of the hall' })
  soldOutAlreadyOrdered: number;
  @ApiProperty({ description: 'Of them, nothing free in their home warehouse' })
  soldOutNothingFree: number;
  @ApiProperty({ description: 'Of them, not on sale' }) soldOutNotSellable: number;
  @ApiProperty({ type: [HallMinOrderDto] }) orders: HallMinOrderDto[];
  @ApiProperty({ type: String, nullable: true, description: 'A refusal code' })
  error: string | null;
}
