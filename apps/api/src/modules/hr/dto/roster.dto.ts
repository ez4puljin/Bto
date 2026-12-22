import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import {
  PLAN_SOURCES,
  type PlanSource,
  REPORT_STATUSES,
  type ReportStatus,
  ROSTER_LIMITS,
  SWAP_STATUSES,
  type SwapStatus,
  WORKFORCE_LIMITS,
} from '@tugeel/shared/hr';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { queryBoolean } from '../../../common/pagination/page';
import { IsDateOnly } from '../../../common/validation/date-only';

const DATE = { type: String, format: 'date', example: '2026-12-26' };
const TIME = { type: String, example: '09:00' };
const CELL_KINDS = ['SHIFT', 'OFF', 'CLEAR'] as const;

export class RosterRangeQueryDto {
  @ApiProperty(DATE) @IsDateOnly() from: string;
  @ApiProperty(DATE) @IsDateOnly() to: string;
}

export class RosterDateQueryDto {
  @ApiProperty(DATE) @IsDateOnly() date: string;
}

export class ShiftSwapsQueryDto {
  @ApiPropertyOptional({ type: Boolean, description: 'Only the undecided ones' })
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean()
  open?: boolean;
}

@ApiSchema({ name: 'HrShiftHours' })
export class ShiftHoursDto {
  @ApiProperty(TIME) @IsString() @MaxLength(5) start: string;
  @ApiProperty(TIME) @IsString() @MaxLength(5) end: string;
  @ApiProperty() @IsInt() @Min(0) breakMinutes: number;
}

@ApiSchema({ name: 'HrRosterShift' })
export class RosterShiftDto extends ShiftHoursDto {
  @ApiProperty() @IsString() @MaxLength(200) name: string;
}

@ApiSchema({ name: 'HrRosterShifts' })
export class RosterShiftsDto {
  @ApiProperty({ type: [RosterShiftDto] })
  @IsArray()
  @ArrayMaxSize(ROSTER_LIMITS.maxShifts)
  @ValidateNested({ each: true })
  @Type(() => RosterShiftDto)
  shifts: RosterShiftDto[];
}

@ApiSchema({ name: 'HrRosterCell' })
export class RosterCellDto {
  @ApiProperty(DATE) date: string;
  @ApiProperty({ enum: PLAN_SOURCES, enumName: 'HrPlanSource' }) source: PlanSource;
  @ApiProperty({ description: 'False: a day off' }) works: boolean;
  @ApiProperty({ ...TIME, nullable: true }) start: string | null;
  @ApiProperty({ ...TIME, nullable: true }) end: string | null;
  @ApiProperty() breakMinutes: number;
  @ApiProperty() minutes: number;
  @ApiProperty({
    enum: REPORT_STATUSES,
    enumName: 'HrReportStatus',
    nullable: true,
    description: 'What the punches say of a past day',
  })
  status: ReportStatus | null;
  @ApiProperty() lateMinutes: number;
}

@ApiSchema({ name: 'HrRosterPerson' })
export class RosterPersonDto {
  @ApiProperty() userId: number;
  @ApiProperty() fullName: string;
  @ApiProperty({ type: Number, nullable: true }) positionId: number | null;
  @ApiProperty({ type: String, nullable: true }) position: string | null;
  @ApiProperty({ type: Number, nullable: true }) divisionId: number | null;
  @ApiProperty({ type: Number, nullable: true }) managerUserId: number | null;
  @ApiProperty({ description: 'The caller types this roster' }) editable: boolean;
  @ApiProperty({ type: [RosterCellDto] }) days: RosterCellDto[];
}

@ApiSchema({ name: 'HrRosterBoard' })
export class RosterBoardDto {
  @ApiProperty(DATE) from: string;
  @ApiProperty(DATE) to: string;
  @ApiProperty(DATE) today: string;
  @ApiProperty({ type: [RosterShiftDto] }) shifts: RosterShiftDto[];
  @ApiProperty({ type: [RosterPersonDto] }) people: RosterPersonDto[];
}

@ApiSchema({ name: 'HrMyRoster' })
export class MyRosterDto {
  @ApiProperty(DATE) today: string;
  @ApiProperty({ description: 'A leader exists to approve a swap' }) canSwap: boolean;
  @ApiProperty({ type: [RosterCellDto] }) days: RosterCellDto[];
}

@ApiSchema({ name: 'HrRosterColleague' })
export class RosterColleagueDto {
  @ApiProperty() userId: number;
  @ApiProperty() fullName: string;
  @ApiProperty({ type: String, nullable: true }) position: string | null;
  @ApiProperty() samePosition: boolean;
  @ApiProperty({ type: RosterCellDto }) day: RosterCellDto;
}

@ApiSchema({ name: 'HrRosterCellRequest' })
export class RosterCellRequestDto {
  @ApiProperty() @IsInt() @Min(1) userId: number;
  @ApiProperty(DATE) @IsDateOnly() date: string;
  @ApiProperty({
    enum: CELL_KINDS,
    enumName: 'HrRosterCellKind',
    description: 'CLEAR: the weekly schedule applies again',
  })
  @IsIn(CELL_KINDS)
  kind: (typeof CELL_KINDS)[number];
  @ApiPropertyOptional({ type: ShiftHoursDto, nullable: true })
  @IsOptional()
  @ValidateNested()
  @Type(() => ShiftHoursDto)
  shift?: ShiftHoursDto | null;
}

@ApiSchema({ name: 'HrRosterRequest' })
export class RosterRequestDto {
  @ApiProperty({ type: [RosterCellRequestDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(ROSTER_LIMITS.maxCells)
  @ValidateNested({ each: true })
  @Type(() => RosterCellRequestDto)
  cells: RosterCellRequestDto[];
}

// ── swaps ──────────────────────────────────────────────────────────────────

@ApiSchema({ name: 'HrShiftSwapDay' })
export class ShiftSwapDayDto {
  @ApiProperty(DATE) date: string;
  @ApiProperty({ type: RosterCellDto }) own: RosterCellDto;
  @ApiProperty({ type: RosterCellDto }) peer: RosterCellDto;
}

@ApiSchema({ name: 'HrShiftSwap' })
export class ShiftSwapDto {
  @ApiProperty() id: number;
  @ApiProperty() userId: number;
  @ApiProperty() fullName: string;
  @ApiProperty() peerUserId: number;
  @ApiProperty() peerName: string;
  @ApiProperty(DATE) onDate: string;
  @ApiProperty({ ...DATE, nullable: true }) peerDate: string | null;
  @ApiProperty({ type: String, nullable: true }) note: string | null;
  @ApiProperty({ enum: SWAP_STATUSES, enumName: 'HrSwapStatus' }) status: SwapStatus;
  @ApiProperty({ type: [ShiftSwapDayDto], description: 'The days as they stand, while it is open' })
  days: ShiftSwapDayDto[];
  @ApiProperty() mayAnswer: boolean;
  @ApiProperty() mayDecide: boolean;
  @ApiProperty() mayCancel: boolean;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) peerAnsweredAt: string | null;
  @ApiProperty({ type: String, nullable: true }) decidedBy: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) decidedAt: string | null;
  @ApiProperty({ type: String, nullable: true }) decisionNote: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
}

@ApiSchema({ name: 'HrShiftSwapRequest' })
export class ShiftSwapRequestDto {
  @ApiProperty() @IsInt() @Min(1) peerUserId: number;
  @ApiProperty(DATE) @IsDateOnly() onDate: string;
  @ApiPropertyOptional({ ...DATE, nullable: true, description: 'The day given back' })
  @IsOptional()
  @IsDateOnly()
  peerDate?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(ROSTER_LIMITS.maxNote)
  note?: string | null;
}

@ApiSchema({ name: 'HrShiftSwapAnswer' })
export class ShiftSwapAnswerDto {
  @ApiProperty() @IsBoolean() agree: boolean;
}

@ApiSchema({ name: 'HrShiftSwapDecision' })
export class ShiftSwapDecisionDto {
  @ApiProperty() @IsBoolean() approve: boolean;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(WORKFORCE_LIMITS.maxDecisionNote)
  note?: string | null;
}

@ApiSchema({ name: 'HrTeamStatus' })
export class TeamStatusDto {
  @ApiProperty({ description: 'The caller decides for somebody' }) leader: boolean;
  @ApiProperty() pendingRequests: number;
  @ApiProperty() swapsToDecide: number;
  @ApiProperty() swapsToAnswer: number;
}
