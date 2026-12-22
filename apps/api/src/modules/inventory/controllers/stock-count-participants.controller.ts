import { Body, Controller, Get, Param, ParseIntPipe, Put } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Authenticated, type AuthContext, CurrentUser, RequirePermission } from '../../identity';
import {
  MyStockCountParticipationDto,
  StockCountMarksRequestDto,
  StockCountParticipantDto,
  StockCountParticipantsRequestDto,
} from '../dto/stock-count-participants.dto';
import {
  type CountParticipant,
  StockCountParticipantsService,
} from '../services/stock-count-participants.service';

const MANAGE = 'inventory.stocktakes.manage';

const toDto = (person: CountParticipant): StockCountParticipantDto => ({
  ...person,
  markedAt: person.markedAt?.toISOString() ?? null,
});

/** Who is called to a product count and how they took part: their KPI (ADR-0393). */
@ApiTags('inventory')
@Controller('stock-counts')
export class StockCountParticipantsController {
  constructor(private readonly participants: StockCountParticipantsService) {}

  /** The counts the caller was called to, with their own mark and its note; nobody else's. */
  @Get('participation/mine')
  @Authenticated()
  @ApiOkResponse({ type: [MyStockCountParticipationDto] })
  mine(@CurrentUser() ctx: AuthContext): Promise<MyStockCountParticipationDto[]> {
    return this.participants.mine(ctx);
  }

  @Get(':id/participants')
  @RequirePermission(MANAGE)
  @ApiOkResponse({ type: [StockCountParticipantDto] })
  async list(@Param('id', ParseIntPipe) id: number): Promise<StockCountParticipantDto[]> {
    return (await this.participants.list(id)).map(toDto);
  }

  /** The whole list; a mark goes with whoever is taken off. */
  @Put(':id/participants')
  @RequirePermission(MANAGE)
  @ApiOkResponse({ type: [StockCountParticipantDto] })
  async set(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: StockCountParticipantsRequestDto,
  ): Promise<StockCountParticipantDto[]> {
    return (await this.participants.set(ctx, id, dto.userIds)).map(toDto);
  }

  /** «Ирсэн» with how they took part, or «Ирээгүй»; before or after the count is approved. */
  @Put(':id/participants/marks')
  @RequirePermission(MANAGE)
  @ApiOkResponse({ type: [StockCountParticipantDto] })
  async mark(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: StockCountMarksRequestDto,
  ): Promise<StockCountParticipantDto[]> {
    return (await this.participants.mark(ctx, id, dto.marks)).map(toDto);
  }
}
