import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

@ApiSchema({ name: 'StockOutPeakWindow' })
export class StockOutPeakWindowDto {
  @ApiProperty({ type: [Number], description: 'ISO weekdays, 1 = Monday' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(7)
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(7, { each: true })
  days: number[];
  @ApiProperty({ example: '17:00' }) @IsString() @Matches(TIME) from: string;
  @ApiProperty({ example: '20:00', description: 'Not included' })
  @IsString()
  @Matches(TIME)
  to: string;
}

@ApiSchema({ name: 'StockOutRulesRequest' })
export class StockOutRulesRequestDto {
  @ApiProperty({ type: [StockOutPeakWindowDto] })
  @IsArray()
  @ArrayMaxSize(12)
  @ValidateNested({ each: true })
  @Type(() => StockOutPeakWindowDto)
  peakWindows: StockOutPeakWindowDto[];
  @ApiProperty({ type: Number, nullable: true, description: 'Hours out before it is late' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(720)
  restockHours: number | null;
}

@ApiSchema({ name: 'StockOutRules' })
export class StockOutRulesDto {
  @ApiProperty() warehouseId: number;
  @ApiProperty() warehouseName: string;
  @ApiProperty({ type: [StockOutPeakWindowDto] }) peakWindows: StockOutPeakWindowDto[];
  @ApiProperty({ type: Number, nullable: true }) restockHours: number | null;
}

@ApiSchema({ name: 'StockOutStaff' })
export class StockOutStaffDto {
  @ApiProperty() id: number;
  @ApiProperty() fullName: string;
}

@ApiSchema({ name: 'StockOutChargeRequest' })
export class StockOutChargeRequestDto {
  @ApiProperty() @IsInt() @Min(1) warehouseId: number;
  @ApiProperty() @IsInt() @Min(1) productId: number;
  @ApiProperty({ description: 'outAt of the «Тасарсан бараа» row' }) @IsDateString() outAt: string;
  @ApiProperty({ type: [Number] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @IsInt({ each: true })
  @Min(1, { each: true })
  userIds: number[];
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string | null;
}

@ApiSchema({ name: 'StockOutChargeResult' })
export class StockOutChargeResultDto {
  @ApiProperty({ type: [Number], description: 'The new charges (people already charged skipped)' })
  ids: number[];
}

@ApiSchema({ name: 'StockOutOrderLine' })
export class StockOutOrderLineDto {
  @ApiProperty() @IsInt() @Min(1) productId: number;
  @ApiProperty({ example: '12', description: 'Base units' })
  @IsString()
  @Matches(/^\d{1,11}(\.\d{1,3})?$/)
  qty: string;
}

@ApiSchema({ name: 'StockOutOrderRequest' })
export class StockOutOrderRequestDto {
  @ApiProperty() @IsInt() @Min(1) warehouseId: number;
  @ApiProperty({ type: [StockOutOrderLineDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(1000)
  @ValidateNested({ each: true })
  @Type(() => StockOutOrderLineDto)
  lines: StockOutOrderLineDto[];
}

@ApiSchema({ name: 'StockOutOrderMade' })
export class StockOutOrderMadeDto {
  @ApiProperty() id: number;
  @ApiProperty({ type: String, nullable: true }) number: string | null;
  @ApiProperty() lines: number;
}

@ApiSchema({ name: 'StockOutOrderResult' })
export class StockOutOrderResultDto {
  @ApiProperty({ type: [StockOutOrderMadeDto] }) orders: StockOutOrderMadeDto[];
  @ApiProperty() alreadyOrdered: number;
  @ApiProperty() nothingFree: number;
  @ApiProperty() notSellable: number;
}

@ApiSchema({ name: 'HallSkipsRequest' })
export class HallSkipsRequestDto {
  @ApiProperty({ type: [Number] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(1000)
  @IsInt({ each: true })
  @Min(1, { each: true })
  productIds: number[];
  @ApiProperty({ description: 'True: no hall sells them; false: back on the list' })
  @IsBoolean()
  skip: boolean;
}

@ApiSchema({ name: 'HallSkipsResult' })
export class HallSkipsResultDto {
  @ApiProperty() changed: number;
}
