import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiCreatedResponse, ApiNoContentResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { type AuthContext, CurrentUser, Idempotent, RequirePermission } from '../../identity';
import {
  SalesBoardDto,
  SalesBoardRequestDto,
  SalesBoardTreeQueryDto,
  SalesCreatedDto,
} from '../dto/sales-boards.dto';
import {
  SalesBoardOverviewDto,
  SalesOverviewOrderDto,
  SalesPipelineCountDto,
} from '../dto/sales-board-overview.dto';
import {
  TransferBoardDto,
  TransferDispatchDto,
  TransferDispatchRequestDto,
  TransferDocumentsDto,
  TransferDocumentsQueryDto,
} from '../dto/sales-transfer-board.dto';
import { READ } from '../services/sales-access.service';
import {
  type OverviewOrderRow,
  SalesBoardOverviewService,
} from '../services/sales-board-overview.service';
import { SalesBoardsService } from '../services/sales-boards.service';
import { SalesTransferBoardService } from '../services/sales-transfer-board.service';

/**
 * Boards (ADR-0057 #1): every reader of orders lists the boards with the pipelines they see;
 * `sales.boards.manage` creates, renames and archives them (checked in the service).
 */
@ApiTags('sales')
@Controller('sales-boards')
export class SalesBoardsController {
  constructor(
    private readonly boards: SalesBoardsService,
    private readonly overviews: SalesBoardOverviewService,
    private readonly transferBoard: SalesTransferBoardService,
  ) {}

  /** The unfinished orders of every pipeline the caller sees: the number beside its name (ADR-0404). */
  @Get('counts')
  @RequirePermission(READ)
  @ApiOkResponse({ type: [SalesPipelineCountDto] })
  async counts(@CurrentUser() ctx: AuthContext): Promise<SalesPipelineCountDto[]> {
    return this.overviews.counts(ctx);
  }

  /** The preparation overview of every board the caller sees (ADR-0388). */
  @Get('overview')
  @RequirePermission('sales.boards.overview')
  @ApiOkResponse({ type: SalesBoardOverviewDto })
  async overview(@CurrentUser() ctx: AuthContext): Promise<SalesBoardOverviewDto> {
    const view = await this.overviews.overview(ctx);
    return {
      pipelines: view.pipelines.map((pipeline) => ({
        ...pipeline,
        oldestAt: pipeline.oldestAt?.toISOString() ?? null,
        warehouses: pipeline.warehouses.map((warehouse) => ({
          ...warehouse,
          oldestAt: warehouse.oldestAt.toISOString(),
        })),
      })),
      next: view.next.map(toOverviewOrder),
      watch: view.watch.map(toOverviewOrder),
    };
  }

  /** The hall movements of every TRANSFER pipeline the caller sees, as one table (ADR-0413). */
  @Get('transfers')
  @RequirePermission(READ)
  @ApiOkResponse({ type: TransferBoardDto })
  transfers(@CurrentUser() ctx: AuthContext): Promise<TransferBoardDto> {
    return this.transferBoard.board(ctx);
  }

  /** The movement documents of past days: looked through, printed again, edited (ADR-0432). */
  @Get('transfers/documents')
  @RequirePermission(READ)
  @ApiOkResponse({ type: TransferDocumentsDto })
  transferDocuments(
    @CurrentUser() ctx: AuthContext,
    @Query() query: TransferDocumentsQueryDto,
  ): Promise<TransferDocumentsDto> {
    return this.transferBoard.documents(ctx, query.from, query.to);
  }

  /** «Ачилт болгож хэвлэх» (ADR-0413): waiting orders to the warehouses, a batch per hall. */
  @Post('transfers/dispatch')
  @HttpCode(200)
  @RequirePermission(READ)
  @Idempotent()
  @ApiOkResponse({ type: TransferDispatchDto })
  dispatchTransfers(
    @CurrentUser() ctx: AuthContext,
    @Body() body: TransferDispatchRequestDto,
  ): Promise<TransferDispatchDto> {
    return this.transferBoard.dispatch(ctx, body.orderIds, body.target);
  }

  @Get()
  @RequirePermission(READ)
  @ApiOkResponse({ type: [SalesBoardDto] })
  async tree(
    @CurrentUser() ctx: AuthContext,
    @Query() query: SalesBoardTreeQueryDto,
  ): Promise<SalesBoardDto[]> {
    return (await this.boards.tree(ctx, query.archived ?? false)).map((board) => ({
      id: board.id,
      name: board.name,
      branchId: board.branchId,
      position: board.position,
      archivedAt: board.archivedAt?.toISOString() ?? null,
      pipelines: board.pipelines.map((pipeline) => ({
        ...pipeline,
        archivedAt: pipeline.archivedAt?.toISOString() ?? null,
        createdAt: pipeline.createdAt.toISOString(),
      })),
    }));
  }

  @Post()
  @RequirePermission(READ)
  @ApiCreatedResponse({ type: SalesCreatedDto })
  async create(
    @CurrentUser() ctx: AuthContext,
    @Body() body: SalesBoardRequestDto,
  ): Promise<SalesCreatedDto> {
    return {
      id: await this.boards.create(ctx, { name: body.name, branchId: body.branchId ?? null }),
    };
  }

  @Put(':id')
  @HttpCode(204)
  @RequirePermission(READ)
  @ApiNoContentResponse()
  async update(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: SalesBoardRequestDto,
  ): Promise<void> {
    await this.boards.update(ctx, id, { name: body.name, branchId: body.branchId ?? null });
  }

  /** Archives a board without live pipelines. */
  @Delete(':id')
  @HttpCode(204)
  @RequirePermission(READ)
  @ApiNoContentResponse()
  async archive(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<void> {
    await this.boards.archive(ctx, id);
  }

  @Post(':id/unarchive')
  @HttpCode(204)
  @RequirePermission(READ)
  @ApiNoContentResponse()
  async unarchive(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<void> {
    await this.boards.unarchive(ctx, id);
  }
}

function toOverviewOrder(row: OverviewOrderRow): SalesOverviewOrderDto {
  return {
    ...row,
    promisedAt: row.promisedAt?.toISOString() ?? null,
    since: row.since.toISOString(),
    parts: row.parts.map(({ warehouseId, warehouseName, status, pickerName }) => ({
      warehouseId,
      warehouseName,
      status,
      pickerName,
    })),
  };
}
