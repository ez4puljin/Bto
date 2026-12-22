import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import {
  KPI_RATED_FREQUENCIES,
  KPI_RATING_LIMITS,
  KPI_RATING_OUTCOMES,
  type KpiRatedFrequency,
  type KpiRatingOutcome,
  PAYROLL_MONTH_PATTERN,
} from '@tugeel/shared/payroll';
import { Type } from 'class-transformer';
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
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { IsDateOnly } from '../../../common/validation/date-only';

const DATE = { type: String, format: 'date', example: '2026-12-26' };

export class PayrollRatingsQueryDto {
  @ApiProperty({ example: '2026-12' }) @Matches(PAYROLL_MONTH_PATTERN) month: string;
}

@ApiSchema({ name: 'PayrollRatingsStatus' })
export class PayrollRatingsStatusDto {
  @ApiProperty({ description: 'The caller rates someone’s KPI item' }) evaluator: boolean;
  @ApiProperty({ description: 'Ratings waiting for the caller, this month and the last' })
  pending: number;
}

@ApiSchema({ name: 'PayrollRatingPhoto' })
export class PayrollRatingPhotoDto {
  @ApiProperty() id: number;
  @ApiProperty({ type: String, nullable: true }) url: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) takenAt: string;
}

@ApiSchema({ name: 'PayrollRatingChange' })
export class PayrollRatingChangeDto {
  @ApiProperty({ enum: KPI_RATING_OUTCOMES, enumName: 'KpiRatingOutcome' })
  outcome: KpiRatingOutcome;
  @ApiProperty({ type: String, nullable: true }) comment: string | null;
  @ApiProperty({ type: String, nullable: true }) byName: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) at: string;
}

@ApiSchema({ name: 'PayrollRating' })
export class PayrollRatingDto {
  @ApiProperty() id: number;
  @ApiProperty() userId: number;
  @ApiProperty() itemKey: string;
  @ApiProperty(DATE) date: string;
  @ApiProperty({ enum: KPI_RATING_OUTCOMES, enumName: 'KpiRatingOutcome' })
  outcome: KpiRatingOutcome;
  @ApiProperty({ type: String, nullable: true }) comment: string | null;
  @ApiProperty({ type: String, nullable: true }) ratedByName: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) ratedAt: string;
  @ApiProperty({ type: [PayrollRatingPhotoDto] }) photos: PayrollRatingPhotoDto[];
  @ApiProperty({ type: [PayrollRatingChangeDto], description: 'Earlier states, oldest first' })
  history: PayrollRatingChangeDto[];
}

@ApiSchema({ name: 'PayrollRatingEntry' })
export class PayrollRatingEntryDto {
  @ApiProperty() userId: number;
  @ApiProperty() fullName: string;
  @ApiProperty() positionId: number;
  @ApiProperty() position: string;
  @ApiProperty() itemKey: string;
  @ApiProperty() itemName: string;
  @ApiProperty({ enum: KPI_RATED_FREQUENCIES, enumName: 'KpiRatedFrequency' })
  frequency: KpiRatedFrequency;
  @ApiProperty({ type: Number, nullable: true }) evaluatorUserId: number | null;
  @ApiProperty({ type: String, nullable: true }) evaluatorName: string | null;
  @ApiProperty({ ...DATE, description: 'The day rated on: the day, or the week’s Saturday' })
  date: string;
  @ApiProperty({ ...DATE, description: 'The first day the period covers' }) from: string;
  @ApiProperty({ description: 'Punched in during the period, or not tracked' }) worked: boolean;
  @ApiProperty({ description: 'Worked and not rated yet' }) due: boolean;
  @ApiProperty({ type: PayrollRatingDto, nullable: true }) rating: PayrollRatingDto | null;
}

@ApiSchema({ name: 'PayrollRatingsMonth' })
export class PayrollRatingsMonthDto {
  @ApiProperty({ example: '2026-12' }) month: string;
  @ApiProperty(DATE) today: string;
  @ApiProperty({
    ...DATE,
    nullable: true,
    description: 'KPI results are counted from this day; the days before are earned whole',
  })
  kpiFrom: string | null;
  @ApiProperty({ description: 'The month’s payroll is approved' }) closed: boolean;
  @ApiProperty() pending: number;
  @ApiProperty({ type: [PayrollRatingEntryDto] }) entries: PayrollRatingEntryDto[];
}

@ApiSchema({ name: 'PayrollRatingEntryRequest' })
export class PayrollRatingEntryRequestDto {
  @ApiProperty() @IsInt() @Min(1) userId: number;
  @ApiProperty() @IsString() @MaxLength(64) itemKey: string;
  @ApiProperty(DATE) @IsDateOnly() date: string;
  @ApiProperty({ enum: KPI_RATING_OUTCOMES, enumName: 'KpiRatingOutcome' })
  @IsIn(KPI_RATING_OUTCOMES)
  outcome: KpiRatingOutcome;
  @ApiPropertyOptional({ type: String, nullable: true, description: 'Required for FAIR and POOR' })
  @IsOptional()
  @IsString()
  @MaxLength(KPI_RATING_LIMITS.maxComment)
  comment?: string | null;
  @ApiPropertyOptional({ type: [Number], description: 'Photos of the caller not on a rating yet' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(KPI_RATING_LIMITS.maxPhotos)
  @IsInt({ each: true })
  @Min(1, { each: true })
  photoIds?: number[];
}

@ApiSchema({ name: 'PayrollRatingsRequest' })
export class PayrollRatingsRequestDto {
  @ApiProperty({ type: [PayrollRatingEntryRequestDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(KPI_RATING_LIMITS.maxBatch)
  @ValidateNested({ each: true })
  @Type(() => PayrollRatingEntryRequestDto)
  ratings: PayrollRatingEntryRequestDto[];
}

@ApiSchema({ name: 'PayrollRatingPhotoRequest' })
export class PayrollRatingPhotoRequestDto {
  @ApiProperty({ description: 'The upload: payroll.rating_upload' })
  @IsInt()
  @Min(1)
  fileId: number;
}

@ApiSchema({ name: 'PayrollKpiSettings' })
export class PayrollKpiSettingsDto {
  @ApiProperty({
    ...DATE,
    nullable: true,
    description: 'KPI results are counted from this day; null = every day',
  })
  @ValidateIf((_, value) => value !== null)
  @IsDateOnly()
  kpiFrom: string | null;
}
