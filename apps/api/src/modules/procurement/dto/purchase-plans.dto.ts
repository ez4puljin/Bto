import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Matches, Min, ValidateIf } from 'class-validator';

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const AMOUNT = /^\d{1,12}(\.\d{1,2})?$/;

export class PlanMonthQueryDto {
  @ApiPropertyOptional({ example: '2026-11', description: 'YYYY-MM; default this month' })
  @IsOptional()
  @Matches(MONTH)
  month?: string;
  @ApiPropertyOptional({ description: 'That supplier’s row alone (always answered)' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  supplierId?: number;
}

@ApiSchema({ name: 'PurchasePlanFigures' })
export class PlanFiguresDto {
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The plan, MNT; null: «Сарын төлөвлөгөө оруулаагүй»',
  })
  plan: string | null;
  @ApiProperty({ description: 'Posted goods receipts dated in the month' }) received: string;
  @ApiProperty({ description: 'Open order suppliers not yet received, in this month' })
  ordered: string;
  @ApiProperty({ description: 'received + ordered' }) total: string;
  @ApiProperty({ type: String, nullable: true, description: 'received ÷ plan, %' })
  receivedPct: string | null;
  @ApiProperty({ type: String, nullable: true, description: '(received + ordered) ÷ plan, %' })
  totalPct: string | null;
}

@ApiSchema({ name: 'PurchasePlanRow' })
export class PlanRowDto extends PlanFiguresDto {
  @ApiProperty() supplierId: number;
  @ApiProperty() supplierCode: string;
  @ApiProperty() supplierName: string;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The supplier’s smallest order, MNT (ADR-0266); null: none entered',
  })
  minOrder: string | null;
}

@ApiSchema({ name: 'PurchasePlanMonth' })
export class PlanMonthDto {
  @ApiProperty({ example: '2026-11' }) month: string;
  @ApiProperty({ type: [PlanRowDto] }) rows: PlanRowDto[];
  @ApiProperty({ type: PlanFiguresDto }) totals: PlanFiguresDto;
  @ApiProperty({ description: 'May enter and change the plans' }) canEdit: boolean;
}

@ApiSchema({ name: 'PurchasePlanSetRequest' })
export class PlanSetDto {
  @ApiProperty({ type: String, nullable: true, description: 'MNT; null removes the plan' })
  @ValidateIf((_, value) => value !== null)
  @Matches(AMOUNT)
  amount: string | null;
}

@ApiSchema({ name: 'PurchasePlanSetResult' })
export class PlanSetResultDto {
  @ApiProperty() supplierId: number;
  @ApiProperty() month: string;
  @ApiProperty({ type: String, nullable: true }) plan: string | null;
}

@ApiSchema({ name: 'SupplierMinOrderResult' })
export class MinOrderResultDto {
  @ApiProperty() supplierId: number;
  @ApiProperty({ type: String, nullable: true }) minOrder: string | null;
}

@ApiSchema({ name: 'PurchasePlanCopyResult' })
export class PlanCopyResultDto {
  @ApiProperty({ description: 'Plans copied into the month' }) copied: number;
  @ApiProperty({ description: 'The month they came from' }) from: string;
}
