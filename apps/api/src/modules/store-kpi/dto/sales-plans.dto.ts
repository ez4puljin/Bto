import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import { PAYROLL_MONTH_PATTERN } from '@tugeel/shared/payroll';
import {
  SALES_PLAN_AMOUNT_PATTERN,
  SALES_PLAN_LIMITS,
  SALES_PLAN_MODES,
  SALES_PLAN_STATUSES,
  SALES_PLAN_UNITS,
  type SalesPlanMode,
  type SalesPlanStatus,
  type SalesPlanUnit,
} from '@tugeel/shared/pos';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { queryInteger } from '../../../common/pagination/page';
import { IsDateOnly } from '../../../common/validation/date-only';

const DATE = { type: String, format: 'date', example: '2026-12-26' };
const AMOUNT = { description: 'Money as text', example: '300000.00' };

export class SalesPlanMonthQueryDto {
  @ApiProperty({ example: '2026-12' }) @Matches(PAYROLL_MONTH_PATTERN) month: string;
}

export class SalesPlanSeriesQueryDto extends SalesPlanMonthQueryDto {
  @ApiProperty({ type: Number }) @Transform(queryInteger) @IsInt() @Min(1) tillId: number;
  @ApiPropertyOptional({ type: Number, description: 'One cashier of the till' })
  @IsOptional()
  @Transform(queryInteger)
  @IsInt()
  @Min(1)
  userId?: number;
  @ApiProperty({
    enum: SALES_PLAN_UNITS,
    enumName: 'SalesPlanUnit',
    description: 'The month by day, its year by month, or the years',
  })
  @IsIn(SALES_PLAN_UNITS)
  unit: SalesPlanUnit;
}

@ApiSchema({ name: 'SalesPlanChange' })
export class SalesPlanChangeDto {
  @ApiProperty({ format: 'date-time' }) at: string;
  @ApiProperty({ type: String, nullable: true }) byName: string | null;
  @ApiProperty(DATE) from: string;
  @ApiProperty(DATE) to: string;
  @ApiProperty(AMOUNT) amount: string;
  @ApiProperty({ enum: SALES_PLAN_STATUSES, enumName: 'SalesPlanStatus' }) status: SalesPlanStatus;
  @ApiProperty({ type: String, nullable: true }) reason: string | null;
}

@ApiSchema({ name: 'SalesPlan' })
export class SalesPlanDto {
  @ApiProperty() id: number;
  @ApiProperty(DATE) from: string;
  @ApiProperty(DATE) to: string;
  @ApiProperty(AMOUNT) amount: string;
  @ApiProperty({ enum: SALES_PLAN_STATUSES, enumName: 'SalesPlanStatus' }) status: SalesPlanStatus;
  @ApiProperty({ type: String, nullable: true }) approvedByName: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) approvedAt: string | null;
  @ApiProperty({ type: [SalesPlanChangeDto], description: 'What it said before, oldest first' })
  history: SalesPlanChangeDto[];
}

@ApiSchema({ name: 'SalesPlanEntry' })
export class SalesPlanEntryDto {
  @ApiProperty({ type: Number, nullable: true, description: 'Null: the whole till' })
  userId: number | null;
  @ApiProperty({ type: String, nullable: true }) name: string | null;
  @ApiProperty({ type: SalesPlanDto, nullable: true }) plan: SalesPlanDto | null;
  @ApiProperty({ ...DATE, description: 'The plan’s days, or those a new one would take' })
  from: string;
  @ApiProperty(DATE) to: string;
  @ApiProperty({ ...AMOUNT, description: 'Net sales in those days so far' }) actual: string;
  @ApiProperty({ type: String, nullable: true, description: 'Percent sold, rounded down' })
  percent: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'The past pace over those days' })
  suggested: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'Where the running plan ends' })
  forecast: string | null;
  @ApiProperty({ description: 'The plan’s days still to come, today with them' }) daysLeft: number;
  @ApiProperty({ type: String, nullable: true, description: 'What each day left must bring' })
  dailyNeeded: string | null;
}

@ApiSchema({ name: 'SalesPlanPosition' })
export class SalesPlanPositionDto {
  @ApiProperty() id: number;
  @ApiProperty() name: string;
}

@ApiSchema({ name: 'SalesPlanPlace' })
export class SalesPlanPlaceDto {
  @ApiProperty() tillId: number;
  @ApiProperty() code: string;
  @ApiProperty() name: string;
  @ApiProperty({
    enum: SALES_PLAN_MODES,
    enumName: 'SalesPlanMode',
    nullable: true,
    description: 'Null: the till has no plan',
  })
  mode: SalesPlanMode | null;
  @ApiProperty({ type: [SalesPlanPositionDto], description: 'Whose KPI the plan is' })
  positions: SalesPlanPositionDto[];
  @ApiProperty({ type: [SalesPlanEntryDto] }) entries: SalesPlanEntryDto[];
}

@ApiSchema({ name: 'SalesPlanMonth' })
export class SalesPlanMonthDto {
  @ApiProperty() month: string;
  @ApiProperty(DATE) today: string;
  @ApiProperty({ description: 'The month’s pay is approved: its plans no longer change' })
  locked: boolean;
  @ApiProperty({ type: [SalesPlanPlaceDto] }) places: SalesPlanPlaceDto[];
  @ApiProperty({ type: [SalesPlanPositionDto], description: 'Those a plan may be measured for' })
  positions: SalesPlanPositionDto[];
}

@ApiSchema({ name: 'SalesPlanRequest' })
export class SalesPlanRequestDto {
  @ApiProperty({ example: '2026-12' }) @Matches(PAYROLL_MONTH_PATTERN) month: string;
  @ApiProperty() @IsInt() @Min(1) tillId: number;
  @ApiPropertyOptional({ type: Number, nullable: true, description: 'The cashier, else the till' })
  @IsOptional()
  @IsInt()
  @Min(1)
  userId?: number | null;
  @ApiProperty(DATE) @IsDateOnly() from: string;
  @ApiProperty(DATE) @IsDateOnly() to: string;
  @ApiProperty(AMOUNT) @IsString() @Matches(SALES_PLAN_AMOUNT_PATTERN) amount: string;
  @ApiProperty({ enum: SALES_PLAN_STATUSES, enumName: 'SalesPlanStatus' })
  @IsIn(SALES_PLAN_STATUSES)
  status: SalesPlanStatus;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: SALES_PLAN_LIMITS.reason,
    description: 'Required when an approved plan changes',
  })
  @IsOptional()
  @IsString()
  @MaxLength(SALES_PLAN_LIMITS.reason)
  reason?: string | null;
}

@ApiSchema({ name: 'SalesPlanPlaceRequest' })
export class SalesPlanPlaceRequestDto {
  @ApiProperty() @IsInt() @Min(1) tillId: number;
  @ApiProperty({ enum: SALES_PLAN_MODES, enumName: 'SalesPlanMode', nullable: true })
  @IsOptional()
  @IsIn(SALES_PLAN_MODES)
  mode: SalesPlanMode | null;
  @ApiProperty({ type: [Number], description: 'The positions the plan is measured for' })
  @IsArray()
  @ArrayMaxSize(SALES_PLAN_LIMITS.positions)
  @IsInt({ each: true })
  @Min(1, { each: true })
  positionIds: number[];
}

@ApiSchema({ name: 'SalesPlanPlacesRequest' })
export class SalesPlanPlacesRequestDto {
  @ApiProperty({ type: [SalesPlanPlaceRequestDto], description: 'A till left out stays as it is' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(SALES_PLAN_LIMITS.places)
  @ValidateNested({ each: true })
  @Type(() => SalesPlanPlaceRequestDto)
  places: SalesPlanPlaceRequestDto[];
}

@ApiSchema({ name: 'SalesPlanPoint' })
export class SalesPlanPointDto {
  @ApiProperty({ description: '`YYYY-MM-DD`, `YYYY-MM` or `YYYY`' }) period: string;
  @ApiProperty(AMOUNT) net: string;
  @ApiProperty({ type: String, nullable: true, description: 'The period’s approved plan' })
  plan: string | null;
}
@ApiSchema({ name: 'SalesPlanSeries' })
export class SalesPlanSeriesDto {
  @ApiProperty({ type: [SalesPlanPointDto] }) points: SalesPlanPointDto[];
}
