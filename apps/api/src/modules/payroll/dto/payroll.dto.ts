import { ApiProperty, ApiPropertyOptional, ApiSchema, PickType } from '@nestjs/swagger';
import {
  ATTENDANCE_CUT_KINDS,
  type AttendanceCutKind,
  KPI_BASIS_KINDS,
  KPI_EVALUATOR_KINDS,
  KPI_FREQUENCIES,
  KPI_RACE_LIMITS,
  KPI_RACE_PERCENT_PATTERN,
  KPI_RULES,
  KPI_SOURCES,
  type KpiBasisKind,
  type KpiEvaluatorKind,
  type KpiFrequency,
  type KpiRule,
  type KpiSource,
  PAYROLL_ADJUSTMENT_KINDS,
  type PayrollAdjustmentKind,
  PAYROLL_AMOUNT_PATTERN,
  PAYROLL_BANK_LIMITS,
  PAYROLL_LIMITS,
  PAYROLL_MONTH_PATTERN,
  PAYROLL_PERCENT_PATTERN,
  PAYROLL_RUN_KINDS,
  PAYROLL_RUN_STATUSES,
  PAYROLL_SALARY_EFFECTIVE,
  type PayrollRunKind,
  type PayrollRunStatus,
  type PayrollSalaryEffective,
} from '@tugeel/shared/payroll';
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
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { queryBoolean, queryInteger } from '../../../common/pagination/page';
import { IsDateOnly } from '../../../common/validation/date-only';
import {
  PAYROLL_SOURCE_STATES,
  type PayrollSourceState,
} from '../services/payroll-source-deductions.service';

const trimmed = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;
const MULTIPLIER = /^\d{1,3}(\.\d{1,2})?$/;
const AMOUNT = { description: 'Money as text, «300000» or «300000.50»', example: '300000.00' };
const PERCENT = { description: 'A percent 0–100 as text, at most two decimals', example: '86.9' };

// ── settings ───────────────────────────────────────────────────────────────

@ApiSchema({ name: 'PayrollTaxCreditBracket' })
export class PayrollTaxCreditBracketDto {
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Monthly taxable income up to this amount (inclusive); null = everything above',
  })
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @Matches(PAYROLL_AMOUNT_PATTERN)
  upTo: string | null;
  @ApiProperty(AMOUNT) @IsString() @Matches(PAYROLL_AMOUNT_PATTERN) credit: string;
}

@ApiSchema({ name: 'PayrollSettings' })
export class PayrollSettingsDto {
  @ApiProperty(PERCENT) @IsString() @Matches(PAYROLL_PERCENT_PATTERN) latePenaltyPercent: string;
  @ApiProperty(PERCENT) @IsString() @Matches(PAYROLL_PERCENT_PATTERN) employeeSiPercent: string;
  @ApiProperty(PERCENT) @IsString() @Matches(PAYROLL_PERCENT_PATTERN) employerSiPercent: string;
  @ApiProperty(AMOUNT) @IsString() @Matches(PAYROLL_AMOUNT_PATTERN) minimumWage: string;
  @ApiProperty({ description: 'The insurance base is capped at this many minimum wages' })
  @IsString()
  @Matches(MULTIPLIER)
  siCapMultiplier: string;
  @ApiProperty(PERCENT) @IsString() @Matches(PAYROLL_PERCENT_PATTERN) pitPercent: string;
  @ApiProperty({ type: [PayrollTaxCreditBracketDto] })
  @IsArray()
  @ArrayMaxSize(PAYROLL_LIMITS.maxBrackets)
  @ValidateNested({ each: true })
  @Type(() => PayrollTaxCreditBracketDto)
  pitCredits: PayrollTaxCreditBracketDto[];
}

// ── KPI sheets: templates and terms ────────────────────────────────────────

@ApiSchema({ name: 'PayrollKpiItem' })
export class PayrollKpiItemDto {
  @ApiProperty() key: string;
  @ApiProperty() name: string;
  @ApiProperty({ enum: KPI_SOURCES, enumName: 'KpiSource' }) source: KpiSource;
  @ApiProperty(AMOUNT) amount: string;
  @ApiProperty() sort: number;
}

@ApiSchema({ name: 'PayrollKpiItemRequest' })
export class PayrollKpiItemRequestDto {
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Send the key of an existing item back so its score survives; omit for a new item',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  key?: string | null;
  @ApiProperty() @Transform(trimmed) @IsString() @MaxLength(PAYROLL_LIMITS.maxName) name: string;
  @ApiProperty({ enum: KPI_SOURCES, enumName: 'KpiSource' }) @IsIn(KPI_SOURCES) source: KpiSource;
  @ApiProperty(AMOUNT) @IsString() @Matches(PAYROLL_AMOUNT_PATTERN) amount: string;
  @ApiPropertyOptional({ type: Number, nullable: true })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(9999)
  sort?: number | null;
}

@ApiSchema({ name: 'PayrollKpiTemplate' })
export class PayrollKpiTemplateDto {
  @ApiProperty() id: number;
  @ApiProperty() name: string;
  @ApiProperty({ type: [PayrollKpiItemDto] }) items: PayrollKpiItemDto[];
  @ApiProperty({ ...AMOUNT, description: 'The sum of the items: what a full score pays' })
  total: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) archivedAt: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) updatedAt: string;
}

@ApiSchema({ name: 'PayrollKpiTemplateRequest' })
export class PayrollKpiTemplateRequestDto {
  @ApiProperty() @Transform(trimmed) @IsString() @MaxLength(PAYROLL_LIMITS.maxName) name: string;
  @ApiProperty({ type: [PayrollKpiItemRequestDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PayrollKpiItemRequestDto)
  items: PayrollKpiItemRequestDto[];
}

// ── a position's pay definition (ADR-0378) ─────────────────────────────────

const THRESHOLD = {
  description: 'A percent 0–100 as text: a score below it earns nothing; «0» = no threshold',
  example: '80',
};

@ApiSchema({ name: 'PayrollPositionKpiItem' })
export class PayrollPositionKpiItemDto {
  @ApiProperty() key: string;
  @ApiProperty() name: string;
  @ApiProperty({ enum: KPI_SOURCES, enumName: 'KpiSource' }) source: KpiSource;
  @ApiProperty({ ...AMOUNT, description: 'What a full score pays for one period' })
  amount: string;
  @ApiProperty() sort: number;
  @ApiProperty(THRESHOLD) thresholdPercent: string;
  @ApiProperty({ enum: KPI_EVALUATOR_KINDS, enumName: 'KpiEvaluatorKind' })
  evaluatorKind: KpiEvaluatorKind;
  @ApiProperty({ type: Number, nullable: true, description: 'The named employee (USER)' })
  evaluatorUserId: number | null;
  @ApiProperty({ type: String, nullable: true }) evaluatorName: string | null;
  @ApiProperty({ enum: KPI_FREQUENCIES, enumName: 'KpiFrequency' }) frequency: KpiFrequency;
  @ApiProperty({ enum: KPI_RULES, enumName: 'KpiRule' }) rule: KpiRule;
  @ApiProperty({ type: [String], description: 'SALES_RACE: the prizes by rank; else empty' })
  prizes: string[];
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'TILL_VOIDS, RECEIPT_EDITS: what each one takes off (ADR-0392); else null',
  })
  unitCut: string | null;
}

@ApiSchema({ name: 'PayrollPositionKpiItemRequest' })
export class PayrollPositionKpiItemRequestDto {
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Send the key of an existing item back so its score survives; omit for a new item',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  key?: string | null;
  @ApiProperty() @Transform(trimmed) @IsString() @MaxLength(PAYROLL_LIMITS.maxName) name: string;
  @ApiProperty({ enum: KPI_SOURCES, enumName: 'KpiSource' }) @IsIn(KPI_SOURCES) source: KpiSource;
  @ApiProperty(AMOUNT) @IsString() @Matches(PAYROLL_AMOUNT_PATTERN) amount: string;
  @ApiPropertyOptional({ type: Number, nullable: true })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(9999)
  sort?: number | null;
  @ApiProperty(THRESHOLD) @IsString() @Matches(PAYROLL_PERCENT_PATTERN) thresholdPercent: string;
  @ApiProperty({
    enum: KPI_EVALUATOR_KINDS,
    enumName: 'KpiEvaluatorKind',
    description: 'MANAGER: the direct manager; USER: evaluatorUserId; AUTO: an automatic source',
  })
  @IsIn(KPI_EVALUATOR_KINDS)
  evaluatorKind: KpiEvaluatorKind;
  @ApiPropertyOptional({ type: Number, nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  evaluatorUserId?: number | null;
  @ApiProperty({ enum: KPI_FREQUENCIES, enumName: 'KpiFrequency' })
  @IsIn(KPI_FREQUENCIES)
  frequency: KpiFrequency;
  @ApiPropertyOptional({ enum: KPI_RULES, enumName: 'KpiRule', nullable: true })
  @IsOptional()
  @IsIn(KPI_RULES)
  rule?: KpiRule | null;
  @ApiPropertyOptional({
    type: [String],
    description: 'SALES_RACE: the prizes by rank, the first place first (ADR-0386)',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(KPI_RACE_LIMITS.maxPrizes)
  @IsString({ each: true })
  @Matches(PAYROLL_AMOUNT_PATTERN, { each: true })
  prizes?: string[];
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'TILL_VOIDS, RECEIPT_EDITS: what each one takes off, above zero (ADR-0392)',
  })
  @IsOptional()
  @IsString()
  @Matches(PAYROLL_AMOUNT_PATTERN)
  unitCut?: string | null;
}

@ApiSchema({ name: 'PayrollPositionPay' })
export class PayrollPositionPayDto {
  @ApiProperty() positionId: number;
  @ApiProperty() name: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) archivedAt: string | null;
  @ApiProperty({ description: 'People holding the position now' }) employeeCount: number;
  @ApiProperty(AMOUNT) baseSalary: string;
  @ApiProperty({ description: 'The planned hours a holder misses are taken off the base salary' })
  deductAttendance: boolean;
  @ApiProperty({ description: "The holders are on the month's run (ADR-0400)" })
  monthlyRun: boolean;
  @ApiProperty({ type: [PayrollPositionKpiItemDto] }) items: PayrollPositionKpiItemDto[];
  @ApiProperty({ ...AMOUNT, description: "The monthly items' sum" }) kpiMonthlyTotal: string;
  @ApiProperty({ ...AMOUNT, description: 'Base salary + the monthly KPI amount' })
  monthlyTotal: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) updatedAt: string | null;
  @ApiProperty({ type: String, nullable: true }) updatedByName: string | null;
}

@ApiSchema({ name: 'PayrollPositionPayRequest' })
export class PayrollPositionPayRequestDto {
  @ApiProperty(AMOUNT) @IsString() @Matches(PAYROLL_AMOUNT_PATTERN) baseSalary: string;
  @ApiPropertyOptional({ description: 'Absent: unchanged' })
  @IsOptional()
  @IsBoolean()
  deductAttendance?: boolean;
  @ApiPropertyOptional({ description: 'Absent: unchanged' })
  @IsOptional()
  @IsBoolean()
  monthlyRun?: boolean;
  @ApiProperty({ type: [PayrollPositionKpiItemRequestDto], description: 'Any number of items' })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PayrollPositionKpiItemRequestDto)
  items: PayrollPositionKpiItemRequestDto[];
}

@ApiSchema({ name: 'PayrollPositionApplyRequest' })
export class PayrollPositionApplyRequestDto {
  @ApiProperty({
    enum: PAYROLL_SALARY_EFFECTIVE,
    description: "From when the holders' salaries take the position's amounts",
  })
  @IsIn(PAYROLL_SALARY_EFFECTIVE)
  effective: PayrollSalaryEffective;
}

@ApiSchema({ name: 'PayrollPositionApplyResult' })
export class PayrollPositionApplyResultDto {
  @ApiProperty({ description: 'How many employees took the amounts' }) applied: number;
  @ApiProperty({ type: PayrollPositionPayDto }) position: PayrollPositionPayDto;
}

@ApiSchema({ name: 'PayrollArchiveRequest' })
export class PayrollArchiveRequestDto {
  @ApiProperty() @IsBoolean() archived: boolean;
}

@ApiSchema({ name: 'PayrollTemplateApplyRequest' })
export class PayrollTemplateApplyRequestDto {
  @ApiProperty({ type: [Number] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @IsInt({ each: true })
  @Min(1, { each: true })
  userIds: number[];
}

export class PayrollIncludeArchivedQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean()
  includeArchived?: boolean;
}

@ApiSchema({ name: 'PayrollSalary' })
export class PayrollSalaryDto {
  @ApiProperty({ example: '2026-12' }) effectiveMonth: string;
  @ApiProperty(AMOUNT) baseSalary: string;
  @ApiProperty(AMOUNT) kpiAmount: string;
  @ApiProperty({ ...AMOUNT, description: 'base + KPI amount' }) total: string;
}

@ApiSchema({ name: 'PayrollTerms' })
export class PayrollTermsDto {
  @ApiProperty() userId: number;
  @ApiProperty() fullName: string;
  @ApiProperty({ type: Number, nullable: true }) positionId: number | null;
  @ApiProperty({ type: String, nullable: true }) position: string | null;
  @ApiProperty({ type: Number, nullable: true }) divisionId: number | null;
  @ApiProperty({ type: String, nullable: true }) divisionName: string | null;
  @ApiProperty({ description: 'The employee has left (a closed account or a leaving date)' })
  left: boolean;
  @ApiProperty({ description: 'A salary applies this month' }) hasTerms: boolean;
  @ApiProperty({ description: 'Only active terms put the person on a payroll run' })
  active: boolean;
  @ApiProperty({ description: "False: the position is paid outside the month's run (ADR-0400)" })
  onMonthlyRun: boolean;
  @ApiProperty(AMOUNT) baseSalary: string;
  @ApiProperty(AMOUNT) kpiAmount: string;
  @ApiProperty({ ...AMOUNT, description: 'base + KPI amount' }) monthlyTotal: string;
  @ApiProperty({ type: String, nullable: true }) salaryEffectiveMonth: string | null;
  @ApiProperty({ description: 'the month a THIS_MONTH salary change lands on' })
  salaryMonth: string;
  @ApiProperty({ type: String, nullable: true }) nextBaseSalary: string | null;
  @ApiProperty({ type: String, nullable: true }) nextKpiAmount: string | null;
  @ApiProperty({ type: String, nullable: true }) nextEffectiveMonth: string | null;
  @ApiProperty() paysSocialInsurance: boolean;
  @ApiProperty({ type: String, nullable: true }) bankName: string | null;
  @ApiProperty({ type: String, nullable: true }) bankAccount: string | null;
  @ApiProperty({ type: String, nullable: true }) bankHolder: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'The register number (РД)' })
  registerNo: string | null;
  @ApiProperty({ type: [PayrollSalaryDto] }) history: PayrollSalaryDto[];
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) updatedAt: string | null;
}

@ApiSchema({ name: 'PayrollTermsRequest' })
export class PayrollTermsRequestDto {
  @ApiProperty() @IsBoolean() paysSocialInsurance: boolean;
  @ApiProperty() @IsBoolean() active: boolean;
  @ApiPropertyOptional({ type: String, nullable: true, description: 'A bank from the list' })
  @IsOptional()
  @IsString()
  @MaxLength(PAYROLL_BANK_LIMITS.maxBankName)
  bankName?: string | null;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: '8–20 digits or an IBAN (MN…); spaces and dashes are dropped',
  })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  bankAccount?: string | null;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'The account holder; empty = the employee',
  })
  @IsOptional()
  @IsString()
  @MaxLength(PAYROLL_BANK_LIMITS.maxHolder)
  bankHolder?: string | null;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'The register number (РД): two Cyrillic letters, eight digits; absent = unchanged',
  })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  registerNo?: string | null;
}

@ApiSchema({ name: 'PayrollSalaryRequest' })
export class PayrollSalaryRequestDto {
  @ApiProperty(AMOUNT) @IsString() @Matches(PAYROLL_AMOUNT_PATTERN) baseSalary: string;
  @ApiProperty(AMOUNT) @IsString() @Matches(PAYROLL_AMOUNT_PATTERN) kpiAmount: string;
  @ApiProperty({
    enum: PAYROLL_SALARY_EFFECTIVE,
    description: "THIS_MONTH recomputes the month's draft line; NEXT_MONTH schedules it",
  })
  @IsIn(PAYROLL_SALARY_EFFECTIVE)
  effective: PayrollSalaryEffective;
}

@ApiSchema({ name: 'PayrollBanks' })
export class PayrollBanksDto {
  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(PAYROLL_BANK_LIMITS.maxBanks)
  @IsString({ each: true })
  @MaxLength(PAYROLL_BANK_LIMITS.maxBankName, { each: true })
  banks: string[];
}

/** The caller's own terms: no names, nothing of anyone else. */
@ApiSchema({ name: 'PayrollMyTerms' })
export class PayrollMyTermsDto {
  @ApiProperty({ description: 'False: no salary is set for the caller' }) hasTerms: boolean;
  @ApiProperty({ type: String, nullable: true }) position: string | null;
  @ApiProperty(AMOUNT) baseSalary: string;
  @ApiProperty(AMOUNT) kpiAmount: string;
  @ApiProperty(AMOUNT) monthlyTotal: string;
  @ApiProperty({ type: String, nullable: true }) nextBaseSalary: string | null;
  @ApiProperty({ type: String, nullable: true }) nextKpiAmount: string | null;
  @ApiProperty({ type: String, nullable: true }) nextEffectiveMonth: string | null;
  @ApiProperty() paysSocialInsurance: boolean;
  @ApiProperty({ type: String, nullable: true }) bankName: string | null;
  @ApiProperty({ type: String, nullable: true }) bankAccount: string | null;
  @ApiProperty({ type: String, nullable: true }) bankHolder: string | null;
  @ApiProperty({ type: [PayrollKpiItemDto] }) items: PayrollKpiItemDto[];
  @ApiProperty(AMOUNT) kpiTotal: string;
}

// ── advances ───────────────────────────────────────────────────────────────

@ApiSchema({ name: 'PayrollAdvance' })
export class PayrollAdvanceDto {
  @ApiProperty() id: number;
  @ApiProperty() userId: number;
  @ApiProperty() fullName: string;
  @ApiProperty({ example: '2026-10' }) month: string;
  @ApiProperty(AMOUNT) amount: string;
  @ApiProperty({ example: '2026-10-15' }) paidOn: string;
  @ApiProperty({ type: String, nullable: true }) note: string | null;
  @ApiProperty({ type: String, nullable: true }) createdByName: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) voidedAt: string | null;
  @ApiProperty({ type: String, nullable: true }) voidedByName: string | null;
  @ApiProperty({ type: String, nullable: true }) voidReason: string | null;
}

@ApiSchema({ name: 'PayrollAdvanceRequest' })
export class PayrollAdvanceRequestDto {
  @ApiProperty() @IsInt() @Min(1) userId: number;
  @ApiProperty({ example: '2026-10', description: 'The month whose payslip deducts it' })
  @Matches(PAYROLL_MONTH_PATTERN)
  month: string;
  @ApiProperty(AMOUNT) @IsString() @Matches(PAYROLL_AMOUNT_PATTERN) amount: string;
  @ApiProperty({ example: '2026-10-15' }) @IsDateOnly() paidOn: string;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(PAYROLL_LIMITS.maxNote)
  note?: string | null;
}

@ApiSchema({ name: 'PayrollReasonRequest' })
export class PayrollReasonRequestDto {
  @ApiProperty()
  @Transform(trimmed)
  @IsString()
  @MaxLength(PAYROLL_LIMITS.maxNote)
  reason: string;
}

export class PayrollAdvancesQueryDto {
  @ApiPropertyOptional({ example: '2026-10' })
  @IsOptional()
  @Matches(PAYROLL_MONTH_PATTERN)
  month?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(queryInteger) @IsInt() @Min(1) userId?: number;
  @ApiPropertyOptional()
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean()
  includeVoided?: boolean;
}

// ── runs and payslips ──────────────────────────────────────────────────────

/** What Bto computed a KPI item's score from (ADR-0385): the month's ratings, counted. */
@ApiSchema({ name: 'PayrollKpiPlanBasis' })
export class PayrollKpiPlanBasisDto {
  @ApiProperty({ description: 'The till the plan is of' }) place: string;
  @ApiProperty({ description: 'The person’s own plan, not the whole till’s' }) own: boolean;
  @ApiProperty() from: string;
  @ApiProperty() to: string;
  @ApiProperty(AMOUNT) amount: string;
  @ApiProperty({ ...AMOUNT, description: 'Net sales in the plan’s days so far' }) actual: string;
  @ApiProperty({ description: 'Percent of the plan sold, rounded down' }) percent: string;
  @ApiProperty({ type: Boolean, nullable: true, description: 'Null while the plan still runs' })
  met: boolean | null;
}

@ApiSchema({ name: 'PayrollKpiRaceBasis' })
export class PayrollKpiRaceBasisDto {
  @ApiProperty() rank: number;
  @ApiProperty() of: number;
  @ApiProperty(AMOUNT) sales: string;
  @ApiProperty(AMOUNT) prize: string;
  @ApiProperty({ description: 'False while the month still runs' }) final: boolean;
}

@ApiSchema({ name: 'PayrollKpiCutsBasis' })
export class PayrollKpiCutsBasisDto {
  @ApiProperty() count: number;
  @ApiProperty(AMOUNT) each: string;
  @ApiProperty({ ...AMOUNT, description: 'Taken off, never more than the counted days are worth' })
  total: string;
}

@ApiSchema({ name: 'PayrollKpiAccuracyBasis' })
export class PayrollKpiAccuracyBasisDto {
  @ApiProperty({ description: 'Received lines nobody corrected' }) right: number;
  @ApiProperty() all: number;
}

@ApiSchema({ name: 'PayrollKpiShelfBasis' })
export class PayrollKpiShelfBasisDto {
  @ApiProperty() workedDays: number;
  @ApiProperty({ description: 'Days rated on the spot at the handover' }) reviewedDays: number;
  @ApiProperty({ type: String, nullable: true }) reviewPercent: string | null;
  @ApiProperty({ description: 'Worked days without a video, each «Муу»' })
  daysWithoutVideo: number;
  @ApiProperty() ratedVideoDays: number;
  @ApiProperty({ type: String, nullable: true }) videoPercent: string | null;
}

@ApiSchema({ name: 'PayrollKpiDaysBasis' })
export class PayrollKpiDaysBasisDto {
  @ApiProperty() done: number;
  @ApiProperty() due: number;
}

@ApiSchema({ name: 'PayrollKpiShare' })
export class PayrollKpiShareDto {
  @ApiProperty() days: number;
  @ApiProperty() monthDays: number;
}

@ApiSchema({ name: 'PayrollKpiWeeksBasis' })
export class PayrollKpiWeeksBasisDto {
  @ApiProperty() done: number;
  @ApiProperty({ description: 'Of the four weekly checks a month asks for, those due so far' })
  due: number;
}

@ApiSchema({ name: 'PayrollKpiCountsBasis' })
export class PayrollKpiCountsBasisDto {
  @ApiProperty({ description: 'Stocktakes the person was called to and marked on' }) all: number;
  @ApiProperty() absent: number;
}

@ApiSchema({ name: 'PayrollKpiChargesBasis' })
export class PayrollKpiChargesBasisDto {
  @ApiProperty({ description: 'Outages charged to the person (ADR-0395)' }) outages: number;
  @ApiProperty() overstock: number;
  @ApiProperty({ ...AMOUNT, description: 'Taken off the item' }) total: string;
}

@ApiSchema({ name: 'PayrollKpiBasis' })
export class PayrollKpiBasisDto {
  @ApiProperty({ enum: KPI_BASIS_KINDS, enumName: 'KpiBasisKind' }) kind: KpiBasisKind;
  @ApiProperty({ type: String, nullable: true, description: 'The first counted day; null: none' })
  from: string | null;
  @ApiProperty() to: string;
  @ApiProperty({ description: 'Days of the month before KPI results are counted, earned whole' })
  fullDays: number;
  @ApiProperty() monthDays: number;
  @ApiProperty() good: number;
  @ApiProperty() fair: number;
  @ApiProperty() poor: number;
  @ApiProperty() notWorked: number;
  @ApiProperty({ description: 'Periods worked and not rated yet; approval needs 0' })
  missing: number;
  @ApiProperty({ type: String, nullable: true, description: 'The counted days’ measured percent' })
  measuredPercent: string | null;
  @ApiPropertyOptional({
    type: PayrollKpiShareDto,
    nullable: true,
    description: 'The workdays of someone who joined or left inside the month, sharing the score',
  })
  share?: PayrollKpiShareDto | null;
  @ApiPropertyOptional({ type: PayrollKpiPlanBasisDto, nullable: true })
  plan?: PayrollKpiPlanBasisDto | null;
  @ApiPropertyOptional({ type: PayrollKpiRaceBasisDto, nullable: true })
  race?: PayrollKpiRaceBasisDto | null;
  @ApiPropertyOptional({ type: PayrollKpiCutsBasisDto, nullable: true })
  cuts?: PayrollKpiCutsBasisDto | null;
  @ApiPropertyOptional({ type: PayrollKpiAccuracyBasisDto, nullable: true })
  accuracy?: PayrollKpiAccuracyBasisDto | null;
  @ApiPropertyOptional({ type: PayrollKpiShelfBasisDto, nullable: true })
  shelf?: PayrollKpiShelfBasisDto | null;
  @ApiPropertyOptional({ type: PayrollKpiDaysBasisDto, nullable: true })
  days?: PayrollKpiDaysBasisDto | null;
  @ApiPropertyOptional({ type: PayrollKpiWeeksBasisDto, nullable: true })
  weeks?: PayrollKpiWeeksBasisDto | null;
  @ApiPropertyOptional({
    type: PayrollKpiCountsBasisDto,
    nullable: true,
    description: 'How they took part is in good, fair and poor',
  })
  counts?: PayrollKpiCountsBasisDto | null;
  @ApiPropertyOptional({ type: PayrollKpiChargesBasisDto, nullable: true })
  charges?: PayrollKpiChargesBasisDto | null;
}

@ApiSchema({ name: 'PayrollPayslipItem' })
export class PayrollPayslipItemDto {
  @ApiProperty() id: number;
  @ApiProperty() key: string;
  @ApiProperty() name: string;
  @ApiProperty({ enum: KPI_SOURCES, enumName: 'KpiSource' }) source: KpiSource;
  @ApiProperty(AMOUNT) amount: string;
  @ApiProperty({ type: String, nullable: true, description: 'null: not scored yet' })
  scorePercent: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'ATTENDANCE: attended ÷ workdays as a percent',
  })
  basePercent: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'ATTENDANCE: taken off for late days' })
  penaltyPercent: string | null;
  @ApiProperty(AMOUNT) earned: string;
  @ApiProperty({ type: String, nullable: true }) note: string | null;
  @ApiProperty({ type: String, nullable: true }) scoredByName: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) scoredAt: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'A score below this percent earns nothing (ADR-0378); null: no threshold',
  })
  thresholdPercent: string | null;
  @ApiProperty({ enum: KPI_EVALUATOR_KINDS, enumName: 'KpiEvaluatorKind', nullable: true })
  evaluatorKind: KpiEvaluatorKind | null;
  @ApiProperty({ type: String, nullable: true }) evaluatorName: string | null;
  @ApiProperty({ enum: KPI_FREQUENCIES, enumName: 'KpiFrequency' }) frequency: KpiFrequency;
  @ApiProperty({ enum: KPI_RULES, enumName: 'KpiRule' }) rule: KpiRule;
  @ApiProperty({
    type: PayrollKpiBasisDto,
    nullable: true,
    description: 'What the score was computed from; null when a person typed it',
  })
  basis: PayrollKpiBasisDto | null;
}

export class PayrollMyKpiQueryDto {
  @ApiProperty({ example: '2026-12' }) @Matches(PAYROLL_MONTH_PATTERN) month: string;
}

@ApiSchema({ name: 'PayrollMyKpiItem' })
export class PayrollMyKpiItemDto extends PickType(PayrollPayslipItemDto, [
  'key',
  'name',
  'source',
  'amount',
  'scorePercent',
  'thresholdPercent',
  'frequency',
  'evaluatorName',
  'basis',
] as const) {
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'What it pays as things stand; null while nobody can say',
  })
  earned: string | null;
}

/** An employee's own KPIs of a month as they stand now (the approved month: as it was paid). */
@ApiSchema({ name: 'PayrollMyKpi' })
export class PayrollMyKpiDto {
  @ApiProperty({ example: '2026-12' }) month: string;
  @ApiProperty() approved: boolean;
  @ApiProperty(AMOUNT) amount: string;
  @ApiProperty(AMOUNT) earned: string;
  @ApiProperty({ type: [PayrollMyKpiItemDto] }) items: PayrollMyKpiItemDto[];
}

@ApiSchema({ name: 'PayrollPayslipAdjustment' })
export class PayrollPayslipAdjustmentDto {
  @ApiProperty() id: number;
  @ApiProperty({ enum: PAYROLL_ADJUSTMENT_KINDS, enumName: 'PayrollAdjustmentKind' })
  kind: PayrollAdjustmentKind;
  @ApiProperty() name: string;
  @ApiProperty(AMOUNT) amount: string;
  @ApiProperty({ description: 'An addition that is part of gross' }) taxable: boolean;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt: string;
}

@ApiSchema({ name: 'PayrollPayslipAdvance' })
export class PayrollPayslipAdvanceDto {
  @ApiProperty() id: number;
  @ApiProperty(AMOUNT) amount: string;
  @ApiProperty() paidOn: string;
  @ApiProperty({ type: String, nullable: true }) note: string | null;
}

@ApiSchema({ name: 'PayrollSourcePayslipEntry' })
export class PayrollSourcePayslipEntryDto {
  @ApiProperty() id: number;
  @ApiProperty() name: string;
  @ApiProperty({ enum: ['EXPIRY_SALE', 'EXPIRY_RETURN', 'STOCK_COUNT', 'CARRY_OVER'] })
  sourceKind: 'EXPIRY_SALE' | 'EXPIRY_RETURN' | 'STOCK_COUNT' | 'CARRY_OVER';
  @ApiProperty({
    enum: ['EXPIRY', 'STOCK_COUNT', 'OTHER'],
    nullable: true,
    description: 'The payslip group of a CARRY_OVER',
  })
  carriedGroup: 'EXPIRY' | 'STOCK_COUNT' | 'OTHER' | null;
  @ApiProperty() sourceReference: string;
  @ApiProperty({ ...AMOUNT, description: 'Positive deduction or negative untaxed refund' })
  amount: string;
}

/** One of the caller's own deductions not on an approved payslip yet (ADR-0359 #12). */
@ApiSchema({ name: 'PayrollMyPendingDeduction' })
export class PayrollMyPendingDeductionDto extends PayrollSourcePayslipEntryDto {
  @ApiProperty({ type: String, nullable: true, description: 'The month it is set for' })
  month: string | null;
}

@ApiSchema({ name: 'PayrollSourceSettlement' })
export class PayrollSourceSettlementDto {
  @ApiProperty() id: number;
  @ApiProperty() runId: number;
  @ApiProperty(AMOUNT) amount: string;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) releasedAt: string | null;
}

@ApiSchema({ name: 'PayrollSourceDeduction' })
export class PayrollSourceDeductionDto extends PayrollSourcePayslipEntryDto {
  @ApiProperty() sourceKey: string;
  @ApiProperty() userId: number;
  @ApiProperty({ type: String, nullable: true }) requestedMonth: string | null;
  @ApiProperty({ type: String, nullable: true }) assignedMonth: string | null;
  @ApiProperty({ type: Number, nullable: true }) reversesId: number | null;
  @ApiProperty({
    enum: PAYROLL_SOURCE_STATES,
    description: 'WAITING_TURN: the person is paid by the turn, the next one takes it (ADR-0402)',
  })
  state: PayrollSourceState;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
  @ApiProperty({ type: [PayrollSourceSettlementDto] }) settlements: PayrollSourceSettlementDto[];
}

export class PayrollSourceDeductionsQueryDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(160) sourceReference?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(160) sourceKey?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(queryInteger) @IsInt() @Min(1) userId?: number;
  @ApiPropertyOptional() @IsOptional() @Matches(PAYROLL_MONTH_PATTERN) month?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(queryBoolean) @IsBoolean() pendingOnly?: boolean;
}

@ApiSchema({ name: 'PayrollSourceMonthRequest' })
export class PayrollSourceMonthRequestDto {
  @ApiProperty({ description: 'Chosen payroll month with no approved run', example: '2026-12' })
  @Matches(PAYROLL_MONTH_PATTERN)
  month: string;
}

/** A payslip as its employee reads it (ADR-0235 #9): no employer's cost. */
@ApiSchema({ name: 'PayrollAttendanceCutDay' })
export class PayrollAttendanceCutDayDto {
  @ApiProperty({ example: '2026-12-26' }) date: string;
  @ApiProperty({ enum: ATTENDANCE_CUT_KINDS, enumName: 'PayrollAttendanceCutKind' })
  kind: AttendanceCutKind;
  @ApiProperty() minutes: number;
}

/** What the salary taken off for missed hours was counted from (ADR-0391). */
@ApiSchema({ name: 'PayrollAttendanceCut' })
export class PayrollAttendanceCutDto {
  @ApiProperty({ type: String, nullable: true, description: 'The first day counted' })
  from: string | null;
  @ApiProperty({ type: String, nullable: true }) to: string | null;
  @ApiProperty({ description: 'The minutes the whole month plans' }) monthMinutes: number;
  @ApiProperty() missedMinutes: number;
  @ApiProperty({ type: [PayrollAttendanceCutDayDto] }) days: PayrollAttendanceCutDayDto[];
  @ApiProperty({ description: 'Counted days without a shift: nothing is taken off for them' })
  unplannedDays: number;
}

@ApiSchema({ name: 'PayrollPayslip' })
export class PayrollPayslipDto {
  @ApiProperty() id: number;
  @ApiProperty() runId: number;
  @ApiProperty({
    enum: PAYROLL_RUN_KINDS,
    enumName: 'PayrollRunKind',
    description: 'TURN: the pay of one turn, turnFrom to turnTo (ADR-0402)',
  })
  kind: PayrollRunKind;
  @ApiProperty({ example: '2026-10', description: 'A turn’s: the month it ended in' })
  month: string;
  @ApiProperty({ type: String, nullable: true, example: '2026-12-07' }) turnFrom: string | null;
  @ApiProperty({ type: String, nullable: true, example: '2026-12-15' }) turnTo: string | null;
  @ApiProperty({ enum: PAYROLL_RUN_STATUSES, enumName: 'PayrollRunStatus' })
  runStatus: PayrollRunStatus;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) approvedAt: string | null;
  @ApiProperty() userId: number;
  @ApiProperty() fullName: string;
  @ApiProperty({ type: String, nullable: true }) position: string | null;
  @ApiProperty({ type: String, nullable: true }) divisionName: string | null;
  @ApiProperty({
    ...AMOUNT,
    description:
      'The fixed salary paid this month: the monthly salary × salaryDays ÷ salaryMonthDays for someone who joined or left inside the month',
  })
  baseSalary: string;
  @ApiProperty({ ...AMOUNT, description: 'The monthly fixed salary of the terms' })
  monthlySalary: string;
  @ApiProperty({
    type: Number,
    nullable: true,
    description:
      'Planned workdays inside the employed span of the month (null: computed before 2026-11-21)',
  })
  salaryDays: number | null;
  @ApiProperty({
    type: Number,
    nullable: true,
    description:
      'Planned workdays of the whole month; the salary is prorated when salaryDays is fewer',
  })
  salaryMonthDays: number | null;
  @ApiProperty() paysSocialInsurance: boolean;
  @ApiProperty({ description: 'False: attendance is not tracked, the attendance item is full' })
  attendanceMeasured: boolean;
  @ApiProperty({ type: Number, nullable: true }) workdays: number | null;
  @ApiProperty({ type: Number, nullable: true }) attendedDays: number | null;
  @ApiProperty({ type: Number, nullable: true }) lateDays: number | null;
  @ApiProperty({ ...AMOUNT, description: 'Taken off baseSalary for the planned hours missed' })
  attendanceCut: string;
  @ApiProperty({ type: PayrollAttendanceCutDto, nullable: true })
  attendanceBasis: PayrollAttendanceCutDto | null;
  @ApiProperty({ type: [PayrollPayslipItemDto] }) items: PayrollPayslipItemDto[];
  @ApiProperty({ type: [PayrollPayslipAdjustmentDto] }) adjustments: PayrollPayslipAdjustmentDto[];
  @ApiProperty({ type: [PayrollPayslipAdvanceDto] }) advances: PayrollPayslipAdvanceDto[];
  @ApiPropertyOptional({ type: [PayrollSourcePayslipEntryDto] })
  sourceDeductions?: PayrollSourcePayslipEntryDto[];
  @ApiProperty() unscoredCount: number;
  @ApiProperty(AMOUNT) kpiTotal: string;
  @ApiProperty(AMOUNT) taxableAdditions: string;
  @ApiProperty({ ...AMOUNT, description: 'Salary − missed hours + KPI + taxable additions' })
  gross: string;
  @ApiProperty(AMOUNT) siBase: string;
  @ApiProperty({ ...AMOUNT, description: 'НДШ, the employee’s share' }) employeeSi: string;
  @ApiProperty(AMOUNT) pitCredit: string;
  @ApiProperty({ ...AMOUNT, description: 'ХХОАТ after the credit' }) pit: string;
  @ApiProperty(AMOUNT) advance: string;
  @ApiProperty(AMOUNT) otherAdditions: string;
  @ApiProperty({ ...AMOUNT, description: 'Taken this month: the three groups below' })
  deductions: string;
  @ApiProperty({ ...AMOUNT, description: 'Expiry loss taken this month' }) deductionsExpiry: string;
  @ApiProperty({ ...AMOUNT, description: 'Count shortage taken this month' })
  deductionsCount: string;
  @ApiProperty({ ...AMOUNT, description: 'Other deductions taken this month' })
  deductionsOther: string;
  @ApiProperty({ ...AMOUNT, description: 'Deductions the pay did not cover: the next month' })
  carried: string;
  @ApiProperty({ ...AMOUNT, description: 'Paid out; negative when advances exceed the pay' })
  net: string;
}

/** A payslip on HR's side: the employer's insurance and the whole cost beside it. */
@ApiSchema({ name: 'PayrollLine' })
export class PayrollLineDto extends PayrollPayslipDto {
  @ApiProperty(AMOUNT) employerSi: string;
  @ApiProperty({ ...AMOUNT, description: 'Gross + untaxed additions + the employer’s insurance' })
  totalCost: string;
}

@ApiSchema({ name: 'PayrollRunTotals' })
export class PayrollRunTotalsDto {
  @ApiProperty(AMOUNT) baseSalary: string;
  @ApiProperty(AMOUNT) kpiTotal: string;
  @ApiProperty(AMOUNT) gross: string;
  @ApiProperty(AMOUNT) employeeSi: string;
  @ApiProperty(AMOUNT) employerSi: string;
  @ApiProperty(AMOUNT) pit: string;
  @ApiProperty(AMOUNT) advance: string;
  @ApiProperty(AMOUNT) otherAdditions: string;
  @ApiProperty(AMOUNT) deductions: string;
  @ApiProperty(AMOUNT) carried: string;
  @ApiProperty(AMOUNT) net: string;
  @ApiProperty(AMOUNT) totalCost: string;
}

/** Whose turn a run pays, both days counted (ADR-0402). */
@ApiSchema({ name: 'PayrollTurn' })
export class PayrollTurnDto {
  @ApiProperty() userId: number;
  @ApiProperty() fullName: string;
  @ApiProperty({ example: '2026-12-07' }) from: string;
  @ApiProperty({ example: '2026-12-15' }) to: string;
  @ApiProperty() days: number;
}

@ApiSchema({ name: 'PayrollRun' })
export class PayrollRunDto {
  @ApiProperty() id: number;
  @ApiProperty({ enum: PAYROLL_RUN_KINDS, enumName: 'PayrollRunKind' }) kind: PayrollRunKind;
  @ApiProperty({ example: '2026-10', description: 'A turn’s: the month it ended in' })
  month: string;
  @ApiProperty({ type: PayrollTurnDto, nullable: true, description: 'Null on a month’s run' })
  turn: PayrollTurnDto | null;
  @ApiProperty({ enum: PAYROLL_RUN_STATUSES, enumName: 'PayrollRunStatus' })
  status: PayrollRunStatus;
  @ApiProperty({ type: String, nullable: true }) note: string | null;
  @ApiProperty({ type: PayrollSettingsDto, description: 'The rates the lines were computed with' })
  settings: PayrollSettingsDto;
  @ApiProperty({ type: String, nullable: true, description: 'The last day of attendance read' })
  attendanceTo: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) computedAt: string;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt: string;
  @ApiProperty({ type: String, nullable: true }) createdByName: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) submittedAt: string | null;
  @ApiProperty({ type: String, nullable: true }) submittedByName: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) approvedAt: string | null;
  @ApiProperty({ type: String, nullable: true }) approvedByName: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) reopenedAt: string | null;
  @ApiProperty({ type: String, nullable: true }) reopenedByName: string | null;
  @ApiProperty({ type: String, nullable: true }) reopenReason: string | null;
  @ApiProperty() lineCount: number;
  @ApiProperty({ description: 'MANUAL items without a score; approval needs 0' })
  unscoredCount: number;
  @ApiProperty({ type: PayrollRunTotalsDto }) totals: PayrollRunTotalsDto;
}

/** A stocktake by which the next cashier takes the turn over (ADR-0402). */
@ApiSchema({ name: 'PayrollTurnCount' })
export class PayrollTurnCountDto {
  @ApiProperty() id: number;
  @ApiProperty({ type: String, nullable: true }) number: string | null;
  @ApiProperty({ example: '2026-12-16' }) day: string;
  @ApiProperty() warehouseName: string;
  @ApiProperty({ description: 'Approved; the turn’s approval waits for every one of them' })
  finished: boolean;
}

@ApiSchema({ name: 'PayrollRunDetail' })
export class PayrollRunDetailDto extends PayrollRunDto {
  @ApiProperty({
    description: 'Open deductions assigned to a DRAFT or REVIEW since it was computed',
  })
  newDeductions: number;
  @ApiProperty({ type: [PayrollTurnCountDto], description: 'A turn’s; empty on a month’s run' })
  handoverCounts: PayrollTurnCountDto[];
  @ApiProperty({ type: [PayrollLineDto] }) lines: PayrollLineDto[];
}

@ApiSchema({ name: 'PayrollRunCreateRequest' })
export class PayrollRunCreateRequestDto {
  @ApiProperty({ example: '2026-10' }) @Matches(PAYROLL_MONTH_PATTERN) month: string;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(PAYROLL_LIMITS.maxNote)
  note?: string | null;
}

@ApiSchema({ name: 'PayrollTurnDaysRequest' })
export class PayrollTurnDaysRequestDto {
  @ApiProperty({ example: '2026-12-07' }) @IsDateOnly() from: string;
  @ApiProperty({ example: '2026-12-15', description: 'The last day counted, not after today' })
  @IsDateOnly()
  to: string;
}

@ApiSchema({ name: 'PayrollTurnCreateRequest' })
export class PayrollTurnCreateRequestDto extends PayrollTurnDaysRequestDto {
  @ApiProperty() @IsInt() @Min(1) userId: number;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(PAYROLL_LIMITS.maxNote)
  note?: string | null;
}

/** Days a person came to work one after another: what reads as one turn not paid yet. */
@ApiSchema({ name: 'PayrollTurnStretch' })
export class PayrollTurnStretchDto {
  @ApiProperty() from: string;
  @ApiProperty() to: string;
  @ApiProperty({ description: 'Days with a punch' }) workedDays: number;
  @ApiProperty({ description: 'The person was here yesterday or today: the turn may still run' })
  running: boolean;
}

@ApiSchema({ name: 'PayrollTurnPerson' })
export class PayrollTurnPersonDto {
  @ApiProperty() userId: number;
  @ApiProperty() fullName: string;
  @ApiProperty({ type: String, nullable: true }) position: string | null;
  @ApiProperty({ description: 'False: no salary is set, so no turn can be opened' })
  hasTerms: boolean;
  @ApiProperty({ type: String, nullable: true, description: 'The last day a turn already holds' })
  paidTo: string | null;
  @ApiProperty({ type: [PayrollTurnStretchDto] }) unpaid: PayrollTurnStretchDto[];
}

@ApiSchema({ name: 'PayrollRecomputeRequest' })
export class PayrollRecomputeRequestDto {
  @ApiPropertyOptional({
    description:
      'Also bring the snapshot to the terms as they are now: salaries, items, who is on the run',
  })
  @IsOptional()
  @IsBoolean()
  refreshTerms?: boolean;
}

@ApiSchema({ name: 'PayrollAdjustmentRequest' })
export class PayrollAdjustmentRequestDto {
  @ApiProperty({ enum: PAYROLL_ADJUSTMENT_KINDS, enumName: 'PayrollAdjustmentKind' })
  @IsIn(PAYROLL_ADJUSTMENT_KINDS)
  kind: PayrollAdjustmentKind;
  @ApiProperty() @Transform(trimmed) @IsString() @MaxLength(PAYROLL_LIMITS.maxName) name: string;
  @ApiProperty(AMOUNT) @IsString() @Matches(PAYROLL_AMOUNT_PATTERN) amount: string;
  @ApiPropertyOptional({ description: 'ADDITION only: taxed with the pay (part of gross)' })
  @IsOptional()
  @IsBoolean()
  taxable?: boolean;
}

// ── scoring ────────────────────────────────────────────────────────────────

@ApiSchema({ name: 'PayrollScoreEntry' })
export class PayrollScoreEntryDto {
  @ApiProperty() @IsInt() @Min(1) itemId: number;
  @ApiProperty({
    ...PERCENT,
    type: String,
    nullable: true,
    description: 'null takes the score back',
  })
  @ValidateIf((_, value) => value !== null)
  @IsString()
  // Only a race's score passes 100; the service knows which item is one.
  @Matches(KPI_RACE_PERCENT_PATTERN)
  scorePercent: string | null;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(PAYROLL_LIMITS.maxNote)
  note?: string | null;
}

@ApiSchema({ name: 'PayrollScoresRequest' })
export class PayrollScoresRequestDto {
  @ApiProperty({ type: [PayrollScoreEntryDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(PAYROLL_LIMITS.maxScores)
  @ValidateNested({ each: true })
  @Type(() => PayrollScoreEntryDto)
  scores: PayrollScoreEntryDto[];
}

@ApiSchema({ name: 'PayrollScoringItem' })
export class PayrollScoringItemDto {
  @ApiProperty() itemId: number;
  @ApiProperty() name: string;
  @ApiProperty({ type: String, nullable: true }) scorePercent: string | null;
  @ApiProperty({ type: String, nullable: true }) note: string | null;
  @ApiProperty({ type: String, nullable: true }) scoredByName: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) scoredAt: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'Below it the item earns nothing' })
  thresholdPercent: string | null;
  @ApiProperty({ enum: KPI_EVALUATOR_KINDS, enumName: 'KpiEvaluatorKind', nullable: true })
  evaluatorKind: KpiEvaluatorKind | null;
  @ApiProperty({ type: String, nullable: true }) evaluatorName: string | null;
  @ApiProperty({ enum: KPI_FREQUENCIES, enumName: 'KpiFrequency' }) frequency: KpiFrequency;
}

@ApiSchema({ name: 'PayrollScoringLine' })
export class PayrollScoringLineDto {
  @ApiProperty() lineId: number;
  @ApiProperty() userId: number;
  @ApiProperty() fullName: string;
  @ApiProperty({ type: String, nullable: true }) position: string | null;
  @ApiProperty({ type: String, nullable: true }) divisionName: string | null;
  @ApiProperty({ description: 'False: attendance is not tracked for this person' })
  attendanceMeasured: boolean;
  @ApiProperty({ type: Number, nullable: true }) workdays: number | null;
  @ApiProperty({ type: Number, nullable: true }) attendedDays: number | null;
  @ApiProperty({ type: Number, nullable: true }) lateDays: number | null;
  @ApiProperty({ type: [PayrollScoringItemDto] }) items: PayrollScoringItemDto[];
}

/** What a scorer sees: the people and their work-evaluation items, never an amount. */
@ApiSchema({ name: 'PayrollScoring' })
export class PayrollScoringDto {
  @ApiProperty() runId: number;
  @ApiProperty({ example: '2026-10' }) month: string;
  @ApiProperty({ enum: PAYROLL_RUN_STATUSES, enumName: 'PayrollRunStatus' })
  status: PayrollRunStatus;
  @ApiProperty({ type: [PayrollScoringLineDto] }) lines: PayrollScoringLineDto[];
}

@ApiSchema({ name: 'PayrollScoringRun' })
export class PayrollScoringRunDto {
  @ApiProperty() runId: number;
  @ApiProperty({ example: '2026-10' }) month: string;
  @ApiProperty({ enum: PAYROLL_RUN_STATUSES, enumName: 'PayrollRunStatus' })
  status: PayrollRunStatus;
  @ApiProperty() manualCount: number;
  @ApiProperty() unscoredCount: number;
}
