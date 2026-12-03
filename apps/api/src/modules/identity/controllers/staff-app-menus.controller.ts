import { Body, Controller, Get, Param, ParseIntPipe, Put } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import type { AuthContext } from '../auth-context';
import { CurrentUser, RequirePermission } from '../decorators/access.decorators';
import {
  StaffAppMenuExtrasRequestDto,
  StaffAppMenuPersonDto,
  StaffAppMenuPersonListDto,
} from '../dto/staff-app-menus.dto';
import { StaffAppMenusService } from '../services/staff-app-menus.service';

/**
 * «Апп → Ажилтны аппын цэс» (ADR-0278): each person's staff-app menus by position and on their
 * own. Reading and changing are ADMIN's (`identity.users.manage` is never delegable).
 */
@ApiTags('users')
@Controller('staff-app-menus')
export class StaffAppMenusController {
  constructor(private readonly menus: StaffAppMenusService) {}

  @Get()
  @RequirePermission('identity.users.manage')
  @ApiOkResponse({ type: StaffAppMenuPersonListDto })
  async list(): Promise<StaffAppMenuPersonListDto> {
    return { data: await this.menus.list(), nextCursor: null };
  }

  @Put(':userId')
  @RequirePermission('identity.users.manage')
  @ApiOkResponse({ type: StaffAppMenuPersonDto })
  setExtras(
    @CurrentUser() actor: AuthContext,
    @Param('userId', ParseIntPipe) userId: number,
    @Body() body: StaffAppMenuExtrasRequestDto,
  ): Promise<StaffAppMenuPersonDto> {
    return this.menus.setExtras(actor, userId, body.permissions);
  }
}
