// Route registry: the one place an API route is declared. The Lambda
// router dispatches on `routeKey`, 40-api.yaml declares the same keys, and
// services/openapi builds openapi.json from this list.

import type { z } from 'zod';
import * as s from './schemas.ts';

export type RouteDef = {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  path: string;
  operationId: string;
  summary: string;
  request?: z.ZodType;
  /** Omitted for 204 No Content. */
  response?: z.ZodType;
  status: 200 | 201 | 204;
};

export const routes = {
  getMe: {
    method: 'GET',
    path: '/me',
    operationId: 'getMe',
    summary: "The caller's profile, including whether they're a platform admin",
    response: s.Me,
    status: 200,
  },
  listMyProjects: {
    method: 'GET',
    path: '/me/projects',
    operationId: 'listMyProjects',
    summary: "List the caller's projects",
    response: s.ListMyProjectsResponse,
    status: 200,
  },
  listAllProjects: {
    method: 'GET',
    path: '/admin/projects',
    operationId: 'listAllProjects',
    summary: 'List every project, with member counts (admins only)',
    response: s.ListAllProjectsResponse,
    status: 200,
  },
  createProject: {
    method: 'POST',
    path: '/projects',
    operationId: 'createProject',
    summary: 'Create a project; the admin creating it becomes its owner (admins only)',
    request: s.CreateProjectRequest,
    response: s.CreateProjectResponse,
    status: 201,
  },
  getProject: {
    method: 'GET',
    path: '/projects/{projectId}',
    operationId: 'getProject',
    summary: 'Project details and members',
    response: s.ProjectDetail,
    status: 200,
  },
  getTree: {
    method: 'GET',
    path: '/projects/{projectId}/tree',
    operationId: 'getTree',
    summary: 'Every folder and file in the project, with their parents',
    response: s.ProjectTree,
    status: 200,
  },
  createFolder: {
    method: 'POST',
    path: '/projects/{projectId}/folders',
    operationId: 'createFolder',
    summary: 'Create a folder (members); names are unique among sibling folders',
    request: s.CreateFolderRequest,
    response: s.Folder,
    status: 201,
  },
  updateFolder: {
    method: 'PATCH',
    path: '/projects/{projectId}/folders/{folderId}',
    operationId: 'updateFolder',
    summary: 'Rename and/or move a folder (members)',
    request: s.UpdateFolderRequest,
    response: s.Folder,
    status: 200,
  },
  deleteFolder: {
    method: 'DELETE',
    path: '/projects/{projectId}/folders/{folderId}',
    operationId: 'deleteFolder',
    summary: 'Delete a folder and everything in it, media included (owners)',
    status: 204,
  },
  updateFile: {
    method: 'PATCH',
    path: '/projects/{projectId}/files/{fileId}',
    operationId: 'updateFile',
    summary: 'Rename and/or move a file (members)',
    request: s.UpdateFileRequest,
    response: s.FileSummary,
    status: 200,
  },
  moveItems: {
    method: 'POST',
    path: '/projects/{projectId}/move',
    operationId: 'moveItems',
    summary: 'Move several files and folders into one folder (members)',
    request: s.MoveItemsRequest,
    response: s.MoveItemsResponse,
    status: 200,
  },
  createFile: {
    method: 'POST',
    path: '/projects/{projectId}/files',
    operationId: 'createFile',
    summary: 'Create a file record (no versions yet)',
    request: s.CreateFileRequest,
    response: s.FileSummary,
    status: 201,
  },
  getFile: {
    method: 'GET',
    path: '/projects/{projectId}/files/{fileId}',
    operationId: 'getFile',
    summary: 'A file with its versions, newest first',
    response: s.FileDetail,
    status: 200,
  },
  startUpload: {
    method: 'POST',
    path: '/projects/{projectId}/files/{fileId}/uploads',
    operationId: 'startUpload',
    summary: 'Start a multipart upload for a new version; returns presigned part URLs',
    request: s.StartUploadRequest,
    response: s.StartUploadResponse,
    status: 201,
  },
  refreshUploadParts: {
    method: 'POST',
    path: '/projects/{projectId}/files/{fileId}/uploads/{uploadId}/parts',
    operationId: 'refreshUploadParts',
    summary: 'Fresh presigned URLs for parts whose URLs expired',
    request: s.RefreshUploadPartsRequest,
    response: s.RefreshUploadPartsResponse,
    status: 200,
  },
  completeUpload: {
    method: 'POST',
    path: '/projects/{projectId}/files/{fileId}/uploads/{uploadId}/complete',
    operationId: 'completeUpload',
    summary: 'Complete the multipart upload with part ETags; the version moves to processing',
    request: s.CompleteUploadRequest,
    response: s.Version,
    status: 200,
  },
  abortUpload: {
    method: 'DELETE',
    path: '/projects/{projectId}/files/{fileId}/uploads/{uploadId}',
    operationId: 'abortUpload',
    summary: 'Cancel an upload in progress and discard its version',
    status: 204,
  },
  streamVersion: {
    method: 'GET',
    path: '/projects/{projectId}/files/{fileId}/versions/{versionNo}/stream',
    operationId: 'streamVersion',
    summary: 'A short-lived signed URL to play a version',
    response: s.StreamUrlResponse,
    status: 200,
  },
  downloadVersion: {
    method: 'GET',
    path: '/projects/{projectId}/files/{fileId}/versions/{versionNo}/download',
    operationId: 'downloadVersion',
    summary: "A short-lived signed URL that downloads a version's original file",
    response: s.DownloadUrlResponse,
    status: 200,
  },
  renameProject: {
    method: 'PATCH',
    path: '/projects/{projectId}',
    operationId: 'renameProject',
    summary: 'Rename a project (owners)',
    request: s.RenameProjectRequest,
    response: s.RenameProjectResponse,
    status: 200,
  },
  deleteProject: {
    method: 'DELETE',
    path: '/projects/{projectId}',
    operationId: 'deleteProject',
    summary: 'Delete a project with its memberships, files and media (admins only)',
    status: 204,
  },
  addMember: {
    method: 'POST',
    path: '/projects/{projectId}/members',
    operationId: 'addMember',
    summary: 'Add someone by email (owners); invites them to Tracks if they have no account',
    request: s.AddMemberRequest,
    response: s.AddMemberResponse,
    status: 201,
  },
  updateMember: {
    method: 'PATCH',
    path: '/projects/{projectId}/members/{userSub}',
    operationId: 'updateMember',
    summary: "Change a member's role (owners); a project keeps at least one owner",
    request: s.UpdateMemberRequest,
    response: s.ProjectMember,
    status: 200,
  },
  removeMember: {
    method: 'DELETE',
    path: '/projects/{projectId}/members/{userSub}',
    operationId: 'removeMember',
    summary: 'Remove a member (owners); a project keeps at least one owner',
    status: 204,
  },
  deleteFile: {
    method: 'DELETE',
    path: '/projects/{projectId}/files/{fileId}',
    operationId: 'deleteFile',
    summary: 'Delete a file with its versions and media (owners, or whoever created the file)',
    status: 204,
  },
  listComments: {
    method: 'GET',
    path: '/projects/{projectId}/files/{fileId}/comments',
    operationId: 'listComments',
    summary: "A file's comments on every version, oldest first",
    response: s.ListCommentsResponse,
    status: 200,
  },
  createComment: {
    method: 'POST',
    path: '/projects/{projectId}/files/{fileId}/comments',
    operationId: 'createComment',
    summary: 'Comment on a version (optionally at a time) or reply to a thread; emails mentioned members',
    request: s.CreateCommentRequest,
    response: s.Comment,
    status: 201,
  },
  updateComment: {
    method: 'PATCH',
    path: '/projects/{projectId}/files/{fileId}/comments/{commentId}',
    operationId: 'updateComment',
    summary: 'Edit your own comment',
    request: s.UpdateCommentRequest,
    response: s.Comment,
    status: 200,
  },
  deleteComment: {
    method: 'DELETE',
    path: '/projects/{projectId}/files/{fileId}/comments/{commentId}',
    operationId: 'deleteComment',
    summary: 'Delete a comment (its author or an owner)',
    status: 204,
  },
} as const satisfies Record<string, RouteDef>;

export type RouteName = keyof typeof routes;

export function routeKey(route: RouteDef): string {
  return `${route.method} ${route.path}`;
}
