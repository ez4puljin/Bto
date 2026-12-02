import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  FACILITY_NAME_MAX,
  FACILITY_NOTE_MAX,
  FACILITY_POINT_KINDS,
  FACILITY_RATINGS,
  FACILITY_VALUE_PATTERN,
  type FacilityPointKind,
  type FacilityRating,
} from '@tugeel/shared';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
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
  @ApiProperty() taskId: number;
  @ApiProperty() taskName: string;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The stamped picture; null once it was removed after its days',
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
}

// ── requests ─────────────────────────────────────────────────────────────────

export class FacilityDayQueryDto {
  @ApiPropertyOptional({ description: 'YYYY-MM-DD; today when left out' })
  @IsOptional()
  @IsISO8601({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  date?: string;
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
  @ApiProperty({ description: 'The upload of kind facility.photo_upload' })
  @IsInt()
  @IsPositive()
  fileId: number;
  @ApiProperty() @IsInt() @IsPositive() taskId: number;
  @ApiPropertyOptional({ description: 'The phone’s clock at the shutter, ISO 8601' })
  @IsOptional()
  @IsISO8601({ strict: true })
  deviceTakenAt?: string;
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
