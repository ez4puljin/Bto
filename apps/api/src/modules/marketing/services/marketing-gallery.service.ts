import type { Readable } from 'node:stream';
import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, isNotNull, isNull, lt } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError } from '../../../common/errors/app-error';
import { type AuthContext, StorageService, UserNamesService } from '../../identity';
import { marketingImages } from '../schema';
import { AdImageFlowService, MARKETING_IMAGE, MARKETING_THUMB } from './ad-image-flow.service';

export const GALLERY_PAGE = 24;
/** Who may take anyone's picture out of the gallery: the AI settings' holder (ADR-0162). */
const MANAGE = 'ai.settings.manage';

export interface GalleryItem {
  id: number;
  skillId: string;
  skillTitle: string;
  size: string;
  userName: string | null;
  mine: boolean;
  createdAt: string;
}

/**
 * «Хадгалсан зургууд» (ADR-0264): every finished advertising picture of the company, newest first,
 * for anyone who makes them; its PNG and thumbnail; taking one out (its maker or the AI settings'
 * holder), which marks the files deleted and keeps the row for the usage page.
 */
@Injectable()
export class MarketingGalleryService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly images: AdImageFlowService,
    private readonly storage: StorageService,
    private readonly names: UserNamesService,
  ) {}

  async list(
    ctx: AuthContext,
    query: { cursor?: number | undefined; mine?: boolean | undefined },
  ): Promise<{ data: GalleryItem[]; nextCursor: string | null }> {
    const me = ctx.userId;
    const rows = await this.db
      .select({
        id: marketingImages.id,
        skillId: marketingImages.skillId,
        size: marketingImages.size,
        userId: marketingImages.userId,
        createdAt: marketingImages.createdAt,
      })
      .from(marketingImages)
      .where(
        and(
          isNotNull(marketingImages.fileId),
          isNull(marketingImages.removedAt),
          query.cursor === undefined ? undefined : lt(marketingImages.id, query.cursor),
          query.mine ? eq(marketingImages.userId, me) : undefined,
        ),
      )
      .orderBy(desc(marketingImages.id))
      .limit(GALLERY_PAGE + 1);
    const page = rows.slice(0, GALLERY_PAGE);
    const titles = new Map(this.images.list().map((skill) => [skill.id, skill.title]));
    const userIds = [
      ...new Set(page.map((row) => row.userId).filter((id): id is number => id !== null)),
    ];
    const names = await this.names.namesOf(userIds);
    const last = page.at(-1);
    return {
      data: page.map((row) => ({
        id: row.id,
        skillId: row.skillId,
        skillTitle: titles.get(row.skillId) ?? row.skillId,
        size: row.size,
        userName: row.userId === null ? null : (names.get(row.userId) ?? null),
        mine: row.userId === me,
        createdAt: row.createdAt.toISOString(),
      })),
      nextCursor: rows.length > GALLERY_PAGE && last ? String(last.id) : null,
    };
  }

  /** The kept PNG, or its JPEG thumbnail. */
  async picture(
    id: number,
    thumb: boolean,
  ): Promise<{ body: Readable; contentType: string; size: number }> {
    const row = await this.kept(id);
    const { file, body } = thumb
      ? await this.storage.openPrivate(row.thumbFileId, MARKETING_THUMB)
      : await this.storage.openPrivate(row.fileId, MARKETING_IMAGE);
    return { body, contentType: file.contentType, size: file.sizeBytes };
  }

  async remove(ctx: AuthContext, id: number): Promise<void> {
    const row = await this.kept(id);
    if (row.userId !== ctx.userId && !ctx.permissions.has(MANAGE)) {
      throw new AppError('FORBIDDEN', `picture ${id} is another person's`, {
        reason: 'PERMISSION',
      });
    }
    await inTransaction(this.db, async (tx) => {
      await tx
        .update(marketingImages)
        .set({ removedAt: new Date(), removedBy: ctx.userId })
        .where(and(eq(marketingImages.id, id), isNull(marketingImages.removedAt)));
      await this.storage.markDeleted(tx, row.fileId);
      await this.storage.markDeleted(tx, row.thumbFileId);
    });
  }

  private async kept(
    id: number,
  ): Promise<{ fileId: number; thumbFileId: number; userId: number | null }> {
    const [row] = await this.db
      .select({
        fileId: marketingImages.fileId,
        thumbFileId: marketingImages.thumbFileId,
        userId: marketingImages.userId,
        removedAt: marketingImages.removedAt,
      })
      .from(marketingImages)
      .where(eq(marketingImages.id, id));
    if (!row || row.fileId === null || row.thumbFileId === null || row.removedAt !== null) {
      throw new AppError('NOT_FOUND', `picture ${id} not found`, { id });
    }
    return { fileId: row.fileId, thumbFileId: row.thumbFileId, userId: row.userId };
  }
}
