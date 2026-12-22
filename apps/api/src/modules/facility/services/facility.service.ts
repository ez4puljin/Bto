import { Readable } from 'node:stream';
import { Inject, Injectable } from '@nestjs/common';
import {
  FACILITY_CLOCK_SKEW_MINUTES,
  FACILITY_HANDOVER_HOUR,
  FACILITY_PHOTO_KEEP_DAYS,
  FACILITY_PHOTO_SIDE,
  FACILITY_RATE_DAYS,
  FACILITY_SHELF_HOUR,
  FACILITY_SHELF_RATE_DAYS,
  type FacilityMedia,
  type FacilityPhotoKind,
  type FacilityPointKind,
  type FacilityRating,
  facilityOutOfRange,
} from '@tugeel/shared';
import type { Permission } from '@tugeel/shared/auth';
import mn from '@tugeel/shared/i18n/mn.json';
import { Decimal } from '@tugeel/shared/money';
import { addDays, businessDate, businessDateTime, daysInMonth } from '@tugeel/shared/time';
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, lte, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid, notFound } from '../../../common/errors/app-error';
import { stampedPhoto } from '../../../common/images/stamped-photo';
import {
  AuditService,
  type AuthContext,
  PermissionHoldersService,
  StorageService,
  UserNamesService,
} from '../../identity';
import {
  facilityCleaningTasks,
  facilityPhotos,
  facilityPoints,
  facilityReadings,
  facilityShiftReviews,
} from '../schema';
import { EquipmentService } from './equipment.service';

const UPLOAD = 'facility.photo_upload';
const PHOTO = 'facility.cleaning_photo';
const VIDEO = 'facility.shelf_video';
/** A seller looks back at this many rated videos. */
const MY_RATED = 30;
const RECORD: Permission = 'facility.checks.record';
const TAKE: Permission = 'facility.photos.take';
const SHELF: Permission = 'facility.shelf.photos';
const EQUIPMENT: Permission = 'facility.equipment.check';

/** The right each kind of photo takes. */
const PHOTO_RIGHT: Record<FacilityPhotoKind, Permission> = {
  CLEANING: TAKE,
  SHELF,
  REVIEW: RECORD,
  EQUIPMENT,
};
/** What «Орчны хяналт» and a person's own list show: a document's own photos stay beside it. */
const LISTED_KINDS: FacilityPhotoKind[] = ['CLEANING', 'SHELF'];

type PointRow = typeof facilityPoints.$inferSelect;
type TaskRow = typeof facilityCleaningTasks.$inferSelect;
type PhotoRow = typeof facilityPhotos.$inferSelect;

export interface PointView {
  id: number;
  kind: FacilityPointKind;
  name: string;
  minValue: string | null;
  maxValue: string | null;
  sortOrder: number;
  active: boolean;
}

export interface TaskView {
  id: number;
  name: string;
  sortOrder: number;
  active: boolean;
}

export interface ReadingView {
  pointId: number;
  value: string;
  outOfRange: boolean;
  note: string | null;
  recordedAt: Date;
  recordedByName: string;
}

export interface PhotoView {
  id: number;
  checkDate: string;
  kind: FacilityPhotoKind;
  /** The cleaning task (CLEANING only). */
  taskId: number | null;
  /** The task's name, or what the photo is («Лангууны зураг», «Ээлжийн үнэлгээ»). */
  taskName: string;
  reviewId: number | null;
  /** IMAGE: `url` is a stamped picture; VIDEO: a seller's counter video (ADR-0312). */
  media: FacilityMedia;
  /** The kept file's bytes. */
  sizeBytes: number;
  /** Null once the picture or video was purged after its days, or cleaned by the admin. */
  url: string | null;
  takenAt: Date;
  takenById: number;
  takenByName: string;
  /** The phone's clock differed from the server's by more than the allowed minutes. */
  clockSkewed: boolean;
  rating: FacilityRating | null;
  ratingNote: string | null;
  ratedAt: Date | null;
  ratedByName: string | null;
  /** The organiser may still rate (or re-rate) it. */
  rateable: boolean;
}

export interface DayView {
  date: string;
  today: string;
  /** Readings may be typed only on the day itself. */
  editable: boolean;
  points: (PointView & { reading: ReadingView | null })[];
  tasks: (TaskView & { photoCount: number })[];
  /** The day's photos, oldest first: the organiser's list by the hour and minute. */
  photos: PhotoView[];
  missingReadings: number;
  outOfRange: number;
  unratedPhotos: number;
  tasksWithoutPhoto: number;
}

export interface StatusView {
  today: string;
  /** For the organiser: today's readings not yet typed, of `readingsTotal`. */
  missingReadings: number;
  readingsTotal: number;
  /** For the organiser: photos of the last days that still wait for a rating. */
  unratedPhotos: number;
  /** For both: today's active tasks without a photo yet. */
  tasksWithoutPhoto: number;
  /** For the cleaner: their own cleaning photos taken today. */
  myPhotosToday: number;
  /** For the organiser: sellers, and those not yet reviewed today (ADR-0273). */
  sellersTotal: number;
  sellersNotReviewed: number;
  /** For the organiser: the handover hour has come and someone is not reviewed yet. */
  handoverDue: boolean;
  /** For the seller: their own shelf photos taken today. */
  myShelfPhotosToday: number;
  /** For the seller: the evening has come and no shelf photo was taken today. */
  shelfDue: boolean;
  /** For the seller: whether they were reviewed today. */
  reviewedToday: boolean;
  /** For the camera operator: this week's equipment check is not sent, or came back (ADR-0393). */
  equipmentDue: boolean;
  /** For the organiser: equipment checks waiting to be confirmed. */
  equipmentToDecide: number;
}

export interface CleanerView {
  id: number;
  fullName: string;
  /** Their cleaning photos of the day, and those still to rate. */
  photos: number;
  unrated: number;
}

export interface CleaningDayView {
  date: string;
  today: string;
  tasks: (TaskView & { photoCount: number })[];
  cleaners: CleanerView[];
  /** The day's cleaning photos (one cleaner's when asked), oldest first. */
  photos: PhotoView[];
  unratedPhotos: number;
}

export interface CleaningMonthCell {
  date: string;
  photos: number;
  good: number;
  fair: number;
  poor: number;
}

export interface CleaningMonthRow {
  userId: number;
  fullName: string;
  /** Only the days with photos. */
  days: CleaningMonthCell[];
  photos: number;
  good: number;
  fair: number;
  poor: number;
  unrated: number;
}

export interface CleaningMonthView {
  month: string;
  daysInMonth: number;
  rows: CleaningMonthRow[];
}

/** What the kept pictures and videos of one month and kind weigh (purged ones are not counted). */
export interface MediaMonthRow {
  month: string;
  kind: FacilityPhotoKind;
  media: FacilityMedia;
  count: number;
  bytes: number;
}

export interface MediaUsageView {
  /** Newest month first. */
  rows: MediaMonthRow[];
  count: number;
  bytes: number;
}

export interface MediaRange {
  from: string;
  to: string;
  kinds: readonly FacilityPhotoKind[];
}

export interface ReadingInput {
  pointId: number;
  value: string;
  note?: string | null;
}

export interface PointInput {
  kind: FacilityPointKind;
  name: string;
  minValue: string | null;
  maxValue: string | null;
  sortOrder: number;
  active: boolean;
}

export interface TaskInput {
  name: string;
  sortOrder: number;
  active: boolean;
}

const toPoint = (row: PointRow): PointView => ({
  id: row.id,
  kind: row.kind,
  name: row.name,
  minValue: row.minValue?.toFixed(1) ?? null,
  maxValue: row.maxValue?.toFixed(1) ?? null,
  sortOrder: row.sortOrder,
  active: row.active,
});

const toTask = (row: TaskRow): TaskView => ({
  id: row.id,
  name: row.name,
  sortOrder: row.sortOrder,
  active: row.active,
});

const trimmedNote = (note: string | null | undefined): string | null => {
  const text = note?.trim() ?? '';
  return text === '' ? null : text;
};

async function readAll(body: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of body) chunks.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks);
}

/**
 * «Орчны хяналт» (ADR-0271): the floor organiser's daily readings of the chillers, freezers and
 * hall, the cleaners' photos stamped with the server's date and time, and the organiser's ratings.
 * The business day is Ulaanbaatar's.
 */
@Injectable()
export class FacilityService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    private readonly names: UserNamesService,
    private readonly holders: PermissionHoldersService,
    private readonly equipment: EquipmentService,
  ) {}

  // ------------------------------------------------------------------------------ settings

  async setup(includeArchived: boolean): Promise<{ points: PointView[]; tasks: TaskView[] }> {
    const points = await this.db
      .select()
      .from(facilityPoints)
      .where(includeArchived ? undefined : eq(facilityPoints.active, true))
      .orderBy(asc(facilityPoints.sortOrder), asc(facilityPoints.id));
    const tasks = await this.db
      .select()
      .from(facilityCleaningTasks)
      .where(includeArchived ? undefined : eq(facilityCleaningTasks.active, true))
      .orderBy(asc(facilityCleaningTasks.sortOrder), asc(facilityCleaningTasks.id));
    return { points: points.map(toPoint), tasks: tasks.map(toTask) };
  }

  async savePoint(ctx: AuthContext, id: number | null, input: PointInput): Promise<PointView> {
    const min = input.minValue === null ? null : new Decimal(input.minValue);
    const max = input.maxValue === null ? null : new Decimal(input.maxValue);
    if (min && max && min.greaterThan(max)) {
      throw invalid('minValue', 'range', 'the lower bound is above the upper one');
    }
    const values = {
      kind: input.kind,
      name: input.name.trim(),
      minValue: min,
      maxValue: max,
      sortOrder: input.sortOrder,
      active: input.active,
    };
    return inTransaction(this.db, async (tx) => {
      let before: PointRow | undefined;
      let row: PointRow | undefined;
      if (id === null) {
        [row] = await tx.insert(facilityPoints).values(values).returning();
      } else {
        [before] = await tx
          .select()
          .from(facilityPoints)
          .where(eq(facilityPoints.id, id))
          .for('update');
        if (!before) throw notFound('facility_point', id);
        [row] = await tx
          .update(facilityPoints)
          .set({ ...values, updatedAt: sql`now()` })
          .where(eq(facilityPoints.id, id))
          .returning();
      }
      if (!row) throw new Error('facility point write returned no row');
      await this.audit.record(tx, ctx, {
        action: id === null ? 'CREATE' : 'UPDATE',
        entity: 'facility_points',
        entityId: row.id,
        before: before ? toPoint(before) : null,
        after: toPoint(row),
      });
      return toPoint(row);
    });
  }

  async saveTask(ctx: AuthContext, id: number | null, input: TaskInput): Promise<TaskView> {
    const values = { name: input.name.trim(), sortOrder: input.sortOrder, active: input.active };
    return inTransaction(this.db, async (tx) => {
      let before: TaskRow | undefined;
      let row: TaskRow | undefined;
      if (id === null) {
        [row] = await tx.insert(facilityCleaningTasks).values(values).returning();
      } else {
        [before] = await tx
          .select()
          .from(facilityCleaningTasks)
          .where(eq(facilityCleaningTasks.id, id))
          .for('update');
        if (!before) throw notFound('facility_cleaning_task', id);
        [row] = await tx
          .update(facilityCleaningTasks)
          .set({ ...values, updatedAt: sql`now()` })
          .where(eq(facilityCleaningTasks.id, id))
          .returning();
      }
      if (!row) throw new Error('facility task write returned no row');
      await this.audit.record(tx, ctx, {
        action: id === null ? 'CREATE' : 'UPDATE',
        entity: 'facility_cleaning_tasks',
        entityId: row.id,
        before: before ? toTask(before) : null,
        after: toTask(row),
      });
      return toTask(row);
    });
  }

  // ------------------------------------------------------------------------------ the day

  /** One day's sheet: the points with their readings, the tasks and the photos by time. */
  async day(date: string): Promise<DayView> {
    const today = businessDate();
    if (date > today) throw invalid('date', 'future', 'a day that has not come yet');
    const { points, tasks } = await this.setup(false);
    const readings = await this.db
      .select()
      .from(facilityReadings)
      .where(eq(facilityReadings.checkDate, date));
    const photoRows = await this.db
      .select()
      .from(facilityPhotos)
      .where(and(eq(facilityPhotos.checkDate, date), inArray(facilityPhotos.kind, LISTED_KINDS)))
      .orderBy(asc(facilityPhotos.takenAt), asc(facilityPhotos.id));
    const photos = await this.photoViews(photoRows, today);
    const names = await this.names.namesOf(readings.map((row) => row.recordedBy));
    const byPoint = new Map(readings.map((row) => [row.pointId, row]));

    // A point archived later still shows on the days it was read.
    const shownPoints = [...points];
    const archivedIds = readings
      .map((row) => row.pointId)
      .filter((pointId) => !points.some((point) => point.id === pointId));
    if (archivedIds.length > 0) {
      const archived = await this.db
        .select()
        .from(facilityPoints)
        .where(inArray(facilityPoints.id, archivedIds));
      shownPoints.push(...archived.map(toPoint));
    }

    const viewPoints = shownPoints.map((point) => {
      const row = byPoint.get(point.id);
      return {
        ...point,
        reading: row
          ? {
              pointId: row.pointId,
              value: row.value.toFixed(1),
              outOfRange: row.outOfRange,
              note: row.note,
              recordedAt: row.recordedAt,
              recordedByName: names.get(row.recordedBy) ?? '',
            }
          : null,
      };
    });
    const viewTasks = tasks.map((task) => ({
      ...task,
      photoCount: photos.filter((photo) => photo.taskId === task.id).length,
    }));
    return {
      date,
      today,
      editable: date === today,
      points: viewPoints,
      tasks: viewTasks,
      photos,
      missingReadings: viewPoints.filter((point) => point.active && point.reading === null).length,
      outOfRange: viewPoints.filter((point) => point.reading?.outOfRange === true).length,
      unratedPhotos: photos.filter((photo) => photo.rating === null && photo.url !== null).length,
      tasksWithoutPhoto: viewTasks.filter((task) => task.photoCount === 0).length,
    };
  }

  /**
   * The organiser's readings of today, as many points as were typed; one typed again replaces
   * its value. A day gone by is not written again: the sheet of that day stays as it was.
   */
  async recordReadings(
    ctx: AuthContext,
    date: string,
    entries: readonly ReadingInput[],
  ): Promise<DayView> {
    const today = businessDate();
    if (date !== today) throw invalid('date', 'today', 'readings are typed on the day itself');
    const ids = [...new Set(entries.map((entry) => entry.pointId))];
    if (ids.length !== entries.length) throw invalid('readings', 'unique', 'a point twice');
    if (ids.length > 0) {
      await inTransaction(this.db, async (tx) => {
        const points = await tx
          .select()
          .from(facilityPoints)
          .where(and(inArray(facilityPoints.id, ids), eq(facilityPoints.active, true)));
        const pointOf = new Map(points.map((point) => [point.id, point]));
        const existing = await tx
          .select()
          .from(facilityReadings)
          .where(and(eq(facilityReadings.checkDate, date), inArray(facilityReadings.pointId, ids)))
          .for('update');
        const before = new Map(existing.map((row) => [row.pointId, row]));
        for (const entry of entries) {
          const point = pointOf.get(entry.pointId);
          if (!point) throw notFound('facility_point', entry.pointId);
          const value = new Decimal(entry.value);
          const note = trimmedNote(entry.note);
          const outOfRange = facilityOutOfRange(
            entry.value,
            point.minValue?.toFixed(1) ?? null,
            point.maxValue?.toFixed(1) ?? null,
          );
          const old = before.get(point.id);
          if (old && old.value.equals(value) && old.note === note) continue;
          const [row] = await tx
            .insert(facilityReadings)
            .values({
              checkDate: date,
              pointId: point.id,
              value,
              outOfRange,
              note,
              recordedBy: ctx.userId,
            })
            .onConflictDoUpdate({
              target: [facilityReadings.checkDate, facilityReadings.pointId],
              set: { value, outOfRange, note, recordedBy: ctx.userId, recordedAt: sql`now()` },
            })
            .returning();
          if (!row) throw new Error('facility reading write returned no row');
          await this.audit.record(tx, ctx, {
            action: old ? 'UPDATE' : 'CREATE',
            entity: 'facility_readings',
            entityId: row.id,
            before: old ? { value: old.value.toFixed(1), note: old.note } : null,
            after: {
              checkDate: date,
              pointId: point.id,
              value: value.toFixed(1),
              outOfRange,
              note,
            },
          });
        }
      });
    }
    return this.day(date);
  }

  // ------------------------------------------------------------------------------ photos

  /**
   * A cleaner's photo: the upload is read, stamped with the server's date and time, the task and
   * the cleaner's name, scaled down and kept as a new public file; the raw upload is let go. The
   * photo belongs to today in Ulaanbaatar, whatever the phone's clock says.
   */
  async addPhoto(
    ctx: AuthContext,
    input: {
      kind: FacilityPhotoKind;
      fileId: number;
      taskId: number | null;
      deviceTakenAt: Date | null;
      media?: FacilityMedia;
    },
  ): Promise<PhotoView> {
    if (!ctx.permissions.has(PHOTO_RIGHT[input.kind])) {
      throw new AppError('FORBIDDEN', `no right to take ${input.kind} photos`, {
        reason: 'PERMISSION',
      });
    }
    if (input.media === 'VIDEO') {
      if (input.kind !== 'SHELF') throw invalid('media', 'kind', 'only a counter takes a video');
      return this.addVideo(ctx, input.fileId, input.deviceTakenAt);
    }
    let label: string = mn.mobile.facility.kinds[input.kind];
    let taskId: number | null = null;
    if (input.kind === 'CLEANING') {
      if (input.taskId === null) throw invalid('taskId', 'required', 'a cleaning photo’s task');
      const [task] = await this.db
        .select()
        .from(facilityCleaningTasks)
        .where(eq(facilityCleaningTasks.id, input.taskId));
      if (!task || !task.active) throw notFound('facility_cleaning_task', input.taskId);
      label = task.name;
      taskId = task.id;
    }
    const upload = await this.storage.openUploaded(input.fileId, UPLOAD);
    if (upload.file.ownerId !== ctx.userId) {
      throw new AppError('FORBIDDEN', 'the upload is another user’s', { reason: 'OWNER' });
    }
    const raw = await readAll(upload.body);
    const takenAt = new Date();
    const who = (await this.names.namesOf([ctx.userId])).get(ctx.userId) ?? '';
    const [day, time] = businessDateTime(takenAt).split(' ');
    let stamped: Buffer;
    try {
      stamped = await stampedPhoto(
        raw,
        { title: `${day}  ${time}`, caption: `${label} · ${who}` },
        FACILITY_PHOTO_SIDE,
      );
    } catch {
      throw new AppError('UNSUPPORTED_MEDIA_TYPE', 'the photo could not be read');
    }
    const kept = await this.storage.ingest({
      kind: PHOTO,
      contentType: 'image/jpeg',
      bytes: stamped,
      ownerId: ctx.userId,
    });
    const checkDate = businessDate(takenAt);
    const id = await inTransaction(this.db, async (tx) => {
      await this.storage.confirm(tx, kept.id, PHOTO);
      await this.storage.markDeleted(tx, upload.file.id);
      const [row] = await tx
        .insert(facilityPhotos)
        .values({
          checkDate,
          kind: input.kind,
          taskId,
          fileId: kept.id,
          takenAt,
          takenBy: ctx.userId,
          deviceTakenAt: input.deviceTakenAt,
          sizeBytes: stamped.length,
        })
        .returning();
      if (!row) throw new Error('facility photo insert returned no row');
      await this.audit.record(tx, ctx, {
        action: 'CREATE',
        entity: 'facility_photos',
        entityId: row.id,
        after: { checkDate, kind: input.kind, taskId, fileId: kept.id, bytes: stamped.length },
      });
      return row.id;
    });
    return this.photo(id);
  }

  /**
   * A seller's video of their counter (ADR-0312): the staff app's camera recorded it at 480p and
   * sent it whole; the server does no video work, it keeps the bytes as they came and the row
   * carries the server's clock, since nothing can be stamped on a video. It belongs to today in
   * Ulaanbaatar.
   */
  private async addVideo(
    ctx: AuthContext,
    fileId: number,
    deviceTakenAt: Date | null,
  ): Promise<PhotoView> {
    const upload = await this.storage.verifyUploaded(fileId, VIDEO);
    if (upload.ownerId !== ctx.userId) {
      throw new AppError('FORBIDDEN', 'the upload is another user’s', { reason: 'OWNER' });
    }
    const takenAt = new Date();
    const checkDate = businessDate(takenAt);
    const id = await inTransaction(this.db, async (tx) => {
      await this.storage.confirm(tx, upload.id, VIDEO);
      const [row] = await tx
        .insert(facilityPhotos)
        .values({
          checkDate,
          kind: 'SHELF',
          media: 'VIDEO',
          fileId: upload.id,
          takenAt,
          takenBy: ctx.userId,
          deviceTakenAt,
          sizeBytes: upload.sizeBytes,
        })
        .returning();
      if (!row) throw new Error('facility photo insert returned no row');
      await this.audit.record(tx, ctx, {
        action: 'CREATE',
        entity: 'facility_photos',
        entityId: row.id,
        after: {
          checkDate,
          kind: 'SHELF',
          media: 'VIDEO',
          fileId: upload.id,
          bytes: upload.sizeBytes,
        },
      });
      return row.id;
    });
    return this.photo(id);
  }

  /** The person's own photos of a day, oldest first, with their ratings. */
  async myPhotos(ctx: AuthContext, date: string): Promise<PhotoView[]> {
    const rows = await this.db
      .select()
      .from(facilityPhotos)
      .where(
        and(
          eq(facilityPhotos.checkDate, date),
          eq(facilityPhotos.takenBy, ctx.userId),
          inArray(facilityPhotos.kind, LISTED_KINDS),
        ),
      )
      .orderBy(asc(facilityPhotos.takenAt), asc(facilityPhotos.id));
    return this.photoViews(rows, businessDate());
  }

  /** The caller's counter videos rated in the last weeks, newest first (ADR-0392). */
  async myRatedShelf(ctx: AuthContext): Promise<PhotoView[]> {
    const today = businessDate();
    const rows = await this.db
      .select()
      .from(facilityPhotos)
      .where(
        and(
          eq(facilityPhotos.takenBy, ctx.userId),
          eq(facilityPhotos.kind, 'SHELF'),
          isNotNull(facilityPhotos.rating),
          gte(facilityPhotos.checkDate, addDays(today, -(FACILITY_SHELF_RATE_DAYS - 1))),
          lt(facilityPhotos.checkDate, today),
        ),
      )
      .orderBy(desc(facilityPhotos.takenAt), desc(facilityPhotos.id))
      .limit(MY_RATED);
    return this.photoViews(rows, today);
  }

  /** The organiser's rating of a photo, or a changed one, within its days. */
  async rate(
    ctx: AuthContext,
    id: number,
    rating: FacilityRating,
    note: string | null | undefined,
  ): Promise<PhotoView> {
    const today = businessDate();
    await inTransaction(this.db, async (tx) => {
      const [row] = await tx
        .select()
        .from(facilityPhotos)
        .where(eq(facilityPhotos.id, id))
        .for('update');
      if (!row) throw notFound('facility_photo', id);
      if (!rateable(row, today)) throw invalid('id', 'rateWindow', 'too old to rate');
      const ratingNote = trimmedNote(note);
      if (row.rating === rating && row.ratingNote === ratingNote) return;
      await tx
        .update(facilityPhotos)
        .set({ rating, ratingNote, ratedAt: sql`now()`, ratedBy: ctx.userId })
        .where(eq(facilityPhotos.id, id));
      await this.audit.record(tx, ctx, {
        action: 'RATE',
        entity: 'facility_photos',
        entityId: id,
        before: { rating: row.rating, ratingNote: row.ratingNote },
        after: { rating, ratingNote },
      });
    });
    return this.photo(id);
  }

  async photo(id: number): Promise<PhotoView> {
    const [row] = await this.db.select().from(facilityPhotos).where(eq(facilityPhotos.id, id));
    if (!row) throw notFound('facility_photo', id);
    const [view] = await this.photoViews([row], businessDate());
    if (!view) throw notFound('facility_photo', id);
    return view;
  }

  // ------------------------------------------------------------------------------ reminders

  /**
   * What the staff app keeps reminding of (ADR-0271 #5): for the organiser, today's readings not
   * typed and the photos of the last days not rated; for both, today's tasks without a photo; for
   * the cleaner, how many photos they took today. Counts the caller has no right to are zero.
   */
  async status(ctx: AuthContext): Promise<StatusView> {
    const now = new Date();
    const today = businessDate(now);
    const hour = Number.parseInt((businessDateTime(now).split(' ')[1] ?? '00').slice(0, 2), 10);
    const records = ctx.permissions.has(RECORD);
    const takes = ctx.permissions.has(TAKE);
    const shelf = ctx.permissions.has(SHELF);
    const status: StatusView = {
      today,
      missingReadings: 0,
      readingsTotal: 0,
      unratedPhotos: 0,
      tasksWithoutPhoto: 0,
      myPhotosToday: 0,
      sellersTotal: 0,
      sellersNotReviewed: 0,
      handoverDue: false,
      myShelfPhotosToday: 0,
      shelfDue: false,
      reviewedToday: false,
      equipmentDue: false,
      equipmentToDecide: 0,
    };
    if (records || ctx.permissions.has(EQUIPMENT)) {
      const equipment = await this.equipment.status(ctx);
      status.equipmentDue = equipment.due;
      status.equipmentToDecide = equipment.toDecide;
    }
    if (!records && !takes && !shelf) return status;

    if (records || takes) {
      const [tasks] = await this.db
        .select({
          without: sql<number>`count(*) FILTER (WHERE NOT EXISTS (
            SELECT 1 FROM facility_photos p
            WHERE p.task_id = facility_cleaning_tasks.id AND p.check_date = ${today}))::int`,
        })
        .from(facilityCleaningTasks)
        .where(eq(facilityCleaningTasks.active, true));
      status.tasksWithoutPhoto = tasks?.without ?? 0;
    }
    if (takes || shelf) {
      const mine = await this.db
        .select({ kind: facilityPhotos.kind, count: sql<number>`count(*)::int` })
        .from(facilityPhotos)
        .where(and(eq(facilityPhotos.checkDate, today), eq(facilityPhotos.takenBy, ctx.userId)))
        .groupBy(facilityPhotos.kind);
      const count = (kind: FacilityPhotoKind) => mine.find((row) => row.kind === kind)?.count ?? 0;
      if (takes) status.myPhotosToday = count('CLEANING');
      if (shelf) {
        status.myShelfPhotosToday = count('SHELF');
        status.shelfDue = hour >= FACILITY_SHELF_HOUR && status.myShelfPhotosToday === 0;
        const [reviewed] = await this.db
          .select({ id: facilityShiftReviews.id })
          .from(facilityShiftReviews)
          .where(
            and(
              eq(facilityShiftReviews.reviewDate, today),
              eq(facilityShiftReviews.sellerId, ctx.userId),
            ),
          );
        status.reviewedToday = reviewed !== undefined;
      }
    }
    if (records) {
      const [points] = await this.db
        .select({
          total: sql<number>`count(*)::int`,
          missing: sql<number>`count(*) FILTER (WHERE NOT EXISTS (
            SELECT 1 FROM facility_readings r
            WHERE r.point_id = facility_points.id AND r.check_date = ${today}))::int`,
        })
        .from(facilityPoints)
        .where(eq(facilityPoints.active, true));
      const [unrated] = await this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(facilityPhotos)
        .where(
          and(
            isNull(facilityPhotos.rating),
            isNull(facilityPhotos.purgedAt),
            eq(facilityPhotos.kind, 'CLEANING'),
            gte(facilityPhotos.checkDate, addDays(today, -(FACILITY_RATE_DAYS - 1))),
            lte(facilityPhotos.checkDate, today),
          ),
        );
      status.readingsTotal = points?.total ?? 0;
      status.missingReadings = points?.missing ?? 0;
      status.unratedPhotos = unrated?.count ?? 0;
      const sellers = (await this.holders.activeHolders(SHELF, { excludeAdminOnly: true })).filter(
        (id) => id !== ctx.userId,
      );
      if (sellers.length > 0) {
        const [reviewed] = await this.db
          .select({ count: sql<number>`count(*)::int` })
          .from(facilityShiftReviews)
          .where(
            and(
              eq(facilityShiftReviews.reviewDate, today),
              inArray(facilityShiftReviews.sellerId, sellers),
            ),
          );
        status.sellersTotal = sellers.length;
        status.sellersNotReviewed = sellers.length - (reviewed?.count ?? 0);
        status.handoverDue = hour >= FACILITY_HANDOVER_HOUR && status.sellersNotReviewed > 0;
      }
    }
    return status;
  }

  // ------------------------------------------------------------------------------ housekeeping

  /**
   * Lets the pictures older than FACILITY_PHOTO_KEEP_DAYS go (the storage's cleanup removes their
   * bytes); the rows and ratings stay. Returns how many were let go.
   */
  async purgeOldPhotos(): Promise<number> {
    const before = addDays(businessDate(), -FACILITY_PHOTO_KEEP_DAYS);
    return inTransaction(this.db, async (tx) => {
      const old = await tx
        .select({ id: facilityPhotos.id, fileId: facilityPhotos.fileId })
        .from(facilityPhotos)
        .where(and(lt(facilityPhotos.checkDate, before), isNull(facilityPhotos.purgedAt)))
        .limit(5_000)
        .for('update', { skipLocked: true });
      for (const row of old) await this.storage.markDeleted(tx, row.fileId);
      if (old.length > 0) {
        await tx
          .update(facilityPhotos)
          .set({ purgedAt: sql`now()` })
          .where(
            inArray(
              facilityPhotos.id,
              old.map((row) => row.id),
            ),
          );
      }
      return old.length;
    });
  }

  /**
   * «Зураг, бичлэгийн хэмжээ» (ADR-0312): what the kept pictures and videos weigh, by the month of
   * their day, kind and media; what was purged or cleaned is no longer counted.
   */
  async mediaUsage(): Promise<MediaUsageView> {
    const month = sql<string>`to_char(${facilityPhotos.checkDate}, 'YYYY-MM')`;
    const rows = await this.db
      .select({
        month,
        kind: facilityPhotos.kind,
        media: facilityPhotos.media,
        count: sql<number>`count(*)::int`,
        bytes: sql<string>`coalesce(sum(${facilityPhotos.sizeBytes}), 0)::text`,
      })
      .from(facilityPhotos)
      .where(isNull(facilityPhotos.purgedAt))
      .groupBy(month, facilityPhotos.kind, facilityPhotos.media)
      .orderBy(sql`1 DESC`, facilityPhotos.kind, facilityPhotos.media);
    const months = rows.map((row) => ({ ...row, bytes: Number.parseInt(row.bytes, 10) }));
    return {
      rows: months,
      count: months.reduce((sum, row) => sum + row.count, 0),
      bytes: months.reduce((sum, row) => sum + row.bytes, 0),
    };
  }

  /** What a cleanup of these days and kinds would let go: the admin reads it before confirming. */
  async mediaInRange(range: MediaRange): Promise<{ count: number; bytes: number }> {
    checkRange(range);
    const [total] = await this.db
      .select({
        count: sql<number>`count(*)::int`,
        bytes: sql<string>`coalesce(sum(${facilityPhotos.sizeBytes}), 0)::text`,
      })
      .from(facilityPhotos)
      .where(inMediaRange(range));
    return { count: total?.count ?? 0, bytes: Number.parseInt(total?.bytes ?? '0', 10) };
  }

  /**
   * The admin's cleanup (ADR-0312): the pictures and videos of the chosen days and kinds let their
   * files go, and the bytes leave the disk at once, not at the night's housekeeping; the rows, the
   * ratings and the reviews stay. Nothing brings a cleaned file back.
   */
  async purgeMedia(ctx: AuthContext, range: MediaRange): Promise<{ count: number; bytes: number }> {
    checkRange(range);
    const freed = await inTransaction(this.db, async (tx) => {
      const rows = await tx
        .select({
          id: facilityPhotos.id,
          fileId: facilityPhotos.fileId,
          sizeBytes: facilityPhotos.sizeBytes,
        })
        .from(facilityPhotos)
        .where(inMediaRange(range))
        .for('update');
      if (rows.length === 0) return { count: 0, bytes: 0 };
      for (const row of rows) await this.storage.markDeleted(tx, row.fileId);
      await tx
        .update(facilityPhotos)
        .set({ purgedAt: sql`now()` })
        .where(
          inArray(
            facilityPhotos.id,
            rows.map((row) => row.id),
          ),
        );
      const outcome = {
        count: rows.length,
        bytes: rows.reduce((sum, row) => sum + row.sizeBytes, 0),
      };
      await this.audit.record(tx, ctx, {
        action: 'PURGE',
        entity: 'facility_photos',
        entityId: `${range.from}..${range.to}`,
        after: { ...range, ...outcome },
      });
      return outcome;
    });
    // Outside the transaction: the bytes go now. A failure here is finished by housekeeping.
    if (freed.count > 0) await this.storage.purgeDeleted();
    return freed;
  }

  // ------------------------------------------------------------------------------ cleaning

  /**
   * «Цэвэрлэгээний зураг» for the organiser (owner 2026-12-02): a day's cleaning photos by the
   * minute, the tasks with their counts, and each cleaner with theirs; `takenBy` narrows the photos
   * to one cleaner.
   */
  async cleaningDay(date: string, takenBy: number | null): Promise<CleaningDayView> {
    const today = businessDate();
    if (date > today) throw invalid('date', 'future', 'a day that has not come yet');
    const { tasks } = await this.setup(false);
    const rows = await this.db
      .select()
      .from(facilityPhotos)
      .where(and(eq(facilityPhotos.checkDate, date), eq(facilityPhotos.kind, 'CLEANING')))
      .orderBy(asc(facilityPhotos.takenAt), asc(facilityPhotos.id));
    const holders = await this.holders.activeHolders(TAKE, { excludeAdminOnly: true });
    const ids = [...new Set([...holders, ...rows.map((row) => row.takenBy)])];
    const names = await this.names.namesOf(ids);
    const cleaners = ids
      .map((id) => {
        const own = rows.filter((row) => row.takenBy === id);
        return {
          id,
          fullName: names.get(id) ?? '',
          photos: own.length,
          unrated: own.filter((row) => row.rating === null && row.purgedAt === null).length,
        };
      })
      .sort((a, b) => a.fullName.localeCompare(b.fullName, 'mn'));
    const shown = takenBy === null ? rows : rows.filter((row) => row.takenBy === takenBy);
    return {
      date,
      today,
      tasks: tasks
        .filter((task) => task.active)
        .map((task) => ({
          ...task,
          photoCount: rows.filter((row) => row.taskId === task.id).length,
        })),
      cleaners,
      photos: await this.photoViews(shown, today),
      unratedPhotos: rows.filter((row) => row.rating === null && row.purgedAt === null).length,
    };
  }

  /**
   * The month's cleaning ratings by cleaner (owner 2026-12-02: «сараар бүх ажилтнаар хүснэгт»):
   * per day the photos and their «Сайн/Дунд/Муу», and the month's totals.
   */
  async cleaningMonth(month: string): Promise<CleaningMonthView> {
    const days = daysInMonth(month);
    const from = `${month}-01`;
    const to = `${month}-${String(days).padStart(2, '0')}`;
    const counts = await this.db
      .select({
        takenBy: facilityPhotos.takenBy,
        date: facilityPhotos.checkDate,
        rating: facilityPhotos.rating,
        count: sql<number>`count(*)::int`,
      })
      .from(facilityPhotos)
      .where(
        and(
          eq(facilityPhotos.kind, 'CLEANING'),
          gte(facilityPhotos.checkDate, from),
          lte(facilityPhotos.checkDate, to),
        ),
      )
      .groupBy(facilityPhotos.takenBy, facilityPhotos.checkDate, facilityPhotos.rating);
    const holders = await this.holders.activeHolders(TAKE, { excludeAdminOnly: true });
    const ids = [...new Set([...holders, ...counts.map((row) => row.takenBy)])];
    const names = await this.names.namesOf(ids);
    const rows = ids.map((userId): CleaningMonthRow => {
      const own = counts.filter((row) => row.takenBy === userId);
      const byDay = new Map<string, CleaningMonthCell>();
      for (const row of own) {
        const cell = byDay.get(row.date) ?? {
          date: row.date,
          photos: 0,
          good: 0,
          fair: 0,
          poor: 0,
        };
        cell.photos += row.count;
        if (row.rating === 'GOOD') cell.good += row.count;
        if (row.rating === 'FAIR') cell.fair += row.count;
        if (row.rating === 'POOR') cell.poor += row.count;
        byDay.set(row.date, cell);
      }
      const cells = [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date));
      const sum = (pick: (cell: CleaningMonthCell) => number) =>
        cells.reduce((total, cell) => total + pick(cell), 0);
      const photos = sum((cell) => cell.photos);
      const good = sum((cell) => cell.good);
      const fair = sum((cell) => cell.fair);
      const poor = sum((cell) => cell.poor);
      return {
        userId,
        fullName: names.get(userId) ?? '',
        days: cells,
        photos,
        good,
        fair,
        poor,
        unrated: photos - good - fair - poor,
      };
    });
    rows.sort((a, b) => a.fullName.localeCompare(b.fullName, 'mn'));
    return { month, daysInMonth: days, rows };
  }

  /** A seller's counter photos of a day, oldest first: the organiser looks at them at the handover. */
  async shelfPhotos(date: string, sellerId: number | null): Promise<PhotoView[]> {
    const rows = await this.db
      .select()
      .from(facilityPhotos)
      .where(
        and(
          eq(facilityPhotos.checkDate, date),
          eq(facilityPhotos.kind, 'SHELF'),
          sellerId === null ? undefined : eq(facilityPhotos.takenBy, sellerId),
        ),
      )
      .orderBy(asc(facilityPhotos.takenAt), asc(facilityPhotos.id));
    return this.photoViews(rows, businessDate());
  }

  /**
   * The days of `month` whose counter videos still wait for a rating, oldest first: the seller's
   * KPI counts each of them (ADR-0392).
   */
  async unratedShelfDays(month: string): Promise<{ date: string; count: number }[]> {
    const first = `${month}-01`;
    const oldest = addDays(businessDate(), -(FACILITY_SHELF_RATE_DAYS - 1));
    return this.db
      .select({ date: facilityPhotos.checkDate, count: sql<number>`count(*)::int` })
      .from(facilityPhotos)
      .where(
        and(
          eq(facilityPhotos.kind, 'SHELF'),
          isNull(facilityPhotos.rating),
          isNull(facilityPhotos.purgedAt),
          gte(facilityPhotos.checkDate, first > oldest ? first : oldest),
          lte(facilityPhotos.checkDate, addDays(first, daysInMonth(month) - 1)),
        ),
      )
      .groupBy(facilityPhotos.checkDate)
      .orderBy(asc(facilityPhotos.checkDate));
  }

  /** The organiser's evidence photos of these reviews, oldest first. */
  async photosOfReviews(reviewIds: readonly number[]): Promise<PhotoView[]> {
    if (reviewIds.length === 0) return [];
    const rows = await this.db
      .select()
      .from(facilityPhotos)
      .where(inArray(facilityPhotos.reviewId, [...reviewIds]))
      .orderBy(asc(facilityPhotos.takenAt), asc(facilityPhotos.id));
    return this.photoViews(rows, businessDate());
  }

  // ------------------------------------------------------------------------------ helpers

  private async photoViews(rows: readonly PhotoRow[], today: string): Promise<PhotoView[]> {
    if (rows.length === 0) return [];
    const taskIds = [...new Set(rows.flatMap((row) => (row.taskId === null ? [] : [row.taskId])))];
    const tasks = await this.db
      .select({ id: facilityCleaningTasks.id, name: facilityCleaningTasks.name })
      .from(facilityCleaningTasks)
      .where(taskIds.length > 0 ? inArray(facilityCleaningTasks.id, taskIds) : sql`false`);
    const taskName = new Map(tasks.map((task) => [task.id, task.name]));
    const names = await this.names.namesOf(
      rows.flatMap((row) => (row.ratedBy === null ? [row.takenBy] : [row.takenBy, row.ratedBy])),
    );
    const urls = await this.storage.publicUrls(
      rows.filter((row) => row.purgedAt === null).map((row) => row.fileId),
    );
    const skewMs = FACILITY_CLOCK_SKEW_MINUTES * 60_000;
    return rows.map((row) => ({
      id: row.id,
      checkDate: row.checkDate,
      kind: row.kind,
      taskId: row.taskId,
      taskName:
        row.media === 'VIDEO'
          ? mn.mobile.facility.shelf.videoName
          : row.taskId === null
            ? mn.mobile.facility.kinds[row.kind]
            : (taskName.get(row.taskId) ?? ''),
      reviewId: row.reviewId,
      media: row.media,
      sizeBytes: row.sizeBytes,
      url: urls.get(row.fileId) ?? null,
      takenAt: row.takenAt,
      takenById: row.takenBy,
      takenByName: names.get(row.takenBy) ?? '',
      clockSkewed:
        row.deviceTakenAt !== null &&
        Math.abs(row.deviceTakenAt.getTime() - row.takenAt.getTime()) > skewMs,
      rating: row.rating,
      ratingNote: row.ratingNote,
      ratedAt: row.ratedAt,
      ratedByName: row.ratedBy === null ? null : (names.get(row.ratedBy) ?? ''),
      rateable: rateable(row, today),
    }));
  }
}

/** The kept media of the days and kinds a cleanup names. */
function inMediaRange(range: MediaRange) {
  return and(
    gte(facilityPhotos.checkDate, range.from),
    lte(facilityPhotos.checkDate, range.to),
    inArray(facilityPhotos.kind, [...range.kinds]),
    isNull(facilityPhotos.purgedAt),
  );
}

function checkRange(range: MediaRange): void {
  if (range.to < range.from) throw invalid('to', 'range', 'the last day is before the first');
  if (range.kinds.length === 0) throw invalid('kinds', 'required', 'no kind chosen');
}

/** A photo whose picture is still there, within its days: a counter video's are longer (ADR-0392). */
function rateable(row: Pick<PhotoRow, 'checkDate' | 'purgedAt' | 'kind'>, today: string): boolean {
  return (
    LISTED_KINDS.includes(row.kind) &&
    row.purgedAt === null &&
    row.checkDate >=
      addDays(today, -((row.kind === 'SHELF' ? FACILITY_SHELF_RATE_DAYS : FACILITY_RATE_DAYS) - 1))
  );
}
