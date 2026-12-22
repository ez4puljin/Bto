import {
  FACILITY_MEDIA,
  FACILITY_PHOTO_KINDS,
  FACILITY_POINT_KINDS,
  FACILITY_RATINGS,
} from '@tugeel/shared';
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { reading } from '../../common/db/types';
import { files, users } from '../identity/schema';

// Tables owned by the facility module (ADR-0271, docs/modules/facility.md): the store's check
// points and cleaning tasks, the floor organiser's daily readings and the cleaners' photos with
// their ratings. Rows are never deleted (DELETE and TRUNCATE are revoked from the app role): a
// point or a task that is no longer used is archived, an old photo's picture is purged while its
// row and rating stay.

const id = () => bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity();
const ref = (name: string) => bigint(name, { mode: 'number' });
const userRef = (name: string) => ref(name).references(() => users.id);
const at = (name: string) => timestamp(name, { withTimezone: true });

/**
 * A thing measured once a day: a chiller, a freezer, the hall's temperature or humidity. `min` and
 * `max` are its standard (either open); a reading outside it is kept and marked.
 */
export const facilityPoints = pgTable(
  'facility_points',
  {
    id: id(),
    kind: text('kind', { enum: FACILITY_POINT_KINDS }).notNull(),
    name: text('name').notNull(),
    minValue: reading('min_value'),
    maxValue: reading('max_value'),
    sortOrder: integer('sort_order').notNull().default(0),
    active: boolean('active').notNull().default(true),
    createdAt: at('created_at').notNull().defaultNow(),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => [
    check(
      'facility_points_kind',
      sql`${t.kind} IN ('CHILLER', 'FREEZER', 'HALL_TEMP', 'HALL_HUMIDITY')`,
    ),
    check('facility_points_name', sql`length(btrim(${t.name})) BETWEEN 1 AND 60`),
    check(
      'facility_points_range',
      sql`${t.minValue} IS NULL OR ${t.maxValue} IS NULL OR ${t.minValue} <= ${t.maxValue}`,
    ),
  ],
);

/** A cleaning job a photo belongs to: «Шал угаалт», «Гадаргуу арчих», «Хог хаягдал». */
export const facilityCleaningTasks = pgTable(
  'facility_cleaning_tasks',
  {
    id: id(),
    name: text('name').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    active: boolean('active').notNull().default(true),
    createdAt: at('created_at').notNull().defaultNow(),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => [check('facility_cleaning_tasks_name', sql`length(btrim(${t.name})) BETWEEN 1 AND 60`)],
);

/**
 * One point's reading on one business day (Ulaanbaatar). Typed again the same day it replaces the
 * value (the audit keeps the old one); `out_of_range` is the point's standard at that moment.
 */
export const facilityReadings = pgTable(
  'facility_readings',
  {
    id: id(),
    checkDate: date('check_date', { mode: 'string' }).notNull(),
    pointId: ref('point_id')
      .notNull()
      .references(() => facilityPoints.id),
    value: reading('value').notNull(),
    outOfRange: boolean('out_of_range').notNull(),
    note: text('note'),
    recordedAt: at('recorded_at').notNull().defaultNow(),
    recordedBy: userRef('recorded_by').notNull(),
  },
  (t) => [
    unique('facility_readings_day').on(t.checkDate, t.pointId),
    check('facility_readings_note', sql`${t.note} IS NULL OR length(${t.note}) <= 300`),
  ],
);

/**
 * A cleaner's photo. `taken_at` is the server's clock when the photo arrived, the time stamped on
 * the picture; `device_taken_at` is the phone's, kept to show a phone whose clock is off. The
 * organiser's rating comes later; `purged_at` is set when the picture was removed after its days.
 */
export const facilityPhotos = pgTable(
  'facility_photos',
  {
    id: id(),
    checkDate: date('check_date', { mode: 'string' }).notNull(),
    /** CLEANING (a task's), SHELF (a seller's evening shelves) or REVIEW (a handover's evidence). */
    kind: text('kind', { enum: FACILITY_PHOTO_KINDS }).notNull().default('CLEANING'),
    taskId: ref('task_id').references(() => facilityCleaningTasks.id),
    /** The handover review an organiser's evidence photo belongs to, once the review is saved. */
    reviewId: ref('review_id').references((): AnyPgColumn => facilityShiftReviews.id),
    fileId: ref('file_id')
      .notNull()
      .references(() => files.id),
    takenAt: at('taken_at').notNull(),
    takenBy: userRef('taken_by').notNull(),
    deviceTakenAt: at('device_taken_at'),
    rating: text('rating', { enum: FACILITY_RATINGS }),
    ratingNote: text('rating_note'),
    ratedAt: at('rated_at'),
    ratedBy: userRef('rated_by'),
    purgedAt: at('purged_at'),
    /** IMAGE (a stamped photo) or VIDEO (a seller's counter video, SHELF only; ADR-0312). */
    media: text('media', { enum: FACILITY_MEDIA }).notNull().default('IMAGE'),
    /** The kept file's bytes: what «Зураг, бичлэгийн хэмжээ» adds up by month. */
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull().default(0),
  },
  (t) => [
    unique('facility_photos_file').on(t.fileId),
    index('facility_photos_day_idx').on(t.checkDate, t.takenAt),
    index('facility_photos_unrated_idx')
      .on(t.checkDate)
      .where(sql`${t.rating} IS NULL`),
    index('facility_photos_review_idx').on(t.reviewId),
    check('facility_photos_kind', sql`${t.kind} IN ('CLEANING', 'SHELF', 'REVIEW')`),
    check(
      'facility_photos_media',
      sql`${t.media} = 'IMAGE' OR (${t.media} = 'VIDEO' AND ${t.kind} = 'SHELF')`,
    ),
    check('facility_photos_size', sql`${t.sizeBytes} >= 0`),
    check(
      'facility_photos_task',
      sql`(${t.kind} = 'CLEANING') = (${t.taskId} IS NOT NULL) AND (${t.kind} = 'REVIEW' OR ${t.reviewId} IS NULL)`,
    ),
    check(
      'facility_photos_rating',
      sql`${t.rating} IS NULL OR ${t.rating} IN ('GOOD', 'FAIR', 'POOR')`,
    ),
    check(
      'facility_photos_rated',
      sql`(${t.rating} IS NULL) = (${t.ratedAt} IS NULL) AND (${t.ratedAt} IS NULL) = (${t.ratedBy} IS NULL)`,
    ),
    check(
      'facility_photos_rating_note',
      sql`${t.ratingNote} IS NULL OR length(${t.ratingNote}) <= 300`,
    ),
  ],
);

/**
 * What the organiser rates a seller on at the 16:00 handover (ADR-0273): «Барааны өрөлт»,
 * «Барааны дүүргэлт», … ; the owner's list, changed in the settings.
 */
export const facilityReviewCriteria = pgTable(
  'facility_review_criteria',
  {
    id: id(),
    name: text('name').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    active: boolean('active').notNull().default(true),
    /** ADR-0392: counted in the seller's KPI «Өрөлт, шошго, цэвэр байдал». */
    inKpi: boolean('in_kpi').notNull().default(false),
    createdAt: at('created_at').notNull().defaultNow(),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => [check('facility_review_criteria_name', sql`length(btrim(${t.name})) BETWEEN 1 AND 60`)],
);

/**
 * The organiser's review of a seller handing over their shift, one per seller and day; saved
 * again the same day it replaces the scores (the audit keeps the old ones).
 */
export const facilityShiftReviews = pgTable(
  'facility_shift_reviews',
  {
    id: id(),
    reviewDate: date('review_date', { mode: 'string' }).notNull(),
    sellerId: userRef('seller_id').notNull(),
    note: text('note'),
    reviewedAt: at('reviewed_at').notNull().defaultNow(),
    reviewedBy: userRef('reviewed_by').notNull(),
  },
  (t) => [
    unique('facility_shift_reviews_day').on(t.reviewDate, t.sellerId),
    index('facility_shift_reviews_seller_idx').on(t.sellerId, t.reviewDate),
    check('facility_shift_reviews_note', sql`${t.note} IS NULL OR length(${t.note}) <= 300`),
  ],
);

/** One criterion's rating in a review. */
export const facilityShiftReviewScores = pgTable(
  'facility_shift_review_scores',
  {
    reviewId: ref('review_id')
      .notNull()
      .references(() => facilityShiftReviews.id),
    criterionId: ref('criterion_id')
      .notNull()
      .references(() => facilityReviewCriteria.id),
    rating: text('rating', { enum: FACILITY_RATINGS }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.reviewId, t.criterionId] }),
    check('facility_shift_review_scores_rating', sql`${t.rating} IN ('GOOD', 'FAIR', 'POOR')`),
  ],
);
