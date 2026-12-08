import { Body, Controller, Header, HttpCode, Post, Req, Res } from '@nestjs/common';
import { ApiNoContentResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { Public } from '../../../common/auth/public.decorator';
import { AppConfig } from '../../../common/config/app-config';
import { CUSTOMER_REFRESH_COOKIE, CUSTOMER_REFRESH_COOKIE_PATH } from '../auth.constants';
import {
  CustomerLoginDto,
  CustomerPasswordSetupDto,
  CustomerWebLoginResponseDto,
} from '../dto/customer-auth.dto';
import { AccessTokenDto } from '../dto/auth.dto';
import { CustomerAuthService, type IssuedCustomerSession } from '../services/customer-auth.service';
import { assertSameOrigin, readCookie } from './auth.controller';
import { clientOf } from './auth-responses';

function tokensOf(issued: IssuedCustomerSession): AccessTokenDto {
  return {
    accessToken: issued.accessToken,
    accessTokenExpiresAt: issued.accessTokenExpiresAt.toISOString(),
    sessionExpiresAt: issued.sessionExpiresAt.toISOString(),
  };
}

function loginResponseOf(issued: IssuedCustomerSession): CustomerWebLoginResponseDto {
  return {
    ...tokensOf(issued),
    account: {
      id: issued.customerUserId,
      customerId: issued.customerId,
      phone: issued.phone,
      sessionStartedAt: issued.sessionStartedAt.toISOString(),
      sessionExpiresAt: issued.sessionExpiresAt.toISOString(),
    },
  };
}

/**
 * «Bto300» in a browser (ADR-0303, the store's copy at `/bto300/`): the same accounts, limits, locks
 * and sessions as the native routes (`CustomerAuthService`), but the refresh token never reaches the
 * page: it lives in an httpOnly, SameSite=Strict cookie of its own, sent only to these routes. Every
 * route here answers only a same-origin call (Origin's host equal to Host), so another site can
 * neither sign a store in nor use or end its session. The native routes still refuse a browser.
 */
@ApiTags('customer-auth')
@Controller('auth/customer/web')
export class CustomerWebAuthController {
  constructor(
    private readonly auth: CustomerAuthService,
    private readonly config: AppConfig,
  ) {}

  @Public()
  @Post('login')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: CustomerWebLoginResponseDto })
  async login(
    @Body() body: CustomerLoginDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<CustomerWebLoginResponseDto> {
    assertSameOrigin(request);
    const issued = await this.auth.login(body, clientOf(request));
    this.setCookie(response, issued);
    return loginResponseOf(issued);
  }

  @Public()
  @Post('refresh')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: AccessTokenDto })
  async refresh(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<AccessTokenDto> {
    assertSameOrigin(request);
    try {
      const issued = await this.auth.refresh(
        readCookie(request.headers.cookie, CUSTOMER_REFRESH_COOKIE),
        clientOf(request),
      );
      this.setCookie(response, issued);
      return tokensOf(issued);
    } catch (error) {
      this.clearCookie(response);
      throw error;
    }
  }

  @Public()
  @Post('logout')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  @ApiNoContentResponse()
  async logout(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    assertSameOrigin(request);
    await this.auth.logout(
      readCookie(request.headers.cookie, CUSTOMER_REFRESH_COOKIE),
      clientOf(request),
    );
    this.clearCookie(response);
  }

  /** The phone, the office's code and a new password: sets it and signs in (other sessions end). */
  @Public()
  @Post('password/setup')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: CustomerWebLoginResponseDto })
  async setupPassword(
    @Body() body: CustomerPasswordSetupDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<CustomerWebLoginResponseDto> {
    assertSameOrigin(request);
    const issued = await this.auth.setupPassword(body, clientOf(request));
    this.setCookie(response, issued);
    return loginResponseOf(issued);
  }

  /** As the office's cookie: `Secure` in production and on any request that came over HTTPS. */
  private secure(response: Response): boolean {
    return this.config.get('COOKIE_SECURE') || response.req.secure;
  }

  /** Nothing to set in the refresh's grace window: the browser keeps the cookie it has. */
  private setCookie(response: Response, issued: IssuedCustomerSession): void {
    if (!issued.refreshToken) return;
    response.cookie(CUSTOMER_REFRESH_COOKIE, issued.refreshToken, {
      httpOnly: true,
      sameSite: 'strict',
      secure: this.secure(response),
      path: CUSTOMER_REFRESH_COOKIE_PATH,
      maxAge: Math.max(0, issued.sessionExpiresAt.getTime() - Date.now()),
    });
  }

  private clearCookie(response: Response): void {
    response.clearCookie(CUSTOMER_REFRESH_COOKIE, {
      httpOnly: true,
      sameSite: 'strict',
      secure: this.secure(response),
      path: CUSTOMER_REFRESH_COOKIE_PATH,
    });
  }
}
