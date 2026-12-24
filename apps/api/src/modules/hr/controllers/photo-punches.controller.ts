import { Body, Controller, Get, Param, ParseIntPipe, Post, Query } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { photoPunchStatus } from '@tugeel/shared/hr';
import {
  type AuthContext,
  Authenticated,
  CurrentUser,
  Idempotent,
  RequirePermission,
} from '../../identity';
import { AttendanceStrikeRequestDto } from '../dto/hr.dto';
import {
  AttendanceColleagueDto,
  PhotoPunchDto,
  PhotoPunchesWaitingDto,
  PhotoPunchQueryDto,
  PhotoPunchRequestDto,
} from '../dto/photo-punches.dto';
import { type PhotoPunch, PhotoPunchesService } from '../services/photo-punches.service';
import { ATTENDANCE_MANAGE, ATTENDANCE_VIEW } from '../services/work-sites.service';
import { toEvent } from './hr.controller';

const toPunch = (punch: PhotoPunch): PhotoPunchDto => ({
  event: toEvent(punch.event),
  status: photoPunchStatus(punch.event),
  fullName: punch.fullName,
  cardPhotoUrl: punch.cardPhotoUrl,
  registeredByName: punch.registeredByName,
  reviewedByName: punch.reviewedByName,
});

/**
 * The attendance of a person without a phone (ADR-0398): every staff member registers a colleague
 * with a photo; `hr.attendance.manage` confirms or rejects it.
 */
@ApiTags('hr')
@Controller('hr/attendance')
export class PhotoPunchesController {
  constructor(private readonly punches: PhotoPunchesService) {}

  @Get('colleagues')
  @Authenticated()
  @ApiOkResponse({ type: [AttendanceColleagueDto] })
  colleagues(@CurrentUser() ctx: AuthContext): Promise<AttendanceColleagueDto[]> {
    return this.punches.colleagues(ctx);
  }

  @Post('photo-punches')
  @Authenticated()
  @Idempotent()
  @ApiCreatedResponse({ type: PhotoPunchDto })
  async register(
    @CurrentUser() ctx: AuthContext,
    @Body() body: PhotoPunchRequestDto,
  ): Promise<PhotoPunchDto> {
    return toPunch(
      await this.punches.register(ctx, {
        userId: body.userId,
        kind: body.kind,
        lat: body.lat,
        lng: body.lng,
        accuracyM: body.accuracyM ?? null,
        fileId: body.fileId,
      }),
    );
  }

  @Get('photo-punches')
  @RequirePermission(ATTENDANCE_VIEW)
  @ApiOkResponse({ type: [PhotoPunchDto] })
  async list(@Query() query: PhotoPunchQueryDto): Promise<PhotoPunchDto[]> {
    return (await this.punches.list(query)).map(toPunch);
  }

  @Get('photo-punches/waiting')
  @RequirePermission(ATTENDANCE_MANAGE)
  @ApiOkResponse({ type: PhotoPunchesWaitingDto })
  async waiting(): Promise<PhotoPunchesWaitingDto> {
    return { waiting: await this.punches.waiting() };
  }

  @Post('photo-punches/:id/confirm')
  @RequirePermission(ATTENDANCE_MANAGE)
  @ApiCreatedResponse({ type: PhotoPunchDto })
  async confirm(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<PhotoPunchDto> {
    return toPunch(await this.punches.confirm(ctx, id));
  }

  @Post('photo-punches/:id/reject')
  @RequirePermission(ATTENDANCE_MANAGE)
  @ApiCreatedResponse({ type: PhotoPunchDto })
  async reject(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: AttendanceStrikeRequestDto,
  ): Promise<PhotoPunchDto> {
    return toPunch(await this.punches.reject(ctx, id, body.reason));
  }
}
