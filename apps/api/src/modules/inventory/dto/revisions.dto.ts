import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';

/**
 * The edit history of a posted goods issue (ADR-0335) or receipt (ADR-0336): «Засварын түүх».
 * The schema names stay the issue's, which came first.
 */
@ApiSchema({ name: 'IssueRevisionChange' })
export class IssueRevisionChangeDto {
  @ApiProperty({
    enum: [
      'ADDED',
      'REMOVED',
      'CHANGED',
      'UNIT',
      'NOTE',
      'DOC_DATE',
      'SUPPLIER',
      'ARRIVED',
      'POSTPONED',
    ],
  })
  kind:
    | 'ADDED'
    | 'REMOVED'
    | 'CHANGED'
    | 'UNIT'
    | 'NOTE'
    | 'DOC_DATE'
    | 'SUPPLIER'
    | 'ARRIVED'
    | 'POSTPONED';
  @ApiProperty() productSku: string;
  @ApiProperty() productName: string;
  @ApiProperty() unitName: string;
  @ApiProperty() warehouseName: string;
  @ApiProperty({ type: String, nullable: true, description: 'Set when the line moved' })
  warehouseNameBefore: string | null;
  @ApiProperty({ type: String, nullable: true, example: '4 ш' }) qtyBefore: string | null;
  @ApiProperty({ type: String, nullable: true, example: '3 ш' }) qtyAfter: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'A supplier return’s price' })
  priceBefore: string | null;
  @ApiProperty({ type: String, nullable: true }) priceAfter: string | null;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'A receipt line’s whole amount before the edit that typed it (cost holders)',
  })
  amountBefore?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) amountAfter?: string | null;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      'NOTE: the receipt’s «Гүйлгээний утга» before the edit; DOC_DATE: its note date; SUPPLIER: its supplier’s name and code',
  })
  noteBefore?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, description: 'NOTE: after the edit' })
  noteAfter?: string | null;
}

/** One saved edit of a posted issue (ADR-0335). */
@ApiSchema({ name: 'IssueRevision' })
export class IssueRevisionDto {
  @ApiProperty() revision: number;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt: string;
  @ApiProperty({ type: String, nullable: true }) createdByName: string | null;
  @ApiProperty({ type: String, nullable: true }) reason: string | null;
  @ApiProperty({ type: [IssueRevisionChangeDto] }) changes: IssueRevisionChangeDto[];
}
