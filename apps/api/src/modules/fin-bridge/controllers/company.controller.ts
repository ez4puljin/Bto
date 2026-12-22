import { Body, Controller, Get, Patch, Put } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import type { FinCompanyView } from '../../../finance-core';
import { Authenticated, type AuthContext, CurrentUser, RequirePermission } from '../../identity';
import { CompanyDto, UpdateCompanyDto, UpdateCompanyProfileDto } from '../dto/company.dto';
import { FinCompanyBridge } from '../services/company-bridge.service';
import { type CompanyProfile, CompanyProfileService } from '../services/company-profile.service';

const toCompanyDto = (view: FinCompanyView, profile: CompanyProfile): CompanyDto => ({
  code: view.code,
  legalName: view.legalName,
  registerNo: view.registerNo,
  tin: view.tin,
  functionalCurrency: view.functionalCurrency,
  timezone: view.timezone,
  fiscalYearStartMonth: view.fiscalYearStartMonth,
  status: view.status,
  taxRegistrations: view.taxRegistrations,
  branches: view.branches,
  profile,
});

/**
 * «Компани» (ADR-0084): the installation's Finance Core company. Every staff member reads it (the
 * print headers carry its name); its legal identity changes with finance.settings.manage, which
 * the core checks again per company. The letterhead's details beside it (ADR-0383) are Bto's own.
 */
@ApiTags('company')
@Controller('company')
export class CompanyController {
  constructor(
    private readonly company: FinCompanyBridge,
    private readonly profile: CompanyProfileService,
  ) {}

  @Get()
  @Authenticated()
  @ApiOkResponse({ type: CompanyDto })
  async get(@CurrentUser() ctx: AuthContext): Promise<CompanyDto> {
    return toCompanyDto(await this.company.get(ctx), await this.profile.get());
  }

  @Patch()
  @RequirePermission('finance.settings.manage')
  @ApiOkResponse({ type: CompanyDto })
  async update(
    @CurrentUser() ctx: AuthContext,
    @Body() body: UpdateCompanyDto,
  ): Promise<CompanyDto> {
    return toCompanyDto(await this.company.update(ctx, body), await this.profile.get());
  }

  @Put('profile')
  @RequirePermission('finance.settings.manage')
  @ApiOkResponse({ type: CompanyDto })
  async saveProfile(
    @CurrentUser() ctx: AuthContext,
    @Body() body: UpdateCompanyProfileDto,
  ): Promise<CompanyDto> {
    const profile = await this.profile.save(ctx, body);
    return toCompanyDto(await this.company.get(ctx), profile);
  }
}
