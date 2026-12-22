import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiCreatedResponse, ApiNoContentResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { type AuthContext, Authenticated, CurrentUser, Idempotent } from '../../identity';
import {
  MyRosterDto,
  RosterBoardDto,
  RosterColleagueDto,
  RosterDateQueryDto,
  RosterRangeQueryDto,
  RosterRequestDto,
  RosterShiftsDto,
  ShiftSwapAnswerDto,
  ShiftSwapDecisionDto,
  ShiftSwapDto,
  ShiftSwapRequestDto,
  ShiftSwapsQueryDto,
  TeamStatusDto,
} from '../dto/roster.dto';
import { RequestsService } from '../services/requests.service';
import { RosterService } from '../services/roster.service';
import { type ShiftSwap, ShiftSwapsService } from '../services/swaps.service';
import { TEAM_MANAGE } from '../services/team-scope';
import { ATTENDANCE_MANAGE } from '../services/work-sites.service';

const toSwap = (swap: ShiftSwap): ShiftSwapDto => ({
  ...swap,
  peerAnsweredAt: swap.peerAnsweredAt?.toISOString() ?? null,
  decidedAt: swap.decidedAt?.toISOString() ?? null,
  createdAt: swap.createdAt.toISOString(),
});

/**
 * «Ээлжийн хуваарь» and shift swaps (ADR-0391). Every route is a signed-in person's: the services
 * check `hr.attendance.view` / `hr.attendance.manage` (everybody) or `hr.team.manage` (the people
 * whose «Шууд дарга» the caller is); a person reads their own shifts and swaps without a right.
 */
@ApiTags('hr')
@Controller('hr')
export class RosterController {
  constructor(
    private readonly roster: RosterService,
    private readonly swaps: ShiftSwapsService,
    private readonly requests: RequestsService,
  ) {}

  /** What waits for the caller, for the badges of the web's menu and the staff app. */
  @Get('team/status')
  @Authenticated()
  @ApiOkResponse({ type: TeamStatusDto })
  async status(@CurrentUser() ctx: AuthContext): Promise<TeamStatusDto> {
    const leader = ctx.permissions.has(TEAM_MANAGE) || ctx.permissions.has(ATTENDANCE_MANAGE);
    const [waiting, pendingRequests] = await Promise.all([
      this.swaps.waiting(ctx),
      leader ? this.requests.pendingCount(ctx) : 0,
    ]);
    return {
      leader,
      pendingRequests,
      swapsToDecide: waiting.toDecide,
      swapsToAnswer: waiting.toAnswer,
    };
  }

  @Get('roster')
  @Authenticated()
  @ApiOkResponse({ type: RosterBoardDto })
  board(
    @CurrentUser() ctx: AuthContext,
    @Query() query: RosterRangeQueryDto,
  ): Promise<RosterBoardDto> {
    return this.roster.board(ctx, query.from, query.to);
  }

  @Put('roster')
  @HttpCode(204)
  @Authenticated()
  @ApiNoContentResponse()
  async save(@CurrentUser() ctx: AuthContext, @Body() body: RosterRequestDto): Promise<void> {
    await this.roster.save(
      ctx,
      body.cells.map((cell) => ({ ...cell, shift: cell.shift ?? null })),
    );
  }

  @Put('roster/shifts')
  @Authenticated()
  @ApiOkResponse({ type: RosterShiftsDto })
  async saveShifts(
    @CurrentUser() ctx: AuthContext,
    @Body() body: RosterShiftsDto,
  ): Promise<RosterShiftsDto> {
    return { shifts: await this.roster.saveShifts(ctx, body.shifts) };
  }

  @Get('roster/mine')
  @Authenticated()
  @ApiOkResponse({ type: MyRosterDto })
  mine(@CurrentUser() ctx: AuthContext, @Query() query: RosterRangeQueryDto): Promise<MyRosterDto> {
    return this.roster.mine(ctx, query.from, query.to);
  }

  @Get('roster/colleagues')
  @Authenticated()
  @ApiOkResponse({ type: [RosterColleagueDto] })
  colleagues(
    @CurrentUser() ctx: AuthContext,
    @Query() query: RosterDateQueryDto,
  ): Promise<RosterColleagueDto[]> {
    return this.roster.colleagues(ctx, query.date);
  }

  // swaps
  @Get('shift-swaps')
  @Authenticated()
  @ApiOkResponse({ type: [ShiftSwapDto] })
  async teamSwaps(
    @CurrentUser() ctx: AuthContext,
    @Query() query: ShiftSwapsQueryDto,
  ): Promise<ShiftSwapDto[]> {
    return (await this.swaps.team(ctx, query.open ?? false)).map(toSwap);
  }

  @Get('shift-swaps/mine')
  @Authenticated()
  @ApiOkResponse({ type: [ShiftSwapDto] })
  async mySwaps(@CurrentUser() ctx: AuthContext): Promise<ShiftSwapDto[]> {
    return (await this.swaps.mine(ctx)).map(toSwap);
  }

  @Post('shift-swaps')
  @Authenticated()
  @Idempotent()
  @ApiCreatedResponse({ type: ShiftSwapDto })
  async createSwap(
    @CurrentUser() ctx: AuthContext,
    @Body() body: ShiftSwapRequestDto,
  ): Promise<ShiftSwapDto> {
    return toSwap(
      await this.swaps.create(ctx, {
        peerUserId: body.peerUserId,
        onDate: body.onDate,
        peerDate: body.peerDate ?? null,
        note: body.note ?? null,
      }),
    );
  }

  @Post('shift-swaps/:id/answer')
  @HttpCode(200)
  @Authenticated()
  @ApiOkResponse({ type: ShiftSwapDto })
  async answerSwap(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: ShiftSwapAnswerDto,
  ): Promise<ShiftSwapDto> {
    return toSwap(await this.swaps.answer(ctx, id, body.agree));
  }

  @Post('shift-swaps/:id/decision')
  @HttpCode(200)
  @Authenticated()
  @ApiOkResponse({ type: ShiftSwapDto })
  async decideSwap(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: ShiftSwapDecisionDto,
  ): Promise<ShiftSwapDto> {
    return toSwap(
      await this.swaps.decide(ctx, id, { approve: body.approve, note: body.note ?? null }),
    );
  }

  @Post('shift-swaps/:id/cancel')
  @HttpCode(200)
  @Authenticated()
  @ApiOkResponse({ type: ShiftSwapDto })
  async cancelSwap(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<ShiftSwapDto> {
    return toSwap(await this.swaps.cancel(ctx, id));
  }
}
