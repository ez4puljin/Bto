import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import {
  BATCH_LIMITS,
  ORDER_LIMITS,
  ORDER_STATUSES,
  type OrderStatus,
  PICK_STATUSES,
  type PickStatus,
  PRINT_KINDS,
  type PrintKind,
} from '@tugeel/shared/sales';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsInt, Min, ValidateNested } from 'class-validator';
import { SalesOrderPickBinDto, SalesOrderPickLineRequestDto } from './sales-orders.dto';

// «Ачилтаар бэлдэх» (ADR-0280): several orders of one stage picked by warehouse together and moved
// as one card; the orders stay whole.

@ApiSchema({ name: 'SalesBatchCreateRequest' })
export class SalesBatchCreateRequestDto {
  @ApiProperty({ type: [Number], description: 'Orders of one stage, in no other batch' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(BATCH_LIMITS.maxOrders)
  @IsInt({ each: true })
  @Min(1, { each: true })
  orderIds: number[];
}

@ApiSchema({ name: 'SalesBatchRemoveRequest' })
export class SalesBatchRemoveRequestDto {
  @ApiProperty() @IsInt() @Min(1) orderId: number;
}

@ApiSchema({ name: 'SalesBatchPickRequest' })
export class SalesBatchPickRequestDto {
  @ApiProperty({
    type: [SalesOrderPickLineRequestDto],
    description: "Every line of every order's part in the warehouse once (each orderer's share)",
  })
  @IsArray()
  @ArrayMaxSize(ORDER_LIMITS.maxLines * 10)
  @ValidateNested({ each: true })
  @Type(() => SalesOrderPickLineRequestDto)
  lines: SalesOrderPickLineRequestDto[];
}

@ApiSchema({ name: 'SalesBatchOrder' })
export class SalesBatchOrderDto {
  @ApiProperty() id: number;
  @ApiProperty({ type: String, nullable: true }) number: string | null;
  @ApiProperty({ enum: ORDER_STATUSES }) status: OrderStatus;
  @ApiProperty() customerName: string;
  @ApiProperty({ type: Number, nullable: true, description: 'Who entered the order' })
  createdById: number | null;
  @ApiProperty({ type: String, nullable: true }) createdByName: string | null;
  @ApiProperty({ type: String, nullable: true }) total: string | null;
}

@ApiSchema({ name: 'SalesBatchShare' })
export class SalesBatchShareDto {
  @ApiProperty() orderId: number;
  @ApiProperty() lineId: number;
  @ApiProperty({ description: 'Ordered, base units' }) qtyBase: string;
  @ApiProperty({ description: 'Reserved, base units' }) qtyApproved: string;
  @ApiProperty({ type: String, nullable: true }) qtyPicked: string | null;
  @ApiProperty({
    required: false,
    type: String,
    nullable: true,
    description: 'What went into the hall, as edited since (ADR-0432); null until then',
  })
  qtyDelivered?: string | null;
  @ApiProperty({
    required: false,
    type: String,
    nullable: true,
    description: 'Confirmed before the part was opened again; the next pick starts from it',
  })
  qtyPickedBefore?: string | null;
  @ApiProperty({ description: 'Ordered, in the ordered unit' }) qty: string;
  @ApiProperty() unitName: string;
  @ApiProperty({ type: String, nullable: true }) freeQtyBase: string | null;
}

@ApiSchema({ name: 'SalesBatchProduct' })
export class SalesBatchProductDto {
  @ApiProperty() productId: number;
  @ApiProperty() productSku: string;
  @ApiProperty() productName: string;
  @ApiProperty() baseUnitName: string;
  @ApiProperty({ description: 'Ordered by every orderer, base units' }) qtyBase: string;
  @ApiProperty({ description: 'Reserved, base units' }) qtyApproved: string;
  @ApiProperty({ type: String, nullable: true }) qtyPicked: string | null;
  @ApiProperty({ type: [SalesBatchShareDto] }) shares: SalesBatchShareDto[];
}

@ApiSchema({ name: 'SalesBatchWarehouse' })
export class SalesBatchWarehouseDto {
  @ApiProperty() warehouseId: number;
  @ApiProperty() warehouseName: string;
  @ApiProperty({ enum: PICK_STATUSES }) status: PickStatus;
  @ApiProperty({ type: [String] }) pickerNames: string[];
  @ApiProperty({ type: [Number] }) orderIds: number[];
  @ApiProperty({ type: [SalesBatchProductDto] }) products: SalesBatchProductDto[];
}

@ApiSchema({ name: 'SalesBatch' })
export class SalesBatchDto {
  @ApiProperty() id: number;
  @ApiProperty() pipelineId: number;
  @ApiProperty({ type: String, nullable: true }) pipelineName: string | null;
  @ApiProperty({ type: Number, nullable: true }) stageId: number | null;
  @ApiProperty({ type: String, nullable: true }) stageName: string | null;
  @ApiProperty({ type: String, nullable: true }) createdByName: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) dissolvedAt: string | null;
  @ApiProperty({ type: [SalesBatchOrderDto] }) orders: SalesBatchOrderDto[];
  @ApiProperty({ type: [SalesBatchWarehouseDto] }) warehouses: SalesBatchWarehouseDto[];
}

@ApiSchema({ name: 'SalesBatchMoveResult' })
export class SalesBatchMoveResultDto {
  @ApiProperty({ type: SalesBatchDto }) batch: SalesBatchDto;
  @ApiProperty({ enum: PRINT_KINDS, isArray: true, description: 'Documents the stage prints' })
  print: PrintKind[];
  @ApiProperty({ type: [Number], description: 'The orders moved' }) orderIds: number[];
}

@ApiSchema({ name: 'SalesBatchPickInfo' })
export class SalesBatchPickInfoDto {
  @ApiProperty() productId: number;
  @ApiProperty({ type: Number, nullable: true, description: 'The fixed shelf, else the fullest' })
  proposedBinId: number | null;
  @ApiProperty({ type: [SalesOrderPickBinDto] }) bins: SalesOrderPickBinDto[];
}

@ApiSchema({ name: 'SalesBatchWork' })
export class SalesBatchWorkDto {
  @ApiProperty() batchId: number;
  @ApiProperty() warehouseId: number;
  @ApiProperty() warehouseName: string;
  @ApiProperty({ enum: PICK_STATUSES }) status: PickStatus;
  @ApiProperty({ type: [String] }) pickerNames: string[];
  @ApiProperty({ description: 'The caller is picking a part of it' }) mine: boolean;
  @ApiProperty() orders: number;
  @ApiProperty() products: number;
  @ApiProperty({ description: 'One of its orders is urgent (ADR-0409)' }) urgent: boolean;
  @ApiPropertyOptional({ type: String, nullable: true }) stageName: string | null;
}
