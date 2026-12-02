import type {
  APIGatewayProxyEventV2WithJWTAuthorizer,
  APIGatewayProxyStructuredResultV2,
} from 'aws-lambda';
import { routeKey, routes, type RouteName } from '@tracks/shared';
import type { z } from 'zod';
import { callerFrom, type Caller } from './caller.ts';
import { errorResponse, HttpError, json } from './http.ts';
import { s3Media } from './media.ts';
import { createProject, getMe, getProject, listAllProjects, listMyProjects } from './projects.ts';
import { dynamoStore } from './store.ts';
import { createFile, getFile } from './files.ts';
import { createFolder, deleteFolder, getTree, moveItems, updateFile, updateFolder } from './folders.ts';
import { createComment, deleteComment, listComments, updateComment } from './comments.ts';
import { downloadVersion, streamVersion } from './delivery.ts';
import { cognitoDirectory } from './directory.ts';
import { addMember, deleteProject, deleteFile, removeMember, renameProject, updateMember } from './manage.ts';
import type { Deps } from './deps.ts';
import { sesNotifier } from './notifier.ts';
import { cloudFrontSigner } from './signer.ts';
import { abortUpload, completeUpload, refreshUploadParts, startUpload } from './uploads.ts';

type Event = APIGatewayProxyEventV2WithJWTAuthorizer;
type Ctx = Deps & { caller: Caller; body: unknown; params: Params };
type Body<K extends RouteName> = (typeof routes)[K] extends { request: z.ZodType } ? z.infer<(typeof routes)[K]['request']> : never;

/** Path parameters; API Gateway only routes here when the template's are present. */
type Params = { projectId: string; fileId: string; uploadId: string; versionNo: string; userSub: string; folderId: string; commentId: string };

const handlers: { [K in RouteName]: (ctx: Ctx) => Promise<unknown> } = {
  getMe: async ({ caller }) => getMe(caller),
  listMyProjects: ({ store, caller }) => listMyProjects(store, caller),
  listAllProjects: ({ store, caller }) => listAllProjects(store, caller),
  createProject: ({ store, caller, body }) => createProject(store, caller, body as Body<'createProject'>),
  getProject: ({ store, caller, params }) => getProject(store, caller, params.projectId),
  getTree: (ctx) => getTree(ctx, ctx.caller, ctx.params.projectId),
  createFolder: (ctx) => createFolder(ctx, ctx.caller, ctx.params.projectId, ctx.body as Body<'createFolder'>),
  updateFolder: (ctx) =>
    updateFolder(ctx, ctx.caller, ctx.params.projectId, ctx.params.folderId, ctx.body as Body<'updateFolder'>),
  deleteFolder: (ctx) => deleteFolder(ctx, ctx.caller, ctx.params.projectId, ctx.params.folderId),
  updateFile: (ctx) =>
    updateFile(ctx, ctx.caller, ctx.params.projectId, ctx.params.fileId, ctx.body as Body<'updateFile'>),
  moveItems: (ctx) => moveItems(ctx, ctx.caller, ctx.params.projectId, ctx.body as Body<'moveItems'>),
  listComments: (ctx) => listComments(ctx, ctx.caller, ctx.params.projectId, ctx.params.fileId),
  createComment: (ctx) =>
    createComment(ctx, ctx.caller, ctx.params.projectId, ctx.params.fileId, ctx.body as Body<'createComment'>),
  updateComment: (ctx) =>
    updateComment(
      ctx,
      ctx.caller,
      ctx.params.projectId,
      ctx.params.fileId,
      ctx.params.commentId,
      ctx.body as Body<'updateComment'>,
    ),
  deleteComment: (ctx) => deleteComment(ctx, ctx.caller, ctx.params.projectId, ctx.params.fileId, ctx.params.commentId),
  createFile: ({ store, caller, params, body }) =>
    createFile(store, caller, params.projectId, body as Body<'createFile'>),
  getFile: ({ store, caller, params }) => getFile(store, caller, params.projectId, params.fileId),
  startUpload: (ctx) =>
    startUpload(ctx, ctx.caller, ctx.params.projectId, ctx.params.fileId, ctx.body as Body<'startUpload'>),
  refreshUploadParts: (ctx) =>
    refreshUploadParts(
      ctx,
      ctx.caller,
      ctx.params.projectId,
      ctx.params.fileId,
      ctx.params.uploadId,
      ctx.body as Body<'refreshUploadParts'>,
    ),
  completeUpload: (ctx) =>
    completeUpload(
      ctx,
      ctx.caller,
      ctx.params.projectId,
      ctx.params.fileId,
      ctx.params.uploadId,
      ctx.body as Body<'completeUpload'>,
    ),
  abortUpload: (ctx) => abortUpload(ctx, ctx.caller, ctx.params.projectId, ctx.params.fileId, ctx.params.uploadId),
  streamVersion: (ctx) =>
    streamVersion(ctx, ctx.caller, ctx.params.projectId, ctx.params.fileId, ctx.params.versionNo),
  downloadVersion: (ctx) =>
    downloadVersion(ctx, ctx.caller, ctx.params.projectId, ctx.params.fileId, ctx.params.versionNo),
  renameProject: (ctx) => renameProject(ctx, ctx.caller, ctx.params.projectId, ctx.body as Body<'renameProject'>),
  deleteProject: (ctx) => deleteProject(ctx, ctx.caller, ctx.params.projectId),
  addMember: (ctx) => addMember(ctx, ctx.caller, ctx.params.projectId, ctx.body as Body<'addMember'>),
  updateMember: (ctx) =>
    updateMember(ctx, ctx.caller, ctx.params.projectId, ctx.params.userSub, ctx.body as Body<'updateMember'>),
  removeMember: (ctx) => removeMember(ctx, ctx.caller, ctx.params.projectId, ctx.params.userSub),
  deleteFile: (ctx) => deleteFile(ctx, ctx.caller, ctx.params.projectId, ctx.params.fileId),
};

const byRouteKey = new Map(
  (Object.keys(routes) as RouteName[]).map((name) => [routeKey(routes[name]), name]),
);

export function makeHandler(getDeps: () => Deps) {
  return async (event: Event): Promise<APIGatewayProxyStructuredResultV2> => {
    const requestId = event.requestContext.requestId;
    try {
      const name = byRouteKey.get(event.routeKey);
      if (!name) throw new HttpError(404, 'not_found', 'No such route.');
      const route = routes[name];
      const caller = callerFrom(event);
      const body = 'request' in route ? parseBody(event, route.request) : undefined;
      const params = (event.pathParameters ?? {}) as Params;
      const result = await handlers[name]({ ...getDeps(), caller, body, params });
      return route.status === 204 ? { statusCode: 204 } : json(route.status, result);
    } catch (err) {
      if (err instanceof HttpError) return errorResponse(err, requestId);
      console.error(JSON.stringify({ requestId, routeKey: event.routeKey, error: String(err) }));
      return errorResponse(new HttpError(500, 'internal', 'Something went wrong.'), requestId);
    }
  };
}

function parseBody(event: Event, schema: z.ZodType): unknown {
  let raw: unknown;
  try {
    const text = event.isBase64Encoded
      ? Buffer.from(event.body ?? '', 'base64').toString('utf8')
      : (event.body ?? '');
    raw = JSON.parse(text || '{}');
  } catch {
    throw new HttpError(400, 'invalid_json', 'Request body must be JSON.');
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new HttpError(400, 'invalid_request', parsed.error.issues.map((i) => i.message).join('; '));
  }
  return parsed.data;
}

let deps: Deps | undefined;

export const handler = makeHandler(
  () =>
    (deps ??= {
      store: dynamoStore(requiredEnv('TABLE_NAME')),
      media: s3Media(requiredEnv('MEDIA_BUCKET')),
      directory: cognitoDirectory(requiredEnv('USER_POOL_ID')),
      notifier: sesNotifier({ from: requiredEnv('MAIL_FROM'), replyTo: requiredEnv('MAIL_REPLY_TO') }),
      siteHost: requiredEnv('SITE_HOST'),
      signer: cloudFrontSigner({
        host: requiredEnv('MEDIA_HOST'),
        keyPairId: requiredEnv('CF_KEY_PAIR_ID'),
        privateKeyParam: requiredEnv('CF_SIGNING_KEY_PARAM'),
      }),
    }),
);

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}
