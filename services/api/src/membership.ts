// The whole authorization model: every handler that takes a
// projectId calls requireAccess before doing anything else, and admin-only
// routes call requireAdmin.

import type { ProjectRole } from '@tracks/shared';
import type { Caller } from './caller.ts';
import { HttpError, forbidden } from './http.ts';
import type { Store } from './store.ts';

export type Access = {
  /** The caller's effective role: admins act as owners. */
  role: ProjectRole;
  /** False when an admin is acting in a project they don't belong to. */
  isMember: boolean;
};

export async function requireAccess(
  store: Store,
  projectId: string,
  caller: Caller,
  opts: { role?: ProjectRole } = {},
): Promise<Access> {
  if (caller.isAdmin) {
    // Admins pass for every project, but the project must exist.
    const [project] = await store.getProjects([projectId]);
    if (!project) throw new HttpError(404, 'not_found', 'No such project.');
    const membership = await store.getMembership(projectId, caller.sub);
    return { role: 'owner', isMember: membership !== undefined };
  }
  // Non-members get 403 whether or not the project exists, so they can't
  // learn which project ids are real.
  const membership = await store.getMembership(projectId, caller.sub);
  if (!membership) throw forbidden();
  if (opts.role && membership.role !== opts.role) throw forbidden();
  return { role: membership.role, isMember: true };
}

export function requireAdmin(caller: Caller): void {
  if (!caller.isAdmin) throw new HttpError(403, 'forbidden', 'Only Tracks admins can do this.');
}
