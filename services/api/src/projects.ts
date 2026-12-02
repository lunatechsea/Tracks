import { randomUUID } from 'node:crypto';
import type {
  ProjectDetail,
  CreateProjectRequest,
  CreateProjectResponse,
  ListAllProjectsResponse,
  ListMyProjectsResponse,
  Me,
} from '@tracks/shared';
import type { Caller } from './caller.ts';
import { HttpError } from './http.ts';
import { toMember } from './manage.ts';
import { requireAccess, requireAdmin } from './membership.ts';
import type { Store } from './store.ts';

export function getMe(caller: Caller): Me {
  return { sub: caller.sub, email: caller.email, name: caller.name, isAdmin: caller.isAdmin };
}

export async function listMyProjects(store: Store, caller: Caller): Promise<ListMyProjectsResponse> {
  const memberships = await store.listMembershipsForUser(caller.sub);
  const projects = await store.getProjects(memberships.map((m) => m.projectId));
  const names = new Map(projects.map((p) => [p.projectId, p.name]));

  return {
    projects: memberships
      // A membership whose project META is missing is skipped rather than
      // shown nameless.
      .filter((m) => names.has(m.projectId))
      .map((m) => ({
        projectId: m.projectId,
        name: names.get(m.projectId)!,
        role: m.role,
        joinedAt: m.joinedAt,
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}

/** Every project, for admins. Member counts are one COUNT query per project. */
export async function listAllProjects(store: Store, caller: Caller): Promise<ListAllProjectsResponse> {
  requireAdmin(caller);
  const projects = await store.listAllProjects();
  const counts = await Promise.all(projects.map((p) => store.countMembers(p.projectId)));
  return {
    projects: projects
      .map((p, i) => ({ projectId: p.projectId, name: p.name, createdAt: p.createdAt, memberCount: counts[i]! }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}

/** Admins only; the admin creating the project becomes its first owner. */
export async function createProject(
  store: Store,
  caller: Caller,
  body: CreateProjectRequest,
  now = new Date(),
): Promise<CreateProjectResponse> {
  requireAdmin(caller);
  const projectId = randomUUID();
  const createdAt = now.toISOString();

  await store.createProjectWithOwner(
    { projectId, name: body.name, createdBy: caller.sub, createdAt },
    {
      projectId,
      userSub: caller.sub,
      role: 'owner',
      displayName: caller.displayName,
      email: caller.email,
      joinedAt: createdAt,
    },
  );

  return { projectId, name: body.name, role: 'owner', createdAt };
}

/** One project with its members: owners first, then by name. */
export async function getProject(store: Store, caller: Caller, projectId: string): Promise<ProjectDetail> {
  const access = await requireAccess(store, projectId, caller);
  const [[project], members] = await Promise.all([store.getProjects([projectId]), store.listMembers(projectId)]);
  if (!project) throw new HttpError(404, 'not_found', 'No such project.');
  return {
    projectId,
    name: project.name,
    createdAt: project.createdAt,
    role: access.role,
    isMember: access.isMember,
    members: members
      .map(toMember)
      .sort((a, b) => (a.role === b.role ? a.displayName.localeCompare(b.displayName) : a.role === 'owner' ? -1 : 1)),
  };
}
