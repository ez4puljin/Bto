import { ApiProperty, ApiSchema } from '@nestjs/swagger';
import {
  ORDER_STATUSES,
  type OrderStatus,
  PICK_STATUSES,
  type PickStatus,
  PIPELINE_KINDS,
  type PipelineKind,
} from '@tugeel/shared/sales';

@ApiSchema({ name: 'SalesPipelineCount' })
export class SalesPipelineCountDto {
  @ApiProperty() pipelineId: number;
  @ApiProperty({ description: 'Orders not sold, moved or cancelled yet, archived ones left out' })
  open: number;
}

@ApiSchema({ name: 'SalesOverviewWarehouse' })
export class SalesOverviewWarehouseDto {
  @ApiProperty() warehouseId: number;
  @ApiProperty() warehouseName: string;
  @ApiProperty({ description: 'Parts of orders nobody has taken' }) open: number;
  @ApiProperty({ description: 'Parts being picked' }) picking: number;
  @ApiProperty({ description: 'Of both: orders past their delivery day' }) late: number;
  @ApiProperty({
    type: String,
    format: 'date-time',
    description: 'When the longest-waiting of those orders was confirmed',
  })
  oldestAt: string;
}

@ApiSchema({ name: 'SalesOverviewPipeline' })
export class SalesOverviewPipelineDto {
  @ApiProperty() id: number;
  @ApiProperty() boardId: number;
  @ApiProperty() boardName: string;
  @ApiProperty() name: string;
  @ApiProperty({ enum: PIPELINE_KINDS }) kind: PipelineKind;
  @ApiProperty({ description: 'Orders no warehouse has begun' }) waiting: number;
  @ApiProperty({ description: 'Of the waiting ones: not confirmed yet' }) unconfirmed: number;
  @ApiProperty({ description: 'Orders being picked' }) preparing: number;
  @ApiProperty({ description: 'Picked by every warehouse, not sold or moved yet' }) ready: number;
  @ApiProperty({ description: 'Waiting or being picked past their delivery day' }) late: number;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) oldestAt: string | null;
  @ApiProperty({ type: [SalesOverviewWarehouseDto] }) warehouses: SalesOverviewWarehouseDto[];
}

@ApiSchema({ name: 'SalesOverviewPart' })
export class SalesOverviewPartDto {
  @ApiProperty() warehouseId: number;
  @ApiProperty() warehouseName: string;
  @ApiProperty({ enum: PICK_STATUSES }) status: PickStatus;
  @ApiProperty({ type: String, nullable: true }) pickerName: string | null;
}

@ApiSchema({ name: 'SalesOverviewOrder' })
export class SalesOverviewOrderDto {
  @ApiProperty() id: number;
  @ApiProperty({ type: String, nullable: true }) number: string | null;
  @ApiProperty({ enum: ORDER_STATUSES }) status: OrderStatus;
  @ApiProperty() pipelineId: number;
  @ApiProperty() pipelineName: string;
  @ApiProperty() stageName: string;
  @ApiProperty() customerName: string;
  @ApiProperty({ format: 'date' }) deliveryDate: string;
  @ApiProperty({ description: 'Prepared before the others (ADR-0409)' }) urgent: boolean;
  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description: 'When the goods were promised (ADR-0409)',
  })
  promisedAt: string | null;
  @ApiProperty({ description: 'Not prepared by when it was due (ADR-0409)' }) late: boolean;
  @ApiProperty({
    type: String,
    format: 'date-time',
    description: 'Its confirmation, or its entry while unconfirmed',
  })
  since: string;
  @ApiProperty({ type: [SalesOverviewPartDto] }) parts: SalesOverviewPartDto[];
}

@ApiSchema({ name: 'SalesBoardOverview' })
export class SalesBoardOverviewDto {
  @ApiProperty({ type: [SalesOverviewPipelineDto] }) pipelines: SalesOverviewPipelineDto[];
  @ApiProperty({
    type: [SalesOverviewOrderDto],
    description: 'Prepare these first: the urgent, then the soonest due, then the longest wait',
  })
  next: SalesOverviewOrderDto[];
  @ApiProperty({
    type: [SalesOverviewOrderDto],
    description: 'Being prepared, in the same order',
  })
  watch: SalesOverviewOrderDto[];
}
