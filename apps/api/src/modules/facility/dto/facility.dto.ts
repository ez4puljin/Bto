import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  FACILITY_MEDIA,
  FACILITY_NAME_MAX,
  FACILITY_NOTE_MAX,
  FACILITY_PHOTO_KINDS,
  FACILITY_POINT_KINDS,
  FACILITY_RATINGS,
  FACILITY_VALUE_PATTERN,
  type FacilityMedia,
  type FacilityPhotoKind,
  type FacilityPointKind,
  type FacilityRating,
} from '@tugeel/shared';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsPositive,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

// ── answers ──────────────────────────────────────────────────────────────────

export class FacilityPointDto {
  @ApiProperty() id: number;
  @ApiProperty({
    enum: FACILITY_POINT_KINDS,
    description: 'CHILLER, FREEZER (°C), HALL_TEMP (°C) or HALL_HUMIDITY (%)',
  })
  kind: FacilityPointKind;
  @ApiProperty() name: string;
  @ApiProperty({ type: String, nullable: true, description: 'The standard’s lower bound' })
  minValue: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'The standard’s upper bound' })
  maxValue: string | null;
  @ApiProperty() sortOrder: number;
  @ApiProperty() active: boolean;
}

export class FacilityTaskDto {
  @ApiProperty() id: number;
  @ApiProperty() name: string;
  @ApiProperty() sortOrder: number;
  @ApiProperty() active: boolean;
}

export class FacilitySetupDto {
  @ApiProperty({ type: [FacilityPointDto] }) points: FacilityPointDto[];
  @ApiProperty({ type: [FacilityTaskDto] }) tasks: FacilityTaskDto[];
}

export class FacilityReadingDto {
  @ApiProperty() pointId: number;
  @ApiProperty({ description: 'One decimal, e.g. "-18.5"' }) value: string;
  @ApiProperty({ description: 'Outside the point’s standard when it was typed' })
  outOfRange: boolean;
  @ApiProperty({ type: String, nullable: true }) note: string | null;
  @ApiProperty() recordedAt: string;
  @ApiProperty() recordedByName: string;
}

export class FacilityDayPointDto extends FacilityPointDto {
  @ApiProperty({ type: FacilityReadingDto, nullable: true }) reading: FacilityReadingDto | null;
}

export class FacilityDayTaskDto extends FacilityTaskDto {
  @ApiProperty({ description: 'Photos of this task on the day' }) photoCount: number;
}

export class FacilityPhotoDto {
  @ApiProperty() id: number;
  @ApiProperty({ description: 'The business day (Ulaanbaatar)' }) checkDate: string;
  @ApiProperty({
    enum: FACILITY_PHOTO_KINDS,
    description: 'CLEANING (a cleaner’s task), SHELF (a seller’s counter), REVIEW, EQUIPMENT',
  })
  kind: FacilityPhotoKind;
  @ApiProperty({ type: Number, nullable: true, description: 'The cleaning task (CLEANING only)' })
  taskId: number | null;
  @ApiProperty({ description: 'The task’s name, or what the photo is' }) taskName: string;
  @ApiProperty({ type: Number, nullable: true, description: 'The review it documents' })
  reviewId: number | null;
  @ApiProperty({
    enum: FACILITY_MEDIA,
    description: 'IMAGE: `url` is a stamped picture; VIDEO: a seller’s counter video (MP4)',
  })
  media: FacilityMedia;
  @ApiProperty({ description: 'The kept file’s bytes' }) sizeBytes: number;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The stamped picture or the video; null once it was removed',
  })
  url: string | null;
  @ApiProperty({ description: 'The server’s time the photo arrived: the time stamped on it' })
  takenAt: string;
  @ApiProperty() takenById: number;
  @ApiProperty() takenByName: string;
  @ApiProperty({ description: 'The phone’s clock was off by more than a few minutes' })
  clockSkewed: boolean;
  @ApiProperty({ enum: FACILITY_RATINGS, nullable: true, type: String })
  rating: FacilityRating | null;
  @ApiProperty({ type: String, nullable: true }) ratingNote: string | null;
  @ApiProperty({ type: String, nullable: true }) ratedAt: string | null;
  @ApiProperty({ type: String, nullable: true }) ratedByName: string | null;
  @ApiProperty({ description: 'The organiser may still rate it' }) rateable: boolean;
}

export class FacilityDayDto {
  @ApiProperty() date: string;
  @ApiProperty({ description: 'The server’s today (Ulaanbaatar)' }) today: string;
  @ApiProperty({ description: 'Readings may be typed: the day is today' }) editable: boolean;
  @ApiProperty({ type: [FacilityDayPointDto] }) points: FacilityDayPointDto[];
  @ApiProperty({ type: [FacilityDayTaskDto] }) tasks: FacilityDayTaskDto[];
  @ApiProperty({ type: [FacilityPhotoDto], description: 'Oldest first' })
  photos: FacilityPhotoDto[];
  @ApiProperty() missingReadings: number;
  @ApiProperty() outOfRange: number;
  @ApiProperty() unratedPhotos: number;
  @ApiProperty() tasksWithoutPhoto: number;
}

export class FacilityStatusDto {
  @ApiProperty() today: string;
  @ApiProperty() missingReadings: number;
  @ApiProperty() readingsTotal: number;
  @ApiProperty() unratedPhotos: number;
  @ApiProperty() tasksWithoutPhoto: number;
  @ApiProperty() myPhotosToday: number;
  @ApiProperty() sellersTotal: number;
  @ApiProperty() sellersNotReviewed: number;
  @ApiProperty({ description: 'After the handover hour with a seller not reviewed today' })
  handoverDue: boolean;
  @ApiProperty() myShelfPhotosToday: number;
  @ApiProperty({ description: 'The evening came and the seller took no shelf photo today' })
  shelfDue: boolean;
  @ApiProperty() reviewedToday: boolean;
  @ApiProperty({ description: 'The caller’s weekly equipment check is not sent, or came back' })
  equipmentDue: boolean;
  @ApiProperty({ description: 'Equipment checks waiting for the organiser' })
  equipmentToDecide: number;
}

export class FacilityCriterionDto {
  @ApiProperty() id: number;
  @ApiProperty() name: string;
  @ApiProperty() sortOrder: number;
  @ApiProperty() active: boolean;
  @ApiProperty({ description: 'Counted in the seller’s KPI (ADR-0392)' }) inKpi: boolean;
}

export class FacilitySellerDto {
  @ApiProperty() id: number;
  @ApiProperty() fullName: string;
  @ApiProperty({ description: 'Reviewed on that day already' }) reviewed: boolean;
  @ApiProperty({ description: 'Shelf photos the seller took that day' }) shelfPhotos: number;
}

export class FacilityScoreDto {
  @ApiProperty() criterionId: number;
  @ApiProperty() criterionName: string;
  @ApiProperty({ enum: FACILITY_RATINGS }) rating: FacilityRating;
}

export class FacilityReviewDto {
  @ApiProperty() id: number;
  @ApiProperty() reviewDate: string;
  @ApiProperty() sellerId: number;
  @ApiProperty() sellerName: string;
  @ApiProperty({ type: String, nullable: true }) note: string | null;
  @ApiProperty() reviewedAt: string;
  @ApiProperty() reviewedByName: string;
  @ApiProperty({ type: [FacilityScoreDto] }) scores: FacilityScoreDto[];
  @ApiProperty({ type: [FacilityPhotoDto], description: 'The organiser’s evidence photos' })
  photos: FacilityPhotoDto[];
}

export class FacilityUnratedDayDto {
  @ApiProperty() date: string;
  @ApiProperty({ description: 'Counter videos and photos nobody has rated' }) count: number;
}

export class FacilityHandoverDto {
  @ApiProperty() date: string;
  @ApiProperty() today: string;
  @ApiProperty({ type: [FacilityCriterionDto], description: 'The active criteria' })
  criteria: FacilityCriterionDto[];
  @ApiProperty({ type: [FacilitySellerDto] }) sellers: FacilitySellerDto[];
  @ApiProperty({ type: [FacilityReviewDto] }) reviews: FacilityReviewDto[];
  @ApiProperty({
    type: [FacilityPhotoDto],
    description: 'Every seller’s counter videos and photos of the day, oldest first',
  })
  shelf: FacilityPhotoDto[];
  @ApiProperty({
    type: [FacilityUnratedDayDto],
    description: 'The month’s days whose counter videos still wait for a rating (ADR-0392)',
  })
  unratedDays: FacilityUnratedDayDto[];
}

export class FacilityCleanerDto {
  @ApiProperty() id: number;
  @ApiProperty() fullName: string;
  @ApiProperty({ description: 'Their cleaning photos of the day' }) photos: number;
  @ApiProperty({ description: 'Of those, not rated yet' }) unrated: number;
}

export class FacilityCleaningDayDto {
  @ApiProperty() date: string;
  @ApiProperty() today: string;
  @ApiProperty({ type: [FacilityDayTaskDto], description: 'The active tasks' })
  tasks: FacilityDayTaskDto[];
  @ApiProperty({ type: [FacilityCleanerDto] }) cleaners: FacilityCleanerDto[];
  @ApiProperty({ type: [FacilityPhotoDto], description: 'Oldest first; one cleaner’s when asked' })
  photos: FacilityPhotoDto[];
  @ApiProperty({ description: 'The day’s photos not rated yet, every cleaner' })
  unratedPhotos: number;
}

export class FacilityCleaningCellDto {
  @ApiProperty() date: string;
  @ApiProperty() photos: number;
  @ApiProperty() good: number;
  @ApiProperty() fair: number;
  @ApiProperty() poor: number;
}

export class FacilityCleaningRowDto {
  @ApiProperty() userId: number;
  @ApiProperty() fullName: string;
  @ApiProperty({ type: [FacilityCleaningCellDto], description: 'Only the days with photos' })
  days: FacilityCleaningCellDto[];
  @ApiProperty() photos: number;
  @ApiProperty() good: number;
  @ApiProperty() fair: number;
  @ApiProperty() poor: number;
  @ApiProperty() unrated: number;
}

export class FacilityCleaningMonthDto {
  @ApiProperty({ description: 'YYYY-MM' }) month: string;
  @ApiProperty() daysInMonth: number;
  @ApiProperty({ type: [FacilityCleaningRowDto] }) rows: FacilityCleaningRowDto[];
}

// ── requests ─────────────────────────────────────────────────────────────────

export class FacilityDayQueryDto {
  @ApiPropertyOptional({ description: 'YYYY-MM-DD; today when left out' })
  @IsOptional()
  @IsISO8601({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  date?: string;
}

export class FacilityCleaningQueryDto extends FacilityDayQueryDto {
  @ApiPropertyOptional({ description: 'One cleaner’s photos only' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @IsPositive()
  takenBy?: number;
}

export class FacilityMonthQueryDto {
  @ApiProperty({ description: 'YYYY-MM' })
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/)
  month: string;
}

export class FacilityShelfQueryDto extends FacilityDayQueryDto {
  @ApiProperty() @Type(() => Number) @IsInt() @IsPositive() sellerId: number;
}

export class FacilityReadingInputDto {
  @ApiProperty() @IsInt() @IsPositive() pointId: number;
  @ApiProperty({ description: 'One decimal at most, e.g. "4" or "-18.5"' })
  @IsString()
  @Matches(FACILITY_VALUE_PATTERN)
  value: string;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(FACILITY_NOTE_MAX)
  note?: string | null;
}

export class FacilityReadingsRequestDto {
  @ApiProperty({ type: [FacilityReadingInputDto] })
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => FacilityReadingInputDto)
  readings: FacilityReadingInputDto[];
}

export class FacilityPhotoRequestDto {
  @ApiProperty({
    description: 'The upload: facility.photo_upload, or facility.shelf_video for a VIDEO',
  })
  @IsInt()
  @IsPositive()
  fileId: number;
  @ApiPropertyOptional({ enum: FACILITY_PHOTO_KINDS, description: 'CLEANING when left out' })
  @IsOptional()
  @IsIn(FACILITY_PHOTO_KINDS)
  kind?: FacilityPhotoKind;
  @ApiPropertyOptional({ description: 'The cleaning task; required for CLEANING' })
  @IsOptional()
  @IsInt()
  @IsPositive()
  taskId?: number;
  @ApiPropertyOptional({ description: 'The phone’s clock at the shutter, ISO 8601' })
  @IsOptional()
  @IsISO8601({ strict: true })
  deviceTakenAt?: string;
  @ApiPropertyOptional({
    enum: FACILITY_MEDIA,
    description: 'IMAGE when left out; VIDEO only with kind SHELF',
  })
  @IsOptional()
  @IsIn(FACILITY_MEDIA)
  media?: FacilityMedia;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The days and kinds of a cleanup, as a query (the preview) or a body (the cleanup itself). */
export class FacilityMediaRangeDto {
  @ApiProperty({ description: 'The first day, YYYY-MM-DD' })
  @IsISO8601({ strict: true })
  @Matches(DAY)
  from: string;
  @ApiProperty({ description: 'The last day, YYYY-MM-DD' })
  @IsISO8601({ strict: true })
  @Matches(DAY)
  to: string;
  @ApiProperty({ enum: FACILITY_PHOTO_KINDS, isArray: true })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? [value] : value))
  @IsArray()
  @ArrayMinSize(1)
  @ArrayUnique()
  @IsIn(FACILITY_PHOTO_KINDS, { each: true })
  kinds: FacilityPhotoKind[];
}

export class FacilityMediaMonthDto {
  @ApiProperty({ description: 'YYYY-MM' }) month: string;
  @ApiProperty({ enum: FACILITY_PHOTO_KINDS }) kind: FacilityPhotoKind;
  @ApiProperty({ enum: FACILITY_MEDIA }) media: FacilityMedia;
  @ApiProperty() count: number;
  @ApiProperty() bytes: number;
}

export class FacilityMediaUsageDto {
  @ApiProperty({ type: [FacilityMediaMonthDto], description: 'Newest month first' })
  rows: FacilityMediaMonthDto[];
  @ApiProperty() count: number;
  @ApiProperty() bytes: number;
}

export class FacilityMediaTotalDto {
  @ApiProperty({ description: 'Pictures and videos' }) count: number;
  @ApiProperty() bytes: number;
}

export class FacilityRatingRequestDto {
  @ApiProperty({ enum: FACILITY_RATINGS }) @IsIn(FACILITY_RATINGS) rating: FacilityRating;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(FACILITY_NOTE_MAX)
  note?: string | null;
}

export class FacilityPointRequestDto {
  @ApiProperty({ enum: FACILITY_POINT_KINDS }) @IsIn(FACILITY_POINT_KINDS) kind: FacilityPointKind;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(FACILITY_NAME_MAX) name: string;
  @ApiProperty({ type: String, nullable: true })
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @Matches(FACILITY_VALUE_PATTERN)
  minValue: string | null;
  @ApiProperty({ type: String, nullable: true })
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @Matches(FACILITY_VALUE_PATTERN)
  maxValue: string | null;
  @ApiProperty() @IsInt() @Min(0) @Max(10_000) sortOrder: number;
  @ApiProperty() @IsBoolean() active: boolean;
}

export class FacilityTaskRequestDto {
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(FACILITY_NAME_MAX) name: string;
  @ApiProperty() @IsInt() @Min(0) @Max(10_000) sortOrder: number;
  @ApiProperty() @IsBoolean() active: boolean;
}

export class FacilitySetupQueryDto {
  @ApiPropertyOptional({ description: '"true" lists the archived points and tasks too' })
  @IsOptional()
  @IsIn(['true', 'false'])
  includeArchived?: string;
}

export class FacilityCriterionRequestDto {
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(FACILITY_NAME_MAX) name: string;
  @ApiProperty() @IsInt() @Min(0) @Max(10_000) sortOrder: number;
  @ApiProperty() @IsBoolean() active: boolean;
  @ApiPropertyOptional({ description: 'Counted in the seller’s KPI; left out: as it was' })
  @IsOptional()
  @IsBoolean()
  inKpi?: boolean;
}

export class FacilityScoreInputDto {
  @ApiProperty() @IsInt() @IsPositive() criterionId: number;
  @ApiProperty({ enum: FACILITY_RATINGS }) @IsIn(FACILITY_RATINGS) rating: FacilityRating;
}

export class FacilityReviewRequestDto {
  @ApiProperty() @IsInt() @IsPositive() sellerId: number;
  @ApiProperty({ type: [FacilityScoreInputDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => FacilityScoreInputDto)
  scores: FacilityScoreInputDto[];
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(FACILITY_NOTE_MAX)
  note?: string | null;
  @ApiPropertyOptional({
    type: [Number],
    description: 'The organiser’s REVIEW photos of today to attach',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsInt({ each: true })
  @IsPositive({ each: true })
  photoIds?: number[];
}
