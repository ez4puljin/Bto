import { createHash } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { DB } from '../../src/common/db/db.tokens';
import type { Db } from '../../src/common/db/db.types';
import { inTransaction } from '../../src/common/db/transaction';
import { StorageService } from '../../src/modules/identity';
import { StorageUrlSigner } from '../../src/modules/identity/storage/url-signer';
import { createHttpApp } from '../harness/apps';
import { bearer, login, seedUser } from '../harness/identity';

interface Issued {
  fileId: number;
  uploadUrl: string;
  method: string;
  headers: Record<string, string>;
  expiresAt: string;
}

const jpeg = (size: number) => {
  const body = Buffer.alloc(size, 7);
  body.set([0xff, 0xd8, 0xff]);
  return body;
};

describe('file storage, local driver (ADR-0030)', () => {
  let app: NestExpressApplication;
  let storage: StorageService;
  let db: Db;
  let adminToken: string;
  let workerToken: string;
  const root = process.env.STORAGE_LOCAL_DIR ?? '';
  const http = () => request(app.getHttpServer());
  const presign = (token: string, body: Record<string, unknown>) =>
    http().post('/api/v1/files/presign').set(bearer(token)).send(body);
  const issue = async (sizeBytes: number, kind = 'catalog.product_image') =>
    (await presign(adminToken, { kind, contentType: 'image/jpeg', sizeBytes }).expect(201))
      .body as Issued;

  beforeAll(async () => {
    app = await createHttpApp();
    storage = app.get(StorageService);
    db = app.get<Db>(DB);
    adminToken = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    workerToken = (await login(app, await seedUser(app, { roles: ['WAREHOUSE'] }))).accessToken;
  });
  afterAll(async () => {
    await app.close();
  });

  it('issues upload URLs only to holders of the kind permission, within type and size', async () => {
    const image = { kind: 'catalog.product_image', contentType: 'image/jpeg', sizeBytes: 100 };
    await http().post('/api/v1/files/presign').send(image).expect(401);
    const denied = await presign(workerToken, image).expect(403);
    expect(denied.body).toMatchObject({ code: 'FORBIDDEN', params: { reason: 'PERMISSION' } });
    const gif = await presign(adminToken, { ...image, contentType: 'image/gif' }).expect(415);
    expect(gif.body).toMatchObject({ code: 'UNSUPPORTED_MEDIA_TYPE' });
    const thumb = { ...image, kind: 'catalog.product_thumb', sizeBytes: 600 * 1024 };
    expect((await presign(adminToken, thumb).expect(413)).body.code).toBe('PAYLOAD_TOO_LARGE');
    await presign(adminToken, { ...image, kind: 'catalog.unknown' }).expect(422);

    const issued = await issue(100);
    expect(issued).toMatchObject({ method: 'PUT', headers: { 'Content-Type': 'image/jpeg' } });
    expect(issued.uploadUrl).toMatch(/^\/api\/v1\/files\/local\/[0-9a-f-]{36}\.jpg\?exp=\d+&sig=/);
  });

  it('stores an upload once and serves it publicly only after the owner confirms it', async () => {
    const body = jpeg(300);
    const issued = await issue(body.length);
    await http().put(issued.uploadUrl).set('Content-Type', 'image/jpeg').send(body).expect(204);
    const again = await http()
      .put(issued.uploadUrl)
      .set('Content-Type', 'image/jpeg')
      .send(body)
      .expect(409);
    expect(again.body.code).toBe('CONFLICT');

    const file = await storage.get(issued.fileId);
    expect(file).toMatchObject({
      status: 'PENDING',
      sha256: createHash('sha256').update(body).digest('hex'),
    });
    if (!file) throw new Error('file row missing');
    const url = storage.publicUrl(file);
    expect(url).toBe(`/api/v1/files/public/${file.key}`);
    await http().get(url).expect(404);

    await expect(
      storage.verifyUploaded(issued.fileId, 'catalog.product_thumb'),
    ).rejects.toMatchObject({ code: 'FILE_KIND_MISMATCH' });
    await storage.verifyUploaded(issued.fileId, 'catalog.product_image');
    await inTransaction(db, (tx) => storage.confirm(tx, issued.fileId, 'catalog.product_image'));

    const served = await http().get(url).expect(200);
    expect(served.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(served.headers['content-type']).toBe('image/jpeg');
    expect(Buffer.isBuffer(served.body)).toBe(true);
    expect(Buffer.compare(served.body as Buffer, body)).toBe(0);

    await inTransaction(db, (tx) => storage.markDeleted(tx, issued.fileId));
    await http().get(url).expect(404);
  });

  it('refuses bad signatures, other types and wrong sizes, and keeps no bytes', async () => {
    const issued = await issue(100);
    const put = (url: string, type: string, body: Buffer) =>
      http().put(url).set('Content-Type', type).send(body);

    const tampered = issued.uploadUrl.replace(/sig=[^&]+/, 'sig=AAAA');
    const forged = await put(tampered, 'image/jpeg', jpeg(100)).expect(403);
    expect(forged.body).toMatchObject({ code: 'FORBIDDEN', params: { reason: 'SIGNATURE' } });

    const file = await storage.get(issued.fileId);
    if (!file) throw new Error('file row missing');
    const claim = { name: file.key, contentType: file.contentType, sizeBytes: file.sizeBytes };
    const expired = app.get(StorageUrlSigner).uploadUrl(claim, Date.now() - 20 * 60 * 1000).url;
    await put(expired, 'image/jpeg', jpeg(100)).expect(403);

    expect((await put(issued.uploadUrl, 'image/png', jpeg(100)).expect(415)).body.code).toBe(
      'UNSUPPORTED_MEDIA_TYPE',
    );
    expect((await put(issued.uploadUrl, 'image/jpeg', jpeg(101)).expect(413)).body.code).toBe(
      'PAYLOAD_TOO_LARGE',
    );
    await put(issued.uploadUrl, 'image/jpeg', jpeg(99)).expect(400);
    await put(issued.uploadUrl, 'image/jpeg', Buffer.alloc(100)).expect(415);

    expect(await storage.get(issued.fileId)).toMatchObject({ uploadedAt: null, sha256: null });
    await expect(
      storage.verifyUploaded(issued.fileId, 'catalog.product_image'),
    ).rejects.toMatchObject({ code: 'FILE_NOT_UPLOADED' });
    await expect(
      inTransaction(db, (tx) => storage.confirm(tx, issued.fileId, 'catalog.product_image')),
    ).rejects.toMatchObject({ code: 'FILE_NOT_UPLOADED' });
    expect(await readdir(join(root, '.tmp'))).toEqual([]);
    expect((await readdir(join(root, 'public')).catch((): string[] => [])).includes(file.key)).toBe(
      false,
    );
  });

  it('takes an upload in parts, each from where its copy ends, and finishes it once (ADR-0315)', async () => {
    const body = jpeg(300);
    const issued = (
      await presign(adminToken, {
        kind: 'catalog.product_image',
        contentType: 'image/jpeg',
        sizeBytes: body.length,
      }).expect(201)
    ).body as Issued & { partUrl: string | null };
    expect(issued.partUrl).toMatch(
      /^\/api\/v1\/files\/local\/[0-9a-f-]{36}\.jpg\/part\?exp=\d+&sig=/,
    );
    const part = (offset: number, bytes: Buffer, url = issued.partUrl ?? '') =>
      http()
        .put(`${url}&offset=${offset}`)
        .set('Content-Type', 'application/octet-stream')
        .send(bytes);

    expect((await part(0, body.subarray(0, 100)).expect(200)).body).toEqual({
      received: 100,
      done: false,
    });
    // A part offered again, or from the wrong place, is not taken: the answer says where to go on.
    expect((await part(0, body.subarray(0, 100)).expect(200)).body.received).toBe(100);
    expect((await part(200, body.subarray(200)).expect(200)).body.received).toBe(100);
    // More than the declared size is refused and the bytes that had arrived stay.
    expect((await part(100, Buffer.alloc(201, 1)).expect(413)).body.code).toBe('PAYLOAD_TOO_LARGE');
    await part(0, body, (issued.partUrl ?? '').replace(/sig=[^&]+/, 'sig=AAAA')).expect(403);
    await http()
      .put(issued.partUrl ?? '')
      .send(body)
      .expect(400);
    expect(await storage.get(issued.fileId)).toMatchObject({ uploadedAt: null });

    expect((await part(100, body.subarray(100)).expect(200)).body).toEqual({
      received: 300,
      done: true,
    });
    // The last part's answer may be lost: asking again says done, and takes nothing.
    expect((await part(300, Buffer.alloc(0)).expect(200)).body).toEqual({
      received: 300,
      done: true,
    });
    expect(await storage.get(issued.fileId)).toMatchObject({
      sha256: createHash('sha256').update(body).digest('hex'),
    });
    await http().put(issued.uploadUrl).set('Content-Type', 'image/jpeg').send(body).expect(409);
    await storage.verifyUploaded(issued.fileId, 'catalog.product_image');
    await inTransaction(db, (tx) => storage.confirm(tx, issued.fileId, 'catalog.product_image'));
    const file = await storage.get(issued.fileId);
    if (!file) throw new Error('file row missing');
    const served = await http().get(storage.publicUrl(file)).expect(200);
    expect(Buffer.compare(served.body as Buffer, body)).toBe(0);

    // An upload whose URL expired goes on in parts within the grace, never as a whole.
    const slow = await issue(100);
    const row = await storage.get(slow.fileId);
    if (!row) throw new Error('file row missing');
    const claim = { name: row.key, contentType: row.contentType, sizeBytes: row.sizeBytes };
    const signer = app.get(StorageUrlSigner);
    const old = signer.uploadUrl(claim, Date.now() - 60 * 60 * 1000).url.replace('?', '/part?');
    expect((await part(0, jpeg(100), old).expect(200)).body.done).toBe(true);
    const ancient = signer.uploadUrl(claim, Date.now() - 8 * 60 * 60 * 1000).url;
    await part(0, jpeg(100), ancient.replace('?', '/part?')).expect(403);
  });

  it('never touches names the server did not generate', async () => {
    await http().get('/api/v1/files/public/..%2F..%2Fpackage.json').expect(404);
    await http().get('/api/v1/files/public/CON.jpg').expect(404);
    await http()
      .put('/api/v1/files/local/..%2Fevil.jpg?exp=1&sig=x')
      .set('Content-Type', 'image/jpeg')
      .send(jpeg(10))
      .expect(404);
  });
});
