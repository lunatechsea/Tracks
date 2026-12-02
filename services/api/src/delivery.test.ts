import { generateKeyPairSync, createVerify } from 'node:crypto';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import type { SSMClient } from '@aws-sdk/client-ssm';
import { beforeEach, describe, expect, it } from 'vitest';
import { attachment } from './delivery.ts';
import { deps, memoryStore, type MemoryStore } from './fakes.test-helpers.ts';
import { makeHandler } from './handler.ts';
import { cloudFrontSigner } from './signer.ts';
import type { VersionItem } from './store.ts';

type Claims = Record<string, unknown>;
const MEMBER: Claims = { sub: 'member', token_use: 'id', email: 'm@example.com' };
const STRANGER: Claims = { sub: 'stranger', token_use: 'id', email: 's@example.com' };
const at = '2026-12-01T00:00:00.000Z';

let store: MemoryStore;
let handler: ReturnType<typeof makeHandler>;

function version(n: number, over: Partial<VersionItem> = {}): VersionItem {
  return {
    projectId: 'p1',
    fileId: 't1',
    versionNo: n,
    s3KeyOriginal: `originals/p1/t1/${n}/take.wav`,
    fileName: 'Take \u00fcn\u00f6 "final".wav',
    contentType: 'audio/wav',
    sizeBytes: 10,
    partCount: 1,
    status: 'processing',
    uploadedBy: 'member',
    uploadedByName: 'm',
    createdAt: at,
    ...over,
  };
}

beforeEach(() => {
  store = memoryStore();
  handler = makeHandler(() => deps(store));
  store.projects.push({ projectId: 'p1', name: 'Demos', createdBy: 'member', createdAt: at });
  store.memberships.push({ projectId: 'p1', userSub: 'member', role: 'member', displayName: 'm', joinedAt: at });
  store.files.push({
    projectId: 'p1',
    fileId: 't1',
    folderId: null,
    title: 'Song',
    notes: '',
    createdBy: 'member',
    createdByName: 'm',
    createdAt: at,
    updatedAt: at,
    versionCount: 5,
    latestVersion: null, pinnedVersion: null, commentCount: 0,
  });
  store.versions.push(
    version(1),
    version(2, { status: 'ready', s3KeyPreview: 'previews/p1/t1/2/preview.m4a' }),
    version(3, { contentType: 'audio/aiff', s3KeyOriginal: 'originals/p1/t1/3/take.aiff' }),
    version(4, { status: 'uploading', uploadId: 'u' }),
    version(5, { status: 'failed' }),
  );
});

function get(kind: 'stream' | 'download', versionNo: string, claims: Claims = MEMBER) {
  return handler({
    routeKey: `GET /projects/{projectId}/files/{fileId}/versions/{versionNo}/${kind}`,
    pathParameters: { projectId: 'p1', fileId: 't1', versionNo },
    isBase64Encoded: false,
    requestContext: { requestId: 'req', authorizer: { jwt: { claims, scopes: [] } } },
  } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer);
}
const parse = (res: { body?: string }) => JSON.parse(res.body ?? '{}');

describe('stream', () => {
  it('plays the preview once there is one', async () => {
    const res = parse(await get('stream', '2'));
    expect(res).toMatchObject({ source: 'preview', contentType: 'audio/mp4' });
    expect(res.url).toContain('previews/p1/t1/2/preview.m4a');
  });

  it('plays a browser-playable original before processing', async () => {
    const res = parse(await get('stream', '1'));
    expect(res).toMatchObject({ source: 'original', contentType: 'audio/wav' });
    expect(res.url).toContain('originals/p1/t1/1/take.wav');
  });

  it('expires in 15 minutes', async () => {
    const before = Date.now();
    const res = parse(await get('stream', '1'));
    const ttl = Date.parse(res.expiresAt) - before;
    expect(ttl).toBeGreaterThan(14 * 60 * 1000);
    expect(ttl).toBeLessThanOrEqual(15 * 60 * 1000 + 1000);
  });

  it.each([
    ['an AIFF original without a preview', '3'],
    ['a failed version', '5'],
  ])('refuses %s with 409', async (_label, n) => {
    const res = await get('stream', n);
    expect(res.statusCode).toBe(409);
    expect(parse(res).error.code).toBe('not_playable');
  });
});

describe('download', () => {
  it('signs the original with an attachment disposition', async () => {
    const res = parse(await get('download', '3'));
    const url = new URL(res.url);
    expect(url.pathname).toBe('/originals/p1/t1/3/take.aiff');
    expect(url.searchParams.get('response-content-disposition')).toBe(attachment('Take \u00fcn\u00f6 "final".wav'));
    expect(res.fileName).toBe('Take \u00fcn\u00f6 "final".wav');
  });

  it('encodes non-ASCII names for Content-Disposition', () => {
    expect(attachment('Take \u00fcn\u00f6 "final".wav')).toBe(
      `attachment; filename="Take _n_ _final_.wav"; filename*=UTF-8''Take%20%C3%BCn%C3%B6%20%22final%22.wav`,
    );
  });
});

describe('both routes', () => {
  it.each(['stream', 'download'] as const)('%s: 404 for uploading, missing or malformed versions', async (kind) => {
    for (const n of ['4', '99', '0', '1.5', 'abc']) {
      expect([n, (await get(kind, n)).statusCode]).toEqual([n, 404]);
    }
  });

  it.each(['stream', 'download'] as const)('%s: 403 for a non-member', async (kind) => {
    expect((await get(kind, '1', STRANGER)).statusCode).toBe(403);
  });
});

describe('cloudFrontSigner', () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs1', format: 'pem' }).toString();

  it('signs a canned-policy URL that verifies against the public key, query included', async () => {
    let calls = 0;
    const ssm = {
      send: async () => {
        calls++;
        return { Parameter: { Value: pem } };
      },
    } as unknown as SSMClient;
    const signer = cloudFrontSigner({ host: 'media.example', keyPairId: 'KID', privateKeyParam: '/k', ssm });
    const expires = new Date('2030-01-01T00:00:00Z');

    const signed = new URL(
      await signer.sign('originals/p/t/1/a b.wav', expires, { 'response-content-disposition': 'attachment' }),
    );
    await signer.sign('x', expires);
    expect(calls).toBe(1); // key cached

    expect(signed.searchParams.get('Key-Pair-Id')).toBe('KID');
    const epoch = Math.floor(expires.getTime() / 1000);
    expect(signed.searchParams.get('Expires')).toBe(String(epoch));

    const resource = `https://media.example/originals/p/t/1/a%20b.wav?response-content-disposition=attachment`;
    const policy = JSON.stringify({
      Statement: [{ Resource: resource, Condition: { DateLessThan: { 'AWS:EpochTime': epoch } } }],
    });
    // CloudFront's URL-safe base64: + -> -, = -> _, / -> ~
    const sig = Buffer.from(
      signed.searchParams.get('Signature')!.replace(/-/g, '+').replace(/_/g, '=').replace(/~/g, '/'),
      'base64',
    );
    expect(createVerify('RSA-SHA1').update(policy).verify(publicKey, sig)).toBe(true);
  });
});
