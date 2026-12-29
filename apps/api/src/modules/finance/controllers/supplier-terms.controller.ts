import { Body, Controller, Get, Header, Param, ParseIntPipe, Put } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { type AuthContext, CurrentUser, RequirePermission } from '../../identity';
import { ContractPanelDto, SupplierTermsDto } from '../dto/supplier-terms.dto';
import { SupplierTermsService } from '../services/supplier-terms.service';

@ApiTags('finance')
@Controller('supplier-balances/:supplierId/contract')
export class SupplierTermsController {
  constructor(private readonly service: SupplierTermsService) {}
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
