import { ApiProperty, ApiSchema } from '@nestjs/swagger';
import {
  BATCH_LIMITS,
  ORDER_STATUSES,
  type OrderStatus,
  PICK_STATUSES,
  type PickStatus,
} from '@tugeel/shared/sales';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsInt, IsISO8601 } from 'class-validator';
import type { TransferPaperTarget } from '../hooks';

// The hall movements as one table (ADR-0413): `GET /sales-boards/transfers` and its one press,
// `POST /sales-boards/transfers/dispatch`.

const TARGETS: readonly TransferPaperTarget[] = ['WAREHOUSE', 'LEAD'];
/** Every hall's main load in one press. */
const MAX_DISPATCH = BATCH_LIMITS.maxOrders * 4;

@ApiSchema({ name: 'TransferHall' })
export class TransferHallDto {
  @ApiProperty() pipelineId: number;
  @ApiProperty() name: string;
  @ApiProperty({ description: 'The caller may send its waiting orders to the warehouses' })
  canSend: boolean;
}

@ApiSchema({ name: 'TransferBoardWarehouse' })
export class TransferBoardWarehouseDto {
  @ApiProperty() id: number;
  @ApiProperty() name: string;
}

@ApiSchema({ name: 'TransferWaiting' })
export class TransferWaitingDto {
  @ApiProperty() orderId: number;
  @ApiProperty({ type: String, nullable: true }) number: string | null;
  @ApiProperty() pipelineId: number;
  @ApiProperty() urgent: boolean;
  @ApiProperty() late: boolean;
  @ApiProperty({ type: Date, format: 'date-time', nullable: true }) promisedAt: Date | null;
  @ApiProperty({ type: Number, nullable: true }) createdById: number | null;
  @ApiProperty({ type: String, nullable: true }) createdByName: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt: Date;
  @ApiProperty({ type: String, nullable: true }) note: string | null;
  @ApiProperty({
    description: 'Sent by an app too old to ask whether it is the main load or urgent (ADR-0418)',
  })
  unchosen: boolean;
  @ApiProperty({ description: 'How many different products' }) products: number;
  @ApiProperty({ type: [Number] }) warehouseIds: number[];
}

@ApiSchema({ name: 'TransferRowOrder' })
export class TransferRowOrderDto {
  @ApiProperty() id: number;
  @ApiProperty({ type: String, nullable: true }) number: string | null;
  @ApiProperty({ enum: ORDER_STATUSES }) status: OrderStatus;
  @ApiProperty({ type: Number, nullable: true }) createdById: number | null;
  @ApiProperty({ type: String, nullable: true }) createdByName: string | null;
}

@ApiSchema({ name: 'TransferCell' })
export class TransferCellDto {
  @ApiProperty() warehouseId: number;
  @ApiProperty({ enum: PICK_STATUSES }) status: PickStatus;
  @ApiProperty({ type: [String] }) pickerNames: string[];
  @ApiProperty() products: number;
  @ApiProperty({ description: 'Once done: the products prepared short of the order' })
  short: number;
  @ApiProperty({ description: 'Once done: whether any goods went to the hall' }) sent: boolean;
  @ApiProperty({ type: Date, format: 'date-time', nullable: true }) doneAt: Date | null;
}

@ApiSchema({ name: 'TransferRow' })
export class TransferRowDto {
  @ApiProperty({ type: Number, nullable: true, description: 'Null: an order that goes alone' })
  batchId: number | null;
  @ApiProperty() pipelineId: number;
  @ApiProperty() urgent: boolean;
  @ApiProperty() late: boolean;
  @ApiProperty({ type: Date, format: 'date-time', nullable: true }) promisedAt: Date | null;
  @ApiProperty({ format: 'date-time' }) since: Date;
  @ApiProperty({ type: Date, format: 'date-time', nullable: true }) closedAt: Date | null;
  @ApiProperty({ type: [TransferRowOrderDto] }) orders: TransferRowOrderDto[];
  @ApiProperty({ type: [TransferCellDto] }) cells: TransferCellDto[];
  @ApiProperty({ description: 'The caller may change the batch' }) canMove: boolean;
  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'Ready before ADR-0413 and still open: the stage that ends it',
  })
  finishStageId: number | null;
}

@ApiSchema({ name: 'TransferBoard' })
export class TransferBoardDto {
  @ApiProperty({ type: [TransferHallDto] }) halls: TransferHallDto[];
  @ApiProperty({ type: [TransferBoardWarehouseDto] }) warehouses: TransferBoardWarehouseDto[];
  @ApiProperty({ type: [TransferWaitingDto] }) waiting: TransferWaitingDto[];
  @ApiProperty({ type: [TransferRowDto] }) open: TransferRowDto[];
  @ApiProperty({ type: [TransferRowDto] }) doneToday: TransferRowDto[];
}

@ApiSchema({ name: 'TransferDocumentsQuery' })
export class TransferDocumentsQueryDto {
  @ApiProperty({ description: 'The first Ulaanbaatar day, YYYY-MM-DD' })
  @IsISO8601({ strict: true })
  from: string;
  @ApiProperty({ description: 'The last Ulaanbaatar day, YYYY-MM-DD; at most 31 days' })
  @IsISO8601({ strict: true })
  to: string;
}

@ApiSchema({ name: 'TransferDocumentHall' })
export class TransferDocumentHallDto {
  @ApiProperty() pipelineId: number;
  @ApiProperty() name: string;
}

@ApiSchema({ name: 'TransferDocument' })
export class TransferDocumentDto {
  @ApiProperty({ type: Number, nullable: true, description: 'Null: an order that went alone' })
  batchId: number | null;
  @ApiProperty() pipelineId: number;
  @ApiProperty() warehouseId: number;
  @ApiProperty() urgent: boolean;
  @ApiProperty({ format: 'date-time' }) movedAt: Date;
  @ApiProperty({ type: [TransferRowOrderDto] }) orders: TransferRowOrderDto[];
  @ApiProperty({ description: 'The products on the paper, as edited since' }) products: number;
  @ApiProperty({ type: Date, format: 'date-time', nullable: true }) editedAt: Date | null;
}

@ApiSchema({ name: 'TransferDocuments' })
export class TransferDocumentsDto {
  @ApiProperty({ type: [TransferDocumentHallDto] }) halls: TransferDocumentHallDto[];
  @ApiProperty({ type: [TransferBoardWarehouseDto] }) warehouses: TransferBoardWarehouseDto[];
  @ApiProperty({ type: [TransferDocumentDto] }) documents: TransferDocumentDto[];
  @ApiProperty({ description: 'More than one answer holds: ask for fewer days' })
  truncated: boolean;
}

@ApiSchema({ name: 'TransferDispatchRequest' })
export class TransferDispatchRequestDto {
  @ApiProperty({ type: [Number], minItems: 1, maxItems: MAX_DISPATCH })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_DISPATCH)
  @IsInt({ each: true })
  orderIds: number[];

  @ApiProperty({
    enum: TARGETS,
    description: 'Where the pick lists print: each warehouse’s 80 mm printer, or the lead’s PC',
  })
  @IsIn(TARGETS)
  target: TransferPaperTarget;
}

@ApiSchema({ name: 'TransferDispatch' })
export class TransferDispatchDto {
  @ApiProperty({ type: [Number], description: 'One per hall with two orders or more' })
  batchIds: number[];
  @ApiProperty({ type: [Number], description: 'The orders that went alone' }) orderIds: number[];
}
