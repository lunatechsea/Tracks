'use client';

/**
 * /project?id=...&folder=... - a project's file browser and members. Owners
 * (and admins) can rename it and add, re-role and remove members; admins
 * can delete it. Query parameters rather than /projects/[id] because a
 * static export can't pre-render ids it doesn't know at build time.
 */
import type { components } from '@/api';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useState } from 'react';

import { api, errorMessage } from '../_lib/api';
import { useAuth } from '../_lib/auth';
import { AppHeader } from '../_lib/header';
import { FileBrowser, folderHref } from './browser';

type ProjectDetail = components['schemas']['ProjectDetail'];
type ProjectMember = components['schemas']['ProjectMember'];

export default function ProjectPage() {
  return (
    <Suspense fallback={<main className="tracks-page" aria-busy="true" />}>
      <ProjectView />
    </Suspense>
  );
}

function ProjectView() {
  const router = useRouter();
  const params = useSearchParams();
  const projectId = params.get('id') ?? '';
  const folderId = params.get('folder');
  const { user, loading, signOut } = useAuth();
  const [project, setProject] = useState<ProjectDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);

  const load = useCallback(async () => {
    setLoadError(null);
    const path = { projectId };
    const [p, me] = await Promise.all([api.GET('/projects/{projectId}', { params: { path } }), api.GET('/me')]);
    if (!p.data) {
      setLoadError(errorMessage(p.error, "Couldn't load this project."));
      return;
    }
    setProject(p.data);
    setIsAdmin(me.data?.isAdmin ?? false);
  }, [projectId]);

  useEffect(() => {
    if (loading) return;
    if (!user) router.replace('/sign-in');
    else if (projectId) void load();
  }, [loading, user, router, load, projectId]);

  if (loading || !user) return <main className="tracks-page" aria-busy="true" />;

  return (
    <main className="tracks-page">
      <AppHeader user={user} signOut={signOut} isAdmin={isAdmin} />
      <nav className="tracks-crumbs tracks-section" aria-label="Breadcrumb">
        <Link href="/" className="tracks-link">
          Projects
        </Link>
      </nav>

      {!projectId && <p className="tracks-error">No project selected.</p>}
      {loadError && (
        <p className="tracks-error" role="alert">
          {loadError}{' '}
          <button type="button" className="tracks-link" onClick={() => void load()}>
            Try again
          </button>
        </p>
      )}
      {projectId && !project && !loadError && <p className="tracks-dim">Loading&hellip;</p>}

      {project && (
        <>
          <ProjectTitle project={project} onRenamed={(name) => setProject({ ...project, name })} />

          <FileBrowser
            projectId={projectId}
            projectName={project.name}
            folderId={folderId}
            isOwner={project.role === 'owner'}
            selfSub={user.sub}
            onNavigate={(id) => router.push(folderHref(projectId, id))}
          />

          <Members
            project={project}
            selfSub={user.sub}
            onChanged={(members) => setProject({ ...project, members })}
            onLeft={() => router.replace('/')}
          />

          {isAdmin && <DeleteProject project={project} onDeleted={() => router.replace('/')} />}
        </>
      )}
    </main>
  );
}

function ProjectTitle({ project, onRenamed }: { project: ProjectDetail; onRenamed: (name: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(project.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isOwner = project.role === 'owner';

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await api.PATCH('/projects/{projectId}', {
      params: { path: { projectId: project.projectId } },
      body: { name },
    });
    setBusy(false);
    if (!res.data) {
      setError(errorMessage(res.error, "Couldn't rename the project."));
      return;
    }
    onRenamed(res.data.name);
    setEditing(false);
  }

  if (editing) {
    return (
      <form className="tracks-inline-form tracks-form" onSubmit={onSubmit}>
        <label className="tracks-field">
          <span>Project name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required autoFocus />
        </label>
        <div className="tracks-actions">
          <button type="submit" className="tracks-button" disabled={busy || !name.trim()}>
            {busy ? 'Saving\u2026' : 'Save'}
          </button>
          <button type="button" className="tracks-link" onClick={() => setEditing(false)}>
            Cancel
          </button>
        </div>
        {error && (
          <p className="tracks-error" role="alert">
            {error}
          </p>
        )}
      </form>
    );
  }

  return (
    <div className="tracks-title-row">
      <h1 className="tracks-title">{project.name}</h1>
      <span className="tracks-badge">{project.isMember ? project.role : 'admin view'}</span>
      {isOwner && (
        <button
          type="button"
          className="tracks-link"
          onClick={() => {
            setName(project.name);
            setEditing(true);
          }}
        >
          Rename
        </button>
      )}
    </div>
  );
}

function Members({
  project,
  selfSub,
  onChanged,
  onLeft,
}: {
  project: ProjectDetail;
  selfSub: string;
  onChanged: (members: ProjectMember[]) => void;
  onLeft: () => void;
}) {
  const isOwner = project.role === 'owner';
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const projectId = project.projectId;

  async function changeRole(m: ProjectMember, role: ProjectMember['role']) {
    setBusy(m.userSub);
    setError(null);
    const res = await api.PATCH('/projects/{projectId}/members/{userSub}', {
      params: { path: { projectId, userSub: m.userSub } },
      body: { role },
    });
    setBusy(null);
    if (!res.data) {
      setError(errorMessage(res.error, "Couldn't change the role."));
      return;
    }
    onChanged(project.members.map((x) => (x.userSub === m.userSub ? res.data : x)));
  }

  async function remove(m: ProjectMember) {
    const self = m.userSub === selfSub;
    const who = m.displayName || m.email || 'this member';
    if (!window.confirm(self ? `Leave ${project.name}?` : `Remove ${who} from ${project.name}?`)) return;
    setBusy(m.userSub);
    setError(null);
    const res = await api.DELETE('/projects/{projectId}/members/{userSub}', {
      params: { path: { projectId, userSub: m.userSub } },
    });
    setBusy(null);
    if (res.error) {
      setError(errorMessage(res.error, "Couldn't remove them."));
      return;
    }
    if (self) onLeft();
    else onChanged(project.members.filter((x) => x.userSub !== m.userSub));
  }

  return (
    <section className="tracks-section" aria-labelledby="members-heading">
      <h2 id="members-heading">Members</h2>
      <ul className="tracks-list">
        {project.members.map((m) => (
          <li key={m.userSub} className="tracks-card tracks-member">
            <div className="tracks-version-main">
              <span className="tracks-card-title">
                {m.displayName || m.email || 'Unnamed'}
                {m.userSub === selfSub && <span className="tracks-dim"> (you)</span>}
              </span>
              {m.email && m.email !== m.displayName && <span className="tracks-dim tracks-meta">{m.email}</span>}
            </div>
            {isOwner ? (
              <div className="tracks-version-actions">
                <label className="tracks-visually-hidden" htmlFor={`role-${m.userSub}`}>
                  Role for {m.displayName || m.email}
                </label>
                <select
                  id={`role-${m.userSub}`}
                  className="tracks-select"
                  value={m.role}
                  disabled={busy === m.userSub}
                  onChange={(e) => void changeRole(m, e.target.value as ProjectMember['role'])}
                >
                  <option value="member">Member</option>
                  <option value="owner">Owner</option>
                </select>
                <button type="button" className="tracks-link" disabled={busy === m.userSub} onClick={() => void remove(m)}>
                  {m.userSub === selfSub ? 'Leave' : 'Remove'}
                </button>
              </div>
            ) : (
              <span className="tracks-badge">{m.role}</span>
            )}
          </li>
        ))}
      </ul>
      {error && (
        <p className="tracks-error" role="alert">
          {error}
        </p>
      )}
      {isOwner && <AddMember projectId={projectId} onAdded={(m) => onChanged([...project.members, m])} />}
    </section>
  );
}

function AddMember({ projectId, onAdded }: { projectId: string; onAdded: (m: ProjectMember) => void }) {
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState<ProjectMember['role']>('member');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    const res = await api.POST('/projects/{projectId}/members', {
      params: { path: { projectId } },
      body: { email, role, ...(name.trim() ? { name } : {}) },
    });
    setBusy(false);
    if (!res.data) {
      setError(errorMessage(res.error, "Couldn't add them."));
      return;
    }
    const { member, invited } = res.data;
    onAdded(member);
    setNotice(
      invited
        ? `Invited ${member.email}. They'll get an email with a temporary password.`
        : `Added ${member.displayName || member.email}. They'll see this project next time they open Tracks.`,
    );
    setEmail('');
    setName('');
    setRole('member');
  }

  return (
    <form className="tracks-form" onSubmit={onSubmit} aria-labelledby="add-member-heading">
      <h3 id="add-member-heading" className="tracks-subheading">
        Add someone
      </h3>
      <div className="tracks-inline-form">
        <label className="tracks-field">
          <span>Email</span>
          <input type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </label>
        <label className="tracks-field">
          <span>Name (for new accounts)</span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
        </label>
        <label className="tracks-field tracks-field-narrow">
          <span>Role</span>
          <select className="tracks-select" value={role} onChange={(e) => setRole(e.target.value as ProjectMember['role'])}>
            <option value="member">Member</option>
            <option value="owner">Owner</option>
          </select>
        </label>
        <button type="submit" className="tracks-button" disabled={busy || !email.trim()}>
          {busy ? 'Adding\u2026' : 'Add'}
        </button>
      </div>
      <p className="tracks-dim tracks-meta">
        People new to Tracks get an email invitation. Members can upload and listen; owners can also manage the
        project.
      </p>
      {error && (
        <p className="tracks-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="tracks-notice" role="status">
          {notice}
        </p>
      )}
    </form>
  );
}

function DeleteProject({ project, onDeleted }: { project: ProjectDetail; onDeleted: () => void }) {
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await api.DELETE('/projects/{projectId}', { params: { path: { projectId: project.projectId } } });
    setBusy(false);
    if (res.error) {
      setError(errorMessage(res.error, "Couldn't delete the project."));
      return;
    }
    onDeleted();
  }

  return (
    <section className="tracks-section tracks-danger" aria-labelledby="delete-heading">
      <h2 id="delete-heading">Delete project</h2>
      <p className="tracks-dim">
        Deletes every file, version and file in {project.name}, and removes all its members. This can&apos;t be
        undone.
      </p>
      <form className="tracks-inline-form" onSubmit={onSubmit}>
        <label className="tracks-field">
          <span>Type the project name to confirm</span>
          <input value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" />
        </label>
        <button type="submit" className="tracks-button tracks-button-danger" disabled={busy || confirm !== project.name}>
          {busy ? 'Deleting\u2026' : 'Delete project'}
        </button>
      </form>
      {error && (
        <p className="tracks-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}


