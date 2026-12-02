import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import { beforeEach, describe, expect, it } from 'vitest';
import { deps, fakeMedia, memoryStore, type FakeMedia, type MemoryStore } from './fakes.test-helpers.ts';
import { makeHandler } from './handler.ts';

type Claims = Record<string, unknown>;
const OWNER: Claims = { sub: 'owner', token_use: 'id', email: 'o@example.com' };
const MEMBER: Claims = { sub: 'member', token_use: 'id', email: 'm@example.com' };
const STRANGER: Claims = { sub: 'stranger', token_use: 'id', email: 's@example.com' };
const at = '2026-12-01T00:00:00.000Z';

let store: MemoryStore;
let media: FakeMedia;
let handler: ReturnType<typeof makeHandler>;

beforeEach(() => {
  store = memoryStore();
  media = fakeMedia();
  handler = makeHandler(() => deps(store, media));
  store.projects.push({ projectId: 'p1', name: 'Demos', createdBy: 'owner', createdAt: at });
  store.memberships.push(
    { projectId: 'p1', userSub: 'owner', role: 'owner', displayName: 'O', joinedAt: at },
    { projectId: 'p1', userSub: 'member', role: 'member', displayName: 'M', joinedAt: at },
  );
});

function call(routeKey: string, path: Record<string, string>, opts: { body?: unknown; claims?: Claims } = {}) {
  return handler({
    routeKey,
    pathParameters: { projectId: 'p1', ...path },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    isBase64Encoded: false,
    requestContext: { requestId: 'req', authorizer: { jwt: { claims: opts.claims ?? MEMBER, scopes: [] } } },
  } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer);
}
const parse = (res: { body?: string }) => JSON.parse(res.body ?? '{}');

async function folder(name: string, parentId: string | null = null) {
  const res = await call('POST /projects/{projectId}/folders', {}, { body: { name, parentId } });
  expect(res.statusCode).toBe(201);
  return parse(res).folderId as string;
}
async function file(title: string, folderId: string | null = null) {
  const res = await call('POST /projects/{projectId}/files', {}, { body: { title, folderId } });
  expect(res.statusCode).toBe(201);
  return parse(res).fileId as string;
}
const tree = async () => parse(await call('GET /projects/{projectId}/tree', {}));
const parentOf = async (folderId: string) =>
  (await tree()).folders.find((f: { folderId: string }) => f.folderId === folderId).parentId;
const folderOf = async (fileId: string) =>
  (await tree()).files.find((f: { fileId: string }) => f.fileId === fileId).folderId;

describe('folders', () => {
  it('lets a member build a nested tree, listed by name', async () => {
    const songs = await folder('Songs');
    const ballad = await folder('Ballad', songs);
    await folder('Artwork');
    await file('Demo 10', ballad);
    await file('Demo 2', ballad);

    const t = await tree();
    expect(t.folders.map((f: { name: string; parentId: string | null }) => [f.name, f.parentId])).toEqual([
      ['Artwork', null],
      ['Ballad', songs],
      ['Songs', null],
    ]);
    expect(t.files.map((f: { title: string; folderId: string }) => [f.title, f.folderId])).toEqual([
      ['Demo 2', ballad],
      ['Demo 10', ballad],
    ]);
  });

  it('refuses a sibling folder with the same name, ignoring case and spaces', async () => {
    const songs = await folder('Songs');
    const dup = await call('POST /projects/{projectId}/folders', {}, { body: { name: ' songs ' } });
    expect([dup.statusCode, parse(dup).error.code]).toEqual([409, 'name_taken']);
    // Same name elsewhere is fine.
    expect((await call('POST /projects/{projectId}/folders', {}, { body: { name: 'Songs', parentId: songs } })).statusCode).toBe(201);
  });

  it.each([['a/b'], ['  '], ['x'.repeat(81)]])('rejects the name %j', async (name) => {
    expect((await call('POST /projects/{projectId}/folders', {}, { body: { name } })).statusCode).toBe(400);
  });

  it('404s for a parent that does not exist', async () => {
    expect((await call('POST /projects/{projectId}/folders', {}, { body: { name: 'X', parentId: 'nope' } })).statusCode).toBe(404);
    expect((await call('POST /projects/{projectId}/files', {}, { body: { title: 'X', folderId: 'nope' } })).statusCode).toBe(404);
  });

  it('renames and moves a folder, refusing moves into itself or its own subfolders', async () => {
    const a = await folder('A');
    const b = await folder('B', a);
    const c = await folder('C', b);

    const renamed = await call('PATCH /projects/{projectId}/folders/{folderId}', { folderId: b }, { body: { name: 'Bee' } });
    expect(parse(renamed)).toMatchObject({ name: 'Bee', parentId: a });

    for (const to of [a, b, c]) {
      const res = await call('PATCH /projects/{projectId}/folders/{folderId}', { folderId: a }, { body: { parentId: to } });
      expect([to, res.statusCode]).toEqual([to, 409]);
    }
    expect((await call('PATCH /projects/{projectId}/folders/{folderId}', { folderId: c }, { body: { parentId: null } })).statusCode).toBe(200);
    expect(await parentOf(c)).toBeNull();
  });

  it('refuses a move that would clash with a folder already there', async () => {
    await folder('Mixes');
    const inner = await folder('Mixes', await folder('Old'));
    const res = await call('PATCH /projects/{projectId}/folders/{folderId}', { folderId: inner }, { body: { parentId: null } });
    expect([res.statusCode, parse(res).error.code]).toEqual([409, 'name_taken']);
  });
});

describe('moving files', () => {
  it('renames and moves one file, root and back', async () => {
    const songs = await folder('Songs');
    const f = await file('Take');
    const moved = await call('PATCH /projects/{projectId}/files/{fileId}', { fileId: f }, { body: { folderId: songs, title: 'Take 2' } });
    expect(parse(moved)).toMatchObject({ folderId: songs, title: 'Take 2' });
    await call('PATCH /projects/{projectId}/files/{fileId}', { fileId: f }, { body: { folderId: null } });
    expect(await folderOf(f)).toBeNull();
  });

  it('moves several files and folders at once, checking everything first', async () => {
    const dest = await folder('Dest');
    const a = await folder('A');
    const f1 = await file('One');
    const f2 = await file('Two', a);

    const ok = await call('POST /projects/{projectId}/move', {}, { body: { fileIds: [f1, f2], folderIds: [a], toFolderId: dest } });
    expect([ok.statusCode, parse(ok)]).toEqual([200, { moved: 3 }]);
    expect([await folderOf(f1), await folderOf(f2), await parentOf(a)]).toEqual([dest, dest, dest]);

    // Moving Dest into A (now inside Dest) is a cycle: nothing changes, including the file.
    const f3 = await file('Three');
    const bad = await call('POST /projects/{projectId}/move', {}, { body: { fileIds: [f3], folderIds: [dest], toFolderId: a } });
    expect(bad.statusCode).toBe(409);
    expect(await folderOf(f3)).toBeNull();
  });

  it('refuses moving two same-named folders into one place', async () => {
    const x = await folder('Takes', await folder('P'));
    const y = await folder('Takes', await folder('Q'));
    const res = await call('POST /projects/{projectId}/move', {}, { body: { folderIds: [x, y], toFolderId: null } });
    expect(res.statusCode).toBe(409);
  });

  it('rejects an empty move with 400', async () => {
    expect((await call('POST /projects/{projectId}/move', {}, { body: { toFolderId: null } })).statusCode).toBe(400);
  });
});

describe('deleting folders', () => {
  it("is owners only, and removes subfolders, files and media", async () => {
    const top = await folder('Top');
    const sub = await folder('Sub', top);
    const keep = await file('Keep');
    const gone = await file('Gone', sub);
    media.objects.add(`originals/p1/${gone}/1/a.wav`).add(`originals/p1/${keep}/1/b.wav`);

    expect((await call('DELETE /projects/{projectId}/folders/{folderId}', { folderId: top })).statusCode).toBe(403);
    const res = await call('DELETE /projects/{projectId}/folders/{folderId}', { folderId: top }, { claims: OWNER });
    expect(res.statusCode).toBe(204);

    const t = await tree();
    expect(t.folders).toEqual([]);
    expect(t.files.map((f: { fileId: string }) => f.fileId)).toEqual([keep]);
    expect([...media.objects]).toEqual([`originals/p1/${keep}/1/b.wav`]);
  });
});

it.each([
  ['GET /projects/{projectId}/tree', {}, undefined],
  ['POST /projects/{projectId}/folders', {}, { name: 'X' }],
  ['PATCH /projects/{projectId}/folders/{folderId}', { folderId: 'f' }, { name: 'X' }],
  ['DELETE /projects/{projectId}/folders/{folderId}', { folderId: 'f' }, undefined],
  ['PATCH /projects/{projectId}/files/{fileId}', { fileId: 'f' }, { title: 'X' }],
  ['POST /projects/{projectId}/move', {}, { fileIds: ['f'], toFolderId: null }],
] as const)('%s: 403 for a non-member', async (routeKey, path, body) => {
  expect((await call(routeKey, path, { body, claims: STRANGER })).statusCode).toBe(403);
});

describe('active version', () => {
  async function fileWithVersions(createdBy = 'member') {
    const fileId = await file('Song');
    const f = store.files.find((x) => x.fileId === fileId)!;
    f.createdBy = createdBy;
    f.latestVersion = 2;
    for (const [n, status] of [[1, 'ready'], [2, 'ready'], [3, 'uploading'], [4, 'failed']] as const) {
      store.versions.push({
        projectId: 'p1', fileId, versionNo: n, s3KeyOriginal: `originals/p1/${fileId}/${n}/a.wav`, fileName: 'a.wav',
        contentType: 'audio/wav', sizeBytes: 1, partCount: 1, status, uploadedBy: createdBy, uploadedByName: '', createdAt: at,
      });
    }
    return fileId;
  }
  const pin = (fileId: string, activeVersion: number | null, claims: Claims = MEMBER) =>
    call('PATCH /projects/{projectId}/files/{fileId}', { fileId }, { body: { activeVersion }, claims });

  it('follows the newest ready version until someone pins one', async () => {
    const fileId = await fileWithVersions();
    const before = (await tree()).files.find((f: { fileId: string }) => f.fileId === fileId);
    expect(before).toMatchObject({ activeVersion: 2, activeVersionPinned: false });

    expect(parse(await pin(fileId, 1))).toMatchObject({ activeVersion: 1, activeVersionPinned: true });
    expect(parse(await pin(fileId, null))).toMatchObject({ activeVersion: 2, activeVersionPinned: false });
  });

  it('lets the creator or an owner pin, not other members', async () => {
    const fileId = await fileWithVersions('owner');
    expect((await pin(fileId, 1, MEMBER)).statusCode).toBe(403);
    expect((await pin(fileId, 1, OWNER)).statusCode).toBe(200);
  });

  it.each([
    [3, 409],
    [4, 409],
    [9, 404],
  ])('refuses pinning version %i (%i)', async (n, status) => {
    const fileId = await fileWithVersions();
    expect((await pin(fileId, n)).statusCode).toBe(status);
  });
});
