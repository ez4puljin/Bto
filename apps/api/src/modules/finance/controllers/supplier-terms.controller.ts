import { Body, Controller, Get, Header, Param, ParseIntPipe, Put } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { type AuthContext, CurrentUser, RequirePermission } from '../../identity';
import { SupplierBackfillService } from '../services/supplier-backfill.service';
import {
  ContractConfirmationDto,
  ContractPreviewDto,
  ContractPanelDto,
  SupplierTermsDto,
} from '../dto/supplier-terms.dto';
import { SupplierTermsService } from '../services/supplier-terms.service';

@ApiTags('finance')
@Controller('supplier-balances/:supplierId/contract')
export class SupplierTermsController {
  constructor(
    private readonly service: SupplierTermsService,
    private readonly prior: SupplierBackfillService,
  ) {}

  @Get('backfill')
  @Header('Cache-Control', 'private, no-store')
  @RequirePermission('finance.read')
  @ApiOkResponse({ type: ContractPreviewDto })
  preview(@CurrentUser() ctx: AuthContext, @Param('supplierId', ParseIntPipe) supplierId: number) {
    return this.prior.run(ctx, supplierId);
  }

  @Put('backfill')
  @Header('Cache-Control', 'private, no-store')
  @RequirePermission('finance.read')
  @ApiOkResponse({ type: ContractPreviewDto })
  confirm(
    @CurrentUser() ctx: AuthContext,
    @Param('supplierId', ParseIntPipe) supplierId: number,
    @Body() input: ContractConfirmationDto,
  ) {
    return this.prior.run(ctx, supplierId, input);
  }
  @Get()
  @Header('Cache-Control', 'private, no-store')
  @RequirePermission('finance.read')
  @ApiOkResponse({ type: ContractPanelDto })
  panel(@CurrentUser() ctx: AuthContext, @Param('supplierId', ParseIntPipe) supplierId: number) {
    return this.service.panel(ctx, supplierId);
  }
  @Put()
  @Header('Cache-Control', 'private, no-store')
  @RequirePermission('finance.read')
  @ApiOkResponse({ type: SupplierTermsDto })
  save(
    @CurrentUser() ctx: AuthContext,
    @Param('supplierId', ParseIntPipe) supplierId: number,
    @Body() input: SupplierTermsDto,
  ) {
    return this.service.save(ctx, supplierId, input);
  }
}
