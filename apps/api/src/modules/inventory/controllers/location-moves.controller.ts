import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Decimal } from '@tugeel/shared/money';
import {
  type AuthContext,
  Authenticated,
  CurrentUser,
  Idempotent,
  RequirePermission,
} from '../../identity';
import {
  CancelLocationMoveDto,
  ConfirmLocationMoveDto,
  CreateLocationMoveDto,
  LocationMoveDetailDto,
  LocationMoveLineInputDto,
  LocationMoveListQueryDto,
  LocationMoveLocationDto,
  LocationMovePageDto,
  LocationMoveSummaryDto,
  UpdateLocationMoveDto,
  UpdateLocationMoveLineDto,
  WithdrawLocationMoveDto,
} from '../dto/location-moves.dto';
import {
  type LocationMoveDetail,
  LocationMovesService,
  type LocationMoveSummary,
} from '../services/location-moves.service';

const TRANSFERS = 'inventory.transfers.manage';

/**
 * «Хөдөлгөөн» (ADR-0371): goods already moved between locations, written down with each line's
 * own source and destination, confirmed by both sides before the stock moves.
 */
@ApiTags('inventory')
@Controller('location-moves')
export class LocationMovesController {
  constructor(private readonly moves: LocationMovesService) {}

  @Get('locations')
  @Authenticated()
  @ApiOkResponse({ type: [LocationMoveLocationDto] })
  locations(): Promise<LocationMoveLocationDto[]> {
    return this.moves.locationsList();
  }

  @Get()
  @Authenticated()
  @ApiOkResponse({ type: LocationMovePageDto })
  async list(
    @CurrentUser() ctx: AuthContext,
    @Query() query: LocationMoveListQueryDto,
  ): Promise<LocationMovePageDto> {
    const page = await this.moves.list(ctx, query);
    return { data: page.data.map(toSummaryDto), nextCursor: page.nextCursor };
  }

  @Get(':id')
  @Authenticated()
  @ApiOkResponse({ type: LocationMoveDetailDto })
  async get(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<LocationMoveDetailDto> {
    return toDetailDto(await this.moves.get(ctx, id));
  }

  @Post()
  @RequirePermission(TRANSFERS)
  @Idempotent()
  @ApiCreatedResponse({ type: LocationMoveDetailDto })
  async create(
    @CurrentUser() ctx: AuthContext,
    @Body() body: CreateLocationMoveDto,
  ): Promise<LocationMoveDetailDto> {
    return toDetailDto(
      await this.moves.create(ctx, {
        ...(body.note === undefined ? {} : { note: body.note }),
        lines: (body.lines ?? []).map(lineInput),
      }),
    );
  }

  @Patch(':id')
  @RequirePermission(TRANSFERS)
  @ApiOkResponse({ type: LocationMoveDetailDto })
  async update(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: UpdateLocationMoveDto,
  ): Promise<LocationMoveDetailDto> {
    return toDetailDto(await this.moves.update(ctx, id, body));
  }

  @Post(':id/lines')
  @HttpCode(200)
  @RequirePermission(TRANSFERS)
  @ApiOkResponse({ type: LocationMoveDetailDto })
  async addLine(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: LocationMoveLineInputDto,
  ): Promise<LocationMoveDetailDto> {
    return toDetailDto(await this.moves.addLine(ctx, id, lineInput(body)));
  }

  @Patch('lines/:lineId')
  @RequirePermission(TRANSFERS)
  @ApiOkResponse({ type: LocationMoveDetailDto })
  async updateLine(
    @CurrentUser() ctx: AuthContext,
    @Param('lineId', ParseIntPipe) lineId: number,
    @Body() body: UpdateLocationMoveLineDto,
  ): Promise<LocationMoveDetailDto> {
    return toDetailDto(
      await this.moves.updateLine(ctx, lineId, {
        ...(body.sourceWarehouseId === undefined
          ? {}
          : { sourceWarehouseId: body.sourceWarehouseId }),
        ...(body.destWarehouseId === undefined ? {} : { destWarehouseId: body.destWarehouseId }),
        ...(body.qty === undefined ? {} : { qty: new Decimal(body.qty) }),
      }),
    );
  }

  @Delete('lines/:lineId')
  @RequirePermission(TRANSFERS)
  @ApiOkResponse({ type: LocationMoveDetailDto })
  async removeLine(
    @CurrentUser() ctx: AuthContext,
    @Param('lineId', ParseIntPipe) lineId: number,
  ): Promise<LocationMoveDetailDto> {
    return toDetailDto(await this.moves.removeLine(ctx, lineId));
  }

  @Post(':id/send')
  @HttpCode(200)
  @RequirePermission(TRANSFERS)
  @ApiOkResponse({ type: LocationMoveDetailDto })
  async send(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<LocationMoveDetailDto> {
    return toDetailDto(await this.moves.send(ctx, id));
  }

  @Post(':id/reopen')
  @HttpCode(200)
  @RequirePermission(TRANSFERS)
  @ApiOkResponse({ type: LocationMoveDetailDto })
  async reopen(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<LocationMoveDetailDto> {
    return toDetailDto(await this.moves.reopen(ctx, id));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission(TRANSFERS)
  @ApiOkResponse({ type: LocationMoveDetailDto })
  async cancel(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: CancelLocationMoveDto,
  ): Promise<LocationMoveDetailDto> {
    return toDetailDto(await this.moves.cancel(ctx, id, body.reason));
  }

  @Post(':id/confirm')
  @HttpCode(200)
  @RequirePermission(TRANSFERS)
  @Idempotent()
  @ApiOkResponse({ type: LocationMoveDetailDto })
  async confirm(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: ConfirmLocationMoveDto,
  ): Promise<LocationMoveDetailDto> {
    return toDetailDto(
      await this.moves.confirm(ctx, id, {
        warehouseId: body.warehouseId,
        side: body.side,
        lines: body.lines.map((line) => ({ lineId: line.lineId, qty: new Decimal(line.qty) })),
      }),
    );
  }

  @Post(':id/withdraw')
  @HttpCode(200)
  @RequirePermission(TRANSFERS)
  @ApiOkResponse({ type: LocationMoveDetailDto })
  async withdraw(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: WithdrawLocationMoveDto,
  ): Promise<LocationMoveDetailDto> {
    return toDetailDto(await this.moves.withdraw(ctx, id, body));
  }
}

function lineInput(line: LocationMoveLineInputDto) {
  return {
    productId: line.productId,
    sourceWarehouseId: line.sourceWarehouseId,
    destWarehouseId: line.destWarehouseId,
    qty: new Decimal(line.qty),
  };
}

const iso = (value: Date | null) => (value === null ? null : value.toISOString());

function toSummaryDto(row: LocationMoveSummary): LocationMoveSummaryDto {
  return { ...row, createdAt: row.createdAt.toISOString() };
}

function toDetailDto(detail: LocationMoveDetail): LocationMoveDetailDto {
  return {
    ...detail,
    createdAt: detail.createdAt.toISOString(),
    sentAt: iso(detail.sentAt),
    postedAt: iso(detail.postedAt),
    cancelledAt: iso(detail.cancelledAt),
    lines: detail.lines.map((line) => ({
      ...line,
      sourceOnHand: line.sourceOnHand.toFixed(),
      qty: line.qty.toFixed(),
      sentQty: line.sentQty === null ? null : line.sentQty.toFixed(),
      receivedQty: line.receivedQty === null ? null : line.receivedQty.toFixed(),
    })),
    signoffs: detail.signoffs.map((row) => ({ ...row, confirmedAt: iso(row.confirmedAt) })),
  };
}
