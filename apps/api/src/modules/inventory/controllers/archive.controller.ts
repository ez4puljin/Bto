import { Controller, Delete, Get, HttpCode, Param, ParseIntPipe } from '@nestjs/common';
import { ApiNoContentResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { AppError } from '../../../common/errors/app-error';
import { type AuthContext, Authenticated, CurrentUser } from '../../identity';
import { ArchivedDocumentDto } from '../dto/archive.dto';
import { type ArchiveKind, archiveKindsOf, ArchiveService } from '../services/archive.service';

/**
 * The kinds the caller's rights cover (`inventory.receipts.manage` the goods receipts,
 * `finance.payments.record` the money transactions, `pos.sales.delete` the till receipts);
 * 403 when they cover none.
 */
function kindsOf(ctx: AuthContext): ArchiveKind[] {
  const kinds = archiveKindsOf(ctx.permissions);
  if (kinds.length === 0) {
    throw new AppError('FORBIDDEN', 'missing permission inventory.receipts.manage', {
      reason: 'PERMISSION',
      permission: 'inventory.receipts.manage',
    });
  }
  return kinds;
}

/**
 * «Архив» (ADR-0362): the documents deleted from their ledgers, and the one step that removes one
 * for good.
 */
@ApiTags('inventory')
@Controller('archive')
export class ArchiveController {
  constructor(private readonly archive: ArchiveService) {}

  @Get()
  @Authenticated()
  @ApiOkResponse({ type: [ArchivedDocumentDto] })
  async list(@CurrentUser() ctx: AuthContext): Promise<ArchivedDocumentDto[]> {
    return (await this.archive.list(kindsOf(ctx))).map((row) => ({
      ...row,
      amount: row.amount?.toFixed(2) ?? null,
      archivedAt: row.archivedAt.toISOString(),
    }));
  }

  /** Deletes the archived copy for good; nothing brings it back. */
  @Delete(':id')
  @HttpCode(204)
  @Authenticated()
  @ApiNoContentResponse()
  async remove(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<void> {
    await this.archive.remove(ctx, id, kindsOf(ctx));
  }
}
