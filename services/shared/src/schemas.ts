// Request and response schemas. These are the API contract: the Lambda
// validates against them and services/openapi emits openapi.json from them.

import { z } from 'zod';

export const ApiError = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    requestId: z.string(),
  }),
});

export const ProjectRole = z.enum(['owner', 'member']);

export const Me = z.object({
  sub: z.string(),
  email: z.string(),
  name: z.string(),
  isAdmin: z.boolean(),
});

export const MyProject = z.object({
  projectId: z.string(),
  name: z.string(),
  role: ProjectRole,
  joinedAt: z.iso.datetime(),
});

export const ListMyProjectsResponse = z.object({
  projects: z.array(MyProject),
});

export const CreateProjectRequest = z.object({
  name: z.string().trim().min(1).max(80),
});

export const CreateProjectResponse = z.object({
  projectId: z.string(),
  name: z.string(),
  role: ProjectRole,
  createdAt: z.iso.datetime(),
});

export const AdminProject = z.object({
  projectId: z.string(),
  name: z.string(),
  createdAt: z.iso.datetime(),
  memberCount: z.number().int(),
});

export const ListAllProjectsResponse = z.object({
  projects: z.array(AdminProject),
});

export type ProjectRole = z.infer<typeof ProjectRole>;
export type Me = z.infer<typeof Me>;
export type AdminProject = z.infer<typeof AdminProject>;
export type ListAllProjectsResponse = z.infer<typeof ListAllProjectsResponse>;
export type MyProject = z.infer<typeof MyProject>;
export type ListMyProjectsResponse = z.infer<typeof ListMyProjectsResponse>;
export type CreateProjectRequest = z.infer<typeof CreateProjectRequest>;
export type CreateProjectResponse = z.infer<typeof CreateProjectResponse>;

// -- Projects, files and uploads ---------------------------------------

export const ProjectMember = z.object({
  userSub: z.string(),
  displayName: z.string(),
  /** Empty for older memberships. */
  email: z.string(),
  role: ProjectRole,
  joinedAt: z.iso.datetime(),
});

export const ProjectDetail = z.object({
  projectId: z.string(),
  name: z.string(),
  createdAt: z.iso.datetime(),
  /** The caller's effective role; admins act as owners. */
  role: ProjectRole,
  /** False when an admin is viewing a project they don't belong to. */
  isMember: z.boolean(),
  members: z.array(ProjectMember),
});

export const FileSummary = z.object({
  fileId: z.string(),
  /** The folder it's in; null at the project root. */
  folderId: z.string().nullable(),
  title: z.string(),
  notes: z.string(),
  createdBy: z.string(),
  createdByName: z.string(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  /** Versions started so far; numbers can skip when an upload is cancelled. */
  versionCount: z.number().int(),
  /** Highest version that's ready to play, or null. Set by the processor. */
  latestVersion: z.number().int().nullable(),
  /** The version that plays by default: the pinned one, else latestVersion. */
  activeVersion: z.number().int().nullable(),
  /** True when someone chose activeVersion rather than it following the newest. */
  activeVersionPinned: z.boolean(),
  /** Comments on any version, not counting deleted ones. */
  commentCount: z.number().int(),
});

export const CreateFileRequest = z.object({
  title: z.string().trim().min(1).max(120),
  notes: z.string().trim().max(2000).optional(),
  /** Folder to create it in; omit or null for the project root. */
  folderId: z.string().nullable().optional(),
});

export const VersionStatus = z.enum(['uploading', 'processing', 'ready', 'failed']);

export const Version = z.object({
  versionNo: z.number().int(),
  fileName: z.string(),
  contentType: z.string(),
  sizeBytes: z.number().int(),
  status: VersionStatus,
  uploadedBy: z.string(),
  uploadedByName: z.string(),
  createdAt: z.iso.datetime(),
  /** Seconds, once processing has probed the file. */
  durationSec: z.number().nullable(),
  /** Present while status is uploading; used to complete, refresh or cancel. */
  uploadId: z.string().optional(),
});

export const FileDetail = FileSummary.extend({
  /** Newest first. */
  versions: z.array(Version),
});

export const MAX_UPLOAD_BYTES = 5 * 1024 ** 3;
export const PART_SIZE_BYTES = 16 * 1024 ** 2;

export const StartUploadRequest = z.object({
  fileName: z.string().trim().min(1).max(200),
  sizeBytes: z.number().int().min(1).max(MAX_UPLOAD_BYTES),
});

export const UploadPartUrl = z.object({
  partNumber: z.number().int(),
  url: z.string(),
});

export const StartUploadResponse = z.object({
  uploadId: z.string(),
  versionNo: z.number().int(),
  partSize: z.number().int(),
  parts: z.array(UploadPartUrl),
  /** When the part URLs stop working; ask for fresh ones with refreshUploadParts. */
  expiresAt: z.iso.datetime(),
});

export const RefreshUploadPartsRequest = z.object({
  partNumbers: z.array(z.number().int().min(1)).min(1).max(10000),
});

export const RefreshUploadPartsResponse = z.object({
  parts: z.array(UploadPartUrl),
  expiresAt: z.iso.datetime(),
});

export const CompleteUploadRequest = z.object({
  parts: z
    .array(z.object({ partNumber: z.number().int().min(1), etag: z.string().min(1) }))
    .min(1)
    .max(10000),
});

export type ProjectMember = z.infer<typeof ProjectMember>;
export type ProjectDetail = z.infer<typeof ProjectDetail>;
export type FileSummary = z.infer<typeof FileSummary>;
export type CreateFileRequest = z.infer<typeof CreateFileRequest>;
export type VersionStatus = z.infer<typeof VersionStatus>;
export type Version = z.infer<typeof Version>;
export type FileDetail = z.infer<typeof FileDetail>;
export type StartUploadRequest = z.infer<typeof StartUploadRequest>;
export type StartUploadResponse = z.infer<typeof StartUploadResponse>;
export type RefreshUploadPartsRequest = z.infer<typeof RefreshUploadPartsRequest>;
export type RefreshUploadPartsResponse = z.infer<typeof RefreshUploadPartsResponse>;
export type CompleteUploadRequest = z.infer<typeof CompleteUploadRequest>;

// -- Delivery -----------------------------------------------------------

export const StreamUrlResponse = z.object({
  /** CloudFront signed URL; works until expiresAt. */
  url: z.string(),
  expiresAt: z.iso.datetime(),
  /** preview once processing has made one; until then, a browser-playable original. */
  source: z.enum(['preview', 'original']),
  contentType: z.string(),
});

export const DownloadUrlResponse = z.object({
  /** CloudFront signed URL that downloads the original as an attachment. */
  url: z.string(),
  expiresAt: z.iso.datetime(),
  fileName: z.string(),
});

export type StreamUrlResponse = z.infer<typeof StreamUrlResponse>;
export type DownloadUrlResponse = z.infer<typeof DownloadUrlResponse>;

// -- Managing projects --------------------------------------------------

export const RenameProjectRequest = z.object({
  name: z.string().trim().min(1).max(80),
});

export const RenameProjectResponse = z.object({
  projectId: z.string(),
  name: z.string(),
});

export const AddMemberRequest = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .max(254)
    .regex(/^[^@\s]+@[^@\s]+\.[^@\s]+$/, 'Enter a valid email address.'),
  /** Used as the display name when this creates a new account. */
  name: z.string().trim().max(80).optional(),
  role: ProjectRole.default('member'),
});

export const AddMemberResponse = z.object({
  member: ProjectMember,
  /** True when Cognito emailed an invitation (a new account, or one that never signed in). */
  invited: z.boolean(),
});

export const UpdateMemberRequest = z.object({
  role: ProjectRole,
});

export type RenameProjectRequest = z.infer<typeof RenameProjectRequest>;
export type RenameProjectResponse = z.infer<typeof RenameProjectResponse>;
export type AddMemberRequest = z.infer<typeof AddMemberRequest>;
export type AddMemberResponse = z.infer<typeof AddMemberResponse>;
export type UpdateMemberRequest = z.infer<typeof UpdateMemberRequest>;

// -- Folders ------------------------------------------------------------

const FolderName = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .refine((n) => !/[/\\]/.test(n), 'Folder names cannot contain / or \\.');

export const Folder = z.object({
  folderId: z.string(),
  name: z.string(),
  /** The folder it's in; null at the project root. */
  parentId: z.string().nullable(),
  createdBy: z.string(),
  createdAt: z.iso.datetime(),
});

export const ProjectTree = z.object({
  /** Sorted by name. */
  folders: z.array(Folder),
  /** Sorted by title. */
  files: z.array(FileSummary),
});

export const CreateFolderRequest = z.object({
  name: FolderName,
  parentId: z.string().nullable().optional(),
});

export const UpdateFolderRequest = z
  .object({
    name: FolderName.optional(),
    /** Move it; null moves it to the project root. */
    parentId: z.string().nullable().optional(),
  })
  .refine((b) => b.name !== undefined || b.parentId !== undefined, 'Send a new name or parentId.');

export const UpdateFileRequest = z
  .object({
    title: z.string().trim().min(1).max(120).optional(),
    /** Move it; null moves it to the project root. */
    folderId: z.string().nullable().optional(),
    /** Pin the version that plays by default (owners or the file's creator); null follows the newest. */
    activeVersion: z.number().int().min(1).nullable().optional(),
  })
  .refine(
    (b) => b.title !== undefined || b.folderId !== undefined || b.activeVersion !== undefined,
    'Send a new title, folderId or activeVersion.',
  );

export const MoveItemsRequest = z
  .object({
    fileIds: z.array(z.string()).max(100).default([]),
    folderIds: z.array(z.string()).max(100).default([]),
    /** Destination folder; null for the project root. */
    toFolderId: z.string().nullable(),
  })
  .refine((b) => b.fileIds.length + b.folderIds.length > 0, 'Pick at least one file or folder to move.');

export const MoveItemsResponse = z.object({
  moved: z.number().int(),
});

export type Folder = z.infer<typeof Folder>;
export type ProjectTree = z.infer<typeof ProjectTree>;
export type CreateFolderRequest = z.infer<typeof CreateFolderRequest>;
export type UpdateFolderRequest = z.infer<typeof UpdateFolderRequest>;
export type UpdateFileRequest = z.infer<typeof UpdateFileRequest>;
export type MoveItemsRequest = z.infer<typeof MoveItemsRequest>;
export type MoveItemsResponse = z.infer<typeof MoveItemsResponse>;

// -- Comments -----------------------------------------------------------

export const MAX_MENTIONS = 10;

export const Comment = z.object({
  commentId: z.string(),
  versionNo: z.number().int(),
  /** Seconds into the version; null for a general comment (and for replies). */
  atSec: z.number().nullable(),
  /** The thread it replies to; null for a thread's first comment. */
  parentId: z.string().nullable(),
  /** Empty when deleted. */
  body: z.string(),
  authorSub: z.string(),
  authorName: z.string(),
  /** userSubs of mentioned members. */
  mentions: z.array(z.string()),
  createdAt: z.iso.datetime(),
  editedAt: z.iso.datetime().nullable(),
  /** A deleted thread starter that still has replies keeps its place. */
  deleted: z.boolean(),
});

export const ListCommentsResponse = z.object({
  /** Every version's comments, oldest first. */
  comments: z.array(Comment),
});

export const CreateCommentRequest = z.object({
  versionNo: z.number().int().min(1),
  atSec: z.number().min(0).max(86400).nullable().optional(),
  parentId: z.string().nullable().optional(),
  body: z.string().trim().min(1).max(2000),
  mentions: z.array(z.string()).max(MAX_MENTIONS).optional(),
});

export const UpdateCommentRequest = z.object({
  body: z.string().trim().min(1).max(2000),
});

export type Comment = z.infer<typeof Comment>;
export type ListCommentsResponse = z.infer<typeof ListCommentsResponse>;
export type CreateCommentRequest = z.infer<typeof CreateCommentRequest>;
export type UpdateCommentRequest = z.infer<typeof UpdateCommentRequest>;
