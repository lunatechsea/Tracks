// Managing projects: rename, delete, members,
// file deletion. Owners manage their project; admins count as owners
// everywhere and are the only ones who can delete a project.

import type {
  AddMemberRequest,
  AddMemberResponse,
  ProjectMember,
  RenameProjectRequest,
  RenameProjectResponse,
  UpdateMemberRequest,
} from '@tracks/shared';
import type { Caller } from './caller.ts';
import type { Deps } from './deps.ts';
import { HttpError } from './http.ts';
import { requireAccess, requireAdmin } from './membership.ts';
import type { Membership } from './store.ts';
import { requireFile } from './files.ts';

export async function renameProject(
  { store }: Deps,
  caller: Caller,
  projectId: string,
  body: RenameProjectRequest,
): Promise<RenameProjectResponse> {
  await requireAccess(store, projectId, caller, { role: 'owner' });
  await store.renameProject(projectId, body.name);
  return { projectId, name: body.name };
}

/** Admins only. Media goes first, so a failure part-way leaves the project listed and retryable. */
export async function deleteProject(deps: Deps, caller: Caller, projectId: string): Promise<void> {
  requireAdmin(caller);
  await requireAccess(deps.store, projectId, caller);
  for (const file of await deps.store.listFiles(projectId)) {
    await purgeFile(deps, projectId, file.fileId);
  }
  // Anything left over, e.g. from a file deleted part-way earlier.
  await deps.media.deletePrefix(`originals/${projectId}/`);
  await deps.media.deletePrefix(`previews/${projectId}/`);
  await deps.store.deleteProjectItems(projectId);
}

export async function addMember(
  { store, directory }: Deps,
  caller: Caller,
  projectId: string,
  body: AddMemberRequest,
  now = new Date(),
): Promise<AddMemberResponse> {
  await requireAccess(store, projectId, caller, { role: 'owner' });
  const user = await directory.findOrInvite(body.email, body.name);
  if (!user.sub) throw new Error(`Cognito returned no sub for ${body.email}`);
  const membership: Membership = {
    projectId,
    userSub: user.sub,
    role: body.role,
    displayName: user.name || body.name || user.email,
    email: user.email,
    joinedAt: now.toISOString(),
  };
  if (!(await store.putMembership(membership))) {
    throw new HttpError(409, 'already_member', `${user.email} is already in this project.`);
  }
  return { member: toMember(membership), invited: user.invited };
}

export async function updateMember(
  { store }: Deps,
  caller: Caller,
  projectId: string,
  userSub: string,
  body: UpdateMemberRequest,
): Promise<ProjectMember> {
  await requireAccess(store, projectId, caller, { role: 'owner' });
  const { target, owners } = await membersOf(store, projectId, userSub);
  if (target.role === 'owner' && body.role !== 'owner' && owners === 1) throw lastOwner();
  if (target.role !== body.role) await store.updateMemberRole(projectId, userSub, body.role);
  return toMember({ ...target, role: body.role });
}

export async function removeMember({ store }: Deps, caller: Caller, projectId: string, userSub: string): Promise<void> {
  await requireAccess(store, projectId, caller, { role: 'owner' });
  const { target, owners } = await membersOf(store, projectId, userSub);
  if (target.role === 'owner' && owners === 1) throw lastOwner();
  await store.deleteMembership(projectId, userSub);
}

/** Owners (and admins), or whoever created the file. */
export async function deleteFile(deps: Deps, caller: Caller, projectId: string, fileId: string): Promise<void> {
  const access = await requireAccess(deps.store, projectId, caller);
  const file = await requireFile(deps.store, projectId, fileId);
  if (access.role !== 'owner' && file.createdBy !== caller.sub) {
    throw new HttpError(403, 'forbidden', 'Only project owners or the person who added this file can delete it.');
  }
  await purgeFile(deps, projectId, fileId);
}

export async function purgeFile({ store, media }: Deps, projectId: string, fileId: string): Promise<void> {
  for (const v of await store.listVersions(fileId)) {
    if (v.status === 'uploading' && v.uploadId) await media.abortUpload(v.s3KeyOriginal, v.uploadId);
  }
  await media.deletePrefix(`originals/${projectId}/${fileId}/`);
  await media.deletePrefix(`previews/${projectId}/${fileId}/`);
  await store.deleteFileItems(projectId, fileId);
}

async function membersOf(store: Deps['store'], projectId: string, userSub: string) {
  const members = await store.listMembers(projectId);
  const target = members.find((m) => m.userSub === userSub);
  if (!target) throw new HttpError(404, 'not_found', 'No such member.');
  return { target, owners: members.filter((m) => m.role === 'owner').length };
}

const lastOwner = () =>
  new HttpError(409, 'last_owner', 'A project needs at least one owner. Make someone else an owner first.');

export function toMember(m: Membership): ProjectMember {
  return { userSub: m.userSub, displayName: m.displayName, email: m.email ?? '', role: m.role, joinedAt: m.joinedAt };
}
