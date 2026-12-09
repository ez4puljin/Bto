import { pipeline } from 'node:stream/promises';
import { Controller, Get, Param, Req, Res } from '@nestjs/common';
import { ApiExcludeEndpoint, ApiOkResponse, ApiParam, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { Public } from '../../../common/auth/public.decorator';
import { AppConfig } from '../../../common/config/app-config';
import { AppError } from '../../../common/errors/app-error';
import { AppReleaseLookupDto } from '../dto/app-releases.dto';
import {
  APP_RELEASE_VARIANTS,
  type AppReleaseVariant,
  AppReleasesService,
  isAppReleaseVariant,
} from '../services/app-releases.service';

const variantOf = (value: string): AppReleaseVariant => {
  if (!isAppReleaseVariant(value)) throw new AppError('NOT_FOUND', 'no such app');
  return value;
};

/**
 * An app's newest APK for its own update on the phone (ADR-0166). Public on purpose: an APK holds no
 * secret, and Android installs it only over an app signed with the same key.
 */
@ApiTags('app-releases')
@Controller('app-releases')
export class AppReleasesController {
  private readonly lanOrigin: string | null;

  constructor(
    private readonly releases: AppReleasesService,
    config: AppConfig,
  ) {
    this.lanOrigin = config.get('APP_RELEASE_LAN_ORIGIN')?.replace(/\/+$/, '') ?? null;
  }

  @Public()
  @Get(':variant')
  @ApiParam({ name: 'variant', enum: APP_RELEASE_VARIANTS })
  @ApiOkResponse({ type: AppReleaseLookupDto })
  async latest(@Param('variant') variant: string): Promise<AppReleaseLookupDto> {
    const release = await this.releases.latest(variantOf(variant));
    return {
      release: release
        ? {
            version: release.version,
            versionCode: release.versionCode,
            sizeBytes: release.sizeBytes,
            lanUrl: this.lanOrigin
              ? `${this.lanOrigin}/api/v1/app-releases/${variant}/apk/${release.fileName}`
              : null,
          }
        : null,
    };
  }

  /**
   * The newest APK of an app. It answers with a redirect to the release's own file name (below): the
   * apps installed today ask this address, and the download they follow is the one Cloudflare keeps.
   */
  @Public()
  @Get(':variant/apk')
  @ApiParam({ name: 'variant', enum: APP_RELEASE_VARIANTS })
  @ApiProduces('application/vnd.android.package-archive')
  @ApiOkResponse({ description: 'The APK file', schema: { type: 'string', format: 'binary' } })
  async download(
    @Param('variant') variant: string,
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    const release = await this.releases.latest(variantOf(variant));
    if (!release) throw new AppError('NOT_FOUND', 'no release of this app');
    const path = request.originalUrl.split('?')[0]!.replace(/\/+$/, '');
    response.setHeader('Cache-Control', 'no-store');
    response.redirect(302, `${path}/${release.fileName}`);
  }

  /**
   * One release's APK by its file name (`bto-staff-0.28.0-483225.apk`), only while it is the newest.
   * A name never gets other bytes, so the answer may be kept for a year: Cloudflare caches a `.apk`
   * path that says `public` at its Ulaanbaatar edge, and only the first phone after a publish waits
   * for the store's upload (about 9 Mbit/s, measured 2026-12-02); the rest download from Cloudflare.
   */
  @Public()
  @Get(':variant/apk/:fileName')
  @ApiExcludeEndpoint()
  async file(
    @Param('variant') variant: string,
    @Param('fileName') fileName: string,
    @Res() response: Response,
  ): Promise<void> {
    const found = await this.releases.open(variantOf(variant));
    if (!found || found.release.fileName !== fileName) {
      found?.body.destroy();
      throw new AppError('NOT_FOUND', 'no such release of this app');
    }
    response.status(200);
    response.setHeader('Content-Type', 'application/vnd.android.package-archive');
    response.setHeader('Content-Length', String(found.release.sizeBytes));
    response.setHeader('Content-Disposition', `attachment; filename="${found.release.fileName}"`);
    response.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    await pipeline(found.body, response);
  }
}
