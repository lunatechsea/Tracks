// Import an unzipped Boombox Takeout export (or any folder of audio) into a
// Tracks project.
//
//   node services/importer/src/import.ts <env> <dir> --project <id or name> --as <email> [--into "A/B"] [--dry-run]
//
// It acts as the named Tracks member by invoking the deployed API Lambda
// with that user's identity (operator credentials, no password), so
// folders, numbering, uploads and processing follow the app's own rules
// and the files are attributed to them. Subfolders become folders; each
// audio or ZIP file becomes a file with one version. Re-running skips
// files that are already there, so an interrupted import resumes.

import { open, readdir, stat } from 'node:fs/promises';
import { basename, join, resolve as resolvePath } from 'node:path';
import { AdminGetUserCommand, AdminListGroupsForUserCommand, CognitoIdentityProviderClient } from '@aws-sdk/client-cognito-identity-provider';
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { folderName, isJunk, planImport, resolve, type DiskFile, type TreeFile, type TreeFolder } from './plan.ts';

const PART_CONCURRENCY = 4;

type Args = { env: string; dir: string; project: string; as: string; into: string[]; dryRun: boolean };

function parseArgs(argv: string[]): Args {
  const [env, dir, ...rest] = argv;
  const flag = (name: string) => {
    const i = rest.indexOf(name);
    return i >= 0 ? rest[i + 1] : undefined;
  };
  const project = flag('--project');
  const as = flag('--as');
  if (!env || !['prod', 'nonprod'].includes(env) || !dir || !project || !as) {
    console.error('Usage: import.ts <env> <dir> --project <id or name> --as <email> [--into "Folder/Sub"] [--dry-run]');
    process.exit(64);
  }
  const into = (flag('--into') ?? '').split('/').map((s) => s.trim()).filter(Boolean);
  return { env, dir: resolvePath(dir), project, as: as.toLowerCase(), into, dryRun: rest.includes('--dry-run') };
}

async function walk(root: string, path: string[] = []): Promise<DiskFile[]> {
  const out: DiskFile[] = [];
  const entries = await readdir(join(root, ...path), { withFileTypes: true });
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (isJunk(e.name)) continue;
    const abs = join(root, ...path, e.name);
    if (e.isDirectory()) out.push(...(await walk(root, [...path, e.name])));
    else if (e.isFile()) out.push({ path, name: e.name, size: (await stat(abs)).size, abs });
  }
  return out;
}

function mb(bytes: number) {
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const ssm = new SSMClient({});
  const param = async (name: string) =>
    (await ssm.send(new GetParameterCommand({ Name: `/tracks/${args.env}/${name}` }))).Parameter!.Value!;
  const [functionName, poolId] = await Promise.all([param('lambda/api-function-name'), param('cognito/user-pool-id')]);

  // Who the import acts as.
  const cognito = new CognitoIdentityProviderClient({});
  const user = await cognito.send(new AdminGetUserCommand({ UserPoolId: poolId, Username: args.as }));
  const attr = (n: string) => user.UserAttributes?.find((a) => a.Name === n)?.Value ?? '';
  const groups = await cognito.send(new AdminListGroupsForUserCommand({ UserPoolId: poolId, Username: args.as }));
  const claims: Record<string, string> = { sub: attr('sub'), email: attr('email'), name: attr('name'), token_use: 'id' };
  const groupNames = (groups.Groups ?? []).map((g) => g.GroupName).filter(Boolean);
  if (groupNames.length) claims['cognito:groups'] = `[${groupNames.join(' ')}]`;

  const lambda = new LambdaClient({});
  async function call<T>(routeKey: string, pathParameters: Record<string, string>, body?: unknown): Promise<T> {
    const event = {
      version: '2.0',
      routeKey,
      pathParameters,
      headers: {},
      isBase64Encoded: false,
      body: body === undefined ? undefined : JSON.stringify(body),
      requestContext: { requestId: `import-${Date.now()}`, authorizer: { jwt: { claims, scopes: null } } },
    };
    const out = await lambda.send(new InvokeCommand({ FunctionName: functionName, Payload: Buffer.from(JSON.stringify(event)) }));
    const res = JSON.parse(Buffer.from(out.Payload!).toString()) as { statusCode: number; body?: string };
    const parsed = res.body ? JSON.parse(res.body) : undefined;
    if (res.statusCode >= 300) throw new Error(`${routeKey} -> ${res.statusCode}: ${parsed?.error?.message ?? res.body}`);
    return parsed as T;
  }

  // Which project.
  const mine = await call<{ projects: { projectId: string; name: string }[] }>('GET /me/projects', {});
  const project =
    mine.projects.find((p) => p.projectId === args.project) ??
    mine.projects.find((p) => p.name.toLocaleLowerCase() === args.project.toLocaleLowerCase());
  if (!project) throw new Error(`${args.as} isn't a member of a project called or with id "${args.project}".`);
  const P = { projectId: project.projectId };

  const tree = await call<{ folders: TreeFolder[]; files: TreeFile[] }>('GET /projects/{projectId}/tree', P);

  // --into: an existing or new folder path the import goes under.
  let rootId: string | null = null;
  for (const part of args.into) {
    const found = resolve(tree.folders, rootId, [part]);
    if (found !== undefined) rootId = found;
    else if (args.dryRun) {
      console.log(`would create folder ${args.into.join('/')}`);
      rootId = `(new:${part})`;
    } else {
      const f: TreeFolder = await call<TreeFolder>('POST /projects/{projectId}/folders', P, { name: folderName(part), parentId: rootId });
      tree.folders.push(f);
      rootId = f.folderId;
    }
  }

  const disk = await walk(args.dir);
  const plan = planImport(disk, tree, rootId);
  const totalBytes = plan.uploads.reduce((n, u) => n + u.file.size, 0);

  console.log(`Import ${basename(args.dir)} -> "${project.name}"${args.into.length ? ` / ${args.into.join('/')}` : ''} as ${claims.name || claims.email}`);
  console.log(`  ${plan.folders.length} folder(s) to create, ${plan.uploads.length} file(s) to upload (${mb(totalBytes)}),`);
  console.log(`  ${plan.existing.length} already there, ${plan.skipped.length} skipped`);
  for (const f of plan.folders) console.log(`  + folder  ${f.join('/')}`);
  for (const u of plan.uploads) console.log(`  + file    ${[...u.folderPath.map(folderName), u.title].join('/')}  (${mb(u.file.size)})`);
  for (const e of plan.existing) console.log(`  = exists  ${[...e.path, e.name].join('/')}`);
  for (const s of plan.skipped) console.log(`  - skip    ${[...s.file.path, s.file.name].join('/')}: ${s.reason}`);
  if (args.dryRun) return;

  for (const path of plan.folders) {
    const parentId = resolve(tree.folders, rootId, path.slice(0, -1));
    const f = await call<TreeFolder>('POST /projects/{projectId}/folders', P, { name: path.at(-1), parentId });
    tree.folders.push(f);
  }

  let done = 0;
  let failed = 0;
  for (const u of plan.uploads) {
    const label = [...u.folderPath, u.file.name].join('/');
    try {
      const folderId = resolve(tree.folders, rootId, u.folderPath) ?? null;
      const file = await call<{ fileId: string }>('POST /projects/{projectId}/files', P, { title: u.title, folderId });
      const FP = { ...P, fileId: file.fileId };
      try {
        await uploadVersion(call, FP, u.file);
      } catch (err) {
        await call('DELETE /projects/{projectId}/files/{fileId}', FP).catch(() => undefined);
        throw err;
      }
      done++;
      console.log(`  OK: ${label}`);
    } catch (err) {
      failed++;
      console.error(`  ERROR: ${label}: ${err instanceof Error ? err.message : err}`);
    }
  }
  console.log(`OK: uploaded ${done} of ${plan.uploads.length}${failed ? `, ${failed} failed (re-run to retry them)` : ''}. Processing runs in the background.`);
  if (failed) process.exitCode = 1;
}

type Call = <T>(routeKey: string, path: Record<string, string>, body?: unknown) => Promise<T>;

async function uploadVersion(call: Call, FP: Record<string, string>, file: DiskFile) {
  const started = await call<{ uploadId: string; partSize: number; parts: { partNumber: number; url: string }[] }>(
    'POST /projects/{projectId}/files/{fileId}/uploads',
    FP,
    { fileName: file.name, sizeBytes: file.size },
  );
  const path = { ...FP, uploadId: started.uploadId };
  const handle = await open(file.abs, 'r');
  try {
    const etags = new Map<number, string>();
    const queue = [...started.parts];
    await Promise.all(
      Array.from({ length: Math.min(PART_CONCURRENCY, queue.length) }, async () => {
        for (let part = queue.shift(); part; part = queue.shift()) {
          const start = (part.partNumber - 1) * started.partSize;
          const length = Math.min(started.partSize, file.size - start);
          const buf = Buffer.alloc(length);
          await handle.read(buf, 0, length, start);
          for (let attempt = 1; ; attempt++) {
            try {
              const res = await fetch(part.url, { method: 'PUT', body: buf });
              const etag = res.headers.get('etag');
              if (!res.ok || !etag) throw new Error(`part ${part.partNumber}: HTTP ${res.status}`);
              etags.set(part.partNumber, etag);
              break;
            } catch (err) {
              if (attempt >= 4) throw err;
              await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
            }
          }
        }
      }),
    );
    await call('POST /projects/{projectId}/files/{fileId}/uploads/{uploadId}/complete', path, {
      parts: [...etags].map(([partNumber, etag]) => ({ partNumber, etag })),
    });
  } catch (err) {
    await call('DELETE /projects/{projectId}/files/{fileId}/uploads/{uploadId}', path).catch(() => undefined);
    throw err;
  } finally {
    await handle.close();
  }
}

main().catch((err) => {
  console.error(`ERROR: ${err instanceof Error ? err.message : err}`);
  process.exit(1);
});
