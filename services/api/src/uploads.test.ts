import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import { MAX_UPLOAD_BYTES, PART_SIZE_BYTES } from '@tracks/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { deps, fakeMedia, memoryStore, type FakeMedia, type MemoryStore } from './fakes.test-helpers.ts';
import { makeHandler } from './handler.ts';
import { contentTypeFor, partSizeFor } from './uploads.ts';

type Claims = Record<string, unknown>;
const OWNER: Claims = { sub: 'owner', token_use: 'id', email: 'o@example.com', name: 'Olive' };
const MEMBER: Claims = { sub: 'member', token_use: 'id', email: 'm@example.com', name: 'Max' };
const OTHER_MEMBER: Claims = { sub: 'member-2', token_use: 'id', email: 'n@example.com' };
const STRANGER: Claims = { sub: 'stranger', token_use: 'id', email: 's@example.com' };
const ADMIN: Claims = { sub: 'admin', token_use: 'id', email: 'a@example.com', 'cognito:groups': '[admins]' };

const at = '2026-12-01T00:00:00.000Z';

let store: MemoryStore;
let media: FakeMedia;
let handler: ReturnType<typeof makeHandler>;

beforeEach(() => {
  store = memoryStore();
  media = fakeMedia();
  handler = makeHandler(() => deps(store, media));
  store.projects.push({ projectId: 'p1', name: 'Demos', createdBy: 'owner', createdAt: at });
  store.projects.push({ projectId: 'p2', name: 'Elsewhere', createdBy: 'owner', createdAt: at });
  for (const [sub, role] of [
    ['owner', 'owner'],
    ['member', 'member'],
    ['member-2', 'member'],
  ] as const) {
    store.memberships.push({ projectId: 'p1', userSub: sub, role, displayName: sub, joinedAt: at });
  }
});

function call(routeKey: string, path: Record<string, string>, opts: { body?: unknown; claims?: Claims } = {}) {
  return handler({
    routeKey,
    pathParameters: path,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    isBase64Encoded: false,
    requestContext: { requestId: 'req', authorizer: { jwt: { claims: opts.claims ?? MEMBER, scopes: [] } } },
  } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer);
}
const parse = (res: { body?: string }) => JSON.parse(res.body ?? '{}');

async function newFile(claims: Claims = MEMBER) {
  const res = await call('POST /projects/{projectId}/files', { projectId: 'p1' }, { body: { title: 'Song' }, claims });
  expect(res.statusCode).toBe(201);
  return parse(res).fileId as string;
}

async function start(fileId: string, fileName: string, sizeBytes: number, claims: Claims = MEMBER) {
  return call(
    'POST /projects/{projectId}/files/{fileId}/uploads',
    { projectId: 'p1', fileId },
    { body: { fileName, sizeBytes }, claims },
  );
}

const uploadPath = (fileId: string, uploadId: string) => ({ projectId: 'p1', fileId, uploadId });
const COMPLETE = 'POST /projects/{projectId}/files/{fileId}/uploads/{uploadId}/complete';
const ABORT = 'DELETE /projects/{projectId}/files/{fileId}/uploads/{uploadId}';
const REFRESH = 'POST /projects/{projectId}/files/{fileId}/uploads/{uploadId}/parts';

describe('upload flow', () => {
  it('starts, completes and lists a new version', async () => {
    const fileId = await newFile();
    const size = 2 * PART_SIZE_BYTES + 5;
    const started = await start(fileId, 'Mix (final).wav', size);
    expect(started.statusCode).toBe(201);
    const up = parse(started);
    expect(up).toMatchObject({ versionNo: 1, partSize: PART_SIZE_BYTES });
    expect(up.parts.map((p: { partNumber: number }) => p.partNumber)).toEqual([1, 2, 3]);
    expect(media.presigned.map((p) => p.size)).toEqual([PART_SIZE_BYTES, PART_SIZE_BYTES, 5]);
    expect(media.uploads.get(up.uploadId)).toMatchObject({
      key: `originals/p1/${fileId}/1/Mix_final.wav`,
      contentType: 'audio/wav',
    });
    expect(store.versions[0]).toMatchObject({ status: 'uploading', partCount: 3 });
    expect(store.versions[0]!.ttl).toBeGreaterThan(0);

    const done = await call(COMPLETE, uploadPath(fileId, up.uploadId), {
      body: { parts: [3, 1, 2].map((n) => ({ partNumber: n, etag: `"e${n}"` })) },
    });
    expect(done.statusCode).toBe(200);
    expect(parse(done)).toMatchObject({ versionNo: 1, status: 'processing', fileName: 'Mix (final).wav' });
    expect(parse(done).uploadId).toBeUndefined();
    expect(store.versions[0]!.ttl).toBeUndefined();
    expect(media.uploads.get(up.uploadId)?.state).toBe('complete');

    const file = parse(await call('GET /projects/{projectId}/files/{fileId}', { projectId: 'p1', fileId }));
    expect(file).toMatchObject({ versionCount: 1, latestVersion: null, activeVersion: null, activeVersionPinned: false });
    expect(file.versions).toHaveLength(1);
  });

  it('numbers versions in order, newest first', async () => {
    const fileId = await newFile();
    for (const name of ['a.wav', 'b.flac']) {
      const up = parse(await start(fileId, name, 10));
      await call(COMPLETE, uploadPath(fileId, up.uploadId), { body: { parts: [{ partNumber: 1, etag: 'e' }] } });
    }
    const file = parse(await call('GET /projects/{projectId}/files/{fileId}', { projectId: 'p1', fileId }));
    expect(file.versions.map((v: { versionNo: number; fileName: string }) => [v.versionNo, v.fileName])).toEqual([
      [2, 'b.flac'],
      [1, 'a.wav'],
    ]);
  });

  it.each([
    ['an unsupported type', 'notes.txt', 10, 'unsupported_type'],
    ['no extension', 'mixdown', 10, 'unsupported_type'],
    ['an empty file', 'a.wav', 0, 'invalid_request'],
    ['a file over 5 GiB', 'a.wav', MAX_UPLOAD_BYTES + 1, 'invalid_request'],
  ])('refuses %s with 400', async (_label, fileName, size, code) => {
    const fileId = await newFile();
    const res = await start(fileId, fileName, size);
    expect(res.statusCode).toBe(400);
    expect(parse(res).error.code).toBe(code);
    expect(store.versions).toEqual([]);
  });

  it('refuses a completion with missing or extra parts', async () => {
    const fileId = await newFile();
    const up = parse(await start(fileId, 'a.wav', PART_SIZE_BYTES + 1));
    for (const parts of [[1], [1, 2, 3], [1, 1]]) {
      const res = await call(COMPLETE, uploadPath(fileId, up.uploadId), {
        body: { parts: parts.map((n) => ({ partNumber: n, etag: 'e' })) },
      });
      expect(res.statusCode).toBe(400);
    }
    expect(store.versions[0]!.status).toBe('uploading');
  });

  it('returns 409 when completing twice', async () => {
    const fileId = await newFile();
    const up = parse(await start(fileId, 'a.wav', 10));
    const body = { parts: [{ partNumber: 1, etag: 'e' }] };
    expect((await call(COMPLETE, uploadPath(fileId, up.uploadId), { body })).statusCode).toBe(200);
    expect((await call(COMPLETE, uploadPath(fileId, up.uploadId), { body })).statusCode).toBe(409);
  });

  it('succeeds when the processor finished the version before the API marked it', async () => {
    const fileId = await newFile();
    const up = parse(await start(fileId, 'a.wav', 10));
    const mark = store.markVersionUploaded;
    store.markVersionUploaded = async (v) => {
      const stored = store.versions.find((x) => x.versionNo === v.versionNo)!;
      stored.status = 'ready';
      return mark(v, at);
    };
    const res = await call(COMPLETE, uploadPath(fileId, up.uploadId), { body: { parts: [{ partNumber: 1, etag: 'e' }] } });
    expect(res.statusCode).toBe(200);
    expect(parse(res).status).toBe('ready');
  });

  it('re-signs only the parts asked for', async () => {
    const fileId = await newFile();
    const up = parse(await start(fileId, 'a.wav', 3 * PART_SIZE_BYTES));
    const res = await call(REFRESH, uploadPath(fileId, up.uploadId), { body: { partNumbers: [3, 2, 3] } });
    expect(res.statusCode).toBe(200);
    expect(parse(res).parts.map((p: { partNumber: number }) => p.partNumber)).toEqual([2, 3]);
    const tooMany = await call(REFRESH, uploadPath(fileId, up.uploadId), { body: { partNumbers: [4] } });
    expect(tooMany.statusCode).toBe(400);
  });

  it('cancels an upload and drops its version', async () => {
    const fileId = await newFile();
    const up = parse(await start(fileId, 'a.wav', 10));
    const res = await call(ABORT, uploadPath(fileId, up.uploadId));
    expect(res.statusCode).toBe(204);
    expect(res.body).toBeUndefined();
    expect(store.versions).toEqual([]);
    expect(media.uploads.get(up.uploadId)?.state).toBe('aborted');
  });
});

describe('upload permissions', () => {
  it('lets only the uploader, an owner or an admin finish or cancel', async () => {
    const fileId = await newFile();
    const up = parse(await start(fileId, 'a.wav', 10));
    const body = { parts: [{ partNumber: 1, etag: 'e' }] };

    expect((await call(COMPLETE, uploadPath(fileId, up.uploadId), { body, claims: OTHER_MEMBER })).statusCode).toBe(403);
    expect((await call(ABORT, uploadPath(fileId, up.uploadId), { claims: OTHER_MEMBER })).statusCode).toBe(403);
    expect((await call(ABORT, uploadPath(fileId, up.uploadId), { claims: OWNER })).statusCode).toBe(204);

    const second = parse(await start(fileId, 'b.wav', 10));
    expect((await call(COMPLETE, uploadPath(fileId, second.uploadId), { body, claims: ADMIN })).statusCode).toBe(200);
  });

  it('gives a non-member 403 on every file and upload route', async () => {
    const fileId = await newFile();
    const up = parse(await start(fileId, 'a.wav', 10));
    const p = { projectId: 'p1' };
    const t = { projectId: 'p1', fileId };
    const u = uploadPath(fileId, up.uploadId);
    const calls: [string, Record<string, string>, unknown?][] = [
      ['GET /projects/{projectId}', p],
      ['GET /projects/{projectId}/tree', p],
      ['POST /projects/{projectId}/files', p, { title: 'x' }],
      ['GET /projects/{projectId}/files/{fileId}', t],
      ['POST /projects/{projectId}/files/{fileId}/uploads', t, { fileName: 'a.wav', sizeBytes: 1 }],
      [REFRESH, u, { partNumbers: [1] }],
      [COMPLETE, u, { parts: [{ partNumber: 1, etag: 'e' }] }],
      [ABORT, u],
    ];
    for (const [routeKey, path, body] of calls) {
      const res = await call(routeKey, path, { body, claims: STRANGER });
      expect([routeKey, res.statusCode]).toEqual([routeKey, 403]);
    }
  });

  it("returns 404 for a file that belongs to another project", async () => {
    const fileId = await newFile();
    store.memberships.push({ projectId: 'p2', userSub: 'member', role: 'member', displayName: 'm', joinedAt: at });
    const res = await call('GET /projects/{projectId}/files/{fileId}', { projectId: 'p2', fileId });
    expect(res.statusCode).toBe(404);
  });

  it('shows an admin who is not a member the project and its members, owners first', async () => {
    const res = await call('GET /projects/{projectId}', { projectId: 'p1' }, { claims: ADMIN });
    expect(res.statusCode).toBe(200);
    const project = parse(res);
    expect(project).toMatchObject({ name: 'Demos', role: 'owner', isMember: false });
    expect(project.members.map((m: { userSub: string }) => m.userSub)).toEqual(['owner', 'member', 'member-2']);
  });
});

describe('helpers', () => {
  it.each([
    ['take.WAV', 'audio/wav'],
    ['take.aif', 'audio/aiff'],
    ['stems.zip', 'application/zip'],
    ['take.ogg', undefined],
  ])('maps %s to %s', (name, type) => {
    expect(contentTypeFor(name)).toBe(type);
  });

  it('sizes the last part with the remainder', () => {
    expect(partSizeFor(1, PART_SIZE_BYTES * 2 + 7)).toBe(PART_SIZE_BYTES);
    expect(partSizeFor(3, PART_SIZE_BYTES * 2 + 7)).toBe(7);
    expect(partSizeFor(1, 7)).toBe(7);
  });
});
