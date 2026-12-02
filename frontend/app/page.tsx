'use client';

/**
 * / - the caller's projects. Admins also see every project and the form
 * to create one; other users see only the projects they've been added to.
 */
import type { components } from '@/api';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';

import { api, errorMessage } from './_lib/api';
import { useAuth } from './_lib/auth';
import { AppHeader } from './_lib/header';

type MyProject = components['schemas']['MyProject'];
type AdminProject = components['schemas']['AdminProject'];

type Data = {
  isAdmin: boolean;
  mine: MyProject[];
  /** Every project; only loaded for admins. */
  all: AdminProject[] | null;
};

export default function ProjectsPage() {
  const router = useRouter();
  const { user, loading, signOut } = useAuth();
  const [data, setData] = useState<Data | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoadError(null);
    const [me, mine] = await Promise.all([api.GET('/me'), api.GET('/me/projects')]);
    if (!me.data || !mine.data) {
      setLoadError(errorMessage(me.error ?? mine.error, "Couldn't load your projects."));
      return;
    }
    let all: AdminProject[] | null = null;
    if (me.data.isAdmin) {
      const res = await api.GET('/admin/projects');
      if (!res.data) {
        setLoadError(errorMessage(res.error, "Couldn't load all projects."));
        return;
      }
      all = res.data.projects;
    }
    setData({ isAdmin: me.data.isAdmin, mine: mine.data.projects, all });
  }, []);

  useEffect(() => {
    if (loading) return;
    if (!user) router.replace('/sign-in');
    else void load();
  }, [loading, user, router, load]);

  function onCreated(created: components['schemas']['CreateProjectResponse']) {
    setData((prev) =>
      prev && {
        ...prev,
        mine: sortByName([
          ...prev.mine,
          { projectId: created.projectId, name: created.name, role: created.role, joinedAt: created.createdAt },
        ]),
        all: sortByName([
          ...(prev.all ?? []),
          { projectId: created.projectId, name: created.name, createdAt: created.createdAt, memberCount: 1 },
        ]),
      },
    );
  }

  if (loading || !user) {
    return <main className="tracks-page" aria-busy="true" />;
  }

  return (
    <main className="tracks-page">
      <AppHeader user={user} signOut={signOut} isAdmin={data?.isAdmin} />

      {loadError && (
        <p className="tracks-error tracks-section" role="alert">
          {loadError}{' '}
          <button type="button" className="tracks-link" onClick={() => void load()}>
            Try again
          </button>
        </p>
      )}
      {!data && !loadError && <p className="tracks-dim tracks-section">Loading&hellip;</p>}

      {data && (
        <>
          <section className="tracks-section" aria-labelledby="mine-heading">
            <h1 id="mine-heading">Your projects</h1>
            {data.mine.length === 0 ? (
              <p className="tracks-dim">
                {data.isAdmin
                  ? "You're not a member of any projects yet. Projects you create are listed here."
                  : "You're not in any projects yet. When someone adds you to one, it shows up here."}
              </p>
            ) : (
              <ul className="tracks-list">
                {data.mine.map((p) => (
                  <li key={p.projectId}>
                    <Link href={projectHref(p.projectId)} className="tracks-card tracks-card-link">
                      <span className="tracks-card-title">{p.name}</span>
                      <span className="tracks-badge">{p.role}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {data.isAdmin && data.all && (
            <section className="tracks-section" aria-labelledby="all-heading">
              <h2 id="all-heading">All projects</h2>
              {data.all.length === 0 ? (
                <p className="tracks-dim">There are no projects yet.</p>
              ) : (
                <ul className="tracks-list">
                  {data.all.map((p) => (
                    <li key={p.projectId}>
                      <Link href={projectHref(p.projectId)} className="tracks-card tracks-card-link">
                        <span className="tracks-card-title">{p.name}</span>
                        <span className="tracks-dim">
                          {p.memberCount} {p.memberCount === 1 ? 'member' : 'members'}
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          {data.isAdmin && <CreateProject onCreated={onCreated} />}
        </>
      )}
    </main>
  );
}

function CreateProject({ onCreated }: { onCreated: (project: components['schemas']['CreateProjectResponse']) => void }) {
  const [name, setName] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    const { data, error: apiError } = await api.POST('/projects', { body: { name } });
    setSubmitting(false);
    if (!data) {
      setError(errorMessage(apiError, "Couldn't create the project."));
      return;
    }
    onCreated(data);
    setName('');
  }

  return (
    <section className="tracks-section" aria-labelledby="create-heading">
      <h2 id="create-heading">Create a project</h2>
      <p className="tracks-dim">You'll be its first owner.</p>
      <form className="tracks-inline-form" onSubmit={onSubmit}>
        <label className="tracks-field">
          <span>Project name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required />
        </label>
        <button type="submit" className="tracks-button" disabled={submitting || !name.trim()}>
          {submitting ? 'Creating\u2026' : 'Create project'}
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

function projectHref(projectId: string): string {
  return `/project?id=${encodeURIComponent(projectId)}`;
}

function sortByName<T extends { name: string }>(items: T[]): T[] {
  return [...items].sort((a, b) => a.name.localeCompare(b.name));
}
