import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Patch, Post } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { type AuthContext, CurrentUser, RequirePermission } from '../../identity';
import {
  ErxesCheckDto,
  ErxesOrderDealDto,
  ErxesSettingsDto,
  TestErxesSettingsDto,
  UpdateErxesSettingsDto,
} from '../dto/erxes.dto';
import { ErxesDealsService } from '../services/erxes-deals.service';
import { ErxesSettingsFlowService } from '../services/erxes-settings-flow.service';

/** The saved sign-in (ADR-0218 #9): who configures the boards. */
const SETTINGS = 'sales.boards.manage';
/** The order panel's «Erxes» section: who reads orders. */
const READ = 'sales.orders.read';

/**
 * What is left of the copy of erxes's deals (ADR-0218) since it was stopped (ADR-0324): the saved
 * sign-in, which Erkhet's stock read (ADR-0221) and «Эрхэт тулгалт» (ADR-0223) still use, and the
 * deal an order was copied from, read from Bto's own rows. No route reads a deal from erxes any
 * more; no response ever carries the erxes password or its session, and no route writes to erxes.
 */
@ApiTags('erxes')
@Controller('erxes')
export class ErxesController {
  constructor(
    private readonly settings: ErxesSettingsFlowService,
    private readonly deals: ErxesDealsService,
  ) {}

  @Get('settings')
  @RequirePermission(SETTINGS)
  @ApiOkResponse({ type: ErxesSettingsDto })
  viewSettings(): Promise<ErxesSettingsDto> {
    return this.settings.view();
  }

  @Patch('settings')
  @RequirePermission(SETTINGS)
  @ApiOkResponse({ type: ErxesSettingsDto })
  updateSettings(
    @CurrentUser() ctx: AuthContext,
    @Body() body: UpdateErxesSettingsDto,
  ): Promise<ErxesSettingsDto> {
    return this.settings.update(ctx, body);
  }

  /** Signs in to erxes with what is typed or saved; saves nothing and reads nothing. */
  @Post('settings/test')
  @HttpCode(200)
  @RequirePermission(SETTINGS)
  @ApiOkResponse({ type: ErxesCheckDto })
  testSettings(@Body() body: TestErxesSettingsDto): Promise<ErxesCheckDto> {
    return this.settings.test(body);
  }

  /** The deal an order was copied from, for the order panel; `deal` is null for Bto's own orders. */
  @Get('orders/:orderId/deal')
  @RequirePermission(READ)
  @ApiOkResponse({ type: ErxesOrderDealDto })
  async orderDeal(
    @CurrentUser() ctx: AuthContext,
    @Param('orderId', ParseIntPipe) orderId: number,
  ): Promise<ErxesOrderDealDto> {
    return { deal: await this.deals.ofOrder(ctx, orderId) };
  }
}
