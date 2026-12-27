import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import {
  BOARD_LIMITS,
  CARD_SORTS,
  CARD_STOCK_STATES,
  AUTO_ORDER_REASONS,
  type AutoOrderReason,
  type CardStockState,
  type CardSort,
  FULFILMENTS,
  type Fulfilment,
  ORDER_CHANNELS,
  ORDER_STATUSES,
  type OrderChannel,
  type OrderStatus,
  PAYMENT_METHODS,
  type PaymentMethod,
  PICK_STATUSES,
  type PickStatus,
  PIPELINE_VISIBILITIES,
  type PipelineVisibility,
  PIPELINE_KINDS,
  type PipelineKind,
  STAGE_ACTIONS,
  EBARIMT_BUYERS,
  type EbarimtBuyer,
  type StageAction,
} from '@tugeel/shared/sales';
import { Transform, Type } from 'class-transformer';
import { SalesOrderLoadingDto } from './sales-loading.dto';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { IsDateOnly } from '../../../common/validation/date-only';

const trimmed = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;
const flag = ({ value }: { value: unknown }) => value === true || value === 'true';

// ---------------------------------------------------------------------------------------------
// Boards

@ApiSchema({ name: 'SalesBoardRequest' })
export class SalesBoardRequestDto {
  @ApiProperty() @Transform(trimmed) @IsString() @MaxLength(BOARD_LIMITS.maxName) name: string;
  @ApiPropertyOptional({ type: Number, nullable: true, description: 'The branch the board is for' })
  @IsOptional()
  @IsInt()
  @Min(1)
  branchId?: number | null;
}

@ApiSchema({ name: 'SalesBoardTreeQuery' })
export class SalesBoardTreeQueryDto {
  @ApiPropertyOptional({ description: 'Managers: archived boards and pipelines too' })
  @IsOptional()
  @Transform(flag)
  @IsBoolean()
  archived?: boolean;
}

@ApiSchema({ name: 'SalesPipelineSummary' })
export class SalesPipelineSummaryDto {
  @ApiProperty() id: number;
  @ApiProperty() boardId: number;
  @ApiProperty() name: string;
  @ApiProperty() position: number;
  @ApiProperty({ enum: PIPELINE_VISIBILITIES }) visibility: PipelineVisibility;
  @ApiProperty() ownOrdersOnly: boolean;
  @ApiProperty({ enum: PIPELINE_KINDS }) kind: PipelineKind;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) archivedAt: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt: string;
  @ApiProperty({ type: String, nullable: true }) createdByName: string | null;
  @ApiProperty({ description: 'The caller may configure it' }) canManage: boolean;
}

@ApiSchema({ name: 'SalesBoard' })
export class SalesBoardDto {
  @ApiProperty() id: number;
  @ApiProperty() name: string;
  @ApiProperty({ type: Number, nullable: true }) branchId: number | null;
  @ApiProperty() position: number;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) archivedAt: string | null;
  @ApiProperty({ type: [SalesPipelineSummaryDto], description: 'The pipelines the caller sees' })
  pipelines: SalesPipelineSummaryDto[];
}

@ApiSchema({ name: 'SalesCreated' })
export class SalesCreatedDto {
  @ApiProperty() id: number;
}

// ---------------------------------------------------------------------------------------------
// Pipelines and stages

@ApiSchema({ name: 'SalesStageRoles' })
export class SalesStageRolesDto {
  @ApiProperty({ type: [Number] })
  @IsArray()
  @ArrayMaxSize(100)
  @IsInt({ each: true })
  VIEW: number[];
  @ApiProperty({ type: [Number] })
  @IsArray()
  @ArrayMaxSize(100)
  @IsInt({ each: true })
  EDIT: number[];
  @ApiProperty({ type: [Number] })
  @IsArray()
  @ArrayMaxSize(100)
  @IsInt({ each: true })
  MOVE: number[];
  @ApiPropertyOptional({
    type: [Number],
    description: 'ADR-0387: roles that do not see the stage at all; absent in a save = kept',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsInt({ each: true })
  HIDE?: number[];
}

@ApiSchema({ name: 'SalesPipelineRoles' })
export class SalesPipelineRolesDto {
  @ApiProperty({ type: [Number], description: 'A private pipeline: the roles that see it' })
  @IsArray()
  @ArrayMaxSize(100)
  @IsInt({ each: true })
  VIEW: number[];
  @ApiProperty({ type: [Number], description: 'Roles that configure it and see all its orders' })
  @IsArray()
  @ArrayMaxSize(100)
  @IsInt({ each: true })
  MANAGE: number[];
  @ApiProperty({
    type: [Number],
    description: 'Own orders only: the roles that still see every order',
  })
  @IsArray()
  @ArrayMaxSize(100)
  @IsInt({ each: true })
  ALL_ORDERS: number[];
}

@ApiSchema({ name: 'SalesStageInput' })
export class SalesStageInputDto {
  @ApiPropertyOptional({ type: Number, nullable: true, description: 'A live stage; none = new' })
  @IsOptional()
  @IsInt()
  @Min(1)
  id?: number | null;
  @ApiProperty() @Transform(trimmed) @IsString() @MaxLength(BOARD_LIMITS.maxName) name: string;
  @ApiProperty({ enum: STAGE_ACTIONS }) @IsIn(STAGE_ACTIONS) action: StageAction;
  @ApiProperty() @IsBoolean() printPickList: boolean;
  @ApiProperty() @IsBoolean() printDeliveryNote: boolean;
  @ApiPropertyOptional({ description: 'ADR-0185: a sale here prepares an e-Barimt receipt' })
  @IsOptional()
  @IsBoolean()
  ebarimt?: boolean;
  @ApiPropertyOptional({
    enum: EBARIMT_BUYERS,
    description: 'ADR-0302: whose receipt the stage issues; absent = as it was (CUSTOMER when new)',
  })
  @IsOptional()
  @IsIn(EBARIMT_BUYERS)
  ebarimtBuyer?: EbarimtBuyer;
  @ApiProperty({ type: SalesStageRolesDto })
  @ValidateNested()
  @Type(() => SalesStageRolesDto)
  roles: SalesStageRolesDto;
}

@ApiSchema({ name: 'SalesPipelineRequest' })
export class SalesPipelineRequestDto {
  @ApiProperty() @IsInt() @Min(1) boardId: number;
  @ApiProperty() @Transform(trimmed) @IsString() @MaxLength(BOARD_LIMITS.maxName) name: string;
  @ApiProperty({ enum: PIPELINE_VISIBILITIES })
  @IsIn(PIPELINE_VISIBILITIES)
  visibility: PipelineVisibility;
  @ApiProperty() @IsBoolean() ownOrdersOnly: boolean;
  @ApiPropertyOptional({
    enum: PIPELINE_KINDS,
    description: 'SALES (default) or TRANSFER (ADR-0126)',
  })
  @IsOptional()
  @IsIn(PIPELINE_KINDS)
  kind?: PipelineKind;
  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: 'The STORE warehouse a TRANSFER stage moves the picked goods into (ADR-0125)',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  transferWarehouseId?: number | null;
  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: 'ADR-0143: its pick list template; null: the default; absent: kept',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  pickListTemplateId?: number | null;
  @ApiPropertyOptional({ type: Number, nullable: true, description: 'ADR-0143: as above' })
  @IsOptional()
  @IsInt()
  @Min(1)
  deliveryNoteTemplateId?: number | null;
  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description:
      'ADR-0179 #3: the saved stage, running no action, a loaded sold order moves into; null: none; absent: kept',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  loadedStageId?: number | null;
  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description:
      'ADR-0399: the saved stage (no action or PICK) a card whose pick list was printed moves into by itself; null: none; absent: kept',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  printedStageId?: number | null;
  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description:
      'ADR-0399: the saved stage (no action or PICK) a card whose first warehouse began picking moves into by itself; null: none; absent: kept',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  pickingStageId?: number | null;
  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description:
      'ADR-0399: the saved stage (no action or PICK) a card whose every warehouse is done moves into by itself; null: none; absent: kept',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  preparedStageId?: number | null;
  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description:
      'ADR-0387: the keepers of this warehouse see the stages hidden from their role; null: none; absent: kept',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  keeperWarehouseId?: number | null;
  @ApiProperty({ type: SalesPipelineRolesDto })
  @ValidateNested()
  @Type(() => SalesPipelineRolesDto)
  roles: SalesPipelineRolesDto;
  @ApiProperty({ type: [SalesStageInputDto], description: 'Every stage, in its order' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(BOARD_LIMITS.maxStages)
  @ValidateNested({ each: true })
  @Type(() => SalesStageInputDto)
  stages: SalesStageInputDto[];
}

@ApiSchema({ name: 'SalesPipelineCopyRequest' })
export class SalesPipelineCopyRequestDto {
  @ApiProperty() @Transform(trimmed) @IsString() @MaxLength(BOARD_LIMITS.maxName) name: string;
  @ApiProperty() @IsInt() @Min(1) boardId: number;
}

@ApiSchema({ name: 'SalesStageSortRequest' })
export class SalesStageSortRequestDto {
  @ApiProperty({ enum: CARD_SORTS }) @IsIn(CARD_SORTS) sort: CardSort;
}

@ApiSchema({ name: 'SalesStage' })
export class SalesStageDto {
  @ApiProperty() id: number;
  @ApiProperty() pipelineId: number;
  @ApiProperty() name: string;
  @ApiProperty() position: number;
  @ApiProperty({ enum: STAGE_ACTIONS }) action: StageAction;
  @ApiProperty() printPickList: boolean;
  @ApiProperty() printDeliveryNote: boolean;
  @ApiProperty() ebarimt: boolean;
  @ApiProperty({ enum: EBARIMT_BUYERS }) ebarimtBuyer: EbarimtBuyer;
  @ApiProperty({ enum: CARD_SORTS }) cardSort: CardSort;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) archivedAt: string | null;
  @ApiProperty({ type: SalesStageRolesDto }) roles: SalesStageRolesDto;
  @ApiProperty({ description: 'The caller may see the stage' }) canView: boolean;
  @ApiProperty({ description: 'The caller may edit orders in the stage' }) canEdit: boolean;
  @ApiProperty({ description: 'The caller may move cards into the stage' }) canMove: boolean;
}

@ApiSchema({ name: 'SalesPipeline' })
export class SalesPipelineDto {
  @ApiProperty() id: number;
  @ApiProperty() boardId: number;
  @ApiProperty() name: string;
  @ApiProperty() position: number;
  @ApiProperty({ enum: PIPELINE_VISIBILITIES }) visibility: PipelineVisibility;
  @ApiProperty() ownOrdersOnly: boolean;
  @ApiProperty({ enum: PIPELINE_KINDS }) kind: PipelineKind;
  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'The STORE warehouse a TRANSFER stage moves the picked goods into (ADR-0125)',
  })
  transferWarehouseId: number | null;
  @ApiProperty({ type: Number, nullable: true, description: 'ADR-0143; null: the default' })
  pickListTemplateId: number | null;
  @ApiProperty({ type: Number, nullable: true }) deliveryNoteTemplateId: number | null;
  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'ADR-0179 #3: the stage a loaded, sold order moves into',
  })
  loadedStageId: number | null;
  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'ADR-0399: the stage a card whose pick list was printed moves into by itself',
  })
  printedStageId: number | null;
  @ApiProperty({
    type: Number,
    nullable: true,
    description:
      'ADR-0399: the stage a card whose first warehouse began picking moves into by itself',
  })
  pickingStageId: number | null;
  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'ADR-0399: the stage a card whose every warehouse is done moves into by itself',
  })
  preparedStageId: number | null;
  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'ADR-0387: its keepers see the stages hidden from their role',
  })
  keeperWarehouseId: number | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) archivedAt: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt: string;
  @ApiProperty({ type: SalesPipelineRolesDto }) roles: SalesPipelineRolesDto;
  @ApiProperty({ description: 'The caller may configure the pipeline' }) canManage: boolean;
  @ApiProperty({ description: 'The caller sees every order, not only their own' }) seesAll: boolean;
  @ApiProperty({ type: [SalesStageDto], description: 'By position, archived ones included' })
  stages: SalesStageDto[];
}

// ---------------------------------------------------------------------------------------------
// Cards and the filters the board and the list share

@ApiSchema({ name: 'SalesOrderFiltersQuery' })
export class SalesOrderFiltersQueryDto {
  @ApiPropertyOptional({ description: 'Part of the number, or of a customer name, code or phone' })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(60)
  q?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) customerId?: number;
  @ApiPropertyOptional({
    description: 'Only the orders with a line in this warehouse (ADR-0126 #2)',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  warehouseId?: number;
  @ApiPropertyOptional({ description: 'Only the orders the caller entered' })
  @IsOptional()
  @Transform(flag)
  @IsBoolean()
  mine?: boolean;
  @ApiPropertyOptional({ description: 'Only the orders this user entered (owner 2026-12-26)' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  createdById?: number;
  @ApiPropertyOptional({ enum: ORDER_CHANNELS })
  @IsOptional()
  @IsIn(ORDER_CHANNELS)
  channel?: OrderChannel;
  @ApiPropertyOptional({ enum: FULFILMENTS })
  @IsOptional()
  @IsIn(FULFILMENTS)
  fulfilment?: Fulfilment;
  @ApiPropertyOptional({ enum: PAYMENT_METHODS })
  @IsOptional()
  @IsIn(PAYMENT_METHODS)
  paymentMethod?: PaymentMethod;
  @ApiPropertyOptional({ format: 'date' }) @IsOptional() @IsDateOnly() deliveryFrom?: string;
  @ApiPropertyOptional({ format: 'date' }) @IsOptional() @IsDateOnly() deliveryTo?: string;
}

@ApiSchema({ name: 'SalesCustomerOverdue' })
export class SalesCustomerOverdueDto {
  @ApiProperty({ example: '50000', description: 'Open invoices past their due date, whole MNT' })
  amount: string;
  @ApiProperty({ type: String, format: 'date', nullable: true }) oldestDueDate: string | null;
}

/** A warehouse's part of the picking as the card shows it (ADR-0126 #2). */
@ApiSchema({ name: 'SalesOrderCardPick' })
export class SalesOrderCardPickDto {
  @ApiProperty() warehouseId: number;
  @ApiProperty() warehouseName: string;
  @ApiProperty({ enum: PICK_STATUSES }) status: PickStatus;
  @ApiProperty({ type: String, nullable: true }) pickerName: string | null;
}

/** An order of a batch that is not among the cards: how far it is, nothing else of it. */
@ApiSchema({ name: 'SalesBatchRestOrder' })
export class SalesBatchRestOrderDto {
  @ApiProperty({ enum: ORDER_STATUSES }) status: OrderStatus;
  @ApiProperty({ type: [SalesOrderCardPickDto] }) picks: SalesOrderCardPickDto[];
}

@ApiSchema({ name: 'SalesOrderCardExcludedLine' })
export class SalesOrderCardExcludedLineDto {
  @ApiProperty() productName: string;
  @ApiProperty({ description: 'In the unit' }) qty: string;
  @ApiProperty() unitName: string;
}

/** The lines taken off that the caller sees (ADR-0175 #2). */
@ApiSchema({ name: 'SalesOrderCardExcluded' })
export class SalesOrderCardExcludedDto {
  @ApiProperty() count: number;
  @ApiProperty({ description: 'Their frozen totals, whole MNT' }) total: string;
  @ApiProperty({ type: [SalesOrderCardExcludedLineDto], description: 'The first 20' })
  lines: SalesOrderCardExcludedLineDto[];
}

@ApiSchema({ name: 'SalesOrderCard' })
export class SalesOrderCardDto {
  @ApiProperty() id: number;
  @ApiProperty({ type: String, nullable: true }) number: string | null;
  @ApiProperty({ enum: ORDER_STATUSES }) status: OrderStatus;
  @ApiProperty({ enum: ORDER_CHANNELS }) channel: OrderChannel;
  @ApiProperty() customerId: number;
  @ApiProperty() customerCode: string;
  @ApiProperty() customerName: string;
  @ApiProperty({
    type: SalesCustomerOverdueDto,
    nullable: true,
    description: "The customer's overdue receivable: a red reminder, never a block (ADR-0101)",
  })
  customerOverdue: SalesCustomerOverdueDto | null;
  @ApiProperty({ enum: FULFILMENTS }) fulfilment: Fulfilment;
  @ApiProperty({ enum: PAYMENT_METHODS, description: "The card's label (ADR-0058)" })
  paymentMethod: PaymentMethod;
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
  @ApiProperty({ type: String, nullable: true }) total: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'Before the discount, whole MNT' })
  subtotal: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'The discount taken, whole MNT' })
  discountTotal: string | null;
  @ApiProperty() lineCount: number;
  @ApiProperty({ type: String, nullable: true }) createdByName: string | null;
  @ApiProperty({ type: String, nullable: true }) note: string | null;
  @ApiProperty({
    enum: AUTO_ORDER_REASONS,
    nullable: true,
    description: 'ADR-0330: the system made it by itself (HALL_MIN: a hall at its minimums)',
  })
  autoReason: AutoOrderReason | null;
  @ApiProperty({
    type: String,
    format: 'date-time',
    description: 'When the order was made: the card shows its day and time (owner 2026-12-08)',
  })
  createdAt: string;
  @ApiProperty({ type: String, format: 'date-time' }) stageEnteredAt: string;
  @ApiProperty({
    enum: CARD_STOCK_STATES,
    description: 'What the order holds of the stock: the card label (owner 2026-12-08)',
  })
  stock: CardStockState;
  @ApiProperty({
    type: [SalesOrderCardPickDto],
    description: "The warehouses' parts the caller sees (ADR-0126 #2, #3)",
  })
  picks: SalesOrderCardPickDto[];
  @ApiProperty({ type: SalesOrderCardExcludedDto }) excluded: SalesOrderCardExcludedDto;
  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'The total at the prepared quantities, what the sale bills; null while no counted line differs from its order (owner 2026-12-10)',
  })
  preparedTotal: string | null;
  @ApiProperty({
    type: SalesOrderLoadingDto,
    nullable: true,
    description: 'Who loaded the order onto a truck and when (ADR-0179)',
  })
  loading: SalesOrderLoadingDto | null;
  @ApiProperty({
    type: Number,
    nullable: true,
    description: '«Ачилтаар бэлдэх» (ADR-0280): the batch the card is shown in',
  })
  batchId: number | null;
  @ApiProperty({
    type: [SalesBatchRestOrderDto],
    description:
      'The live orders of that batch which the filters leave out: it is prepared and moves whole',
  })
  batchRest: SalesBatchRestOrderDto[];
}

/** Someone who entered orders of a pipeline: a choice of its «Захиалга оруулсан» filter. */
@ApiSchema({ name: 'SalesPipelineAuthor' })
export class SalesPipelineAuthorDto {
  @ApiProperty() id: number;
  @ApiProperty() name: string;
  @ApiProperty({ description: 'Theirs standing on the board now, whatever else is filtered' })
  orders: number;
}

@ApiSchema({ name: 'SalesStageCards' })
export class SalesStageCardsDto {
  @ApiProperty() stageId: number;
  @ApiProperty({ type: [SalesOrderCardDto], description: "In the stage's sort, at most 200" })
  cards: SalesOrderCardDto[];
  @ApiProperty({ description: 'Cards in the stage, also beyond the first 200' }) count: number;
  @ApiProperty({ description: 'Sum of the frozen totals, whole MNT' }) total: string;
}

@ApiSchema({ name: 'SalesArchived' })
export class SalesArchivedDto {
  @ApiProperty({ description: 'Orders archived' }) archived: number;
}
