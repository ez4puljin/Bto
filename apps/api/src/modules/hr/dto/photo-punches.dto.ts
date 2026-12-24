import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import {
  ATTENDANCE_KINDS,
  PHOTO_PUNCH_STATUSES,
  type AttendanceKind,
  type PhotoPunchStatus,
} from '@tugeel/shared/hr';
import { IsIn, IsInt, IsOptional, IsString, Min } from 'class-validator';
import { IsDateOnly } from '../../../common/validation/date-only';
import { AttendanceEventDto, PunchRequestDto } from './hr.dto';

/** A colleague the staff app may register (ADR-0398). */
@ApiSchema({ name: 'AttendanceColleague' })
export class AttendanceColleagueDto {
  @ApiProperty() userId: number;
  @ApiProperty({ description: '«Г. Энхтуяа»' }) displayName: string;
  @ApiProperty() fullName: string;
  @ApiProperty({ type: String, nullable: true }) position: string | null;
  @ApiProperty({ type: String, nullable: true }) divisionName: string | null;
  @ApiProperty({ type: String, nullable: true }) photoUrl: string | null;
  @ApiProperty({ enum: ATTENDANCE_KINDS, nullable: true, description: 'IN = there now' })
  state: AttendanceKind | null;
}

@ApiSchema({ name: 'PhotoPunchRequest' })
export class PhotoPunchRequestDto extends PunchRequestDto {
  @ApiProperty({ description: 'Who came or left; never the caller' })
  @IsInt()
  @Min(1)
  userId: number;
  @ApiProperty({ description: 'The uploaded hr.punch_upload' }) @IsInt() @Min(1) fileId: number;
}

@ApiSchema({ name: 'PhotoPunch' })
export class PhotoPunchDto {
  @ApiProperty({ type: AttendanceEventDto }) event: AttendanceEventDto;
  @ApiProperty({ enum: PHOTO_PUNCH_STATUSES }) status: PhotoPunchStatus;
  @ApiProperty() fullName: string;
  @ApiProperty({ type: String, nullable: true, description: 'The photo on the employee’s card' })
  cardPhotoUrl: string | null;
  @ApiProperty({ description: 'Whose phone it was pressed on' }) registeredByName: string;
  @ApiProperty({ type: String, nullable: true, description: 'Who confirmed or rejected it' })
  reviewedByName: string | null;
}

export class PhotoPunchQueryDto {
  @ApiPropertyOptional({ enum: PHOTO_PUNCH_STATUSES })
  @IsOptional()
  @IsIn(PHOTO_PUNCH_STATUSES)
  status?: PhotoPunchStatus;
  @ApiPropertyOptional({ description: 'YYYY-MM-DD' })
  @IsOptional()
  @IsString()
  @IsDateOnly()
  from?: string;
  @ApiPropertyOptional({ description: 'YYYY-MM-DD' })
  @IsOptional()
  @IsString()
  @IsDateOnly()
  to?: string;
}

@ApiSchema({ name: 'PhotoPunchesWaiting' })
export class PhotoPunchesWaitingDto {
  @ApiProperty({ description: 'Waiting for HR, at most 100' }) waiting: number;
}
