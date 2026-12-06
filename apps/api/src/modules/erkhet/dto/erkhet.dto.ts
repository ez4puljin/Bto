import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import {
  ERKHET_COMPANY_ID_PATTERN,
  ERKHET_FAILURES,
  ERKHET_LIMITS,
  ERKHET_RESOLUTIONS,
  ERKHET_RUN_STATUSES,
  ERKHET_SYNC_ISSUES,
  ERKHET_SYNC_KINDS,
  type ErkhetFailure,
  type ErkhetResolution,
  type ErkhetRunStatus,
  type ErkhetSyncIssue,
  type ErkhetSyncKind,
} from '@tugeel/shared/erkhet';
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
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { PageQueryDto } from '../../../common/pagination/page';
import { ERXES_FACTS_FAILURES, type ErxesFactsFailure } from '../../erxes';
import {
  customerPlanOf,
  ERKHET_RUN_TRIGGERS,
  type ErkhetRunTrigger,
  productPlanOf,
} from '../schema';
import {
  ERKHET_CHECK_REASONS,
  type ErkhetCheck,
  erkhetOrigin,
} from '../services/erkhet-settings-flow.service';
import { ERKHET_INVENTORY_MAX_PAGES } from '../services/erkhet-inventory-flow.service';
import type { ErkhetItem, ErkhetOverview, ErkhetRun } from '../services/erkhet-sync.service';

const trimmed = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;
/** A typed address as `https://host`; anything else stays as typed and fails the pattern. */
const origin = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? (erkhetOrigin(value) ?? value.trim()) : value;
const queryBoolean = ({ value }: { value: unknown }) => {
  if (value === 'true' || value === true) return true;
  if (value === 'false' || value === false) return false;
  return value;
};

const ORIGIN = /^https:\/\/[^/\s]+$/;

// ------------------------------------------------------------------------------------------------
// Settings

@ApiSchema({ name: 'ErkhetSettingsUpdateRequest' })
export class UpdateErkhetSettingsDto {
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "Erkhet's address, https only",
  })
  @IsOptional()
  @Transform(origin)
  @IsString()
  @MaxLength(200)
  @Matches(ORIGIN)
  baseUrl?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, description: 'The company inside Erkhet' })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @Matches(ERKHET_COMPANY_ID_PATTERN)
  companyId?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @Length(1, 120)
  username?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    writeOnly: true,
    description: 'null removes the saved password. Never returned',
  })
  @IsOptional()
  @IsString()
  @Length(1, 200)
  password?: string | null;

  @ApiPropertyOptional({ description: 'A check every night' })
  @IsOptional()
  @IsBoolean()
  nightly?: boolean;
}

@ApiSchema({ name: 'ErkhetSettingsTestRequest' })
export class TestErkhetSettingsDto {
  @ApiPropertyOptional({ description: 'Typed values; the saved ones fill what is not typed' })
  @IsOptional()
  @Transform(origin)
  @IsString()
  @MaxLength(200)
  @Matches(ORIGIN)
  baseUrl?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @Matches(ERKHET_COMPANY_ID_PATTERN)
  companyId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @Length(1, 120)
  username?: string;

  @ApiPropertyOptional({ writeOnly: true })
  @IsOptional()
  @IsString()
  @Length(1, 200)
  password?: string;
}

@ApiSchema({ name: 'ErkhetSettings' })
export class ErkhetSettingsDto {
  @ApiProperty({ type: String, nullable: true }) baseUrl: string | null;
  @ApiProperty({ type: String, nullable: true }) companyId: string | null;
  @ApiProperty({ type: String, nullable: true }) username: string | null;
  @ApiProperty({ description: 'A password is saved' }) hasPassword: boolean;
  @ApiProperty({ description: 'A saved password ERKHET_KEY_SECRET no longer opens' })
  passwordUnreadable: boolean;
  @ApiProperty({
    type: String,
    nullable: true,
    description: '**** when a password is saved; none of its characters',
  })
  passwordMask: string | null;

  @ApiProperty({ description: 'ERKHET_KEY_SECRET is set, so a password can be saved' })
  secretReady: boolean;

  @ApiProperty() nightly: boolean;
  @ApiProperty({ description: 'Everything a check needs is saved' }) complete: boolean;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) updatedAt: Date | null;
  @ApiProperty({ type: String, nullable: true }) updatedBy: string | null;
}

@ApiSchema({ name: 'ErkhetSettingsTestResult' })
export class ErkhetCheckDto implements ErkhetCheck {
  @ApiProperty() ok: boolean;
  @ApiProperty({ enum: ERKHET_CHECK_REASONS, nullable: true })
  reason: ErkhetCheck['reason'];

  @ApiProperty({
    type: Number,
    nullable: true,
    description: "Erkhet's HTTP status, when it gave one",
  })
  status: number | null;
}

// ------------------------------------------------------------------------------------------------
// Checks

@ApiSchema({ name: 'ErkhetListSummary' })
export class ErkhetListSummaryDto {
  @ApiProperty({ description: "Rows in Erkhet's list" }) erkhet: number;
  @ApiProperty({ description: "Active rows on Bto's side" }) bto: number;
  @ApiProperty({ description: 'Erkhet rows that agree with Bto' }) agreed: number;
  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'integer' },
    description: 'Rows per issue',
  })
  issues: Partial<Record<ErkhetSyncIssue, number>>;
}

/** The full sync's outcome (ADR-0277). */
@ApiSchema({ name: 'ErkhetAutoSummary' })
export class ErkhetAutoSummaryDto {
  @ApiProperty({ description: 'Rows brought to Erkhet' }) applied: number;
  @ApiProperty({ description: 'Bto changed since the check: left alone' }) stale: number;
  @ApiProperty({ description: 'A rule of Bto refused the change' }) refused: number;
  @ApiProperty({ description: 'Open rows left for a person' }) left: number;
  @ApiProperty({ description: 'The full sync stopped on an error' }) failed: boolean;
  @ApiProperty({ type: String, format: 'date-time' }) at: string;
}

/** `POST sync/runs`: a plain check, or with `full` the night's whole sync now (ADR-0291 #5). */
@ApiSchema({ name: 'ErkhetStartRun' })
export class ErkhetStartRunDto {
  @ApiPropertyOptional({ description: "Bring Bto to Erkhet after the check, as the night's does" })
  @IsOptional()
  @IsBoolean()
  full?: boolean;
}

/** The details' fill after the full sync (ADR-0291). */
@ApiSchema({ name: 'ErkhetDetailsSummary' })
export class ErkhetDetailsSummaryDto {
  @ApiProperty({ description: 'Products that took something' }) products: number;
  @ApiProperty({ description: 'Barcodes added' }) barcodes: number;
  @ApiProperty({ description: "Products filed under Erkhet's category" }) categories: number;
  @ApiProperty({ description: 'Weights filled' }) weights: number;
  @ApiProperty({ description: 'e-Barimt classifications filled' }) classifications: number;
  @ApiProperty({ description: 'Boxes added' }) boxes: number;
  @ApiProperty({ description: 'Products given their supplier' }) suppliers: number;
  @ApiProperty({ description: 'Products a rule of Bto refused' }) refused: number;
  @ApiProperty({ description: 'The fill stopped on an error' }) failed: boolean;
  @ApiProperty({ type: String, format: 'date-time' }) at: string;
}

@ApiSchema({ name: 'ErkhetRunSummary' })
export class ErkhetRunSummaryDto {
  @ApiProperty({ type: ErkhetListSummaryDto }) customers: ErkhetListSummaryDto;
  @ApiProperty({ type: ErkhetListSummaryDto }) products: ErkhetListSummaryDto;
  @ApiPropertyOptional({
    type: ErkhetAutoSummaryDto,
    description: "What the full sync did after the night's check (ADR-0277)",
  })
  auto?: ErkhetAutoSummaryDto;
  @ApiPropertyOptional({
    type: ErkhetDetailsSummaryDto,
    description: 'What the details fill did after the full sync (ADR-0291)',
  })
  details?: ErkhetDetailsSummaryDto;
}

@ApiSchema({ name: 'ErkhetRun' })
export class ErkhetRunDto {
  @ApiProperty() id: number;
  @ApiProperty({ enum: ERKHET_RUN_STATUSES }) status: ErkhetRunStatus;
  @ApiProperty({ enum: ERKHET_RUN_TRIGGERS }) trigger: ErkhetRunTrigger;
  @ApiProperty({ type: String, nullable: true }) startedBy: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) finishedAt: string | null;
  @ApiProperty({ enum: ERKHET_FAILURES, nullable: true }) failure: ErkhetFailure | null;
  @ApiProperty({ type: ErkhetRunSummaryDto, nullable: true })
  summary: ErkhetRunSummaryDto | null;

  @ApiProperty({ description: 'Rows of this check still kept' }) itemCount: number;
}

@ApiSchema({ name: 'ErkhetOverview' })
export class ErkhetOverviewDto {
  @ApiProperty({ description: 'A complete sign-in is saved' }) configured: boolean;
  @ApiProperty() nightly: boolean;
  @ApiProperty({ type: ErkhetRunDto, nullable: true, description: 'Waiting or running now' })
  active: ErkhetRunDto | null;

  @ApiProperty({ type: ErkhetRunDto, nullable: true, description: 'The latest finished check' })
  latest: ErkhetRunDto | null;

  @ApiProperty({ type: ErkhetRunDto, nullable: true, description: 'A later check that failed' })
  failed: ErkhetRunDto | null;
}

export class ErkhetItemsQueryDto extends PageQueryDto {
  @ApiProperty({ enum: ERKHET_SYNC_KINDS })
  @IsIn(ERKHET_SYNC_KINDS)
  kind: ErkhetSyncKind;

  @ApiPropertyOptional({ enum: ERKHET_SYNC_ISSUES })
  @IsOptional()
  @IsIn(ERKHET_SYNC_ISSUES)
  issue?: ErkhetSyncIssue;

  @ApiPropertyOptional({
    description: "A code, a name or a barcode of either side, or Erkhet's group or category",
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  @ApiPropertyOptional({ description: 'true: only rows not settled yet' })
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean()
  open?: boolean;
}

@ApiSchema({ name: 'ErkhetCustomerPlan' })
export class ErkhetCustomerPlanDto {
  @ApiProperty() categoryId: number;
  @ApiProperty({ enum: ['DAY_20', 'MONTH_END'] }) settlementGroup: 'DAY_20' | 'MONTH_END';
  @ApiProperty({ enum: ['COMPANY', 'INDIVIDUAL'] }) kind: 'COMPANY' | 'INDIVIDUAL';
  @ApiProperty({ type: String, nullable: true }) phone: string | null;
}

@ApiSchema({ name: 'ErkhetProductPlan' })
export class ErkhetProductPlanDto {
  @ApiProperty({ type: String, nullable: true, description: '«Хэмжих нэгж код»' })
  unitCode: string | null;

  @ApiProperty({ type: String, nullable: true, description: '«Хэмжих нэгж нэр»' })
  unitName: string | null;

  @ApiProperty({ type: String, nullable: true, description: '«Задрах харьцаа» as Erkhet gives it' })
  packRatio: string | null;

  @ApiProperty({ type: String, nullable: true, description: '«Жин», kilograms per base unit' })
  weight: string | null;
}

@ApiSchema({ name: 'ErkhetItem' })
export class ErkhetItemDto {
  @ApiProperty() id: number;
  @ApiProperty({ enum: ERKHET_SYNC_KINDS }) kind: ErkhetSyncKind;
  @ApiProperty({ enum: ERKHET_SYNC_ISSUES }) issue: ErkhetSyncIssue;
  @ApiProperty({ type: String, nullable: true }) erkhetCode: string | null;
  @ApiProperty({ type: String, nullable: true }) erkhetName: string | null;
  @ApiProperty({ type: String, nullable: true }) erkhetGroup: string | null;
  @ApiProperty({ type: String, nullable: true }) erkhetBarcodes: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'MNT' }) erkhetPrice: string | null;
  @ApiProperty({ type: Number, nullable: true, description: 'The customer or product in Bto' })
  btoId: number | null;

  @ApiProperty({ type: String, nullable: true }) btoCode: string | null;
  @ApiProperty({ type: String, nullable: true }) btoName: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'MNT' }) btoPrice: string | null;
  @ApiProperty({ type: ErkhetCustomerPlanDto, nullable: true })
  plan: ErkhetCustomerPlanDto | null;

  @ApiProperty({
    type: ErkhetProductPlanDto,
    nullable: true,
    description: "What a product missing in Bto takes from Erkhet's list (ADR-0222)",
  })
  productPlan: ErkhetProductPlanDto | null;

  @ApiProperty({ enum: ERKHET_RESOLUTIONS, nullable: true }) resolution: ErkhetResolution | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) resolvedAt: string | null;
}

@ApiSchema({ name: 'ErkhetItemPage' })
export class ErkhetItemPageDto {
  @ApiProperty({ type: [ErkhetItemDto] }) data: ErkhetItemDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor: string | null;
}

@ApiSchema({ name: 'ErkhetApplyRequest' })
export class ErkhetApplyDto {
  @ApiPropertyOptional({
    type: [Number],
    description: `Chosen rows (1–${ERKHET_LIMITS.maxApply}); without them, a kind and an issue`,
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(ERKHET_LIMITS.maxApply)
  @Type(() => Number)
  @IsInt({ each: true })
  @Min(1, { each: true })
  itemIds?: number[];

  @ApiPropertyOptional({ enum: ERKHET_SYNC_KINDS })
  @ValidateIf((body: ErkhetApplyDto) => body.itemIds === undefined)
  @IsIn(ERKHET_SYNC_KINDS)
  kind?: ErkhetSyncKind;

  @ApiPropertyOptional({
    enum: ERKHET_SYNC_ISSUES,
    description: `Every open row of this issue, ${ERKHET_LIMITS.maxApply} at a time`,
  })
  @ValidateIf((body: ErkhetApplyDto) => body.itemIds === undefined)
  @IsIn(ERKHET_SYNC_ISSUES)
  issue?: ErkhetSyncIssue;

  @ApiPropertyOptional({
    description:
      'The category of a product added from Erkhet that erxes does not settle (ADR-0223); without it such rows are refused',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  categoryId?: number;

  @ApiPropertyOptional({
    description:
      'The price profile of a new or unpriced product that erxes does not settle (ADR-0223); without it such rows are refused',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  profileId?: number;
}

@ApiSchema({ name: 'ErkhetApplyResult' })
export class ErkhetApplyResultDto {
  @ApiProperty({ description: 'Bto now says what Erkhet says' }) applied: number;
  @ApiProperty({ description: 'Bto changed since the check: left alone' }) stale: number;
  @ApiProperty({ description: 'A rule of Bto refused the change' }) refused: number;
  @ApiProperty({ description: 'Already settled, or nothing to do' }) skipped: number;
  @ApiProperty({
    description:
      "Applied products that took the request's category or profile because erxes did not settle theirs (ADR-0223)",
  })
  fallback: number;
  @ApiProperty({
    enum: ERXES_FACTS_FAILURES,
    nullable: true,
    description: 'Why erxes was not read for the products; null when it was or was not needed',
  })
  erxesFailure: ErxesFactsFailure | null;
}

// ------------------------------------------------------------------------------------------------

export function toRunDto(run: ErkhetRun): ErkhetRunDto {
  return {
    ...run,
    createdAt: run.createdAt.toISOString(),
    finishedAt: run.finishedAt?.toISOString() ?? null,
  };
}

export function toOverviewDto(overview: ErkhetOverview): ErkhetOverviewDto {
  return {
    configured: overview.configured,
    nightly: overview.nightly,
    active: overview.active ? toRunDto(overview.active) : null,
    latest: overview.latest ? toRunDto(overview.latest) : null,
    failed: overview.failed ? toRunDto(overview.failed) : null,
  };
}

export function toItemDto(item: ErkhetItem): ErkhetItemDto {
  return {
    ...item,
    plan: customerPlanOf(item),
    productPlan: productPlanOf(item),
    erkhetPrice: item.erkhetPrice?.toFixed(2) ?? null,
    btoPrice: item.btoPrice?.toFixed(2) ?? null,
    resolvedAt: item.resolvedAt?.toISOString() ?? null,
  };
}

// ---- the inventory transactions, for the October replay (tools/erkhet-replay) ------------------

export class ErkhetInventoryQueryDto {
  @ApiProperty({ example: '2026-10-01' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  date: string;

  @ApiPropertyOptional({ description: 'The first page, from 1', default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100_000)
  page?: number;

  @ApiPropertyOptional({ description: 'Pages to read, 100 lines each', default: 10 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(ERKHET_INVENTORY_MAX_PAGES)
  pages?: number;
}

@ApiSchema({ name: 'ErkhetInventoryLine' })
export class ErkhetInventoryLineDto {
  @ApiProperty() recordId: number;
  @ApiProperty() trId: number;
  @ApiProperty() date: string;
  @ApiProperty() kind: number;
  @ApiProperty() accountCode: string;
  @ApiProperty() location: string;
  @ApiProperty() itemCode: string;
  @ApiProperty() itemName: string;
  @ApiProperty() count: string;
  @ApiProperty() unitPrice: string;
  @ApiProperty() debit: string;
  @ApiProperty() credit: string;
  @ApiProperty() discount: string;
  @ApiProperty() totalWithVat: string;
  @ApiProperty() party: string;
  @ApiProperty() description: string;
  @ApiProperty() billNumber: string;
  @ApiProperty() relAccounts: string;
  @ApiProperty() user: string;
}

@ApiSchema({ name: 'ErkhetInventoryPage' })
export class ErkhetInventoryPageDto {
  @ApiProperty({ type: [ErkhetInventoryLineDto] }) lines: ErkhetInventoryLineDto[];
  @ApiProperty({ type: Number, nullable: true }) nextPage: number | null;
}
