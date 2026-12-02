import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import { beforeEach, describe, expect, it } from 'vitest';
import { deps, fakeDirectory, fakeMedia, memoryStore, type FakeMedia, type MemoryStore } from './fakes.test-helpers.ts';
import { makeHandler } from './handler.ts';

type Claims = Record<string, unknown>;
const OWNER: Claims = { sub: 'owner', token_use: 'id', email: 'o@example.com', name: 'Olive' };
const MEMBER: Claims = { sub: 'member', token_use: 'id', email: 'm@example.com' };
const STRANGER: Claims = { sub: 'stranger', token_use: 'id', email: 's@example.com' };
const ADMIN: Claims = { sub: 'admin', token_use: 'id', email: 'a@example.com', 'cognito:groups': '[admins]' };
const at = '2026-12-01T00:00:00.000Z';

let store: MemoryStore;
let media: FakeMedia;
let directory: ReturnType<typeof fakeDirectory>;
let handler: ReturnType<typeof makeHandler>;

beforeEach(() => {
  store = memoryStore();
  media = fakeMedia();
  directory = fakeDirectory({ 'sam@example.com': { sub: 'sam', email: 'sam@example.com', name: 'Sam' } });
  handler = makeHandler(() => deps(store, media, undefined, directory));
  store.projects.push({ projectId: 'p1', name: 'Demos', createdBy: 'owner', createdAt: at });
  store.memberships.push(
    { projectId: 'p1', userSub: 'owner', role: 'owner', displayName: 'Olive', email: 'o@example.com', joinedAt: at },
    { projectId: 'p1', userSub: 'member', role: 'member', displayName: 'Max', joinedAt: at },
  );
  for (const [fileId, createdBy] of [['t1', 'member'], ['t2', 'owner']] as const) {
    store.files.push({ projectId: 'p1', fileId, folderId: null, title: fileId, notes: '', createdBy, createdByName: '', createdAt: at, updatedAt: at, versionCount: 1, latestVersion: 1, pinnedVersion: null, commentCount: 0 });
    store.versions.push({ projectId: 'p1', fileId, versionNo: 1, s3KeyOriginal: `originals/p1/${fileId}/1/a.wav`, fileName: 'a.wav', contentType: 'audio/wav', sizeBytes: 1, partCount: 1, status: 'ready', uploadedBy: createdBy, uploadedByName: '', createdAt: at });
    media.objects.add(`originals/p1/${fileId}/1/a.wav`).add(`previews/p1/${fileId}/1/preview.m4a`);
  }
});

function call(routeKey: string, path: Record<string, string>, opts: { body?: unknown; claims?: Claims } = {}) {
  return handler({
    routeKey,
    pathParameters: path,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    isBase64Encoded: false,
    requestContext: { requestId: 'req', authorizer: { jwt: { claims: opts.claims ?? OWNER, scopes: [] } } },
  } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer);
}
const parse = (res: { body?: string }) => JSON.parse(res.body ?? '{}');
const P = { projectId: 'p1' };
const member = (userSub: string) => ({ projectId: 'p1', userSub });

describe('rename', () => {
  it('lets an owner rename, trimming the name', async () => {
    const res = await call('PATCH /projects/{projectId}', P, { body: { name: '  Album  ' } });
    expect([res.statusCode, parse(res)]).toEqual([200, { projectId: 'p1', name: 'Album' }]);
    expect(store.projects[0]!.name).toBe('Album');
  });

  it('refuses a member with 403', async () => {
    expect((await call('PATCH /projects/{projectId}', P, { body: { name: 'x' }, claims: MEMBER })).statusCode).toBe(403);
  });
});

describe('members', () => {
  it('adds an existing user without inviting them', async () => {
    const res = await call('POST /projects/{projectId}/members', P, { body: { email: ' Sam@Example.com ' } });
    expect(res.statusCode).toBe(201);
    expect(parse(res)).toEqual({
      member: { userSub: 'sam', displayName: 'Sam', email: 'sam@example.com', role: 'member', joinedAt: expect.any(String) },
      invited: false,
    });
    expect(store.memberships.find((m) => m.userSub === 'sam')).toMatchObject({ role: 'member', email: 'sam@example.com' });
  });

  it('invites a new user, as an owner if asked', async () => {
    const res = await call('POST /projects/{projectId}/members', P, {
      body: { email: 'new@example.com', name: 'Nia', role: 'owner' },
    });
    expect(parse(res)).toMatchObject({ member: { displayName: 'Nia', role: 'owner' }, invited: true });
    expect(directory.created).toEqual(['new@example.com']);
  });

  it('returns 409 for someone already in the project', async () => {
    await call('POST /projects/{projectId}/members', P, { body: { email: 'sam@example.com' } });
    const again = await call('POST /projects/{projectId}/members', P, { body: { email: 'sam@example.com' } });
    expect([again.statusCode, parse(again).error.code]).toEqual([409, 'already_member']);
  });

  it.each(['not-an-email', 'a@b', ''])('rejects %j with 400', async (email) => {
    expect((await call('POST /projects/{projectId}/members', P, { body: { email } })).statusCode).toBe(400);
  });

  it('changes roles and keeps at least one owner', async () => {
    const demote = await call('PATCH /projects/{projectId}/members/{userSub}', member('owner'), { body: { role: 'member' } });
    expect([demote.statusCode, parse(demote).error.code]).toEqual([409, 'last_owner']);

    const promote = await call('PATCH /projects/{projectId}/members/{userSub}', member('member'), { body: { role: 'owner' } });
    expect(parse(promote)).toMatchObject({ userSub: 'member', role: 'owner' });

    const nowOk = await call('PATCH /projects/{projectId}/members/{userSub}', member('owner'), { body: { role: 'member' } });
    expect(nowOk.statusCode).toBe(200);
  });

  it('removes members but not the last owner', async () => {
    const last = await call('DELETE /projects/{projectId}/members/{userSub}', member('owner'));
    expect(last.statusCode).toBe(409);
    expect((await call('DELETE /projects/{projectId}/members/{userSub}', member('member'))).statusCode).toBe(204);
    expect(store.memberships.map((m) => m.userSub)).toEqual(['owner']);
    expect((await call('DELETE /projects/{projectId}/members/{userSub}', member('nobody'))).statusCode).toBe(404);
  });

  it('lets an admin who is not a member manage members', async () => {
    const res = await call('POST /projects/{projectId}/members', P, { body: { email: 'sam@example.com' }, claims: ADMIN });
    expect(res.statusCode).toBe(201);
  });

  it.each([
    ['POST /projects/{projectId}/members', P, { email: 'sam@example.com' }],
    ['PATCH /projects/{projectId}/members/{userSub}', member('owner'), { role: 'member' }],
    ['DELETE /projects/{projectId}/members/{userSub}', member('owner'), undefined],
  ] as const)('refuses %s to a member (403) and a stranger (403)', async (routeKey, path, body) => {
    for (const claims of [MEMBER, STRANGER]) {
      expect((await call(routeKey, path, { body, claims })).statusCode).toBe(403);
    }
  });
});

describe('delete file', () => {
  it("lets the file's creator delete it, removing media and items", async () => {
    const res = await call('DELETE /projects/{projectId}/files/{fileId}', { projectId: 'p1', fileId: 't1' }, { claims: MEMBER });
    expect(res.statusCode).toBe(204);
    expect(store.files.map((t) => t.fileId)).toEqual(['t2']);
    expect(store.versions.map((v) => v.fileId)).toEqual(['t2']);
    expect([...media.objects]).toEqual(['originals/p1/t2/1/a.wav', 'previews/p1/t2/1/preview.m4a']);
  });

  it("refuses a member deleting someone else's file", async () => {
    const res = await call('DELETE /projects/{projectId}/files/{fileId}', { projectId: 'p1', fileId: 't2' }, { claims: MEMBER });
    expect(res.statusCode).toBe(403);
    expect(store.files).toHaveLength(2);
  });

  it('lets an owner delete any file, aborting open uploads', async () => {
    store.versions.push({ ...store.versions[0]!, versionNo: 2, status: 'uploading', uploadId: 'u9', s3KeyOriginal: 'originals/p1/t1/2/b.wav' });
    media.uploads.set('u9', { key: 'originals/p1/t1/2/b.wav', contentType: 'audio/wav', state: 'open' });
    expect((await call('DELETE /projects/{projectId}/files/{fileId}', { projectId: 'p1', fileId: 't1' })).statusCode).toBe(204);
    expect(media.uploads.get('u9')?.state).toBe('aborted');
  });
});

describe('delete project', () => {
  it('lets only an admin delete a project and everything in it', async () => {
    expect((await call('DELETE /projects/{projectId}', P)).statusCode).toBe(403); // owner, not admin
    const res = await call('DELETE /projects/{projectId}', P, { claims: ADMIN });
    expect(res.statusCode).toBe(204);
    expect([store.projects, store.memberships, store.files, store.versions]).toEqual([[], [], [], []]);
    expect(media.objects.size).toBe(0);
    expect(media.deletedPrefixes).toContain('originals/p1/');
  });

  it('returns 404 to an admin for a project that does not exist', async () => {
    expect((await call('DELETE /projects/{projectId}', { projectId: 'nope' }, { claims: ADMIN })).statusCode).toBe(404);
  });
});
