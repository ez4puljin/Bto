import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import {
  ERKHET_OPENING_FAILURES,
  ERKHET_OPENING_REFUSALS,
  ERKHET_RUN_STATUSES,
  ERKHET_STOCK_DIFF_STATES,
  type ErkhetOpeningFailure,
  type ErkhetOpeningRefusal,
  type ErkhetRunStatus,
  type ErkhetStockDiffState,
} from '@tugeel/shared/erkhet';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import type { ErkhetStockRow } from '../schema';
import type {
  ErkhetStockOverview,
  ErkhetStockRun,
  StockStart,
} from '../services/erkhet-stock.service';

const queryBoolean = ({ value }: { value: unknown }) => {
  if (value === 'true' || value === true) return true;
  if (value === 'false' || value === false) return false;
  return value;
};

@ApiSchema({ name: 'ErkhetStockRow' })
export class ErkhetStockRowDto implements ErkhetStockRow {
  @ApiProperty({ description: "Erkhet's location code" }) location: string;
  @ApiProperty({ type: Number, nullable: true }) warehouseId: number | null;
  @ApiProperty({ type: [String] }) itemCodes: string[];
  @ApiProperty() itemName: string;
  @ApiProperty({ type: Number, nullable: true }) productId: number | null;
  @ApiProperty({ type: String, nullable: true }) sku: string | null;
  @ApiProperty({ type: String, nullable: true }) productName: string | null;
  @ApiProperty({ description: "Erkhet's closing count, base units" }) erkhet: string;
  @ApiProperty({ description: "Erkhet's closing amount" }) erkhetAmount: string;
  @ApiProperty({ description: "Bto's opening count, base units" }) bto: string;
  @ApiProperty({ description: 'Erkhet − Bto' }) diff: string;
  @ApiProperty({ enum: ERKHET_STOCK_DIFF_STATES }) state: ErkhetStockDiffState;
}

@ApiSchema({ name: 'ErkhetStockSummary' })
export class ErkhetStockSummaryDto {
  @ApiProperty({ format: 'date' }) date: string;
  @ApiProperty({ type: 'object', additionalProperties: { type: 'number' } })
  states: Partial<Record<ErkhetStockDiffState, number>>;

  @ApiProperty({ type: [String] }) documents: string[];
  @ApiProperty() truncated: boolean;
}

@ApiSchema({ name: 'ErkhetStockRun' })
export class ErkhetStockRunDto {
  @ApiProperty() id: number;
  @ApiProperty({ enum: ERKHET_RUN_STATUSES }) status: ErkhetRunStatus;
  @ApiProperty({ format: 'date' }) openingDate: string;
  @ApiProperty() correct: boolean;
  @ApiProperty({ type: String, nullable: true }) startedBy: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) finishedAt: string | null;
  @ApiProperty({ enum: ERKHET_OPENING_FAILURES, nullable: true })
  failure: ErkhetOpeningFailure | null;

  @ApiProperty({ type: 'object', additionalProperties: { type: 'string' }, nullable: true })
  failureDetail: Record<string, string> | null;

  @ApiProperty({ type: ErkhetStockSummaryDto, nullable: true })
  summary: ErkhetStockSummaryDto | null;
}

@ApiSchema({ name: 'ErkhetStockOverview' })
export class ErkhetStockOverviewDto {
  @ApiProperty() configured: boolean;
  @ApiProperty({ format: 'date' }) openingDate: string;
  @ApiProperty({ type: ErkhetStockRunDto, nullable: true }) active: ErkhetStockRunDto | null;
  @ApiProperty({ type: ErkhetStockRunDto, nullable: true }) latest: ErkhetStockRunDto | null;
  @ApiProperty({ type: ErkhetStockRunDto, nullable: true }) failed: ErkhetStockRunDto | null;
}

@ApiSchema({ name: 'ErkhetStockStartRequest' })
export class StartErkhetStockRunDto {
  @ApiProperty({ description: 'Correct the differing rows; false: only look' })
  @IsBoolean()
  correct: boolean;
}

@ApiSchema({ name: 'ErkhetStockStart' })
export class ErkhetStockStartDto {
  @ApiProperty() started: boolean;
  @ApiProperty({ enum: ERKHET_OPENING_REFUSALS, nullable: true })
  refusal: ErkhetOpeningRefusal | null;

  @ApiProperty({ type: ErkhetStockRunDto, nullable: true }) run: ErkhetStockRunDto | null;
}

export class ErkhetStockRowsQueryDto {
  @ApiPropertyOptional({ description: 'true: only rows that differ' })
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean()
  differs?: boolean;

  @ApiPropertyOptional({ description: "Erkhet's location code" })
  @IsOptional()
  @IsString()
  @Matches(/^\d{1,4}$/)
  location?: string;

  @ApiPropertyOptional({ enum: ERKHET_STOCK_DIFF_STATES })
  @IsOptional()
  @IsIn(ERKHET_STOCK_DIFF_STATES)
  state?: ErkhetStockDiffState;

  @ApiPropertyOptional({ description: 'A code or a part of a name' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  @ApiPropertyOptional({ minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 500 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  limit?: number;
}

@ApiSchema({ name: 'ErkhetStockRowsPage' })
export class ErkhetStockRowsPageDto {
  @ApiProperty({ type: Number, nullable: true, description: 'The run the rows come from' })
  runId: number | null;

  @ApiProperty() total: number;
  @ApiProperty({ type: [ErkhetStockRowDto] }) data: ErkhetStockRowDto[];
}

export function toStockRunDto(run: ErkhetStockRun): ErkhetStockRunDto {
  return {
    ...run,
    createdAt: run.createdAt.toISOString(),
    finishedAt: run.finishedAt?.toISOString() ?? null,
  };
}

export function toStockOverviewDto(overview: ErkhetStockOverview): ErkhetStockOverviewDto {
  return {
    ...overview,
    active: overview.active ? toStockRunDto(overview.active) : null,
    latest: overview.latest ? toStockRunDto(overview.latest) : null,
    failed: overview.failed ? toStockRunDto(overview.failed) : null,
  };
}

export function toStockStartDto(start: StockStart): ErkhetStockStartDto {
  return {
    started: start.started,
    refusal: start.refusal,
    run: start.run ? toStockRunDto(start.run) : null,
  };
}
