// DynamoDB single-table key helpers.
//
// Every PK/SK/GSI1 string in the codebase comes from here, so the key
// shapes have exactly one implementation.

const VERSION_PAD = 6;

export const keys = {
  project: (projectId: string) => ({ PK: `PROJECT#${projectId}`, SK: 'META' }),

  /** GSI1 attributes on a project's META item, so admins can list every project. */
  projectIndex: (projectId: string) => ({ GSI1PK: 'PROJECTS', GSI1SK: `PROJECT#${projectId}` }),

  membership: (projectId: string, userSub: string) => ({
    PK: `PROJECT#${projectId}`,
    SK: `MEMBER#${userSub}`,
    GSI1PK: `USER#${userSub}`,
    GSI1SK: `PROJECT#${projectId}`,
  }),

  folder: (projectId: string, folderId: string) => ({
    PK: `PROJECT#${projectId}`,
    SK: `FOLDER#${folderId}`,
  }),

  file: (projectId: string, fileId: string) => ({
    PK: `PROJECT#${projectId}`,
    SK: `FILE#${fileId}`,
  }),

  comment: (fileId: string, createdAt: string, commentId: string) => ({
    PK: `FILE#${fileId}`,
    SK: `COMMENT#${createdAt}#${commentId}`,
  }),

  version: (fileId: string, versionNo: number) => ({
    PK: `FILE#${fileId}`,
    SK: `VER#${padVersion(versionNo)}`,
  }),
} as const;

/** S3 object keys in the media bucket. */
export const objectKeys = {
  original: (projectId: string, fileId: string, versionNo: number, fileName: string) =>
    `originals/${projectId}/${fileId}/${versionNo}/${safeFileName(fileName)}`,
  preview: (projectId: string, fileId: string, versionNo: number) =>
    `previews/${projectId}/${fileId}/${versionNo}/preview.m4a`,
} as const;

/**
 * The file name as it appears in an S3 key: letters, digits, dot, dash and
 * underscore only, at most 100 characters, keeping the extension. The
 * original name is stored on the Version item for downloads.
 */
export function safeFileName(fileName: string): string {
  const clean = (part: string) =>
    part
      .normalize('NFKD')
      .replace(/\p{M}+/gu, '') // drop accents: e-acute -> e
      .replace(/[^A-Za-z0-9._-]+/g, '_');
  const name = fileName.trim();
  const ext = /\.([A-Za-z0-9]{1,10})$/.exec(name)?.[1] ?? '';
  const base = clean(ext ? name.slice(0, -(ext.length + 1)) : name)
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 100 - (ext ? ext.length + 1 : 0));
  return (base || 'file') + (ext ? `.${ext}` : '');
}

export const queries = {
  projectsForUser: (userSub: string) => ({ indexName: 'GSI1', GSI1PK: `USER#${userSub}` }),
  projectMembers: (projectId: string) => ({ PK: `PROJECT#${projectId}`, skPrefix: 'MEMBER#' }),
  projectFiles: (projectId: string) => ({ PK: `PROJECT#${projectId}`, skPrefix: 'FILE#' }),
  fileVersions: (fileId: string) => ({ PK: `FILE#${fileId}`, skPrefix: 'VER#' }),
  /** A file's comments, oldest first. */
  fileComments: (fileId: string) => ({ PK: `FILE#${fileId}`, skPrefix: 'COMMENT#' }),
  /** Admins only. */
  allProjects: () => ({ indexName: 'GSI1', GSI1PK: 'PROJECTS' }),
} as const;

export function padVersion(versionNo: number): string {
  if (!Number.isInteger(versionNo) || versionNo < 1 || versionNo >= 10 ** VERSION_PAD) {
    throw new RangeError(`version number out of range: ${versionNo}`);
  }
  return String(versionNo).padStart(VERSION_PAD, '0');
}
