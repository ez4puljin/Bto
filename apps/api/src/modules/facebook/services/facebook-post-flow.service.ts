import { Inject, Injectable } from '@nestjs/common';
import { desc, eq } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError } from '../../../common/errors/app-error';
import { type AuthContext, AuditService } from '../../identity';
import { MarketingGalleryService } from '../../marketing';
import { FacebookError } from '../facebook-graph.client';
import { facebookPosts } from '../schema';
import { FacebookSettingsFlowService } from './facebook-settings-flow.service';

/** Meta's own limit for a photo is far above this; a marketing PNG is about 2 MB. */
const PICTURE_MAX_BYTES = 10 * 1024 * 1024;
export const CAPTION_MAX = 5000;

export interface FacebookPostView {
  id: number;
  marketingImageId: number;
  status: 'PUBLISHED' | 'FAILED';
  facebookPostId: string | null;
  /** The post on facebook.com, when Meta published it. */
  url: string | null;
  failure: string | null;
  createdAt: Date;
}

/**
 * A kept marketing picture published on the company's Page (ADR-0276 #5). The picture is read from
 * the gallery, sent to Meta between transactions, and the outcome kept, a refusal too.
 */
@Injectable()
export class FacebookPostFlowService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly settings: FacebookSettingsFlowService,
    private readonly gallery: MarketingGalleryService,
    private readonly audit: AuditService,
  ) {}

  async publish(
    actor: AuthContext,
    imageId: number,
    caption: string | null,
  ): Promise<FacebookPostView> {
    const text = caption?.trim() ? caption.trim().slice(0, CAPTION_MAX) : null;
    const { pageId, client } = await this.settings.requireConnection();
    const picture = await this.gallery.picture(imageId, false);
    const bytes = await readAll(picture.body);
    let postId: string | null = null;
    let failure: string | null = null;
    try {
      postId = await client.publishPhoto(pageId, bytes, picture.contentType, text);
      if (!postId) failure = 'Meta returned no post id';
    } catch (error: unknown) {
      if (!(error instanceof FacebookError)) throw error;
      failure = error.detail;
    }
    const row = await inTransaction(this.db, async (tx) => {
      const [inserted] = await tx
        .insert(facebookPosts)
        .values({
          marketingImageId: imageId,
          caption: text,
          status: postId ? 'PUBLISHED' : 'FAILED',
          facebookPostId: postId || null,
          failure,
          createdBy: actor.userId,
        })
        .returning();
      if (!inserted) throw new Error('facebook post not inserted');
      await this.audit.record(tx, actor, {
        action: 'POST',
        entity: 'facebook_posts',
        entityId: inserted.id,
        after: { marketingImageId: imageId, status: inserted.status, facebookPostId: postId },
      });
      return inserted;
    });
    if (row.status === 'FAILED') {
      throw new AppError('FACEBOOK_REFUSED', `facebook refused the picture: ${failure ?? ''}`, {
        detail: failure ?? '',
      });
    }
    return viewOf(row);
  }

  /** The posts of one picture, newest first. */
  async ofImage(imageId: number): Promise<FacebookPostView[]> {
    const rows = await this.db
      .select()
      .from(facebookPosts)
      .where(eq(facebookPosts.marketingImageId, imageId))
      .orderBy(desc(facebookPosts.id))
      .limit(20);
    return rows.map(viewOf);
  }
}

function viewOf(row: typeof facebookPosts.$inferSelect): FacebookPostView {
  return {
    id: row.id,
    marketingImageId: row.marketingImageId,
    status: row.status,
    facebookPostId: row.facebookPostId,
    url: row.facebookPostId ? `https://www.facebook.com/${row.facebookPostId}` : null,
    failure: row.failure,
    createdAt: row.createdAt,
  };
}

async function readAll(stream: AsyncIterable<unknown>): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    size += buffer.length;
    if (size > PICTURE_MAX_BYTES) {
      throw new AppError('VALIDATION_FAILED', 'the picture is too large for Facebook');
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}
