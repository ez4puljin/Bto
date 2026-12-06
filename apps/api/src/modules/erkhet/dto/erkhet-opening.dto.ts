import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import {
  ERKHET_OPENING_DIFF_STATES,
  ERKHET_OPENING_FAILURES,
  ERKHET_OPENING_REFUSALS,
  ERKHET_RUN_STATUSES,
  type ErkhetOpeningDiffState,
  type ErkhetOpeningFailure,
  type ErkhetOpeningRefusal,
  type ErkhetRunStatus,
} from '@tugeel/shared/erkhet';
import { IsBoolean, IsISO8601, IsOptional, Length } from 'class-validator';
import { ERKHET_RUN_TRIGGERS, type ErkhetRunTrigger } from '../schema';
import type {
  ErkhetOpeningOverview,
  ErkhetOpeningRun,
  OpeningStart,
} from '../services/erkhet-opening.service';

@ApiSchema({ name: 'ErkhetOpeningDiff' })
export class ErkhetOpeningDiffDto {
  @ApiProperty() account: string;
  @ApiProperty() accountName: string;
  @ApiProperty({ type: String, nullable: true }) partyCode: string | null;
  @ApiProperty({ type: String, nullable: true }) partyName: string | null;
  @ApiProperty({ description: "Erkhet's balance, debit − credit" }) erkhet: string;
  @ApiProperty({ description: "Bto's balance before the run, debit − credit" }) bto: string;
  @ApiProperty({ enum: ERKHET_OPENING_DIFF_STATES }) state: ErkhetOpeningDiffState;
}

@ApiSchema({ name: 'ErkhetOpeningSummary' })
export class ErkhetOpeningSummaryDto {
  @ApiProperty({ format: 'date' }) date: string;
  @ApiProperty() compared: number;
  @ApiProperty() agreed: number;
  @ApiProperty({ type: 'object', additionalProperties: { type: 'number' } })
  states: Partial<Record<ErkhetOpeningDiffState, number>>;

  @ApiProperty({ type: [String] }) documents: string[];
  @ApiProperty() corrected: string;
  @ApiProperty() erkhetImbalance: string;
  @ApiProperty({ type: [ErkhetOpeningDiffDto] }) diffs: ErkhetOpeningDiffDto[];
  @ApiProperty() truncated: boolean;
}

@ApiSchema({ name: 'ErkhetOpeningRun' })
export class ErkhetOpeningRunDto {
  @ApiProperty() id: number;
  @ApiProperty({ enum: ERKHET_RUN_STATUSES }) status: ErkhetRunStatus;
  @ApiProperty({ enum: ERKHET_RUN_TRIGGERS }) trigger: ErkhetRunTrigger;
  @ApiProperty({ format: 'date' }) openingDate: string;
  @ApiProperty() correct: boolean;
  @ApiProperty({ type: String, nullable: true }) startedBy: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) finishedAt: string | null;
  @ApiProperty({ enum: ERKHET_OPENING_FAILURES, nullable: true })
  failure: ErkhetOpeningFailure | null;

  @ApiProperty({ type: 'object', additionalProperties: { type: 'string' }, nullable: true })
  failureDetail: Record<string, string> | null;

  @ApiProperty({ type: ErkhetOpeningSummaryDto, nullable: true })
  summary: ErkhetOpeningSummaryDto | null;
}

@ApiSchema({ name: 'ErkhetOpeningOverview' })
export class ErkhetOpeningOverviewDto {
  @ApiProperty() configured: boolean;
  @ApiProperty({ type: String, format: 'date', nullable: true }) openingDate: string | null;
  @ApiProperty({ format: 'date' }) defaultDate: string;
  @ApiProperty({ description: "The night's run posts what differs" }) correct: boolean;
  @ApiProperty({ type: String, nullable: true }) poster: string | null;
  @ApiProperty() nightly: boolean;
  @ApiProperty({ type: ErkhetOpeningRunDto, nullable: true }) active: ErkhetOpeningRunDto | null;
  @ApiProperty({ type: ErkhetOpeningRunDto, nullable: true }) latest: ErkhetOpeningRunDto | null;
  @ApiProperty({ type: ErkhetOpeningRunDto, nullable: true }) failed: ErkhetOpeningRunDto | null;
}

@ApiSchema({ name: 'ErkhetOpeningStartRequest' })
export class StartErkhetOpeningRunDto {
  @ApiProperty({ description: 'Post what differs; false: only look' })
  @IsBoolean()
  correct: boolean;
}

@ApiSchema({ name: 'ErkhetOpeningStart' })
export class ErkhetOpeningStartDto {
  @ApiProperty() started: boolean;
  @ApiProperty({ enum: ERKHET_OPENING_REFUSALS, nullable: true })
  refusal: ErkhetOpeningRefusal | null;

  @ApiProperty({ type: ErkhetOpeningRunDto, nullable: true }) run: ErkhetOpeningRunDto | null;
}

@ApiSchema({ name: 'ErkhetOpeningSettingsUpdate' })
export class UpdateErkhetOpeningSettingsDto {
  @ApiPropertyOptional({ description: "The night's run posts what differs" })
  @IsOptional()
  @IsBoolean()
  correct?: boolean;

  @ApiPropertyOptional({ format: 'date' })
  @IsOptional()
  @IsISO8601({ strict: true })
  @Length(10, 10)
  openingDate?: string;
}

export function toOpeningRunDto(run: ErkhetOpeningRun): ErkhetOpeningRunDto {
  return {
    ...run,
    createdAt: run.createdAt.toISOString(),
    finishedAt: run.finishedAt?.toISOString() ?? null,
  };
}

export function toOpeningOverviewDto(overview: ErkhetOpeningOverview): ErkhetOpeningOverviewDto {
  return {
    ...overview,
    active: overview.active ? toOpeningRunDto(overview.active) : null,
    latest: overview.latest ? toOpeningRunDto(overview.latest) : null,
    failed: overview.failed ? toOpeningRunDto(overview.failed) : null,
  };
}

export function toOpeningStartDto(start: OpeningStart): ErkhetOpeningStartDto {
  return {
    started: start.started,
    refusal: start.refusal,
    run: start.run ? toOpeningRunDto(start.run) : null,
  };
}
