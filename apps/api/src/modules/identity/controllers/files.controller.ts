import { pipeline } from 'node:stream/promises';
import { Body, Controller, Get, HttpCode, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import { ApiCreatedResponse, ApiExcludeEndpoint, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { Public } from '../../../common/auth/public.decorator';
import { AppConfig } from '../../../common/config/app-config';
import { AppError } from '../../../common/errors/app-error';
import type { AuthContext } from '../auth-context';
import { Authenticated, CurrentUser } from '../decorators/access.decorators';
import { PresignedUploadDto, PresignUploadDto, UploadPartDto } from '../dto/files.dto';
import { StorageService } from '../services/storage.service';
import { byteRange } from '../storage/byte-range';
import { StorageUrlSigner, UPLOAD_PARTS_GRACE_SECONDS } from '../storage/url-signer';

const notFound = () => new AppError('NOT_FOUND', 'no such file');

/**
 * Files (ADR-0014, ADR-0030). The local driver serves its own signed upload URL and the public read
 * path; the go-live Spaces driver replaces both with presigned bucket URLs and a CDN prefix.
 */
@ApiTags('files')
@Controller('files')
export class FilesController {
  constructor(
    private readonly storage: StorageService,
    private readonly signer: StorageUrlSigner,
    config: AppConfig,
  ) {
    this.lanOrigin = config.get('APP_RELEASE_LAN_ORIGIN')?.replace(/\/+$/, '') ?? null;
  }

  /** The server's address on the store's own network, where a phone on its Wi-Fi sends faster. */
  private readonly lanOrigin: string | null;

  @Post('presign')
  @Authenticated()
  @ApiCreatedResponse({ type: PresignedUploadDto })
  async presign(
    @CurrentUser() ctx: AuthContext,
    @Body() body: PresignUploadDto,
  ): Promise<PresignedUploadDto> {
    const file = await this.storage.createPending(ctx, body);
    const { url, expiresAt } = this.signer.uploadUrl({
      name: file.key,
      contentType: file.contentType,
      sizeBytes: file.sizeBytes,
    });
    return {
      fileId: file.id,
      uploadUrl: url,
      partUrl: url.replace('?', '/part?'),
      lanOrigin: this.lanOrigin,
      method: 'PUT',
      headers: { 'Content-Type': file.contentType },
      expiresAt: expiresAt.toISOString(),
    };
  }

  /** The signed upload target of the local driver: the body streams straight to disk. */
  @Public()
  @Put('local/:name')
  @HttpCode(204)
  @ApiExcludeEndpoint()
  async upload(
    @Param('name') name: string,
    @Query('exp') exp: unknown,
    @Query('sig') sig: unknown,
    @Req() request: Request,
  ): Promise<void> {
    const file = await this.storage.findByKey(name);
    if (!file) throw notFound();
    const claim = { name: file.key, contentType: file.contentType, sizeBytes: file.sizeBytes };
    if (
      typeof exp !== 'string' ||
      typeof sig !== 'string' ||
      !this.signer.verifyUpload(claim, exp, sig)
    ) {
      throw new AppError('FORBIDDEN', 'bad or expired upload signature', { reason: 'SIGNATURE' });
    }
    if (file.status !== 'PENDING' || file.uploadedAt) {
      throw new AppError('CONFLICT', `file ${file.id} was already uploaded`);
    }
    const type = (request.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase();
    if (type !== file.contentType) {
      throw new AppError('UNSUPPORTED_MEDIA_TYPE', `expected ${file.contentType}`);
    }
    const length = request.headers['content-length'];
    if (length !== undefined && length !== String(file.sizeBytes)) {
      throw /^\d+$/.test(length) && BigInt(length) > BigInt(file.sizeBytes)
        ? new AppError('PAYLOAD_TOO_LARGE', 'upload larger than declared', {
            maxBytes: file.sizeBytes,
          })
        : new AppError('BAD_REQUEST', 'Content-Length differs from the declared size');
    }
    await this.storage.receiveUpload(file, request);
  }

  /**
   * The same upload sent in parts (ADR-0315): a video over the store's slow line goes up as small
   * requests instead of one long one that a proxy cuts. Each PUT carries the bytes from `offset`
   * on; the answer says how many bytes are here, and a part that does not start there is not
   * taken, so the sender always goes on from the answer. The last part finishes the upload.
   */
  @Public()
  @Put('local/:name/part')
  @HttpCode(200)
  @ApiExcludeEndpoint()
  async uploadPart(
    @Param('name') name: string,
    @Query('exp') exp: unknown,
    @Query('sig') sig: unknown,
    @Query('offset') offset: unknown,
    @Req() request: Request,
  ): Promise<UploadPartDto> {
    const file = await this.storage.findByKey(name);
    if (!file) throw notFound();
    const claim = { name: file.key, contentType: file.contentType, sizeBytes: file.sizeBytes };
    if (
      typeof exp !== 'string' ||
      typeof sig !== 'string' ||
      !this.signer.verifyUpload(claim, exp, sig, Date.now(), UPLOAD_PARTS_GRACE_SECONDS)
    ) {
      throw new AppError('FORBIDDEN', 'bad or expired upload signature', { reason: 'SIGNATURE' });
    }
    if (typeof offset !== 'string' || !/^\d{1,12}$/.test(offset)) {
      throw new AppError('BAD_REQUEST', 'offset must be a byte count');
    }
    if (file.status !== 'PENDING' && !file.uploadedAt) {
      throw new AppError('CONFLICT', `file ${file.id} takes no upload`);
    }
    const from = Number.parseInt(offset, 10);
    // Refused before a byte is read, so the answer still reaches the sender.
    const length = request.headers['content-length'];
    if (
      !file.uploadedAt &&
      length !== undefined &&
      /^\d{1,12}$/.test(length) &&
      from + Number.parseInt(length, 10) > file.sizeBytes
    ) {
      throw new AppError('PAYLOAD_TOO_LARGE', 'upload larger than declared', {
        maxBytes: file.sizeBytes,
      });
    }
    return this.storage.receivePart(file, from, request);
  }

  /**
   * Public files (product images, stamped photos, videos): immutable, so browsers and the future
   * CDN cache them forever. One byte range is served (206) for a video's player, which seeks by
   * ranges and, on an iPhone, plays nothing without them (ADR-0312).
   */
  @Public()
  @Get('public/:name')
  @ApiExcludeEndpoint()
  async publicFile(
    @Param('name') name: string,
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    const found = await this.storage.findPublic(name);
    if (!found) throw notFound();
    const size = found.file.sizeBytes;
    response.setHeader('Content-Type', found.file.contentType);
    response.setHeader('Accept-Ranges', 'bytes');
    response.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    const range = byteRange(request.headers.range, size);
    if (range === 'UNSATISFIABLE') {
      response.status(416);
      response.setHeader('Content-Range', `bytes */${size}`);
      response.end();
      return;
    }
    if (range === null) {
      response.status(200);
      response.setHeader('Content-Length', String(size));
      await pipeline(found.read(), response);
      return;
    }
    response.status(206);
    response.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${size}`);
    response.setHeader('Content-Length', String(range.end - range.start + 1));
    await pipeline(found.read(range), response);
  }
}
