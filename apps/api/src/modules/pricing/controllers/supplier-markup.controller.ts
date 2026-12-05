import { Body, Controller, Get, Param, ParseIntPipe, Put } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { type AuthContext, CurrentUser, Idempotent, RequirePermission } from '../../identity';
import {
  SupplierMarkupDashboardDto,
  SupplierMarkupSettingsDto,
  SupplierMarkupSettingsInputDto,
} from '../dto/supplier-markup.dto';
import { SupplierMarkupRulesService } from '../services/supplier-markup-rules.service';

/** «Нийлүүлэгчийн үнийн тохиргоо» (ADR-0286): a supplier's markup lines and who lacks them. */
@ApiTags('pricing')
@Controller('pricing/supplier-settings')
export class SupplierMarkupController {
  constructor(private readonly rules: SupplierMarkupRulesService) {}

  @Get()
  @RequirePermission('pricing.manage')
  @ApiOkResponse({ type: SupplierMarkupDashboardDto })
  dashboard() {
    return this.rules.dashboard();
  }

  @Get(':supplierId')
  @RequirePermission('pricing.manage')
  @ApiOkResponse({ type: SupplierMarkupSettingsDto })
  settings(@CurrentUser() ctx: AuthContext, @Param('supplierId', ParseIntPipe) id: number) {
    return this.rules.settings(ctx, id);
  }

  @Put(':supplierId')
  @RequirePermission('pricing.manage')
  @Idempotent()
  @ApiOkResponse({ type: SupplierMarkupSettingsDto })
  save(
    @CurrentUser() ctx: AuthContext,
    @Param('supplierId', ParseIntPipe) id: number,
    @Body() body: SupplierMarkupSettingsInputDto,
  ) {
    return this.rules.save(ctx, id, body);
  }
}
