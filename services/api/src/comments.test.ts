import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import { beforeEach, describe, expect, it } from 'vitest';
import { mentionContent } from './notifier.ts';
import { deps, fakeDirectory, fakeMedia, fakeNotifier, memoryStore, type MemoryStore } from './fakes.test-helpers.ts';
import { makeHandler } from './handler.ts';

type Claims = Record<string, unknown>;
const OWNER: Claims = { sub: 'owner', token_use: 'id', email: 'o@example.com', name: 'Olive' };
const MEMBER: Claims = { sub: 'member', token_use: 'id', email: 'm@example.com', name: 'Max' };
const OTHER: Claims = { sub: 'member-2', token_use: 'id', email: 'n@example.com', name: 'Nia' };
const STRANGER: Claims = { sub: 'stranger', token_use: 'id', email: 's@example.com' };
const at = '2026-12-01T00:00:00.000Z';

let store: MemoryStore;
let notifier: ReturnType<typeof fakeNotifier>;
let handler: ReturnType<typeof makeHandler>;

beforeEach(() => {
  store = memoryStore();
  notifier = fakeNotifier();
  // member-2 has no email on their membership; it's looked up by sub.
  const directory = fakeDirectory({ 'n@example.com': { sub: 'member-2', email: 'n@example.com', name: 'Nia' } });
  handler = makeHandler(() => deps(store, fakeMedia(), undefined, directory, notifier));
  store.projects.push({ projectId: 'p1', name: 'Demos', createdBy: 'owner', createdAt: at });
  store.memberships.push(
    { projectId: 'p1', userSub: 'owner', role: 'owner', displayName: 'Olive', email: 'o@example.com', joinedAt: at },
    { projectId: 'p1', userSub: 'member', role: 'member', displayName: 'Max', email: 'm@example.com', joinedAt: at },
    { projectId: 'p1', userSub: 'member-2', role: 'member', displayName: 'Nia', joinedAt: at },
  );
  store.files.push({
    projectId: 'p1', fileId: 'f1', folderId: null, title: 'Anthem', notes: '', createdBy: 'member', createdByName: 'Max',
    createdAt: at, updatedAt: at, versionCount: 2, latestVersion: 2, pinnedVersion: null, commentCount: 0,
  });
  for (const [n, status] of [[1, 'ready'], [2, 'ready'], [3, 'uploading']] as const) {
    store.versions.push({
      projectId: 'p1', fileId: 'f1', versionNo: n, s3KeyOriginal: `originals/p1/f1/${n}/a.wav`, fileName: 'a.wav',
      contentType: 'audio/wav', sizeBytes: 1, partCount: 1, status, uploadedBy: 'member', uploadedByName: 'Max',
      createdAt: at, durationSec: 180,
    });
  }
});

const F = { projectId: 'p1', fileId: 'f1' };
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
const post = (body: unknown, claims: Claims = MEMBER) =>
  call('POST /projects/{projectId}/files/{fileId}/comments', F, { body, claims });
const list = async () => parse(await call('GET /projects/{projectId}/files/{fileId}/comments', F)).comments;
const count = () => store.files[0]!.commentCount;
const C = (commentId: string) => ({ ...F, commentId });

describe('comments', () => {
  it('posts a timestamped comment and a reply, which inherits the version and drops the time', async () => {
    const top = await post({ versionNo: 1, atSec: 42.37, body: '  Love the bridge  ' });
    expect(top.statusCode).toBe(201);
    const c = parse(top);
    expect(c).toMatchObject({ versionNo: 1, atSec: 42.4, body: 'Love the bridge', authorName: 'Max', parentId: null });

    const reply = parse(await post({ versionNo: 2, atSec: 10, parentId: c.commentId, body: 'Agreed' }, OTHER));
    expect(reply).toMatchObject({ versionNo: 1, atSec: null, parentId: c.commentId, authorName: 'Nia' });

    expect((await list()).map((x: { body: string }) => x.body)).toEqual(['Love the bridge', 'Agreed']);
    expect(count()).toBe(2);
  });

  it('shows the count on the file', async () => {
    await post({ versionNo: 2, body: 'One' });
    const tree = parse(await call('GET /projects/{projectId}/tree', { projectId: 'p1' }));
    expect(tree.files[0].commentCount).toBe(1);
  });

  it.each([
    ['an uploading version', { versionNo: 3, body: 'x' }, 404],
    ['a missing version', { versionNo: 9, body: 'x' }, 404],
    ['a time past the end', { versionNo: 1, atSec: 500, body: 'x' }, 400],
    ['an empty body', { versionNo: 1, body: '   ' }, 400],
    ['a reply to a missing thread', { versionNo: 1, parentId: 'nope', body: 'x' }, 404],
  ])('refuses %s', async (_label, body, status) => {
    expect((await post(body)).statusCode).toBe(status);
    expect(count()).toBe(0);
  });

  it('refuses a reply to a reply', async () => {
    const top = parse(await post({ versionNo: 1, body: 'a' }));
    const reply = parse(await post({ versionNo: 1, parentId: top.commentId, body: 'b' }));
    expect((await post({ versionNo: 1, parentId: reply.commentId, body: 'c' })).statusCode).toBe(400);
  });

  it('lets only the author edit', async () => {
    const c = parse(await post({ versionNo: 1, body: 'tpyo' }));
    const path = C(c.commentId);
    expect((await call('PATCH /projects/{projectId}/files/{fileId}/comments/{commentId}', path, { body: { body: 'x' }, claims: OWNER })).statusCode).toBe(403);
    const ok = await call('PATCH /projects/{projectId}/files/{fileId}/comments/{commentId}', path, { body: { body: 'typo' } });
    expect(parse(ok)).toMatchObject({ body: 'typo', editedAt: expect.any(String) });
  });

  it('lets the author or an owner delete, not other members', async () => {
    const c = parse(await post({ versionNo: 1, body: 'mine' }));
    const del = (claims: Claims) => call('DELETE /projects/{projectId}/files/{fileId}/comments/{commentId}', C(c.commentId), { claims });
    expect((await del(OTHER)).statusCode).toBe(403);
    expect((await del(OWNER)).statusCode).toBe(204);
    expect(await list()).toEqual([]);
    expect(count()).toBe(0);
  });

  it('blanks a thread starter that has replies, and removes it with its last reply', async () => {
    const top = parse(await post({ versionNo: 1, atSec: 5, body: 'start' }));
    const reply = parse(await post({ versionNo: 1, parentId: top.commentId, body: 'reply' }, OTHER));
    await call('DELETE /projects/{projectId}/files/{fileId}/comments/{commentId}', C(top.commentId));
    let all = await list();
    expect(all[0]).toMatchObject({ commentId: top.commentId, deleted: true, body: '' });
    expect(count()).toBe(1);

    await call('DELETE /projects/{projectId}/files/{fileId}/comments/{commentId}', C(reply.commentId), { claims: OTHER });
    all = await list();
    expect(all).toEqual([]);
    expect(count()).toBe(0);
  });

  it("doesn't let anyone reply to or edit a deleted comment", async () => {
    const top = parse(await post({ versionNo: 1, body: 'start' }));
    await post({ versionNo: 1, parentId: top.commentId, body: 'reply' });
    await call('DELETE /projects/{projectId}/files/{fileId}/comments/{commentId}', C(top.commentId));
    expect((await post({ versionNo: 1, parentId: top.commentId, body: 'late' })).statusCode).toBe(404);
    expect((await call('PATCH /projects/{projectId}/files/{fileId}/comments/{commentId}', C(top.commentId), { body: { body: 'x' } })).statusCode).toBe(404);
  });

  it('deletes comments with their file', async () => {
    await post({ versionNo: 1, body: 'x' });
    await call('DELETE /projects/{projectId}/files/{fileId}', F, { claims: OWNER });
    expect(store.comments).toEqual([]);
  });

  it('gives a non-member 403 on every comment route', async () => {
    const c = parse(await post({ versionNo: 1, body: 'x' }));
    for (const [rk, path, body] of [
      ['GET /projects/{projectId}/files/{fileId}/comments', F, undefined],
      ['POST /projects/{projectId}/files/{fileId}/comments', F, { versionNo: 1, body: 'x' }],
      ['PATCH /projects/{projectId}/files/{fileId}/comments/{commentId}', C(c.commentId), { body: 'x' }],
      ['DELETE /projects/{projectId}/files/{fileId}/comments/{commentId}', C(c.commentId), undefined],
    ] as const) {
      expect([rk, (await call(rk, path, { body, claims: STRANGER })).statusCode]).toEqual([rk, 403]);
    }
  });
});

describe('mentions', () => {
  it('emails mentioned members only, never the author or outsiders, looking up missing emails', async () => {
    const c = parse(
      await post({ versionNo: 2, atSec: 75, body: '@Olive @Nia listen here', mentions: ['owner', 'member-2', 'member', 'stranger', 'owner'] }),
    );
    expect(c.mentions.sort()).toEqual(['member-2', 'owner']);
    expect(notifier.sent.map((m) => m.to).sort()).toEqual(['n@example.com', 'o@example.com']);
    expect(notifier.sent[0]).toMatchObject({
      authorName: 'Max',
      fileTitle: 'Anthem',
      projectName: 'Demos',
      versionNo: 2,
      atSec: 75,
      link: `https://tracks.example/file?project=p1&id=f1&v=2&c=${c.commentId}`,
    });
  });

  it('still saves the comment when sending fails', async () => {
    handler = makeHandler(() =>
      deps(store, fakeMedia(), undefined, fakeDirectory(), { mention: () => Promise.reject(new Error('SES down')) }),
    );
    const res = await post({ versionNo: 1, body: 'hi', mentions: ['owner'] });
    expect(res.statusCode).toBe(201);
    expect(count()).toBe(1);
  });

  it('escapes HTML in the email', () => {
    const { html, subject } = mentionContent({
      to: 'x', recipientName: 'X', authorName: 'Max <b>', fileTitle: 'Anthem', projectName: 'Demos',
      versionNo: 1, atSec: 61, body: '<script>alert(1)</script>', link: 'https://t/x?a=1&b=2',
    });
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('at 1:01');
    expect(subject).toBe('Max <b> mentioned you on Anthem');
  });
});
