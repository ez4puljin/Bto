import type { Readable } from 'node:stream';
import { Injectable, Inject } from '@nestjs/common';
import { type AttendanceKind, HR_LIMITS, type PhotoPunchStatus } from '@tugeel/shared/hr';
import mn from '@tugeel/shared/i18n/mn.json';
import { businessDateTime } from '@tugeel/shared/time';
import { ATTENTION_CAP } from '../../../common/attention';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid } from '../../../common/errors/app-error';
import { stampedPhoto } from '../../../common/images/stamped-photo';
import { type AuthContext, StorageService, UserNamesService } from '../../identity';
import { type AttendanceEvent, AttendanceService } from './attendance.service';
import { type DirectoryEntry, DirectoryService } from './directory.service';
import { HrSettingsService } from './hr-settings.service';

const UPLOAD = 'hr.punch_upload';
const PHOTO = 'hr.punch_photo';
/** The page shows this many at most; the dates narrow the rest. */
const LIST_LIMIT = 200;

/** A colleague to register, and whether they are in now (their next press is then «Явсан»). */
export interface ColleagueToPunch extends Pick<
  DirectoryEntry,
  'userId' | 'displayName' | 'fullName' | 'position' | 'divisionName' | 'photoUrl'
> {
  state: AttendanceKind | null;
}

export interface PhotoPunch {
  event: AttendanceEvent;
  fullName: string;
  /** The person's card photo, to compare with the one taken. */
  cardPhotoUrl: string | null;
  registeredByName: string;
  reviewedByName: string | null;
}

export interface PhotoPunchInput {
  userId: number;
  kind: AttendanceKind;
  lat: string;
  lng: string;
  accuracyM: number | null;
  /** The uploaded `hr.punch_upload`, the caller's own. */
  fileId: number;
}

/**
 * Attendance of a person without a phone (ADR-0398): any staff member picks them in the staff app
 * and takes their photo with the front camera; the punch counts at once and HR confirms it from the
 * photo on the web, or rejects it, which strikes it out. The phone must stand inside one of the
 * person's work sites, as for their own punch.
 */
@Injectable()
export class PhotoPunchesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly attendance: AttendanceService,
    private readonly directory: DirectoryService,
    private readonly settings: HrSettingsService,
    private readonly storage: StorageService,
    private readonly names: UserNamesService,
  ) {}

  /** Everybody employed but the caller, whose own punch has its own button. */
  async colleagues(ctx: AuthContext): Promise<ColleagueToPunch[]> {
    const people = (await this.directory.list()).filter((person) => person.userId !== ctx.userId);
    const states = await this.attendance.statesToday(people.map((person) => person.userId));
    return people.map((person) => ({
      userId: person.userId,
      displayName: person.displayName,
      fullName: person.fullName,
      position: person.position,
      divisionName: person.divisionName,
      photoUrl: person.photoUrl,
      state: states.get(person.userId) ?? null,
    }));
  }

  async register(ctx: AuthContext, input: PhotoPunchInput): Promise<PhotoPunch> {
    if (input.userId === ctx.userId) {
      throw invalid('userId', 'notSelf', 'one’s own punch is pressed on «Ирц»');
    }
    const person = (await this.directory.list()).find((row) => row.userId === input.userId);
    if (!person) throw invalid('userId', 'exists', `user ${input.userId} does not work here`);
    const place = await this.attendance.siteOf(input.userId, input);
    const upload = await this.storage.openUploaded(input.fileId, UPLOAD);
    if (upload.file.ownerId !== ctx.userId) {
      throw new AppError('FORBIDDEN', 'the upload is another user’s', { reason: 'OWNER' });
    }
    const at = new Date();
    const who = (await this.names.namesOf([ctx.userId])).get(ctx.userId) ?? '';
    const bytes = await readAll(upload.body);
    let stamped: Buffer;
    try {
      stamped = await stampedPhoto(
        bytes,
        {
          title: `${businessDateTime(at)} · ${mn.hr.kinds[input.kind]}`,
          caption: `${person.fullName} · ${mn.hr.photoPunches.stampBy}: ${who}`,
        },
        HR_LIMITS.punchPhotoSide,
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
    const id = await inTransaction(this.db, async (tx) => {
      await this.storage.confirm(tx, kept.id, PHOTO);
      await this.storage.markDeleted(tx, upload.file.id);
      return this.attendance.addPhotoPunchInTx(tx, ctx, {
        userId: input.userId,
        kind: input.kind,
        at,
        place,
        accuracyM: input.accuracyM,
        photoFileId: kept.id,
      });
    });
    return this.view(await this.attendance.eventById(id));
  }

  async list(query: {
    status?: PhotoPunchStatus | undefined;
    from?: string | undefined;
    to?: string | undefined;
  }): Promise<PhotoPunch[]> {
    return this.views(await this.attendance.photoPunches({ ...query, limit: LIST_LIMIT }));
  }

  /** How many wait for HR, at most `ATTENTION_CAP` (the home page's tile). */
  async waiting(): Promise<number> {
    const rows = await this.attendance.photoPunches({ status: 'PENDING', limit: ATTENTION_CAP });
    return rows.length;
  }

  async confirm(ctx: AuthContext, id: number): Promise<PhotoPunch> {
    return this.view(await this.attendance.confirmPhotoPunch(ctx, id));
  }

  /** Another person on the photo: the punch is struck out with the reason, a confirmed one too. */
  async reject(ctx: AuthContext, id: number, reason: string): Promise<PhotoPunch> {
    await this.attendance.photoPunch(id);
    return this.view(await this.attendance.strike(ctx, id, reason));
  }

  private async view(event: AttendanceEvent): Promise<PhotoPunch> {
    const [view] = await this.views([event]);
    if (!view) throw new Error('a photo punch without its view');
    return view;
  }

  private async views(events: AttendanceEvent[]): Promise<PhotoPunch[]> {
    const users = [...new Set(events.map((event) => event.userId))];
    const others = events.flatMap((event) => [
      event.createdBy,
      ...(event.reviewedBy === null ? [] : [event.reviewedBy]),
      ...(event.deletedBy === null ? [] : [event.deletedBy]),
    ]);
    const [names, cards] = await Promise.all([
      this.names.namesOf([...new Set([...users, ...others])]),
      this.settings.photoUrlsOf(users),
    ]);
    return events.map((event) => {
      const decidedBy = event.deletedBy ?? event.reviewedBy;
      return {
        event,
        fullName: names.get(event.userId) ?? '',
        cardPhotoUrl: cards.get(event.userId) ?? null,
        registeredByName: names.get(event.createdBy) ?? '',
        reviewedByName: decidedBy === null ? null : (names.get(decidedBy) ?? null),
      };
    });
  }
}

async function readAll(body: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of body) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
  }
  return Buffer.concat(chunks);
}
