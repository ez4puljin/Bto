import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import {
  SALE_KINDS,
  SALE_REVIEW_BANDS,
  SALE_REVIEW_DAYS,
  SALE_REVIEW_SORTS,
  type SaleKind,
  type SaleReviewBand,
  type SaleReviewDay,
  type SaleReviewSort,
  TENDER_KINDS,
  type TenderKind,
  VOID_REVIEW_OUTCOMES,
  type VoidReviewOutcome,
} from '@tugeel/shared/pos';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Min } from 'class-validator';
import { PageQueryDto } from '../../../common/pagination/page';

/** ADR-0343: «Касс камер хяналт» — which day, and the camera operator's filters. */
@ApiSchema({ name: 'PosSaleReviewDayQuery' })
export class SaleReviewDayQueryDto {
  @ApiProperty({ enum: SALE_REVIEW_DAYS })
  @IsIn(SALE_REVIEW_DAYS)
  day: SaleReviewDay;
}

@ApiSchema({ name: 'PosSaleReviewQuery' })
export class SaleReviewQueryDto extends PageQueryDto {
  @ApiProperty({ enum: SALE_REVIEW_DAYS })
  @IsIn(SALE_REVIEW_DAYS)
  day: SaleReviewDay;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) tillId?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) cashierUserId?: number;
  @ApiPropertyOptional({ enum: ['true', 'false'], description: 'Checked (true) or not (false)' })
  @IsOptional()
  @IsIn(['true', 'false'])
  reviewed?: 'true' | 'false';
  @ApiPropertyOptional({ enum: SALE_REVIEW_BANDS })
  @IsOptional()
  @IsIn(SALE_REVIEW_BANDS)
  band?: SaleReviewBand;
  @ApiPropertyOptional({ enum: VOID_REVIEW_OUTCOMES })
  @IsOptional()
  @IsIn(VOID_REVIEW_OUTCOMES)
  outcome?: VoidReviewOutcome;
  @ApiPropertyOptional({ enum: SALE_REVIEW_SORTS, default: 'AMOUNT' })
  @IsOptional()
  @IsIn(SALE_REVIEW_SORTS)
  sort?: SaleReviewSort;
}

@ApiSchema({ name: 'PosSaleReviewTender' })
export class SaleReviewTenderDto {
  @ApiProperty({ enum: TENDER_KINDS }) kind: TenderKind;
  @ApiProperty({ type: String, nullable: true }) paymentTypeName: string | null;
  @ApiProperty({ example: '12000.00' }) amount: string;
  @ApiProperty({ type: String, nullable: true, example: '20000.00' }) tendered: string | null;
}

@ApiSchema({ name: 'PosSaleReviewRow' })
export class SaleReviewRowDto {
  @ApiProperty() id: number;
  @ApiProperty() number: string;
  @ApiProperty({ enum: SALE_KINDS }) kind: SaleKind;
  @ApiProperty() tillId: number;
  @ApiProperty() tillCode: string;
  @ApiProperty() cashierUserId: number;
  @ApiProperty({ type: String, nullable: true }) cashierName: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) soldAt: string;
  @ApiProperty({ example: '2026-12-12' }) soldDay: string;
  @ApiProperty({ example: '12000.00' }) total: string;
  @ApiProperty({ enum: SALE_REVIEW_BANDS }) band: SaleReviewBand;
  @ApiProperty() lineCount: number;
  @ApiProperty({ type: [SaleReviewTenderDto] }) tenders: SaleReviewTenderDto[];
  @ApiProperty({ type: String, nullable: true }) reviewedByName: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) reviewedAt: string | null;
  @ApiProperty({ enum: VOID_REVIEW_OUTCOMES, nullable: true })
  reviewOutcome: VoidReviewOutcome | null;
  @ApiProperty({ type: String, nullable: true }) reviewNote: string | null;
}

@ApiSchema({ name: 'PosSaleReviewLine' })
export class SaleReviewLineDto {
  @ApiProperty() lineNo: number;
  @ApiProperty() productSku: string;
  @ApiProperty() productName: string;
  @ApiProperty() uomName: string;
  @ApiProperty({ example: '2' }) qty: string;
  @ApiProperty({ example: '3500.00' }) unitPrice: string;
  @ApiProperty({ example: '0.00' }) discountAmount: string;
  @ApiProperty({ example: '7000.00' }) total: string;
}

@ApiSchema({ name: 'PosSaleReviewDetail' })
export class SaleReviewDetailDto extends SaleReviewRowDto {
  @ApiProperty({ example: '12000.00' }) subtotal: string;
  @ApiProperty({ example: '0.00' }) discountTotal: string;
  @ApiProperty({ type: String, nullable: true }) approvedByName: string | null;
  @ApiProperty({ type: String, nullable: true }) customerName: string | null;
  @ApiProperty({ type: [SaleReviewLineDto] }) lines: SaleReviewLineDto[];
}

@ApiSchema({ name: 'PosSaleReviewPage' })
export class SaleReviewPageDto {
  @ApiProperty({ type: [SaleReviewRowDto] }) data: SaleReviewRowDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor: string | null;
}

@ApiSchema({ name: 'PosSaleReviewQuota' })
export class SaleReviewQuotaDto {
  @ApiProperty({ description: 'Receipts of the band checked on the day' }) reviewed: number;
  @ApiProperty({ description: 'How many are to be checked each day' }) target: number;
  @ApiProperty({ description: 'Receipts of the band sold on the day' }) available: number;
}

@ApiSchema({ name: 'PosSaleReviewTill' })
export class SaleReviewTillDto {
  @ApiProperty() id: number;
  @ApiProperty({ example: 'K1' }) code: string;
}

@ApiSchema({ name: 'PosSaleReviewCashier' })
export class SaleReviewCashierDto {
  @ApiProperty() id: number;
  @ApiProperty() name: string;
}

@ApiSchema({ name: 'PosSaleReviewOverview' })
export class SaleReviewOverviewDto {
  @ApiProperty({ example: '2026-12-12' }) day: string;
  @ApiProperty({ example: '100000.00', description: 'A sale of at least this is high-amount' })
  highFrom: string;
  @ApiProperty() salesCount: number;
  @ApiProperty() reviewedCount: number;
  @ApiProperty() issueCount: number;
  @ApiProperty({ type: SaleReviewQuotaDto }) high: SaleReviewQuotaDto;
  @ApiProperty({ type: SaleReviewQuotaDto }) low: SaleReviewQuotaDto;
  @ApiProperty({ type: [SaleReviewTillDto] }) tills: SaleReviewTillDto[];
  @ApiProperty({ type: [SaleReviewCashierDto] }) cashiers: SaleReviewCashierDto[];
}
