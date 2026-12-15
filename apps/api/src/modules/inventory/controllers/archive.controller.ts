import { Controller, Delete, Get, HttpCode, Param, ParseIntPipe } from '@nestjs/common';
import { ApiNoContentResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { type AuthContext, CurrentUser, RequirePermission } from '../../identity';
import { ArchivedDocumentDto } from '../dto/archive.dto';
import { ArchiveService } from '../services/archive.service';

const MANAGE = 'inventory.receipts.manage';

/**
 * «Архив» (ADR-0362): the documents deleted from their ledgers, and the one step that removes one
 * for good.
 */
@ApiTags('inventory')
@Controller('archive')
export class ArchiveController {
  constructor(private readonly archive: ArchiveService) {}

  @Get()
  @RequirePermission(MANAGE)
  @ApiOkResponse({ type: [ArchivedDocumentDto] })
  async list(): Promise<ArchivedDocumentDto[]> {
    return (await this.archive.list()).map((row) => ({
      ...row,
      amount: row.amount?.toFixed(2) ?? null,
      archivedAt: row.archivedAt.toISOString(),
    }));
  }

  /** Deletes the archived copy for good; nothing brings it back. */
  @Delete(':id')
  @HttpCode(204)
  @RequirePermission(MANAGE)
  @ApiNoContentResponse()
  async remove(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<void> {
    await this.archive.remove(ctx, id);
  }
}
