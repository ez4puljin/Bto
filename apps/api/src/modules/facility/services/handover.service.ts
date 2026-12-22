import { Inject, Injectable } from '@nestjs/common';
import { FACILITY_MY_REVIEWS, type FacilityRating } from '@tugeel/shared';
import { businessDate } from '@tugeel/shared/time';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid, notFound } from '../../../common/errors/app-error';
import {
  AuditService,
  type AuthContext,
  PermissionHoldersService,
  UserNamesService,
} from '../../identity';
import {
  facilityPhotos,
  facilityReviewCriteria,
  facilityShiftReviews,
  facilityShiftReviewScores,
} from '../schema';
import { FacilityService, type PhotoView } from './facility.service';

const SHELF = 'facility.shelf.photos';

type CriterionRow = typeof facilityReviewCriteria.$inferSelect;
type ReviewRow = typeof facilityShiftReviews.$inferSelect;

export interface CriterionView {
  id: number;
  name: string;
  sortOrder: number;
  active: boolean;
  /** Counted in the seller's KPI (ADR-0392). */
  inKpi: boolean;
}

export interface ReviewView {
  id: number;
  reviewDate: string;
  sellerId: number;
  sellerName: string;
  note: string | null;
  reviewedAt: Date;
  reviewedByName: string;
  scores: { criterionId: number; criterionName: string; rating: FacilityRating }[];
  /** The organiser's evidence photos, oldest first. */
  photos: PhotoView[];
}

export interface SellerView {
  id: number;
  fullName: string;
  /** Reviewed on the given day already. */
  reviewed: boolean;
  /** Shelf photos the seller took that day. */
  shelfPhotos: number;
}

const toCriterion = (row: CriterionRow): CriterionView => ({
  id: row.id,
  name: row.name,
  sortOrder: row.sortOrder,
  active: row.active,
  inKpi: row.inKpi,
});

/**
 * The floor organiser's review of a seller handing over their shift at 16:00 (ADR-0273): one per
 * seller and day, each criterion «Сайн», «Дунд» or «Муу», a note, and the organiser's evidence
 * photos if any; the seller reads their own reviews.
 */
@Injectable()
export class HandoverService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly holders: PermissionHoldersService,
    private readonly names: UserNamesService,
    private readonly facility: FacilityService,
  ) {}

  async criteria(includeArchived: boolean): Promise<CriterionView[]> {
    const rows = await this.db
      .select()
      .from(facilityReviewCriteria)
      .where(includeArchived ? undefined : eq(facilityReviewCriteria.active, true))
      .orderBy(asc(facilityReviewCriteria.sortOrder), asc(facilityReviewCriteria.id));
    return rows.map(toCriterion);
  }

  async saveCriterion(
    ctx: AuthContext,
    id: number | null,
    input: { name: string; sortOrder: number; active: boolean; inKpi?: boolean },
  ): Promise<CriterionView> {
    const values = {
      name: input.name.trim(),
      sortOrder: input.sortOrder,
      active: input.active,
      ...(input.inKpi === undefined ? {} : { inKpi: input.inKpi }),
    };
    return inTransaction(this.db, async (tx) => {
      let before: CriterionRow | undefined;
      let row: CriterionRow | undefined;
      if (id === null) {
        [row] = await tx.insert(facilityReviewCriteria).values(values).returning();
      } else {
        [before] = await tx
          .select()
          .from(facilityReviewCriteria)
          .where(eq(facilityReviewCriteria.id, id))
          .for('update');
        if (!before) throw notFound('facility_review_criterion', id);
        [row] = await tx
          .update(facilityReviewCriteria)
          .set({ ...values, updatedAt: sql`now()` })
          .where(eq(facilityReviewCriteria.id, id))
          .returning();
      }
      if (!row) throw new Error('facility criterion write returned no row');
      await this.audit.record(tx, ctx, {
        action: id === null ? 'CREATE' : 'UPDATE',
        entity: 'facility_review_criteria',
        entityId: row.id,
        before: before ? toCriterion(before) : null,
        after: toCriterion(row),
      });
      return toCriterion(row);
    });
  }

  /** The sellers (holders of the shelf right), with whether each was reviewed on `date`. */
  async sellers(date: string): Promise<SellerView[]> {
    const ids = await this.holders.activeHolders(SHELF, { excludeAdminOnly: true });
    if (ids.length === 0) return [];
    const names = await this.names.namesOf(ids);
    const reviewed = await this.db
      .select({ sellerId: facilityShiftReviews.sellerId })
      .from(facilityShiftReviews)
      .where(
        and(eq(facilityShiftReviews.reviewDate, date), inArray(facilityShiftReviews.sellerId, ids)),
      );
    const done = new Set(reviewed.map((row) => row.sellerId));
    const photos = await this.db
      .select({
        takenBy: facilityPhotos.takenBy,
        count: sql<number>`count(*)::int`,
      })
      .from(facilityPhotos)
      .where(
        and(
          eq(facilityPhotos.checkDate, date),
          eq(facilityPhotos.kind, 'SHELF'),
          inArray(facilityPhotos.takenBy, ids),
        ),
      )
      .groupBy(facilityPhotos.takenBy);
    const shelf = new Map(photos.map((row) => [row.takenBy, row.count]));
    return ids
      .map((id) => ({
        id,
        fullName: names.get(id) ?? '',
        reviewed: done.has(id),
        shelfPhotos: shelf.get(id) ?? 0,
      }))
      .sort((a, b) => a.fullName.localeCompare(b.fullName, 'mn'));
  }

  /**
   * Today's review of a seller; saved again the same day it replaces the scores and the note. Every
   * active criterion is rated. `photoIds` are the organiser's own REVIEW photos of today, not yet
   * attached to another review.
   */
  async save(
    ctx: AuthContext,
    input: {
      sellerId: number;
      scores: readonly { criterionId: number; rating: FacilityRating }[];
      note: string | null | undefined;
      photoIds: readonly number[];
    },
  ): Promise<ReviewView> {
    const today = businessDate();
    if (input.sellerId === ctx.userId) {
      throw new AppError('FORBIDDEN', 'one does not review oneself', { reason: 'SELF' });
    }
    const sellers = await this.holders.activeHolders(SHELF, { excludeAdminOnly: true });
    if (!sellers.includes(input.sellerId)) throw notFound('seller', input.sellerId);
    const criteria = await this.criteria(false);
    const given = new Map(input.scores.map((score) => [score.criterionId, score.rating]));
    if (given.size !== input.scores.length) throw invalid('scores', 'unique', 'a criterion twice');
    for (const criterion of criteria) {
      if (!given.has(criterion.id)) {
        throw invalid('scores', 'complete', `criterion ${criterion.id} is not rated`);
      }
    }
    for (const id of given.keys()) {
      if (!criteria.some((criterion) => criterion.id === id)) {
        throw notFound('facility_review_criterion', id);
      }
    }
    const note = input.note?.trim() ? input.note.trim() : null;

    const id = await inTransaction(this.db, async (tx) => {
      const [old] = await tx
        .select()
        .from(facilityShiftReviews)
        .where(
          and(
            eq(facilityShiftReviews.reviewDate, today),
            eq(facilityShiftReviews.sellerId, input.sellerId),
          ),
        )
        .for('update');
      let review: ReviewRow | undefined;
      let before: unknown = null;
      if (old) {
        before = {
          note: old.note,
          scores: await tx
            .select({
              criterionId: facilityShiftReviewScores.criterionId,
              rating: facilityShiftReviewScores.rating,
            })
            .from(facilityShiftReviewScores)
            .where(eq(facilityShiftReviewScores.reviewId, old.id)),
        };
        await tx
          .delete(facilityShiftReviewScores)
          .where(eq(facilityShiftReviewScores.reviewId, old.id));
        [review] = await tx
          .update(facilityShiftReviews)
          .set({ note, reviewedAt: sql`now()`, reviewedBy: ctx.userId })
          .where(eq(facilityShiftReviews.id, old.id))
          .returning();
      } else {
        [review] = await tx
          .insert(facilityShiftReviews)
          .values({ reviewDate: today, sellerId: input.sellerId, note, reviewedBy: ctx.userId })
          .returning();
      }
      if (!review) throw new Error('facility review write returned no row');
      await tx.insert(facilityShiftReviewScores).values(
        [...given].map(([criterionId, rating]) => ({
          reviewId: review.id,
          criterionId,
          rating,
        })),
      );
      if (input.photoIds.length > 0) {
        const attached = await tx
          .update(facilityPhotos)
          .set({ reviewId: review.id })
          .where(
            and(
              inArray(facilityPhotos.id, [...new Set(input.photoIds)]),
              eq(facilityPhotos.kind, 'REVIEW'),
              eq(facilityPhotos.takenBy, ctx.userId),
              eq(facilityPhotos.checkDate, today),
              isNull(facilityPhotos.reviewId),
            ),
          )
          .returning({ id: facilityPhotos.id });
        if (attached.length !== new Set(input.photoIds).size) {
          throw invalid('photoIds', 'own', 'a photo that is not this review’s to take');
        }
      }
      await this.audit.record(tx, ctx, {
        action: old ? 'UPDATE' : 'CREATE',
        entity: 'facility_shift_reviews',
        entityId: review.id,
        before,
        after: { reviewDate: today, sellerId: input.sellerId, note, scores: [...given] },
      });
      return review.id;
    });
    return this.review(id);
  }

  /** The reviews of a day, for the organiser. */
  async ofDay(date: string): Promise<ReviewView[]> {
    const rows = await this.db
      .select()
      .from(facilityShiftReviews)
      .where(eq(facilityShiftReviews.reviewDate, date))
      .orderBy(asc(facilityShiftReviews.reviewedAt));
    return this.views(rows);
  }

  /** The seller's own reviews, newest first. */
  async mine(ctx: AuthContext): Promise<ReviewView[]> {
    const rows = await this.db
      .select()
      .from(facilityShiftReviews)
      .where(eq(facilityShiftReviews.sellerId, ctx.userId))
      .orderBy(desc(facilityShiftReviews.reviewDate))
      .limit(FACILITY_MY_REVIEWS);
    return this.views(rows);
  }

  async review(id: number): Promise<ReviewView> {
    const rows = await this.db
      .select()
      .from(facilityShiftReviews)
      .where(eq(facilityShiftReviews.id, id));
    const [view] = await this.views(rows);
    if (!view) throw notFound('facility_shift_review', id);
    return view;
  }

  private async views(rows: readonly ReviewRow[]): Promise<ReviewView[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((row) => row.id);
    const scores = await this.db
      .select({
        reviewId: facilityShiftReviewScores.reviewId,
        criterionId: facilityShiftReviewScores.criterionId,
        rating: facilityShiftReviewScores.rating,
        name: facilityReviewCriteria.name,
        sortOrder: facilityReviewCriteria.sortOrder,
      })
      .from(facilityShiftReviewScores)
      .innerJoin(
        facilityReviewCriteria,
        eq(facilityReviewCriteria.id, facilityShiftReviewScores.criterionId),
      )
      .where(inArray(facilityShiftReviewScores.reviewId, ids))
      .orderBy(asc(facilityReviewCriteria.sortOrder), asc(facilityReviewCriteria.id));
    const photos = await this.facility.photosOfReviews(ids);
    const names = await this.names.namesOf(rows.flatMap((row) => [row.sellerId, row.reviewedBy]));
    return rows.map((row) => ({
      id: row.id,
      reviewDate: row.reviewDate,
      sellerId: row.sellerId,
      sellerName: names.get(row.sellerId) ?? '',
      note: row.note,
      reviewedAt: row.reviewedAt,
      reviewedByName: names.get(row.reviewedBy) ?? '',
      scores: scores
        .filter((score) => score.reviewId === row.id)
        .map((score) => ({
          criterionId: score.criterionId,
          criterionName: score.name,
          rating: score.rating,
        })),
      photos: photos.filter((photo) => photo.reviewId === row.id),
    }));
  }
}
