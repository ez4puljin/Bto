import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import {
  TRANSFER_CHECK_LIMITS,
  TRANSFER_CHECK_STATES,
  type TransferCheckState,
} from '@tugeel/shared/sales';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Matches,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

// «Хөдөлгөөн тулгах» (ADR-0375).

/** Up to 11 whole digits and 3 decimals, as the quantity columns hold. */
const QTY = /^\d{1,11}(\.\d{1,3})?$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const queryBoolean = ({ value }: { value: unknown }) => {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return value;
};

@ApiSchema({ name: 'SalesTransferCheckListQuery' })
export class TransferCheckListQueryDto {
  @ApiPropertyOptional({ description: 'An Ulaanbaatar day; without it today and every open part' })
  @IsOptional()
  @Matches(DAY)
  day?: string;

  @ApiPropertyOptional({ description: 'Only the parts the caller has something to do on' })
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean()
  mine?: boolean;
}

@ApiSchema({ name: 'SalesTransferCheckSummary' })
export class TransferCheckSummaryDto {
  @ApiProperty() orderId: number;
  @ApiProperty({ type: String, nullable: true }) orderNumber: string | null;
  @ApiProperty({ type: Number, nullable: true }) batchId: number | null;
  @ApiProperty() pipelineName: string;
  @ApiProperty() hallId: number;
  @ApiProperty() hallName: string;
  @ApiProperty({ description: 'The source warehouse' }) warehouseId: number;
  @ApiProperty() warehouseName: string;
  @ApiProperty({ description: 'The section that ordered' }) customerName: string;
  @ApiProperty({ type: String, nullable: true }) orderedByName: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) deliveredAt: string;
  @ApiProperty({ enum: TRANSFER_CHECK_STATES }) state: TransferCheckState;
  @ApiProperty() lineCount: number;
  @ApiProperty() countedLines: number;
  @ApiProperty() shortLines: number;
  @ApiProperty() overLines: number;
  @ApiProperty({ type: String, nullable: true }) countedByName: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) countedAt: string | null;
  @ApiProperty({ type: String, nullable: true }) confirmedByName: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) confirmedAt: string | null;
  @ApiProperty({ type: String, nullable: true }) returnReason: string | null;
  @ApiProperty({ description: 'Delivered before today and not closed' }) late: boolean;
  @ApiProperty({ description: 'The caller may count (the hall’s side)' }) mayCount: boolean;
  @ApiProperty({ description: 'The caller may confirm (the warehouse’s side)' })
  mayConfirm: boolean;
}

@ApiSchema({ name: 'SalesTransferCheckLine' })
export class TransferCheckLineDto {
  @ApiProperty() productId: number;
  @ApiProperty() sku: string;
  @ApiProperty() name: string;
  @ApiProperty() unitName: string;
  @ApiProperty({ description: 'Ordered of this warehouse, base units' }) orderedQty: string;
  @ApiProperty({ description: 'Sent by the warehouse, base units' }) sentQty: string;
  @ApiProperty({ type: String, nullable: true, description: 'Counted by the hall; null: not yet' })
  arrivedQty: string | null;
  @ApiProperty({ type: String, nullable: true }) countedByName: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) countedAt: string | null;
}

@ApiSchema({ name: 'SalesTransferCheckDetail' })
export class TransferCheckDetailDto extends TransferCheckSummaryDto {
  @ApiProperty({ type: [TransferCheckLineDto] }) lines: TransferCheckLineDto[];
  @ApiProperty({ type: [String] }) transferNumbers: string[];
}

@ApiSchema({ name: 'SalesTransferCheckCount' })
export class TransferCheckCountDto {
  @ApiProperty() @IsInt() @Min(1) productId: number;
  @ApiProperty({ type: String, nullable: true, description: 'Base units; null takes it back' })
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @Matches(QTY)
  qty: string | null;
}

@ApiSchema({ name: 'SalesTransferCheckCounts' })
export class TransferCheckCountsDto {
  @ApiProperty({ type: [TransferCheckCountDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(TRANSFER_CHECK_LIMITS.maxLines)
  @ValidateNested({ each: true })
  @Type(() => TransferCheckCountDto)
  lines: TransferCheckCountDto[];
}

@ApiSchema({ name: 'SalesTransferCheckConfirm' })
export class TransferCheckConfirmDto {
  @ApiProperty({ description: 'The correction’s note' })
  @IsString()
  @Length(1, TRANSFER_CHECK_LIMITS.maxReason)
  note: string;
}

@ApiSchema({ name: 'SalesTransferCheckReturn' })
export class TransferCheckReturnDto {
  @ApiProperty({ description: 'Why the count goes back to the hall' })
  @IsString()
  @Length(1, TRANSFER_CHECK_LIMITS.maxReason)
  reason: string;
}
