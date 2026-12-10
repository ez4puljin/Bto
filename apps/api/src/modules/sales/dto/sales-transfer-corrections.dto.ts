import { ApiProperty, ApiSchema } from '@nestjs/swagger';
import { TRANSFER_CORRECTION_LIMITS } from '@tugeel/shared/sales';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsString,
  Length,
  Matches,
  Min,
  ValidateNested,
} from 'class-validator';

// «Хөдөлгөөний засвар» (ADR-0314).

/** Up to 11 whole digits and 3 decimals, as the quantity columns hold. */
const QTY = /^\d{1,11}(\.\d{1,3})?$/;

@ApiSchema({ name: 'SalesTransferCorrectionLine' })
export class TransferCorrectionLineDto {
  @ApiProperty() productId: number;
  @ApiProperty() sku: string;
  @ApiProperty() name: string;
  @ApiProperty() unitName: string;
  @ApiProperty({ description: 'What the transfer itself moved, base units' }) movedQty: string;
  @ApiProperty({ description: 'What it holds now, with every correction' }) qty: string;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The posted conversion that used the good: it cannot be lowered',
  })
  usedBy: string | null;
}

@ApiSchema({ name: 'SalesTransferCorrectionTransfer' })
export class TransferCorrectionTransferDto {
  @ApiProperty() transferId: number;
  @ApiProperty() number: string;
  @ApiProperty() sourceWarehouseId: number;
  @ApiProperty() sourceWarehouseName: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) receivedAt: string | null;
  @ApiProperty({ type: [TransferCorrectionLineDto] }) lines: TransferCorrectionLineDto[];
}

@ApiSchema({ name: 'SalesTransferCorrectionHistoryLine' })
export class TransferCorrectionHistoryLineDto {
  @ApiProperty() productId: number;
  @ApiProperty() sku: string;
  @ApiProperty() name: string;
  @ApiProperty() unitName: string;
  @ApiProperty() qtyBefore: string;
  @ApiProperty() qtyAfter: string;
}

@ApiSchema({ name: 'SalesTransferCorrectionHistory' })
export class TransferCorrectionHistoryDto {
  @ApiProperty() id: number;
  @ApiProperty() orderId: number;
  @ApiProperty({ type: String, nullable: true }) orderNumber: string | null;
  @ApiProperty() transferNumber: string;
  @ApiProperty({ type: String, nullable: true, description: 'The store back to the source' })
  returnNumber: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'The source to the store' })
  extraNumber: string | null;
  @ApiProperty() note: string;
  @ApiProperty({ type: String, nullable: true }) createdByName: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt: string;
  @ApiProperty({ type: [TransferCorrectionHistoryLineDto] })
  lines: TransferCorrectionHistoryLineDto[];
}

@ApiSchema({ name: 'SalesTransferCorrectionDetail' })
export class TransferCorrectionDetailDto {
  @ApiProperty() orderId: number;
  @ApiProperty({ type: String, nullable: true }) orderNumber: string | null;
  @ApiProperty() pipelineName: string;
  @ApiProperty() destWarehouseId: number;
  @ApiProperty() destWarehouseName: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) deliveredAt: string | null;
  @ApiProperty({ type: [TransferCorrectionTransferDto] })
  transfers: TransferCorrectionTransferDto[];
  @ApiProperty({ type: [TransferCorrectionHistoryDto] })
  corrections: TransferCorrectionHistoryDto[];
}

@ApiSchema({ name: 'SalesTransferCorrectionFound' })
export class TransferCorrectionFoundDto {
  @ApiProperty({
    type: TransferCorrectionDetailDto,
    nullable: true,
    description: 'Null: no transferred order of a transfer pipeline carries the number',
  })
  order: TransferCorrectionDetailDto | null;
}

@ApiSchema({ name: 'SalesTransferCorrectionRequestLine' })
export class TransferCorrectionRequestLineDto {
  @ApiProperty() @IsInt() @Min(1) transferId: number;
  @ApiProperty() @IsInt() @Min(1) productId: number;
  @ApiProperty({ description: 'The quantity the window showed, base units' })
  @IsString()
  @Matches(QTY)
  expectedQty: string;
  @ApiProperty({ description: 'The corrected quantity, base units' })
  @IsString()
  @Matches(QTY)
  qty: string;
}

@ApiSchema({ name: 'SalesTransferCorrectionRequest' })
export class TransferCorrectionRequestDto {
  @ApiProperty({ description: 'Why the transfer is corrected' })
  @IsString()
  @Length(1, TRANSFER_CORRECTION_LIMITS.maxNote)
  note: string;

  @ApiProperty({ type: [TransferCorrectionRequestLineDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(TRANSFER_CORRECTION_LIMITS.maxLines)
  @ValidateNested({ each: true })
  @Type(() => TransferCorrectionRequestLineDto)
  lines: TransferCorrectionRequestLineDto[];
}
