import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import { describe, expect, it } from 'vitest';
import { callerFrom, type Caller } from './caller.ts';
import { makeHandler } from './handler.ts';
import { requireAccess, requireAdmin } from './membership.ts';
import { deps, memoryStore } from './fakes.test-helpers.ts';

type Claims = Record<string, unknown>;

const ADMIN: Claims = {
  sub: 'admin-1',
  token_use: 'id',
  email: 'pat@example.com',
  name: 'Pat',
  // The HTTP API JWT authorizer's flattened form of ["admins"].
  'cognito:groups': '[admins]',
};
const USER: Claims = { sub: 'user-2', token_use: 'id', email: 'sam@example.com' };

function event(routeKey: string, opts: { body?: string; claims?: Claims } = {}): APIGatewayProxyEventV2WithJWTAuthorizer {
  const claims = opts.claims ?? ADMIN;
  return {
    routeKey,
    body: opts.body,
    isBase64Encoded: false,
    requestContext: { requestId: 'req-1', authorizer: { jwt: { claims, scopes: [] } } },
  } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer;
}

const parse = (res: { body?: string }) => JSON.parse(res.body ?? '{}');
const create = (name: string, claims: Claims = ADMIN) =>
  event('POST /projects', { body: JSON.stringify({ name }), claims });

describe('handler', () => {
  it('lets an admin create a project as its owner, then lists it', async () => {
    const store = memoryStore();
    const handler = makeHandler(() => deps(store));

    const created = await handler(create('  Demos  '));
    expect(created.statusCode).toBe(201);
    const project = parse(created);
    expect(project).toMatchObject({ name: 'Demos', role: 'owner' });
    expect(store.memberships[0]).toMatchObject({ userSub: 'admin-1', role: 'owner', displayName: 'Pat' });

    const listed = await handler(event('GET /me/projects'));
    expect(listed.statusCode).toBe(200);
    expect(parse(listed).projects).toEqual([
      { projectId: project.projectId, name: 'Demos', role: 'owner', joinedAt: project.createdAt },
    ]);
  });

  it('refuses project creation by a non-admin with 403', async () => {
    const store = memoryStore();
    const res = await makeHandler(() => deps(store))(create('Mine', USER));
    expect(res.statusCode).toBe(403);
    expect(store.projects).toEqual([]);
  });

  it("does not list other users' projects, even ones an admin made", async () => {
    const store = memoryStore();
    const handler = makeHandler(() => deps(store));
    await handler(create('Theirs'));

    const listed = await handler(event('GET /me/projects', { claims: USER }));
    expect(parse(listed).projects).toEqual([]);
  });

  it('lists every project with member counts for an admin', async () => {
    const store = memoryStore();
    const handler = makeHandler(() => deps(store));
    await handler(create('Zeta'));
    await handler(create('Alpha'));

    const res = await handler(event('GET /admin/projects'));
    expect(res.statusCode).toBe(200);
    expect(parse(res).projects.map((p: { name: string; memberCount: number }) => [p.name, p.memberCount])).toEqual([
      ['Alpha', 1],
      ['Zeta', 1],
    ]);
  });

  it('refuses the all-projects list to a non-admin with 403', async () => {
    const res = await makeHandler(() => deps(memoryStore()))(event('GET /admin/projects', { claims: USER }));
    expect(res.statusCode).toBe(403);
  });

  it.each([
    ['an admin', ADMIN, true],
    ['a regular user', USER, false],
  ])('returns /me for %s', async (_label, claims, isAdmin) => {
    const res = await makeHandler(() => deps(memoryStore()))(event('GET /me', { claims }));
    expect(res.statusCode).toBe(200);
    expect(parse(res)).toEqual({ sub: claims.sub, email: claims.email, name: claims.name ?? '', isAdmin });
  });

  it.each([
    ['empty name', JSON.stringify({ name: '   ' }), 'invalid_request'],
    ['missing name', '{}', 'invalid_request'],
    ['not JSON', 'nope', 'invalid_json'],
  ])('rejects %s with 400', async (_label, body, code) => {
    const res = await makeHandler(() => deps(memoryStore()))(event('POST /projects', { body }));
    expect(res.statusCode).toBe(400);
    expect(parse(res).error).toMatchObject({ code, requestId: 'req-1' });
  });

  it('refuses access tokens with 401', async () => {
    const res = await makeHandler(() => deps(memoryStore()))(
      event('GET /me/projects', { claims: { sub: 'user-1', token_use: 'access' } }),
    );
    expect(res.statusCode).toBe(401);
  });

  it('returns 404 for an unknown route', async () => {
    const res = await makeHandler(() => deps(memoryStore()))(event('GET /nope'));
    expect(res.statusCode).toBe(404);
  });

  it('hides internal errors behind a 500', async () => {
    const broken = { ...memoryStore(), listMembershipsForUser: () => Promise.reject(new Error('boom')) };
    const res = await makeHandler(() => deps(broken))(event('GET /me/projects'));
    expect(res.statusCode).toBe(500);
    expect(parse(res).error.message).not.toContain('boom');
  });
});

describe('callerFrom', () => {
  const callerWith = (groups: unknown) =>
    callerFrom(event('GET /me', { claims: { sub: 'u', token_use: 'id', 'cognito:groups': groups } }));

  it.each([
    ['flattened string', '[admins]', true],
    ['flattened with other groups', '[editors admins]', true],
    ['array', ['admins'], true],
    ['another group only', '[editors]', false],
    ['a lookalike name', '[administrators]', false],
    ['no claim', undefined, false],
  ])('reads admin from %s', (_label, groups, isAdmin) => {
    expect(callerWith(groups).isAdmin).toBe(isAdmin);
  });
});

describe('requireAccess', () => {
  const store = memoryStore();
  store.projects.push({ projectId: 'p1', name: 'P1', createdBy: 'owner', createdAt: '2026-01-01T00:00:00Z' });
  store.memberships.push(
    { projectId: 'p1', userSub: 'owner', role: 'owner', displayName: 'O', joinedAt: '2026-01-01T00:00:00Z' },
    { projectId: 'p1', userSub: 'member', role: 'member', displayName: 'M', joinedAt: '2026-01-01T00:00:00Z' },
  );
  const caller = (sub: string, isAdmin = false): Caller => ({ sub, email: '', name: '', displayName: sub, isAdmin });

  it('passes a member with their role', async () => {
    await expect(requireAccess(store, 'p1', caller('member'))).resolves.toEqual({ role: 'member', isMember: true });
  });

  it('rejects a non-member with 403', async () => {
    await expect(requireAccess(store, 'p1', caller('stranger'))).rejects.toMatchObject({ status: 403 });
  });

  it('rejects a non-member with 403 for a project that does not exist', async () => {
    await expect(requireAccess(store, 'nope', caller('stranger'))).rejects.toMatchObject({ status: 403 });
  });

  it('rejects a member when owner is required', async () => {
    await expect(requireAccess(store, 'p1', caller('member'), { role: 'owner' })).rejects.toMatchObject({
      status: 403,
    });
  });

  it('passes an admin who is not a member as an owner', async () => {
    await expect(requireAccess(store, 'p1', caller('admin', true), { role: 'owner' })).resolves.toEqual({
      role: 'owner',
      isMember: false,
    });
  });

  it('gives an admin 404 for a project that does not exist', async () => {
    await expect(requireAccess(store, 'nope', caller('admin', true))).rejects.toMatchObject({ status: 404 });
  });

  it('requireAdmin rejects a non-admin with 403', () => {
    expect(() => requireAdmin(caller('member'))).toThrow(expect.objectContaining({ status: 403 }));
    expect(() => requireAdmin(caller('admin', true))).not.toThrow();
  });
});
