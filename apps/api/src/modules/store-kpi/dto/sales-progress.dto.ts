import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import {
  SALES_PLAN_MODES,
  SALES_PROGRESS_PERIODS,
  SALES_PROGRESS_STATES,
  type SalesPlanMode,
  type SalesProgressPeriod,
  type SalesProgressState,
} from '@tugeel/shared/pos';
import { Transform } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Min } from 'class-validator';
import { queryInteger } from '../../../common/pagination/page';

const DATE = { type: String, format: 'date', example: '2026-12-26' };
const AMOUNT = { description: 'Money as text', example: '300000.00' };
const MAYBE = { type: String, nullable: true };

export class SalesProgressQueryDto {
  @ApiProperty({
    enum: SALES_PROGRESS_PERIODS,
    enumName: 'SalesProgressPeriod',
    description: 'WEEK: the last seven days with today',
  })
  @IsIn(SALES_PROGRESS_PERIODS)
  period: SalesProgressPeriod;
}

export class SalesProgressProductsQueryDto extends SalesProgressQueryDto {
  @ApiPropertyOptional({ type: Number, description: 'One till; every till without it' })
  @IsOptional()
  @Transform(queryInteger)
  @IsInt()
  @Min(1)
  tillId?: number;
}

@ApiSchema({ name: 'SalesProgressStatus' })
export class SalesProgressStatusDto {
  @ApiProperty({ description: 'A till’s plan concerns the caller: the staff app shows the screen' })
  concerned: boolean;
}

@ApiSchema({ name: 'SalesProgressEntry' })
export class SalesProgressEntryDto {
  @ApiProperty({ type: Number, nullable: true, description: 'Null: the whole till' })
  userId: number | null;
  @ApiProperty(MAYBE) name: string | null;
  @ApiProperty({ description: 'The caller’s own plan' }) mine: boolean;
  @ApiProperty(DATE) from: string;
  @ApiProperty(DATE) to: string;
  @ApiProperty({ ...MAYBE, description: 'The approved plan' }) plan: string | null;
  @ApiProperty(AMOUNT) actual: string;
  @ApiProperty({ ...MAYBE, description: 'Percent sold, rounded down' }) percent: string | null;
  @ApiProperty({
    enum: SALES_PROGRESS_STATES,
    enumName: 'SalesProgressState',
    nullable: true,
  })
  state: SalesProgressState | null;
  @ApiProperty({ ...MAYBE, description: 'What the days already over should have brought' })
  expected: string | null;
  @ApiProperty({ ...MAYBE, description: 'Today’s sales while the plan runs' })
  today: string | null;
  @ApiProperty({ ...MAYBE, description: 'What today must bring to stay on the plan' })
  todayNeeded: string | null;
  @ApiProperty({ description: 'The plan’s days still to come, today with them' }) daysLeft: number;
  @ApiProperty({ ...MAYBE, description: 'Where the plan ends at the past pace' })
  forecast: string | null;
}

@ApiSchema({ name: 'SalesProgressTotal' })
export class SalesProgressTotalDto {
  @ApiProperty(AMOUNT) plan: string;
  @ApiProperty(AMOUNT) actual: string;
  @ApiProperty() percent: string;
}

@ApiSchema({ name: 'SalesProgressPlace' })
export class SalesProgressPlaceDto {
  @ApiProperty() tillId: number;
  @ApiProperty() name: string;
  @ApiProperty({ enum: SALES_PLAN_MODES, enumName: 'SalesPlanMode' }) mode: SalesPlanMode;
  @ApiProperty({ description: 'The caller’s KPI reads this till’s plan' }) mine: boolean;
  @ApiProperty({
    type: SalesProgressTotalDto,
    nullable: true,
    description: 'A till planned by cashier: their plans together',
  })
  total: SalesProgressTotalDto | null;
  @ApiProperty({ type: [SalesProgressEntryDto] }) entries: SalesProgressEntryDto[];
}

@ApiSchema({ name: 'SalesProgressCashier' })
export class SalesProgressCashierDto {
  @ApiProperty() userId: number;
  @ApiProperty() name: string;
  @ApiProperty({ description: '«Ахлах касс»: holds `pos.approval.codes`' }) senior: boolean;
  @ApiProperty({ description: 'The caller' }) mine: boolean;
  @ApiProperty(AMOUNT) net: string;
}

@ApiSchema({ name: 'SalesProgressTill' })
export class SalesProgressTillDto {
  @ApiProperty() tillId: number;
  @ApiProperty() name: string;
  @ApiProperty(AMOUNT) net: string;
  @ApiProperty({ type: [String], description: 'Net sales by point' }) nets: string[];
  @ApiProperty({
    type: [SalesProgressCashierDto],
    description: 'Whoever sold there in the period, the most first',
  })
  cashiers: SalesProgressCashierDto[];
}

@ApiSchema({ name: 'SalesProgress' })
export class SalesProgressDto {
  @ApiProperty({ type: String, format: 'date-time' }) at: Date;
  @ApiProperty({ enum: SALES_PROGRESS_PERIODS, enumName: 'SalesProgressPeriod' })
  period: SalesProgressPeriod;
  @ApiProperty(DATE) from: string;
  @ApiProperty(DATE) to: string;
  @ApiProperty({ example: '2026-12', description: 'The month whose plans are shown' })
  month: string;
  @ApiProperty({ type: [SalesProgressPlaceDto] }) places: SalesProgressPlaceDto[];
  @ApiProperty({ type: [String], description: 'Hours `00`–`23` for TODAY, else days' })
  points: string[];
  @ApiProperty({ type: [SalesProgressTillDto] }) tills: SalesProgressTillDto[];
}

@ApiSchema({ name: 'SalesProgressProduct' })
export class SalesProgressProductDto {
  @ApiProperty() productId: number;
  @ApiProperty() sku: string;
  @ApiProperty() name: string;
  @ApiProperty({ description: 'The base unit `qty` counts in' }) uomName: string;
  @ApiProperty(MAYBE) thumbUrl: string | null;
  @ApiProperty({ example: '12.000' }) qty: string;
  @ApiProperty(AMOUNT) net: string;
}

@ApiSchema({ name: 'SalesProgressProducts' })
export class SalesProgressProductsDto {
  @ApiProperty(DATE) from: string;
  @ApiProperty(DATE) to: string;
  @ApiProperty({ type: [SalesProgressProductDto], description: 'What brought the most money' })
  byAmount: SalesProgressProductDto[];
  @ApiProperty({ type: [SalesProgressProductDto], description: 'What went in the largest count' })
  byQty: SalesProgressProductDto[];
}
