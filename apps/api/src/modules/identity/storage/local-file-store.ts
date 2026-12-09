import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat, truncate } from 'node:fs/promises';
import { join } from 'node:path';
import { type Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';

export type Visibility = 'public' | 'private';

/** Server-generated object names: `<uuid>.<ext>`. Nothing else ever reaches the file system. */
const OBJECT_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[a-z]{3,4}$/;

export function isObjectName(name: string): boolean {
  return OBJECT_NAME.test(name);
}

export class ObjectTooLargeError extends Error {
  constructor(maxBytes: number) {
    super(`object larger than ${maxBytes} bytes`);
    this.name = 'ObjectTooLargeError';
  }
}

export interface WrittenObject {
  /** Temporary path; `commit` moves it to its final place, `discard` deletes it. */
  tempPath: string;
  size: number;
  sha256: string;
  /** The first bytes, for a signature check. */
  head: Buffer;
}

/**
 * The local storage driver (ADR-0030): `<root>/public` and `<root>/private` hold the objects,
 * `<root>/.tmp` receives uploads on the same volume so the final move is a rename. Directories are
 * created on first write, never at start-up.
 */
export class LocalFileStore {
  constructor(private readonly root: string) {}

  path(visibility: Visibility, name: string): string {
    if (!isObjectName(name)) throw new RangeError(`not an object name: ${name}`);
    return join(this.root, visibility, name);
  }

  /** Streams a body into a temporary file, refusing more than `maxBytes`; never leaves a partial file. */
  async receive(name: string, body: Readable, maxBytes: number): Promise<WrittenObject> {
    if (!isObjectName(name)) throw new RangeError(`not an object name: ${name}`);
    const tempDir = join(this.root, '.tmp');
    await mkdir(tempDir, { recursive: true });
    const tempPath = join(tempDir, `${name}.${randomBytes(6).toString('hex')}`);
    const hash = createHash('sha256');
    let size = 0;
    let head = Buffer.alloc(0);
    const meter = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        size += chunk.length;
        if (size > maxBytes) {
          done(new ObjectTooLargeError(maxBytes));
          return;
        }
        hash.update(chunk);
        if (head.length < 16) head = Buffer.concat([head, chunk]).subarray(0, 16);
        done(null, chunk);
      },
    });
    try {
      await pipeline(body, meter, createWriteStream(tempPath, { flags: 'wx' }));
    } catch (error) {
      await rm(tempPath, { force: true });
      throw error;
    }
    return { tempPath, size, sha256: hash.digest('hex'), head };
  }

  private partPath(name: string): string {
    if (!isObjectName(name)) throw new RangeError(`not an object name: ${name}`);
    return join(this.root, '.tmp', `${name}.part`);
  }

  /** How many bytes of an upload sent in parts have arrived; 0 before the first. */
  async partSize(name: string): Promise<number> {
    try {
      return (await stat(this.partPath(name))).size;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
      throw error;
    }
  }

  /**
   * Appends a part of an upload sent in pieces (ADR-0315) when it starts exactly where the bytes
   * already here end, and answers how many are here now; a part from anywhere else is not taken.
   * A part cut off on its way keeps the bytes that came, so the sender goes on from there. More
   * than `maxBytes` in all drops the part's bytes and throws.
   */
  async appendPart(
    name: string,
    offset: number,
    body: Readable,
    maxBytes: number,
  ): Promise<number> {
    const path = this.partPath(name);
    const before = await this.partSize(name);
    if (offset !== before) {
      body.resume();
      return before;
    }
    await mkdir(join(this.root, '.tmp'), { recursive: true });
    let size = before;
    const meter = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        size += chunk.length;
        if (size > maxBytes) {
          done(new ObjectTooLargeError(maxBytes));
          return;
        }
        done(null, chunk);
      },
    });
    try {
      await pipeline(body, meter, createWriteStream(path, { flags: 'a' }));
    } catch (error) {
      if (error instanceof ObjectTooLargeError) await truncate(path, before);
      throw error;
    }
    return this.partSize(name);
  }

  /** The upload whose parts have all arrived, read once for its hash and first bytes. */
  async finishParts(name: string): Promise<WrittenObject> {
    const tempPath = this.partPath(name);
    const hash = createHash('sha256');
    let size = 0;
    let head = Buffer.alloc(0);
    for await (const chunk of createReadStream(tempPath) as AsyncIterable<Buffer>) {
      size += chunk.length;
      hash.update(chunk);
      if (head.length < 16) head = Buffer.concat([head, chunk]).subarray(0, 16);
    }
    return { tempPath, size, sha256: hash.digest('hex'), head };
  }

  /** Lets the arrived parts of an upload nobody finished go. */
  async dropParts(name: string): Promise<void> {
    await rm(this.partPath(name), { force: true });
  }

  /** Moves a received object into place (retrying briefly: antivirus scanners lock new files on Windows). */
  async commit(written: WrittenObject, visibility: Visibility, name: string): Promise<void> {
    const target = this.path(visibility, name);
    await mkdir(join(this.root, visibility), { recursive: true });
    for (let attempt = 1; ; attempt += 1) {
      try {
        await rename(written.tempPath, target);
        return;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (attempt >= 5 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES'))
          throw error;
        await delay(50 * attempt);
      }
    }
  }

  async discard(written: WrittenObject): Promise<void> {
    await rm(written.tempPath, { force: true });
  }

  /** Size of a stored object, or null when it does not exist. */
  async size(visibility: Visibility, name: string): Promise<number | null> {
    try {
      return (await stat(this.path(visibility, name))).size;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  /** The object's bytes; `range` (both ends included) reads a part of it. */
  read(visibility: Visibility, name: string, range?: { start: number; end: number }): Readable {
    return createReadStream(this.path(visibility, name), range);
  }

  async remove(visibility: Visibility, name: string): Promise<void> {
    await rm(this.path(visibility, name), { force: true });
  }
}
