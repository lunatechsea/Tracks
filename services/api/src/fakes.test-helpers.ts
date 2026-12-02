
import type { Media } from './media.ts';
import type { Notifier, MentionEmail } from './notifier.ts';
import type { CommentItem, FileItem, FolderItem, Membership, Project, Store, VersionItem } from './store.ts';
import type { Deps } from './deps.ts';
import type { Directory, DirectoryUser } from './directory.ts';
import type { Signer } from './signer.ts';

export type MemoryStore = Store & {
  projects: Project[];
  memberships: Membership[];
  files: FileItem[];
  folders: FolderItem[];
  versions: VersionItem[];
  comments: CommentItem[];
};

export function memoryStore(): MemoryStore {
  const projects: Project[] = [];
  const memberships: Membership[] = [];
  const files: FileItem[] = [];
  const versions: VersionItem[] = [];
  const folders: FolderItem[] = [];
  const comments: CommentItem[] = [];
  const file = (p: string, t: string) => files.find((x) => x.projectId === p && x.fileId === t);
  return {
    projects,
    memberships,
    files,
    folders,
    versions,
    comments,
    async getMembership(projectId, userSub) {
      return memberships.find((m) => m.projectId === projectId && m.userSub === userSub);
    },
    async listMembershipsForUser(userSub) {
      return memberships.filter((m) => m.userSub === userSub);
    },
    async getProjects(ids) {
      return projects.filter((p) => ids.includes(p.projectId));
    },
    async listAllProjects() {
      return [...projects];
    },
    async countMembers(projectId) {
      return memberships.filter((m) => m.projectId === projectId).length;
    },
    async createProjectWithOwner(project, owner) {
      projects.push(project);
      memberships.push(owner);
    },
    async listComments(fileId) {
      return comments.filter((c) => c.fileId === fileId).map((c) => ({ ...c, mentions: [...c.mentions] }));
    },
    async addComment(projectId, c) {
      const f = file(projectId, c.fileId);
      if (!f) throw new Error('ConditionalCheckFailed');
      comments.push({ ...c });
      f.commentCount += 1;
    },
    async editComment(c, body, editedAt) {
      const stored = comments.find((x) => x.commentId === c.commentId)!;
      stored.body = body;
      stored.editedAt = editedAt;
    },
    async removeComment(projectId, c, { soft, uncount }) {
      const i = comments.findIndex((x) => x.commentId === c.commentId);
      if (soft) Object.assign(comments[i]!, { deleted: true, body: '', mentions: [], atSec: null });
      else comments.splice(i, 1);
      const f = file(projectId, c.fileId);
      if (uncount && f) f.commentCount -= 1;
    },
    async listFolders(projectId) {
      return folders.filter((f) => f.projectId === projectId).map((f) => ({ ...f }));
    },
    async putFolder(f) {
      folders.push({ ...f });
    },
    async updateFolder(projectId, folderId, changes) {
      const f = folders.find((x) => x.projectId === projectId && x.folderId === folderId);
      if (!f) throw new Error('ConditionalCheckFailed');
      if (changes.name !== undefined) f.name = changes.name;
      if (changes.parentId !== undefined) f.parentId = changes.parentId;
    },
    async deleteFolders(projectId, folderIds) {
      for (let i = folders.length - 1; i >= 0; i--) {
        if (folders[i]!.projectId === projectId && folderIds.includes(folders[i]!.folderId)) folders.splice(i, 1);
      }
    },
    async updateFile(projectId, fileId, changes, now) {
      const f = files.find((x) => x.projectId === projectId && x.fileId === fileId);
      if (!f) throw new Error('ConditionalCheckFailed');
      if (changes.title !== undefined) f.title = changes.title;
      if (changes.folderId !== undefined) f.folderId = changes.folderId;
      if (changes.pinnedVersion !== undefined) f.pinnedVersion = changes.pinnedVersion;
      f.updatedAt = now;
    },
    async renameProject(projectId, name) {
      const p = projects.find((x) => x.projectId === projectId);
      if (!p) throw new Error('ConditionalCheckFailed');
      p.name = name;
    },
    async putMembership(m) {
      if (memberships.some((x) => x.projectId === m.projectId && x.userSub === m.userSub)) return false;
      memberships.push({ ...m });
      return true;
    },
    async updateMemberRole(projectId, userSub, role) {
      const m = memberships.find((x) => x.projectId === projectId && x.userSub === userSub);
      if (!m) throw new Error('ConditionalCheckFailed');
      m.role = role;
    },
    async deleteMembership(projectId, userSub) {
      const i = memberships.findIndex((x) => x.projectId === projectId && x.userSub === userSub);
      if (i >= 0) memberships.splice(i, 1);
    },
    async deleteFileItems(projectId, fileId) {
      for (let i = comments.length - 1; i >= 0; i--) if (comments[i]!.fileId === fileId) comments.splice(i, 1);
      for (let i = versions.length - 1; i >= 0; i--) if (versions[i]!.fileId === fileId) versions.splice(i, 1);
      const i = files.findIndex((t) => t.projectId === projectId && t.fileId === fileId);
      if (i >= 0) files.splice(i, 1);
    },
    async deleteProjectItems(projectId) {
      for (const list of [projects, memberships, files, folders] as { projectId: string }[][]) {
        for (let i = list.length - 1; i >= 0; i--) if (list[i]!.projectId === projectId) list.splice(i, 1);
      }
    },
    async listMembers(projectId) {
      return memberships.filter((m) => m.projectId === projectId);
    },
    async listFiles(projectId) {
      return files.filter((t) => t.projectId === projectId).map((t) => ({ ...t }));
    },
    async getFile(projectId, fileId) {
      const t = file(projectId, fileId);
      return t && { ...t };
    },
    async createFile(t) {
      files.push({ ...t });
    },
    async allocateVersion(projectId, fileId, now) {
      const t = file(projectId, fileId);
      if (!t) throw new Error('ConditionalCheckFailed');
      t.versionCount += 1;
      t.updatedAt = now;
      return t.versionCount;
    },
    async getVersion(fileId, versionNo) {
      const v = versions.find((x) => x.fileId === fileId && x.versionNo === versionNo);
      return v && { ...v };
    },
    async listVersions(fileId) {
      return versions.filter((v) => v.fileId === fileId).map((v) => ({ ...v }));
    },
    async findVersionByUpload(fileId, uploadId) {
      const v = versions.find((x) => x.fileId === fileId && x.uploadId === uploadId);
      return v && { ...v };
    },
    async putVersion(v) {
      versions.push({ ...v });
    },
    async markVersionUploaded(v, now) {
      const stored = versions.find((x) => x.fileId === v.fileId && x.versionNo === v.versionNo);
      if (stored?.status !== 'uploading') return false;
      stored.status = 'processing';
      delete stored.ttl;
      const t = file(v.projectId, v.fileId);
      if (t) t.updatedAt = now;
      return true;
    },
    async deleteUploadingVersion(fileId, versionNo) {
      const i = versions.findIndex((x) => x.fileId === fileId && x.versionNo === versionNo && x.status === 'uploading');
      if (i < 0) return false;
      versions.splice(i, 1);
      return true;
    },
  };
}

export type FakeMedia = Media & {
  uploads: Map<string, { key: string; contentType: string; state: 'open' | 'complete' | 'aborted'; parts?: unknown }>;
  presigned: { key: string; partNumber: number; size: number }[];
  /** Object keys "in the bucket"; deletePrefix removes from it. */
  objects: Set<string>;
  deletedPrefixes: string[];
};

export function fakeMedia(): FakeMedia {
  const uploads: FakeMedia['uploads'] = new Map();
  const presigned: FakeMedia['presigned'] = [];
  const objects = new Set<string>();
  const deletedPrefixes: string[] = [];
  let n = 0;
  return {
    uploads,
    presigned,
    objects,
    deletedPrefixes,
    async deletePrefix(prefix) {
      deletedPrefixes.push(prefix);
      for (const k of [...objects]) if (k.startsWith(prefix)) objects.delete(k);
    },
    async createUpload(key, contentType) {
      const id = `upload-${++n}`;
      uploads.set(id, { key, contentType, state: 'open' });
      return id;
    },
    async presignPart(key, uploadId, partNumber, size) {
      presigned.push({ key, partNumber, size });
      return `https://media.example/${key}?uploadId=${uploadId}&partNumber=${partNumber}`;
    },
    async completeUpload(_key, uploadId, parts) {
      const u = uploads.get(uploadId);
      if (u?.state !== 'open') throw Object.assign(new Error('gone'), { name: 'NoSuchUpload' });
      u.state = 'complete';
      u.parts = parts;
    },
    async abortUpload(_key, uploadId) {
      const u = uploads.get(uploadId);
      if (u) u.state = 'aborted';
    },
  };
}

/** Signs nothing: returns the URL it would sign, with the expiry, for assertions. */
export function fakeSigner(): Signer {
  return {
    async sign(key, expiresAt, query = {}) {
      const qs = new URLSearchParams({ ...query, Expires: String(Math.floor(expiresAt.getTime() / 1000)) });
      return `https://media.example/${key}?${qs}`;
    },
  };
}

/** Users by email; unknown emails get a new account and count as invited. */
export function fakeDirectory(existing: Record<string, Omit<DirectoryUser, 'invited'>> = {}) {
  const created: string[] = [];
  const directory: Directory = {
    async emailFor(sub) {
      return Object.values(existing).find((u) => u.sub === sub)?.email;
    },
    async findOrInvite(email, name) {
      const user = existing[email];
      if (user) return { ...user, invited: false };
      created.push(email);
      return { sub: `sub-${email}`, email, name: name ?? '', invited: true };
    },
  };
  return Object.assign(directory, { created });
}

export function fakeNotifier(): Notifier & { sent: MentionEmail[] } {
  const sent: MentionEmail[] = [];
  return {
    sent,
    async mention(m) {
      sent.push(m);
    },
  };
}

export function deps(
  store: Store = memoryStore(),
  media: Media = fakeMedia(),
  signer: Signer = fakeSigner(),
  directory: Directory = fakeDirectory(),
  notifier: Notifier = fakeNotifier(),
): Deps {
  return { store, media, signer, directory, notifier, siteHost: 'tracks.example' };
}
