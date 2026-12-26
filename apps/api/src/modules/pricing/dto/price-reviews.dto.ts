import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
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
  Max,
  Min,
  ValidateIf,
} from 'class-validator';
import {
  PRICE_REVIEW_OUTCOMES,
  PRICE_REVIEW_REASONS,
  type PriceReviewOutcome,
  type PriceReviewReason,
  RECEIPT_PRICE_STATUSES,
  type ReceiptPriceStatus,
} from '@tugeel/shared/pricing';

export class PriceReviewListQueryDto {
  @ApiPropertyOptional({ enum: PRICE_REVIEW_REASONS })
  @IsOptional()
  @IsIn(PRICE_REVIEW_REASONS)
  reason?: PriceReviewReason;
  @ApiPropertyOptional({ description: 'The last eventId of the page before' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  cursor?: number;
  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}

@ApiSchema({ name: 'PriceReviewItem' })
export class PriceReviewItemDto {
  @ApiProperty() eventId: number;
  @ApiProperty() productId: number;
  @ApiProperty() sku: string;
  @ApiProperty() name: string;
  @ApiProperty() baseUomName: string;
  @ApiProperty({ enum: PRICE_REVIEW_REASONS }) reason: PriceReviewReason;
  @ApiProperty({ type: Number, nullable: true }) receiptId: number | null;
  @ApiProperty({ type: String, nullable: true }) receiptNumber: string | null;
  @ApiProperty({ type: String, format: 'date', nullable: true }) receiptDate: string | null;
  @ApiProperty({ type: [String] }) receiptWarehouses: string[];
  @ApiProperty({ type: [String], description: 'Who took the goods in' }) receivers: string[];
  @ApiProperty({ type: Number, nullable: true }) supplierId: number | null;
  @ApiProperty({ type: String, nullable: true }) supplierName: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt: string;
  @ApiProperty({ type: String, nullable: true, description: 'Whole MNT per base unit' })
  currentPrice: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'The rule’s lower price' })
  proposedPrice: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The supplier’s price per base unit (cost holders only)',
  })
  purchasePrice: string | null;
}

@ApiSchema({ name: 'PriceReviewPage' })
export class PriceReviewPageDto {
  @ApiProperty({ type: [PriceReviewItemDto] }) data: PriceReviewItemDto[];
  @ApiProperty({ type: Number, nullable: true }) nextCursor: number | null;
}

@ApiSchema({ name: 'PriceReviewCount' })
export class PriceReviewCountDto {
  @ApiProperty() total: number;
  @ApiProperty() decreases: number;
  @ApiProperty() noRule: number;
  @ApiProperty({
    description: 'Receipt prices changed after a person’s price or at a later price check',
  })
  repriced: number;
}

@ApiSchema({ name: 'ReceiptPriceReview' })
export class ReceiptPriceReviewDto {
  @ApiProperty() productId: number;
  @ApiProperty({
    enum: RECEIPT_PRICE_STATUSES,
    description:
      'A person answered; it waits; the supplier’s rule applied it; a later price replaced it',
  })
  status: ReceiptPriceStatus;
  @ApiProperty({ type: String, nullable: true, description: 'Who answered (REVIEWED)' })
  reviewedBy: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) reviewedAt: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Who last answered an earlier price of this receipt, when this one has no answer',
  })
  previousBy: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) previousAt: string | null;
}

export class ReceivingPriceReviewQueryDto {
  @ApiProperty({ example: '15,16', description: 'Receiving days, comma separated, at most 200' })
  @IsString()
  @Matches(/^[1-9]\d{0,14}(,[1-9]\d{0,14}){0,199}$/)
  batchIds: string;
}

export class ReceivingPriceReviewDto {
  @ApiProperty({ description: 'The receiving day' }) batchId: number;
  @ApiProperty({ description: 'The matched delivery note' }) receivingId: number;
  @ApiProperty() receiptId: number;
  @ApiProperty({ description: 'Whether the accountant has checked the receipt’s prices' })
  checked: boolean;
  @ApiProperty({ description: 'Products a person reviewed' }) reviewed: number;
  @ApiProperty({ description: 'Products whose price waits for a person' }) waiting: number;
  @ApiProperty({ type: [String], description: 'The newest reviewer first' })
  reviewedByNames: string[];
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) lastReviewedAt: string | null;
}

export class PriceReviewAnswerDto {
  @ApiProperty({ enum: PRICE_REVIEW_OUTCOMES })
  @IsIn(PRICE_REVIEW_OUTCOMES)
  action: PriceReviewOutcome;
  @ApiPropertyOptional({ description: 'For SET: whole MNT per base unit' })
  @ValidateIf((body: PriceReviewAnswerDto) => body.action === 'SET')
  @IsString()
  @Matches(/^[1-9]\d{0,11}$/)
  price?: string;
  @ApiPropertyOptional({
    description:
      'For SET: the price profile the product takes with the price; without it the supplier rule’s or today’s profile stays',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  profileId?: number;
}

export class PriceReviewKeepDto {
  @ApiProperty({ type: [Number] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @IsInt({ each: true })
  @Min(1, { each: true })
  eventIds: number[];
}

@ApiSchema({ name: 'PriceReviewKept' })
export class PriceReviewKeptDto {
  @ApiProperty() kept: number;
}
