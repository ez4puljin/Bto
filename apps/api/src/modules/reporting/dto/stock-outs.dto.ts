import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import {
  STOCK_OUT_DAY_OPTIONS,
  STOCK_OUT_TIMES,
  STOCK_OUT_VIEWS,
  type StockOutTime,
  type StockOutView,
} from '../services/stock-outs.service';

const trimmed = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;
const queryBoolean = ({ value }: { value: unknown }) => {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return value;
};

@ApiSchema({ name: 'StockOutsQuery' })
export class StockOutsQueryDto {
  @ApiPropertyOptional({ enum: STOCK_OUT_VIEWS, default: 'current' })
  @IsOptional()
  @IsIn(STOCK_OUT_VIEWS)
  view?: StockOutView;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) warehouseId?: number;
  @ApiPropertyOptional() @IsOptional() @Transform(trimmed) @IsString() @MaxLength(100) q?: string;
  @ApiPropertyOptional({ enum: STOCK_OUT_TIMES, description: 'ADR-0337: halls only' })
  @IsOptional()
  @IsIn(STOCK_OUT_TIMES)
  time?: StockOutTime;
  @ApiPropertyOptional({ description: 'ADR-0337: only outages that may be charged' })
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean()
  liable?: boolean;
  @ApiPropertyOptional({ enum: STOCK_OUT_DAY_OPTIONS, default: 30, description: 'History window' })
  @IsOptional()
  @Type(() => Number)
  @IsIn(STOCK_OUT_DAY_OPTIONS)
  days?: number;
  @ApiPropertyOptional({ description: 'nextOffset of the previous page' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
  @ApiPropertyOptional({ minimum: 1, maximum: 500, default: 200 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  limit?: number;
}

@ApiSchema({ name: 'StockOutRowCharge' })
export class StockOutRowChargeDto {
  @ApiProperty() id: number;
  @ApiProperty() userId: number;
  @ApiProperty() name: string;
}

@ApiSchema({ name: 'StockOutRowOrder' })
export class StockOutRowOrderDto {
  @ApiProperty({ enum: ['SALES', 'PURCHASE'] }) kind: 'SALES' | 'PURCHASE';
  @ApiProperty() id: number;
  @ApiProperty({ type: String, nullable: true }) number: string | null;
}

@ApiSchema({ name: 'StockOutUnsetHall' })
export class StockOutUnsetHallDto {
  @ApiProperty() warehouseId: number;
  @ApiProperty() warehouseName: string;
}

@ApiSchema({ name: 'StockOutRow' })
export class StockOutRowDto {
  @ApiProperty() warehouseId: number;
  @ApiProperty() warehouseName: string;
  @ApiProperty() warehouseKind: string;
  @ApiProperty() productId: number;
  @ApiProperty() sku: string;
  @ApiProperty() name: string;
  @ApiProperty({ type: String, nullable: true }) unit: string | null;
  @ApiProperty({ description: 'When the stock at the location reached zero' }) outAt: string;
  @ApiProperty({ type: String, nullable: true, description: 'When it came back (history)' })
  backAt: string | null;
  @ApiProperty({ description: 'Ledger document type of the movement that emptied it' })
  outDocType: string;
  @ApiProperty({ description: 'Whole hours out, until it came back or until now' })
  hoursOut: number;
  @ApiProperty({ type: String, nullable: true }) minQty: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Base units on open purchase orders (home) or open hall orders (hall)',
  })
  orderedQty: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'A hall row: free stock at the product’s home warehouse',
  })
  homeOnHand: string | null;
  @ApiProperty({ type: [StockOutRowOrderDto], description: 'The open orders behind orderedQty' })
  orders: StockOutRowOrderDto[];
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'A hall row: the quantity «Захиалга үүсгэх» asks for',
  })
  suggestQty: string | null;
  @ApiProperty({ type: Boolean, nullable: true, description: 'A hall: began in its peak hours' })
  peak: boolean | null;
  @ApiProperty({ description: 'Lasted past the hall’s restock hours' }) late: boolean;
  @ApiProperty({ type: [StockOutRowChargeDto] }) charges: StockOutRowChargeDto[];
}

@ApiSchema({ name: 'StockOutLocationTotal' })
export class StockOutLocationTotalDto {
  @ApiProperty() warehouseId: number;
  @ApiProperty() warehouseName: string;
  @ApiProperty() warehouseKind: string;
  @ApiProperty() count: number;
}

@ApiSchema({ name: 'StockOutReport' })
export class StockOutReportDto {
  @ApiProperty({ enum: STOCK_OUT_VIEWS }) view: StockOutView;
  @ApiProperty() days: number;
  @ApiProperty() at: string;
  @ApiProperty({ type: [StockOutRowDto] }) rows: StockOutRowDto[];
  @ApiProperty({ type: Number, nullable: true }) nextOffset: number | null;
  @ApiProperty({ type: [StockOutLocationTotalDto] }) locations: StockOutLocationTotalDto[];
  @ApiProperty({ type: [StockOutUnsetHallDto], description: 'Halls without peak or restock hours' })
  unsetHalls: StockOutUnsetHallDto[];
}

@ApiSchema({ name: 'StockOutChargesQuery' })
export class StockOutChargesQueryDto {
  @ApiPropertyOptional({ enum: STOCK_OUT_DAY_OPTIONS, default: 30 })
  @IsOptional()
  @Type(() => Number)
  @IsIn(STOCK_OUT_DAY_OPTIONS)
  days?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) warehouseId?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) userId?: number;
  @ApiPropertyOptional() @IsOptional() @Transform(trimmed) @IsString() @MaxLength(100) q?: string;
}

@ApiSchema({ name: 'StockOutChargeRow' })
export class StockOutChargeRowDto {
  @ApiProperty() id: number;
  @ApiProperty() warehouseId: number;
  @ApiProperty() warehouseName: string;
  @ApiProperty() productId: number;
  @ApiProperty() sku: string;
  @ApiProperty() name: string;
  @ApiProperty() outAt: string;
  @ApiProperty() peak: boolean;
  @ApiProperty() late: boolean;
  @ApiProperty() userId: number;
  @ApiProperty() userName: string;
  @ApiProperty({ type: String, nullable: true }) note: string | null;
  @ApiProperty({ type: String, nullable: true }) createdByName: string | null;
  @ApiProperty() createdAt: string;
}

@ApiSchema({ name: 'StockOutChargePerson' })
export class StockOutChargePersonDto {
  @ApiProperty() userId: number;
  @ApiProperty() userName: string;
  @ApiProperty() count: number;
}

@ApiSchema({ name: 'StockOutCharges' })
export class StockOutChargesDto {
  @ApiProperty() days: number;
  @ApiProperty({ type: [StockOutChargeRowDto] }) rows: StockOutChargeRowDto[];
  @ApiProperty({ type: [StockOutChargePersonDto] }) people: StockOutChargePersonDto[];
}

@ApiSchema({ name: 'HallUnsentQuery' })
export class HallUnsentQueryDto {
  @ApiPropertyOptional({ description: 'Products whose home is this warehouse' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  warehouseId?: number;
  @ApiPropertyOptional() @IsOptional() @Transform(trimmed) @IsString() @MaxLength(100) q?: string;
  @ApiPropertyOptional({ description: 'Also the opening stock no goods receipt brought' })
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean()
  opening?: boolean;
  @ApiPropertyOptional({ description: 'The products taken off the list instead' })
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean()
  hidden?: boolean;
  @ApiPropertyOptional({ description: 'nextOffset of the previous page' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
  @ApiPropertyOptional({ minimum: 1, maximum: 500, default: 200 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  limit?: number;
}

@ApiSchema({ name: 'HallUnsentOrder' })
export class HallUnsentOrderDto {
  @ApiProperty() id: number;
  @ApiProperty({ type: String, nullable: true }) number: string | null;
}

@ApiSchema({ name: 'HallUnsentRow' })
export class HallUnsentRowDto {
  @ApiProperty() productId: number;
  @ApiProperty() sku: string;
  @ApiProperty() name: string;
  @ApiProperty({ type: String, nullable: true }) unit: string | null;
  @ApiProperty({ description: 'The home warehouse' }) warehouseId: number;
  @ApiProperty() warehouseName: string;
  @ApiProperty({ type: String, nullable: true, description: 'Null: opening stock only' })
  firstReceivedAt: string | null;
  @ApiProperty({ type: String, nullable: true }) lastReceivedAt: string | null;
  @ApiProperty({ type: Number, nullable: true, description: 'Whole days since the first receipt' })
  daysWaiting: number | null;
  @ApiProperty({ description: 'Free at the home warehouse, base units' }) homeFree: string;
  @ApiProperty({ description: 'False while it waits for its price (not orderable)' })
  saleReady: boolean;
  @ApiProperty({ type: String, nullable: true, description: 'On the halls’ open orders' })
  orderedQty: string | null;
  @ApiProperty({ type: [HallUnsentOrderDto] }) orders: HallUnsentOrderDto[];
  @ApiProperty({ type: String, nullable: true, description: 'What an order starts from' })
  suggestQty: string | null;
}

@ApiSchema({ name: 'HallUnsentLocation' })
export class HallUnsentLocationDto {
  @ApiProperty() warehouseId: number;
  @ApiProperty() warehouseName: string;
  @ApiProperty() count: number;
}

@ApiSchema({ name: 'HallUnsentReport' })
export class HallUnsentReportDto {
  @ApiProperty() at: string;
  @ApiProperty({ type: [HallUnsentRowDto] }) rows: HallUnsentRowDto[];
  @ApiProperty({ type: Number, nullable: true }) nextOffset: number | null;
  @ApiProperty({ type: [HallUnsentLocationDto] }) locations: HallUnsentLocationDto[];
  @ApiProperty({ type: [StockOutUnsetHallDto], description: 'The halls an order can go to' })
  halls: StockOutUnsetHallDto[];
  @ApiProperty({ type: [String], description: 'Home warehouses left out as a whole' })
  skippedWarehouses: string[];
}
