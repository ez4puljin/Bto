import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import { SALES_PROGRESS_PERIODS, type SalesProgressPeriod } from '@tugeel/shared/pos';
import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, Min } from 'class-validator';
import { queryInteger } from '../../../common/pagination/page';

const DATE = { type: String, format: 'date', example: '2026-12-28' };
const AMOUNT = { description: 'Money as text, VAT in', example: '300000.00' };
const MAYBE = { type: String, nullable: true } as const;
const MAYBE_ID = { type: Number, nullable: true } as const;

const queryBoolean = ({ value }: { value: unknown }) => {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return value;
};

export class WarehouseProgressQueryDto {
  @ApiProperty({
    enum: SALES_PROGRESS_PERIODS,
    enumName: 'SalesProgressPeriod',
    description: 'WEEK: the last seven days with today',
  })
  @IsIn(SALES_PROGRESS_PERIODS)
  period: SalesProgressPeriod;
  @ApiPropertyOptional({ type: Number })
  @IsOptional()
  @Transform(queryInteger)
  @IsInt()
  @Min(1)
  warehouseId?: number;
  @ApiPropertyOptional({ type: Number, description: 'The products’ main supplier' })
  @IsOptional()
  @Transform(queryInteger)
  @IsInt()
  @Min(1)
  supplierId?: number;
  @ApiPropertyOptional({ type: Number, description: 'Who took the order' })
  @IsOptional()
  @Transform(queryInteger)
  @IsInt()
  @Min(1)
  repUserId?: number;
  @ApiPropertyOptional({ type: Number })
  @IsOptional()
  @Transform(queryInteger)
  @IsInt()
  @Min(1)
  customerId?: number;
  @ApiPropertyOptional({ type: Number, description: 'With the categories under it' })
  @IsOptional()
  @Transform(queryInteger)
  @IsInt()
  @Min(1)
  categoryId?: number;
  @ApiPropertyOptional({ type: Boolean, description: 'Also the products' })
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean()
  products?: boolean;
}

@ApiSchema({ name: 'WarehouseProgressFigure' })
export class WarehouseProgressFigureDto {
  @ApiProperty(AMOUNT) sales: string;
  @ApiProperty({ ...MAYBE, description: 'Of the sales: the days that are compared' })
  comparable: string | null;
  @ApiProperty({ ...MAYBE, description: 'The same days before; null without a history' })
  previous: string | null;
}

@ApiSchema({ name: 'WarehouseProgressTotals' })
export class WarehouseProgressTotalsDto extends WarehouseProgressFigureDto {
  @ApiProperty({ description: 'Sales documents' }) orders: number;
  @ApiProperty({ description: 'Customers who bought' }) customers: number;
}

@ApiSchema({ name: 'WarehouseProgressCategory' })
export class WarehouseProgressCategoryDto extends WarehouseProgressFigureDto {
  @ApiProperty(MAYBE_ID) id: number | null;
  @ApiProperty(MAYBE) name: string | null;
  @ApiProperty(MAYBE_ID) parentId: number | null;
  @ApiProperty(MAYBE) parentName: string | null;
}

@ApiSchema({ name: 'WarehouseProgressWarehouse' })
export class WarehouseProgressWarehouseDto extends WarehouseProgressTotalsDto {
  @ApiProperty() id: number;
  @ApiProperty() name: string;
  @ApiProperty({ type: [String], description: 'Sales by point' }) sold: string[];
  @ApiProperty({
    type: 'array',
    items: { type: 'string', nullable: true },
    description: 'The period before under the same points',
  })
  previousSold: (string | null)[];
  @ApiProperty({ type: [WarehouseProgressCategoryDto] }) categories: WarehouseProgressCategoryDto[];
}

@ApiSchema({ name: 'WarehouseProgressSupplier' })
export class WarehouseProgressSupplierDto extends WarehouseProgressFigureDto {
  @ApiProperty({ ...MAYBE_ID, description: 'Null: products without a main supplier' })
  id: number | null;
  @ApiProperty(MAYBE) name: string | null;
}

@ApiSchema({ name: 'WarehouseProgressRep' })
export class WarehouseProgressRepDto extends WarehouseProgressTotalsDto {
  @ApiProperty({ ...MAYBE_ID, description: 'Null: the customer app, or unknown' })
  userId: number | null;
  @ApiProperty({ description: 'Orders of the customer app' }) app: boolean;
  @ApiProperty(MAYBE) name: string | null;
  @ApiProperty(MAYBE) position: string | null;
}

@ApiSchema({ name: 'WarehouseProgressCustomer' })
export class WarehouseProgressCustomerDto extends WarehouseProgressFigureDto {
  @ApiProperty() id: number;
  @ApiProperty() name: string;
  @ApiProperty() orders: number;
}

@ApiSchema({ name: 'WarehouseProgressProduct' })
export class WarehouseProgressProductDto extends WarehouseProgressFigureDto {
  @ApiProperty() id: number;
  @ApiProperty() sku: string;
  @ApiProperty() name: string;
  @ApiProperty(MAYBE) unit: string | null;
  @ApiProperty({ description: 'Base units' }) qty: string;
}

@ApiSchema({ name: 'WarehouseProgressComparison' })
export class WarehouseProgressComparisonDto {
  @ApiProperty({ ...DATE, description: 'The first day of the period that is compared' })
  currentFrom: string;
  @ApiProperty(DATE) from: string;
  @ApiProperty(DATE) to: string;
  @ApiProperty({ ...MAYBE, description: '`HH:mm`: the last day up to this hour' })
  until: string | null;
}

@ApiSchema({ name: 'WarehouseProgressName' })
export class WarehouseProgressNameDto {
  @ApiProperty() id: number;
  @ApiProperty() name: string;
}

const NAMED = { type: WarehouseProgressNameDto, nullable: true };

@ApiSchema({ name: 'WarehouseProgressFilter' })
export class WarehouseProgressFilterDto {
  @ApiProperty(NAMED) warehouse: WarehouseProgressNameDto | null;
  @ApiProperty(NAMED) supplier: WarehouseProgressNameDto | null;
  @ApiProperty(NAMED) rep: WarehouseProgressNameDto | null;
  @ApiProperty(NAMED) customer: WarehouseProgressNameDto | null;
  @ApiProperty(NAMED) category: WarehouseProgressNameDto | null;
}

@ApiSchema({ name: 'WarehouseProgress' })
export class WarehouseProgressDto {
  @ApiProperty({ type: String, format: 'date-time' }) at: string;
  @ApiProperty({ enum: SALES_PROGRESS_PERIODS, enumName: 'SalesProgressPeriod' })
  period: SalesProgressPeriod;
  @ApiProperty(DATE) from: string;
  @ApiProperty(DATE) to: string;
  @ApiProperty({ ...DATE, nullable: true, description: 'The first day of Bto’s wholesale sales' })
  since: string | null;
  @ApiProperty({ type: WarehouseProgressComparisonDto, nullable: true })
  comparison: WarehouseProgressComparisonDto | null;
  @ApiProperty({ type: WarehouseProgressFilterDto }) filter: WarehouseProgressFilterDto;
  @ApiProperty({ type: WarehouseProgressTotalsDto }) totals: WarehouseProgressTotalsDto;
  @ApiProperty({ type: [String], description: 'Hours `00`–`23` for TODAY, else days' })
  points: string[];
  @ApiProperty({ type: [WarehouseProgressWarehouseDto] })
  warehouses: WarehouseProgressWarehouseDto[];
  @ApiProperty({ type: [WarehouseProgressCategoryDto] })
  categories: WarehouseProgressCategoryDto[];
  @ApiProperty({ type: [WarehouseProgressSupplierDto] })
  suppliers: WarehouseProgressSupplierDto[];
  @ApiProperty({ type: [WarehouseProgressRepDto] }) reps: WarehouseProgressRepDto[];
  @ApiProperty({ type: [WarehouseProgressCustomerDto] })
  customers: WarehouseProgressCustomerDto[];
  @ApiProperty({ type: [WarehouseProgressProductDto] }) products: WarehouseProgressProductDto[];
}
