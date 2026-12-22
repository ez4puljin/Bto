import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import { PAYROLL_AMOUNT_PATTERN, PAYROLL_MONTH_PATTERN } from '@tugeel/shared/payroll';
import {
  STOCK_DECISION_KINDS,
  STOCK_DECISION_LIMITS as LIMITS,
  type StockDecisionKind,
} from '@tugeel/shared/pos';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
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
import { queryBoolean, queryInteger } from '../../../common/pagination/page';

const AMOUNT = { description: 'Money as text', example: '15000.00' };
const QTY = { description: 'Base units', example: '12.000' };
const KIND = { enum: STOCK_DECISION_KINDS, enumName: 'StockDecisionKind' };

@ApiSchema({ name: 'StockDecisionItem' })
export class StockDecisionItemDto {
  @ApiProperty() @IsInt() @Min(1) warehouseId: number;
  @ApiProperty() @IsInt() @Min(1) productId: number;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'OUTAGE: outAt of the «Тасарсан бараа» row, as it was given',
  })
  @IsOptional()
  @IsDateString()
  outAt?: string | null;
}

@ApiSchema({ name: 'StockChargeInput' })
export class StockChargeInputDto {
  @ApiProperty() @IsInt() @Min(1) userId: number;
  @ApiProperty(AMOUNT) @IsString() @Matches(PAYROLL_AMOUNT_PATTERN) amount: string;
}

@ApiSchema({ name: 'StockDecisionRequest' })
export class StockDecisionRequestDto {
  @ApiProperty(KIND) @IsIn(STOCK_DECISION_KINDS) kind: StockDecisionKind;
  @ApiProperty({ type: [StockDecisionItemDto], description: 'One, when somebody is charged' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(LIMITS.maxItems)
  @ValidateNested({ each: true })
  @Type(() => StockDecisionItemDto)
  items: StockDecisionItemDto[];
  @ApiProperty({ type: [StockChargeInputDto], description: 'Empty: nobody is liable' })
  @IsArray()
  @ArrayMaxSize(LIMITS.maxPeople)
  @ValidateNested({ each: true })
  @Type(() => StockChargeInputDto)
  charges: StockChargeInputDto[];
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: LIMITS.maxNote })
  @IsOptional()
  @IsString()
  @MaxLength(LIMITS.maxNote)
  note?: string | null;
}

@ApiSchema({ name: 'StockDecisionResult' })
export class StockDecisionResultDto {
  @ApiProperty({ description: 'Already decided, or no longer standing' }) skipped: number;
}

@ApiSchema({ name: 'StockLiablePerson' })
export class StockLiablePersonDto {
  @ApiProperty() userId: number;
  @ApiProperty() fullName: string;
  @ApiProperty({ type: String, nullable: true }) position: string | null;
  @ApiProperty({ ...AMOUNT, description: 'What of the stock KPI this month’s decisions can take' })
  atStake: string;
  @ApiProperty({ ...AMOUNT, description: 'Charged by this month’s decisions' }) charged: string;
}

export class StockDecisionMonthQueryDto {
  @ApiProperty({ example: '2026-12' }) @Matches(PAYROLL_MONTH_PATTERN) month: string;
  @ApiPropertyOptional({ description: 'False: also those nobody answers for', default: true })
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean()
  charged?: boolean;
}

@ApiSchema({ name: 'StockDecisionFacts' })
export class StockDecisionFactsDto {
  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  backAt?: string | null;
  @ApiPropertyOptional(QTY) onHand?: string;
  @ApiPropertyOptional(QTY) soldPerDay?: string;
  @ApiPropertyOptional(QTY) excess?: string;
  @ApiPropertyOptional(AMOUNT) amount?: string;
}

@ApiSchema({ name: 'StockCharge' })
export class StockChargeDto {
  @ApiProperty() userId: number;
  @ApiProperty() name: string;
  @ApiProperty(AMOUNT) amount: string;
}

@ApiSchema({ name: 'StockDecision' })
export class StockDecisionDto {
  @ApiProperty() id: number;
  @ApiProperty(KIND) kind: StockDecisionKind;
  @ApiProperty() warehouseId: number;
  @ApiProperty() warehouseName: string;
  @ApiProperty() productId: number;
  @ApiProperty() sku: string;
  @ApiProperty() productName: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) outAt: string | null;
  @ApiProperty({ type: StockDecisionFactsDto }) facts: StockDecisionFactsDto;
  @ApiProperty({ type: String, nullable: true }) note: string | null;
  @ApiProperty({ type: String, nullable: true }) decidedByName: string | null;
  @ApiProperty({ format: 'date-time' }) decidedAt: string;
  @ApiProperty({ type: [StockChargeDto], description: 'Empty: nobody was liable' })
  charges: StockChargeDto[];
}

export class MyStockChargesQueryDto {
  @ApiProperty({ example: '2026-12' }) @Matches(PAYROLL_MONTH_PATTERN) month: string;
}

/** One charge as the person charged reads it: nobody else's name or amount. */
@ApiSchema({ name: 'MyStockCharge' })
export class MyStockChargeDto {
  @ApiProperty({ description: 'The decision' }) id: number;
  @ApiProperty(KIND) kind: StockDecisionKind;
  @ApiProperty() warehouseName: string;
  @ApiProperty() productName: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) outAt: string | null;
  @ApiProperty({ type: String, nullable: true }) note: string | null;
  @ApiProperty(AMOUNT) amount: string;
  @ApiProperty({ type: String, nullable: true }) decidedByName: string | null;
  @ApiProperty({ format: 'date-time' }) decidedAt: string;
}

@ApiSchema({ name: 'StockChargedPerson' })
export class StockChargedPersonDto {
  @ApiProperty() userId: number;
  @ApiProperty() name: string;
  @ApiProperty() count: number;
  @ApiProperty(AMOUNT) total: string;
}

@ApiSchema({ name: 'StockDecisionMonth' })
export class StockDecisionMonthDto {
  @ApiProperty({ example: '2026-12' }) month: string;
  @ApiProperty({ description: 'The month’s pay is approved' }) locked: boolean;
  @ApiProperty({ type: [StockDecisionDto] }) rows: StockDecisionDto[];
  @ApiProperty({ type: [StockChargedPersonDto] }) people: StockChargedPersonDto[];
}

export class OverstockQueryDto {
  @ApiPropertyOptional({ type: Number })
  @IsOptional()
  @Transform(queryInteger)
  @IsInt()
  @Min(1)
  warehouseId?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) q?: string;
  @ApiPropertyOptional({ description: 'True: those already decided, not those waiting' })
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean()
  decided?: boolean;
  @ApiPropertyOptional({ type: Number, description: 'nextOffset of the previous page' })
  @IsOptional()
  @Transform(queryInteger)
  @IsInt()
  @Min(0)
  offset?: number;
  @ApiPropertyOptional({ type: Number, minimum: 1, maximum: 500, default: 200 })
  @IsOptional()
  @Transform(queryInteger)
  @IsInt()
  @Min(1)
  @Max(500)
  limit?: number;
}

@ApiSchema({ name: 'OverstockRow' })
export class OverstockRowDto {
  @ApiProperty() warehouseId: number;
  @ApiProperty() warehouseName: string;
  @ApiProperty() productId: number;
  @ApiProperty() sku: string;
  @ApiProperty() name: string;
  @ApiProperty({ type: String, nullable: true }) unit: string | null;
  @ApiProperty(QTY) onHand: string;
  @ApiProperty({ ...QTY, description: 'Sold a day, over the last 30 or since it came' })
  soldPerDay: string;
  @ApiProperty({ type: Number, nullable: true, description: 'Null: nothing sold' })
  daysLeft: number | null;
  @ApiProperty({ ...QTY, description: 'More than 60 days sell' }) excess: string;
  @ApiProperty({ type: String, nullable: true, description: 'The excess at the warehouse price' })
  amount: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) arrivedAt: string | null;
  @ApiProperty({ type: Number, nullable: true }) decisionId: number | null;
  @ApiProperty({ type: String, nullable: true }) decidedByName: string | null;
  @ApiProperty({ type: [String], description: 'Who answers for it' }) charged: string[];
}

@ApiSchema({ name: 'OverstockHall' })
export class OverstockHallDto {
  @ApiProperty() warehouseId: number;
  @ApiProperty() warehouseName: string;
  @ApiProperty() count: number;
  @ApiProperty(AMOUNT) amount: string;
}

@ApiSchema({ name: 'OverstockReport' })
export class OverstockReportDto {
  @ApiProperty({ type: [OverstockRowDto] }) rows: OverstockRowDto[];
  @ApiProperty({ type: Number, nullable: true }) nextOffset: number | null;
  @ApiProperty({ type: [OverstockHallDto] }) halls: OverstockHallDto[];
}
