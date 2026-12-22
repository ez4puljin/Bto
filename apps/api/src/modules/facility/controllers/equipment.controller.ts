import { Body, Controller, Get, Param, ParseIntPipe, Post, Put, Query } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import type { Permission } from '@tugeel/shared/auth';
import { AppError } from '../../../common/errors/app-error';
import {
  Authenticated,
  type AuthContext,
  CurrentUser,
  Idempotent,
  RequirePermission,
} from '../../identity';
import {
  FacilityEquipmentCheckDto,
  FacilityEquipmentDecisionDto,
  FacilityEquipmentItemDto,
  FacilityEquipmentItemRequestDto,
  FacilityEquipmentItemsQueryDto,
  FacilityEquipmentMineDto,
  FacilityEquipmentMonthDto,
  FacilityEquipmentMonthQueryDto,
  FacilityEquipmentSendDto,
  FacilityEquipmentWeekParamDto,
} from '../dto/equipment.dto';
import { type EquipmentCheckView, EquipmentService } from '../services/equipment.service';

const CHECK: Permission = 'facility.equipment.check';
const RECORD: Permission = 'facility.checks.record';
const SETTINGS: Permission = 'facility.settings.manage';

function requireAny(ctx: AuthContext, ...permissions: Permission[]): void {
  if (!permissions.some((permission) => ctx.permissions.has(permission))) {
    throw new AppError('FORBIDDEN', 'none of the rights this route takes', {
      reason: 'PERMISSION',
    });
  }
}

const toCheckDto = (check: EquipmentCheckView): FacilityEquipmentCheckDto => ({
  ...check,
  sentAt: check.sentAt.toISOString(),
  decidedAt: check.decidedAt?.toISOString() ?? null,
});

/**
 * «Тоног төхөөрөмжийн шалгалт» (ADR-0393): the camera operator's weekly check of the store's
 * equipment in the staff app, and the floor organiser's confirmation.
 */
@ApiTags('facility')
@Controller('facility/equipment')
export class EquipmentController {
  constructor(private readonly equipment: EquipmentService) {}

  /** A month's checks by person and week, for the organiser; the running week's month by default. */
  @Get()
  @RequirePermission(RECORD)
  @ApiOkResponse({ type: FacilityEquipmentMonthDto })
  async month(@Query() query: FacilityEquipmentMonthQueryDto): Promise<FacilityEquipmentMonthDto> {
    const month = await this.equipment.month(query.month);
    return { ...month, checks: month.checks.map(toCheckDto) };
  }

  /** The caller's own checks and the week to fill now. */
  @Get('mine')
  @RequirePermission(CHECK)
  @ApiOkResponse({ type: FacilityEquipmentMineDto })
  async mine(@CurrentUser() ctx: AuthContext): Promise<FacilityEquipmentMineDto> {
    const mine = await this.equipment.mine(ctx);
    return {
      ...mine,
      open: mine.open && {
        ...mine.open,
        check: mine.open.check && toCheckDto(mine.open.check),
      },
      checks: mine.checks.map(toCheckDto),
    };
  }

  /** This week's check, or one sent back; sent again before it is confirmed it replaces itself. */
  @Put('mine/:weekDate')
  @RequirePermission(CHECK)
  @ApiOkResponse({ type: FacilityEquipmentCheckDto })
  async send(
    @CurrentUser() ctx: AuthContext,
    @Param() param: FacilityEquipmentWeekParamDto,
    @Body() dto: FacilityEquipmentSendDto,
  ): Promise<FacilityEquipmentCheckDto> {
    return toCheckDto(
      await this.equipment.send(ctx, {
        weekDate: param.weekDate,
        note: dto.note,
        answers: dto.answers.map((answer) => ({
          itemId: answer.itemId,
          state: answer.state,
          note: answer.note,
          photoId: answer.photoId,
        })),
      }),
    );
  }

  /** «Баталгаажуулах» or «Буцаах»; the operator reads the note. */
  @Put('checks/:id/decision')
  @RequirePermission(RECORD)
  @ApiOkResponse({ type: FacilityEquipmentCheckDto })
  async decide(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: FacilityEquipmentDecisionDto,
  ): Promise<FacilityEquipmentCheckDto> {
    return toCheckDto(await this.equipment.decide(ctx, id, { status: dto.status, note: dto.note }));
  }

  /** What is checked: the organiser's list. */
  @Get('items')
  @Authenticated()
  @ApiOkResponse({ type: [FacilityEquipmentItemDto] })
  items(
    @CurrentUser() ctx: AuthContext,
    @Query() query: FacilityEquipmentItemsQueryDto,
  ): Promise<FacilityEquipmentItemDto[]> {
    requireAny(ctx, CHECK, RECORD, SETTINGS);
    return this.equipment.items(query.includeArchived === 'true');
  }

  @Post('items')
  @Authenticated()
  @Idempotent()
  @ApiCreatedResponse({ type: FacilityEquipmentItemDto })
  createItem(
    @CurrentUser() ctx: AuthContext,
    @Body() dto: FacilityEquipmentItemRequestDto,
  ): Promise<FacilityEquipmentItemDto> {
    requireAny(ctx, RECORD, SETTINGS);
    return this.equipment.saveItem(ctx, null, dto);
  }

  @Put('items/:id')
  @Authenticated()
  @ApiOkResponse({ type: FacilityEquipmentItemDto })
  updateItem(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: FacilityEquipmentItemRequestDto,
  ): Promise<FacilityEquipmentItemDto> {
    requireAny(ctx, RECORD, SETTINGS);
    return this.equipment.saveItem(ctx, id, dto);
  }
}
