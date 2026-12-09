import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { Inject, Injectable } from '@nestjs/common';
import {
  extensionFor,
  type FileKind,
  fileKind,
  isFileKind,
  matchesMagicBytes,
} from '@tugeel/shared/files';
import { and, asc, eq, isNotNull, isNull, lt, ne, sql } from 'drizzle-orm';
import { AppConfig } from '../../../common/config/app-config';
import { idIn } from '../../../common/db/days';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { AppError } from '../../../common/errors/app-error';
import type { AuthContext } from '../auth-context';
import { files } from '../schema';
import {
  isObjectName,
  LocalFileStore,
  ObjectTooLargeError,
  type Visibility,
  type WrittenObject,
} from '../storage/local-file-store';

export type StoredFile = typeof files.$inferSelect;

/** Path of public objects under the API prefix; the go-live Spaces driver swaps in the CDN prefix. */
export const PUBLIC_FILES_PATH = '/api/v1/files/public';

/** DELETED files read per round of `purgeDeleted`. */
const PURGE_BATCH = 200;

/**
 * Files of every module (ADR-0014, ADR-0030). Identity owns the `files` table: other modules attach a
 * file to their document by calling `verifyUploaded` before their transaction and `confirm` inside
 * it, and never touch the table themselves.
 */
@Injectable()
export class StorageService {
  /** One part of an upload at a time (this process): parts append to one file. */
  private readonly parts = new Map<string, Promise<void>>();

  private readonly store: LocalFileStore;

  constructor(
    @Inject(DB) private readonly db: Db,
    config: AppConfig,
  ) {
    this.store = new LocalFileStore(config.get('STORAGE_LOCAL_DIR'));
  }

  /** A PENDING row for an upload the caller may make; the HTTP layer adds the signed URL. */
  async createPending(
    ctx: AuthContext,
    input: { kind: FileKind; contentType: string; sizeBytes: number },
  ): Promise<StoredFile> {
    const definition = fileKind(input.kind);
    const allowed =
      definition.anyStaff === true ||
      definition.permissions.some((permission) => ctx.permissions.has(permission));
    if (!allowed) {
      throw new AppError('FORBIDDEN', `upload of ${input.kind} not permitted`, {
        reason: 'PERMISSION',
      });
    }
    if (!definition.contentTypes.includes(input.contentType)) {
      throw new AppError('UNSUPPORTED_MEDIA_TYPE', `${input.contentType} not allowed`, {
        allowed: definition.contentTypes.join(', '),
      });
    }
    if (input.sizeBytes > definition.maxBytes) {
      throw new AppError('PAYLOAD_TOO_LARGE', `file over ${definition.maxBytes} bytes`, {
        maxBytes: definition.maxBytes,
      });
    }
    const [row] = await this.db
      .insert(files)
      .values({
        key: `${randomUUID()}.${extensionFor(input.contentType)}`,
        kind: input.kind,
        contentType: input.contentType,
        sizeBytes: input.sizeBytes,
        ownerId: ctx.userId,
      })
      .returning();
    if (!row) throw new Error('file insert returned no row');
    return row;
  }

  /**
   * A file the server itself brings in (ADR-0144: the photos of the employees imported from
   * timely): PENDING with its bytes stored, ready for the caller's `confirm` in its transaction.
   * No permission check: only server code calls it.
   */
  async ingest(input: {
    kind: FileKind;
    contentType: string;
    bytes: Buffer;
    ownerId: number | null;
  }): Promise<StoredFile> {
    const definition = fileKind(input.kind);
    if (!definition.contentTypes.includes(input.contentType)) {
      throw new AppError('UNSUPPORTED_MEDIA_TYPE', `${input.contentType} not allowed`, {
        allowed: definition.contentTypes.join(', '),
      });
    }
    if (input.bytes.length > definition.maxBytes) {
      throw new AppError('PAYLOAD_TOO_LARGE', `file over ${definition.maxBytes} bytes`, {
        maxBytes: definition.maxBytes,
      });
    }
    const [row] = await this.db
      .insert(files)
      .values({
        key: `${randomUUID()}.${extensionFor(input.contentType)}`,
        kind: input.kind,
        contentType: input.contentType,
        sizeBytes: input.bytes.length,
        ownerId: input.ownerId,
      })
      .returning();
    if (!row) throw new Error('file insert returned no row');
    await this.receiveUpload(row, Readable.from([input.bytes]));
    return row;
  }

  async findByKey(key: string): Promise<StoredFile | null> {
    if (!isObjectName(key)) return null;
    const [row] = await this.db.select().from(files).where(eq(files.key, key));
    return row ?? null;
  }

  async get(id: number, executor: Db | Tx = this.db): Promise<StoredFile | null> {
    const [row] = await executor.select().from(files).where(eq(files.id, id));
    return row ?? null;
  }

  /**
   * Stores the body of a signed local upload: exactly the declared size, a matching image signature,
   * once. Throws PAYLOAD_TOO_LARGE, BAD_REQUEST, UNSUPPORTED_MEDIA_TYPE or CONFLICT; leaves no file
   * behind on failure.
   */
  async receiveUpload(file: StoredFile, body: Readable): Promise<void> {
    let written: WrittenObject;
    try {
      written = await this.store.receive(file.key, body, file.sizeBytes);
    } catch (error) {
      if (error instanceof ObjectTooLargeError) {
        throw new AppError('PAYLOAD_TOO_LARGE', 'upload larger than declared', {
          maxBytes: file.sizeBytes,
        });
      }
      throw error;
    }
    await this.accept(file, written);
  }

  /**
   * A part of an upload sent in pieces (ADR-0315): a video over a slow line goes up as small
   * requests, each starting where the bytes already here end; the answer says how many are here,
   * so a sender whose request was cut goes on from that byte. The last part makes the file an
   * upload like any other. A part of a finished upload answers `done` again.
   */
  async receivePart(
    file: StoredFile,
    offset: number,
    body: Readable,
  ): Promise<{ received: number; done: boolean }> {
    if (file.uploadedAt) {
      body.resume();
      return { received: file.sizeBytes, done: true };
    }
    const waited = this.parts.get(file.key) ?? Promise.resolve();
    let release: () => void = () => undefined;
    const mine = new Promise<void>((resolve) => (release = resolve));
    const queued = waited.then(() => mine);
    this.parts.set(file.key, queued);
    await waited;
    try {
      let received: number;
      try {
        received = await this.store.appendPart(file.key, offset, body, file.sizeBytes);
      } catch (error) {
        if (error instanceof ObjectTooLargeError) {
          throw new AppError('PAYLOAD_TOO_LARGE', 'upload larger than declared', {
            maxBytes: file.sizeBytes,
          });
        }
        throw error;
      }
      if (received < file.sizeBytes) return { received, done: false };
      const [now] = await this.db
        .select({ uploadedAt: files.uploadedAt })
        .from(files)
        .where(eq(files.id, file.id));
      if (now?.uploadedAt) return { received: file.sizeBytes, done: true };
      await this.accept(file, await this.store.finishParts(file.key));
      return { received: file.sizeBytes, done: true };
    } finally {
      release();
      if (this.parts.get(file.key) === queued) this.parts.delete(file.key);
    }
  }

  /** Checks a received body against its slot and moves it into place; discards it otherwise. */
  private async accept(file: StoredFile, written: WrittenObject): Promise<void> {
    const kind = this.kindOf(file);
    try {
      if (written.size !== file.sizeBytes) {
        throw new AppError('BAD_REQUEST', `upload has ${written.size} of ${file.sizeBytes} bytes`);
      }
      if (!matchesMagicBytes(file.contentType, written.head)) {
        throw new AppError('UNSUPPORTED_MEDIA_TYPE', 'content does not match its type');
      }
      const [claimed] = await this.db
        .update(files)
        .set({ uploadedAt: sql`now()`, sha256: written.sha256, updatedAt: sql`now()` })
        .where(and(eq(files.id, file.id), eq(files.status, 'PENDING'), isNull(files.uploadedAt)))
        .returning({ id: files.id });
      if (!claimed) throw new AppError('CONFLICT', `file ${file.id} was already uploaded`);
      try {
        await this.store.commit(written, fileKind(kind).visibility, file.key);
      } catch (error) {
        await this.db
          .update(files)
          .set({ uploadedAt: null, sha256: null, updatedAt: sql`now()` })
          .where(eq(files.id, file.id));
        throw error;
      }
    } finally {
      await this.store.discard(written);
    }
  }

  /**
   * Checks, before the attaching transaction, that a file of this kind was uploaded completely
   * (the Spaces driver will make an HTTP HEAD call here, so never call it inside a transaction).
   */
  async verifyUploaded(fileId: number, kind: FileKind): Promise<StoredFile> {
    const file = await this.get(fileId);
    if (!file || file.status === 'DELETED') {
      throw new AppError('NOT_FOUND', `file ${fileId} not found`, { id: fileId });
    }
    if (file.kind !== kind) {
      throw new AppError('FILE_KIND_MISMATCH', `file ${fileId} is ${file.kind}, not ${kind}`);
    }
    const size = file.uploadedAt
      ? await this.store.size(fileKind(kind).visibility, file.key)
      : null;
    if (size !== file.sizeBytes) {
      throw new AppError('FILE_NOT_UPLOADED', `file ${fileId} has not arrived`, { id: fileId });
    }
    return file;
  }

  /** Marks a verified upload READY inside the transaction that attaches it to a document. */
  async confirm(tx: Tx, fileId: number, kind: FileKind): Promise<StoredFile> {
    const [row] = await tx
      .update(files)
      .set({ status: 'READY', updatedAt: sql`now()` })
      .where(
        and(
          eq(files.id, fileId),
          eq(files.kind, kind),
          eq(files.status, 'PENDING'),
          sql`${files.uploadedAt} IS NOT NULL`,
        ),
      )
      .returning();
    if (!row) {
      throw new AppError('FILE_NOT_UPLOADED', `file ${fileId} cannot be attached`, { id: fileId });
    }
    return row;
  }

  /** Detaches a file inside the owning document's transaction; the bytes go with the cleanup job. */
  async markDeleted(tx: Tx, fileId: number): Promise<void> {
    await tx
      .update(files)
      .set({ status: 'DELETED', updatedAt: sql`now()` })
      .where(and(eq(files.id, fileId), ne(files.status, 'DELETED')));
  }

  /**
   * Upload slots nobody attached within `olderThanHours` (housekeeping, ADR-0040): a row whose
   * bytes never arrived is removed, one with bytes is marked DELETED for `purgeDeleted`.
   */
  async abandonPending(olderThanHours: number): Promise<{ removed: number; abandoned: number }> {
    const stale = and(
      eq(files.status, 'PENDING'),
      lt(files.createdAt, sql`now() - make_interval(hours => ${olderThanHours})`),
    );
    const removed = await this.db
      .delete(files)
      .where(and(stale, isNull(files.uploadedAt)))
      .returning({ id: files.id, key: files.key });
    for (const row of removed) await this.store.dropParts(row.key);
    const abandoned = await this.db
      .update(files)
      .set({ status: 'DELETED', updatedAt: sql`now()` })
      .where(and(stale, isNotNull(files.uploadedAt)))
      .returning({ id: files.id });
    return { removed: removed.length, abandoned: abandoned.length };
  }

  /**
   * Removes the bytes of every DELETED file and stamps `purged_at`; the row stays for the documents
   * that still name it. One file at a time and outside any transaction, since the Spaces driver
   * will delete over HTTP. Returns how many files were purged.
   */
  async purgeDeleted(): Promise<number> {
    let purged = 0;
    for (;;) {
      const batch = await this.db
        .select({ id: files.id, key: files.key, kind: files.kind })
        .from(files)
        .where(and(eq(files.status, 'DELETED'), isNull(files.purgedAt)))
        .orderBy(asc(files.id))
        .limit(PURGE_BATCH);
      for (const file of batch) {
        // A kind no longer registered may have been stored under either prefix.
        const places: Visibility[] = isFileKind(file.kind)
          ? [fileKind(file.kind).visibility]
          : ['public', 'private'];
        for (const place of places) await this.store.remove(place, file.key);
        await this.db
          .update(files)
          .set({ purgedAt: sql`now()`, updatedAt: sql`now()` })
          .where(and(eq(files.id, file.id), isNull(files.purgedAt)));
        purged += 1;
      }
      if (batch.length < PURGE_BATCH) return purged;
    }
  }

  /** The stable URL of a public file (READY files only are served). */
  publicUrl(file: Pick<StoredFile, 'key'>): string {
    return `${PUBLIC_FILES_PATH}/${file.key}`;
  }

  /** Public URLs of READY files by id, for lists that show images (missing ids are left out). */
  async publicUrls(
    fileIds: readonly number[],
    executor: Db | Tx = this.db,
  ): Promise<Map<number, string>> {
    if (fileIds.length === 0) return new Map();
    const rows = await executor
      .select({ id: files.id, key: files.key })
      .from(files)
      .where(and(idIn(files.id, fileIds), eq(files.status, 'READY')));
    return new Map(rows.map((row) => [row.id, this.publicUrl(row)]));
  }

  /** The bytes of a READY file of a public kind, or null. */
  async openPublic(key: string): Promise<{ file: StoredFile; body: Readable } | null> {
    const found = await this.findPublic(key);
    return found ? { file: found.file, body: found.read() } : null;
  }

  /**
   * A READY file of a public kind, or null; used by the public route. `read` opens its bytes, the
   * whole file or a part of it (both ends included): a video is played and sought by byte ranges.
   */
  async findPublic(key: string): Promise<{
    file: StoredFile;
    read: (range?: { start: number; end: number }) => Readable;
  } | null> {
    const file = await this.findByKey(key);
    if (!file || file.status !== 'READY' || !isFileKind(file.kind)) return null;
    if (fileKind(file.kind).visibility !== 'public') return null;
    if ((await this.store.size('public', file.key)) === null) return null;
    return { file, read: (range) => this.store.read('public', file.key, range) };
  }

  /**
   * The bytes of a READY private file of the given kind (an import sheet), for reading on the
   * server; NOT_FOUND when it is missing or of another kind.
   */
  async openPrivate(fileId: number, kind: FileKind): Promise<{ file: StoredFile; body: Readable }> {
    const file = await this.get(fileId);
    if (!file || file.status !== 'READY' || file.kind !== kind) {
      throw new AppError('NOT_FOUND', `file ${fileId} not found`, { id: fileId });
    }
    if (fileKind(kind).visibility !== 'private') throw new Error(`${kind} is not a private kind`);
    if ((await this.store.size('private', file.key)) === null) {
      throw new AppError('FILE_NOT_UPLOADED', `file ${fileId} has no bytes`, { id: fileId });
    }
    return { file, body: this.store.read('private', file.key) };
  }

  /** The bytes of a verified upload not yet attached to anything, to read before accepting it. */
  async openUploaded(
    fileId: number,
    kind: FileKind,
  ): Promise<{ file: StoredFile; body: Readable }> {
    const file = await this.verifyUploaded(fileId, kind);
    if (fileKind(kind).visibility !== 'private') throw new Error(`${kind} is not a private kind`);
    return { file, body: this.store.read('private', file.key) };
  }

  private kindOf(file: StoredFile): FileKind {
    if (!isFileKind(file.kind)) throw new Error(`file ${file.id} has an unknown kind ${file.kind}`);
    return file.kind;
  }
}
