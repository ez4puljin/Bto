import { Inject, Injectable } from '@nestjs/common';
import type { FacilityRating } from '@tugeel/shared';
import { Decimal } from '@tugeel/shared/money';
import { averageKnown, KPI_RATING_PERCENT } from '@tugeel/shared/payroll';
import { and, between, eq } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import {
  facilityPhotos,
  facilityReviewCriteria,
  facilityShiftReviews,
  facilityShiftReviewScores,
} from '../schema';

/** What is known of a seller's counter on one day. */
export interface CounterDay {
  userId: number;
  day: string;
  /** The average of the KPI criteria at the handover; null when the day was not reviewed. */
  reviewPercent: Decimal | null;
  /** The videos the seller sent, those still to be rated, and the average of the rated ones. */
  videos: number;
  unratedVideos: number;
  videoPercent: Decimal | null;
}

const percentOf = (rating: FacilityRating): Decimal => new Decimal(KPI_RATING_PERCENT[rating]);

/**
 * The sellers' counters by day for their KPI (ADR-0392): the organiser's handover ratings of the
 * criteria marked «KPI-д тооцно», and the ratings of the counter videos. A purged video keeps its
 * row, so clearing old media changes no score.
 */
@Injectable()
export class CounterFiguresService {
  constructor(@Inject(DB) private readonly db: Db) {}

  async days(range: { from: string; to: string }): Promise<CounterDay[]> {
    if (range.from > range.to) return [];
    const [scores, videos] = await Promise.all([
      this.db
        .select({
          userId: facilityShiftReviews.sellerId,
          day: facilityShiftReviews.reviewDate,
          rating: facilityShiftReviewScores.rating,
        })
        .from(facilityShiftReviews)
        .innerJoin(
          facilityShiftReviewScores,
          eq(facilityShiftReviewScores.reviewId, facilityShiftReviews.id),
        )
        .innerJoin(
          facilityReviewCriteria,
          eq(facilityReviewCriteria.id, facilityShiftReviewScores.criterionId),
        )
        .where(
          and(
            eq(facilityReviewCriteria.inKpi, true),
            between(facilityShiftReviews.reviewDate, range.from, range.to),
          ),
        ),
      this.db
        .select({
          userId: facilityPhotos.takenBy,
          day: facilityPhotos.checkDate,
          rating: facilityPhotos.rating,
          purgedAt: facilityPhotos.purgedAt,
        })
        .from(facilityPhotos)
        .where(
          and(
            eq(facilityPhotos.kind, 'SHELF'),
            between(facilityPhotos.checkDate, range.from, range.to),
          ),
        ),
    ]);
    interface Found {
      userId: number;
      day: string;
      reviews: FacilityRating[];
      videos: { rating: FacilityRating | null; purged: boolean }[];
    }
    const found = new Map<string, Found>();
    const of = (userId: number, day: string): Found => {
      const key = `${userId}:${day}`;
      const entry = found.get(key) ?? { userId, day, reviews: [], videos: [] };
      found.set(key, entry);
      return entry;
    };
    for (const row of scores) of(row.userId, row.day).reviews.push(row.rating);
    for (const row of videos) {
      of(row.userId, row.day).videos.push({ rating: row.rating, purged: row.purgedAt !== null });
    }
    return [...found.values()].map((entry) => {
      const rated = entry.videos.flatMap(({ rating }) => (rating === null ? [] : [rating]));
      return {
        userId: entry.userId,
        day: entry.day,
        reviewPercent: averageKnown(entry.reviews.map(percentOf)),
        videos: entry.videos.length,
        // Nobody can rate a video whose file was cleared: it waits for nothing.
        unratedVideos: entry.videos.filter(({ rating, purged }) => rating === null && !purged)
          .length,
        videoPercent: averageKnown(rated.map(percentOf)),
      };
    });
  }
}
