import { Body, Controller, Get, HttpCode, Patch, Post } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { type AuthContext, CurrentUser, RequirePermission } from '../../identity';
import {
  ErkhetOpeningOverviewDto,
  ErkhetOpeningStartDto,
  StartErkhetOpeningRunDto,
  toOpeningOverviewDto,
  toOpeningStartDto,
  UpdateErkhetOpeningSettingsDto,
} from '../dto/erkhet-opening.dto';
import { ErkhetOpeningService } from '../services/erkhet-opening.service';

const READ = 'erkhet.sync.read';
const SETTINGS = 'erkhet.settings.manage';

/**
 * «Эхний үлдэгдлийн тулгалт» (ADR-0297): Bto's books on the opening day held against Erkhet's
 * closing balances of that day. No route here reaches Erkhet: a run is the worker's, and it reads.
 * Starting one may post corrections, so it asks the settings right.
 */
@ApiTags('erkhet')
@Controller('erkhet/opening')
export class ErkhetOpeningController {
  constructor(private readonly opening: ErkhetOpeningService) {}

  @Get()
  @RequirePermission(READ)
  @ApiOkResponse({ type: ErkhetOpeningOverviewDto })
  async overview(): Promise<ErkhetOpeningOverviewDto> {
    return toOpeningOverviewDto(await this.opening.overview());
  }

  @Patch('settings')
  @RequirePermission(SETTINGS)
  @ApiOkResponse({ type: ErkhetOpeningOverviewDto })
  async updateSettings(
    @CurrentUser() ctx: AuthContext,
    @Body() body: UpdateErkhetOpeningSettingsDto,
  ): Promise<ErkhetOpeningOverviewDto> {
    return toOpeningOverviewDto(await this.opening.updateSettings(ctx, body));
  }

  @Post('runs')
  @HttpCode(200)
  @RequirePermission(SETTINGS)
  @ApiOkResponse({ type: ErkhetOpeningStartDto })
  async start(
    @CurrentUser() ctx: AuthContext,
    @Body() body: StartErkhetOpeningRunDto,
  ): Promise<ErkhetOpeningStartDto> {
    return toOpeningStartDto(await this.opening.start(ctx, body));
  }
}
