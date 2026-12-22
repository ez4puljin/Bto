import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  FACILITY_EQUIPMENT_STATES,
  FACILITY_EQUIPMENT_STATUSES,
  FACILITY_NAME_MAX,
  FACILITY_NOTE_MAX,
  type FacilityEquipmentState,
  type FacilityEquipmentStatus,
} from '@tugeel/shared';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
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
  ValidateNested,
} from 'class-validator';

// «Тоног төхөөрөмжийн шалгалт» (ADR-0393).

const DECISIONS = ['CONFIRMED', 'RETURNED'] as const;

export class FacilityEquipmentMonthQueryDto {
  @ApiPropertyOptional({ description: 'YYYY-MM; absent: the month the running week belongs to' })
  @IsOptional()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/)
  month?: string;
}

export class FacilityEquipmentItemDto {
  @ApiProperty() id: number;
  @ApiProperty() name: string;
  @ApiProperty() sortOrder: number;
  @ApiProperty() active: boolean;
}

export class FacilityEquipmentAnswerDto {
  @ApiProperty() itemId: number;
  @ApiProperty() itemName: string;
  @ApiProperty({ enum: FACILITY_EQUIPMENT_STATES }) state: FacilityEquipmentState;
  @ApiProperty({ type: String, nullable: true, description: 'What is wrong; always with FAULTY' })
  note: string | null;
  @ApiProperty({ type: Number, nullable: true }) photoId: number | null;
  @ApiProperty({ type: String, nullable: true }) photoUrl: string | null;
}

export class FacilityEquipmentCheckDto {
  @ApiProperty() id: number;
  @ApiProperty({ description: 'The Saturday closing the week' }) weekDate: string;
  @ApiProperty({ description: 'The Sunday the week began' }) weekFrom: string;
  @ApiProperty() userId: number;
  @ApiProperty() userName: string;
  @ApiProperty({ enum: FACILITY_EQUIPMENT_STATUSES }) status: FacilityEquipmentStatus;
  @ApiProperty({ type: String, nullable: true }) note: string | null;
  @ApiProperty() sentAt: string;
  @ApiProperty({ type: String, nullable: true }) decidedAt: string | null;
  @ApiProperty({ type: String, nullable: true }) decidedByName: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'Always with RETURNED' })
  decisionNote: string | null;
  @ApiProperty({ description: 'Pieces that do not work' }) faulty: number;
  @ApiProperty({ type: [FacilityEquipmentAnswerDto] }) answers: FacilityEquipmentAnswerDto[];
}

export class FacilityEquipmentWeekDto {
  @ApiProperty() weekDate: string;
  @ApiProperty() weekFrom: string;
}

export class FacilityEquipmentOpenDto extends FacilityEquipmentWeekDto {
  @ApiProperty({
    type: FacilityEquipmentCheckDto,
    nullable: true,
    description: 'What was sent for that week already; sending again replaces it',
  })
  check: FacilityEquipmentCheckDto | null;
}

export class FacilityEquipmentMineDto extends FacilityEquipmentWeekDto {
  @ApiProperty() today: string;
  @ApiProperty({ type: [FacilityEquipmentItemDto] }) items: FacilityEquipmentItemDto[];
  @ApiProperty({
    type: FacilityEquipmentOpenDto,
    nullable: true,
    description: 'The week to fill now; null when this week’s check is confirmed',
  })
  open: FacilityEquipmentOpenDto | null;
  @ApiProperty({ type: [FacilityEquipmentCheckDto], description: 'Newest first' })
  checks: FacilityEquipmentCheckDto[];
}

export class FacilityEquipmentPersonDto {
  @ApiProperty() id: number;
  @ApiProperty() fullName: string;
}

export class FacilityEquipmentMonthDto {
  @ApiProperty() month: string;
  @ApiProperty() today: string;
  @ApiProperty({ type: [FacilityEquipmentWeekDto] }) weeks: FacilityEquipmentWeekDto[];
  @ApiProperty({ type: [FacilityEquipmentPersonDto] }) people: FacilityEquipmentPersonDto[];
  @ApiProperty({ type: [FacilityEquipmentCheckDto] }) checks: FacilityEquipmentCheckDto[];
}

export class FacilityEquipmentItemRequestDto {
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(FACILITY_NAME_MAX) name: string;
  @ApiProperty() @IsInt() @Min(0) @Max(10_000) sortOrder: number;
  @ApiProperty() @IsBoolean() active: boolean;
}

export class FacilityEquipmentAnswerInputDto {
  @ApiProperty() @IsInt() @IsPositive() itemId: number;
  @ApiProperty({ enum: FACILITY_EQUIPMENT_STATES })
  @IsIn(FACILITY_EQUIPMENT_STATES)
  state: FacilityEquipmentState;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(FACILITY_NOTE_MAX)
  note?: string | null;
  @ApiPropertyOptional({ type: Number, nullable: true, description: 'An EQUIPMENT photo' })
  @IsOptional()
  @IsInt()
  @IsPositive()
  photoId?: number | null;
}

export class FacilityEquipmentSendDto {
  @ApiProperty({ type: [FacilityEquipmentAnswerInputDto], description: 'Every active piece' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => FacilityEquipmentAnswerInputDto)
  answers: FacilityEquipmentAnswerInputDto[];
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(FACILITY_NOTE_MAX)
  note?: string | null;
}

export class FacilityEquipmentDecisionDto {
  @ApiProperty({ enum: DECISIONS }) @IsIn(DECISIONS) status: (typeof DECISIONS)[number];
  @ApiPropertyOptional({ type: String, nullable: true, description: 'Required with RETURNED' })
  @IsOptional()
  @IsString()
  @MaxLength(FACILITY_NOTE_MAX)
  note?: string | null;
}

export class FacilityEquipmentItemsQueryDto {
  @ApiPropertyOptional({ description: '"true" lists the archived ones too' })
  @IsOptional()
  @IsIn(['true', 'false'])
  includeArchived?: string;
}

export class FacilityEquipmentWeekParamDto {
  @ApiProperty({ description: 'The Saturday closing the week' })
  @IsISO8601({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  weekDate: string;
}
