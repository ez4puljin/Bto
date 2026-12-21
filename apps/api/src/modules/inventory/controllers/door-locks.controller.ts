import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ApiCreatedResponse, ApiHeader, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import mn from '@tugeel/shared/i18n/mn.json';
import type { Request, Response } from 'express';
import { Public } from '../../../common/auth/public.decorator';
import { type AuthContext, CurrentUser, RequirePermission } from '../../identity';
import {
  DoorDeviceDto,
  DoorDeviceInputDto,
  DoorDeviceWithTokenDto,
  DoorLogPageDto,
  DoorLogQueryDto,
  DoorVerdictDto,
  DoorVerifyQueryDto,
} from '../dto/door-locks.dto';
import {
  type DoorDeviceView,
  type DoorLogView,
  type DoorRefusal,
  DoorLocksService,
} from '../services/door-locks.service';

const SETUP = 'inventory.setup.manage';

/** The path the device calls, outside the api's `/api/v1` prefix (http-app.ts). */
export const DOOR_VERIFY_PATH = 'api/door/verify';

const REASONS: Record<DoorRefusal, string> = mn.doorLocks.reasons;

/**
 * The door lock's question (ADR-0381): `GET /api/door/verify?code=<barcode>` with
 * `Authorization: Bearer <token>`. Not a staff member: `@Public()` for the global guard, the token
 * names the door. Answers `{ ok, doc, sec }` or `{ ok: false, reason }` (Mongolian); a token that
 * names no door answers 401 with the same shape.
 */
@ApiTags('inventory')
@Public()
@Controller('api/door')
export class DoorVerifyController {
  constructor(private readonly doors: DoorLocksService) {}

  @Get('verify')
  @ApiHeader({ name: 'Authorization', description: 'Bearer door_<secret>' })
  @ApiOkResponse({ type: DoorVerdictDto })
  async verify(
    @Query() query: DoorVerifyQueryDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<DoorVerdictDto> {
    const header = request.headers.authorization ?? '';
    const token = /^Bearer\s+(\S+)$/i.exec(header.trim())?.[1] ?? null;
    const verdict = await this.doors.verify(token, query.code, request.ip ?? null);
    response.setHeader('Cache-Control', 'no-store');
    if (verdict.ok) return verdict;
    if (verdict.reason === 'TOKEN_INVALID') response.status(401);
    return { ok: false, reason: REASONS[verdict.reason] };
  }
}

/** «Агуулах → Хаалганы цоож» (ADR-0381): the doors, their tokens and every attempt. */
@ApiTags('inventory')
@Controller('door-locks')
export class DoorLocksController {
  constructor(private readonly doors: DoorLocksService) {}

  @Get()
  @RequirePermission(SETUP)
  @ApiOkResponse({ type: [DoorDeviceDto] })
  async list(): Promise<DoorDeviceDto[]> {
    return (await this.doors.devices()).map(toDeviceDto);
  }

  @Post()
  @RequirePermission(SETUP)
  @ApiCreatedResponse({ type: DoorDeviceWithTokenDto })
  async create(
    @CurrentUser() ctx: AuthContext,
    @Body() body: DoorDeviceInputDto,
  ): Promise<DoorDeviceWithTokenDto> {
    const made = await this.doors.create(ctx, body);
    return { device: toDeviceDto(made.device), token: made.token };
  }

  @Patch(':id')
  @RequirePermission(SETUP)
  @ApiOkResponse({ type: DoorDeviceDto })
  async update(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: DoorDeviceInputDto,
  ): Promise<DoorDeviceDto> {
    return toDeviceDto(await this.doors.update(ctx, id, body));
  }

  @Post(':id/token')
  @HttpCode(200)
  @RequirePermission(SETUP)
  @ApiOkResponse({ type: DoorDeviceWithTokenDto })
  async renew(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<DoorDeviceWithTokenDto> {
    const made = await this.doors.renewToken(ctx, id);
    return { device: toDeviceDto(made.device), token: made.token };
  }

  @Get('log')
  @RequirePermission(SETUP)
  @ApiOkResponse({ type: DoorLogPageDto })
  async log(@Query() query: DoorLogQueryDto): Promise<DoorLogPageDto> {
    const page = await this.doors.logPage(query);
    return { data: page.data.map(toLogDto), nextCursor: page.nextCursor };
  }
}

function toDeviceDto(view: DoorDeviceView): DoorDeviceDto {
  return {
    ...view,
    tokenIssuedAt: view.tokenIssuedAt.toISOString(),
    lastSeenAt: view.lastSeenAt?.toISOString() ?? null,
    createdAt: view.createdAt.toISOString(),
  };
}

function toLogDto(view: DoorLogView): DoorLogEntryDtoShape {
  return { ...view, createdAt: view.createdAt.toISOString() };
}

type DoorLogEntryDtoShape = DoorLogPageDto['data'][number];
