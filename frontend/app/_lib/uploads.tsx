'use client';

/**
 * App-wide upload queue and tray. Mounted in the root layout,
 * so uploads keep going while you browse. Each job is either a new file
 * (created in a folder, then version 1 uploaded) or a new version of an
 * existing file. Jobs run one at a time; each file's parts still go up 4 at
 * a time (upload.ts).
 */
import Link from 'next/link';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { api, errorMessage } from './api';
import { formatBytes, UploadCancelled, uploadVersion } from './upload';

/** Mirrors the API's allowed types (services/api/src/uploads.ts). */
export const ACCEPTED_EXTENSIONS = ['wav', 'aif', 'aiff', 'flac', 'mp3', 'm4a', 'zip'];
export const ACCEPT_ATTR = ACCEPTED_EXTENSIONS.map((e) => `.${e}`).join(',');
const MAX_BYTES = 5 * 1024 ** 3;

type Status = 'queued' | 'uploading' | 'done' | 'failed' | 'cancelled';

type Job = {
  id: string;
  kind: 'new' | 'version';
  projectId: string;
  /** For new files: the folder to create it in. */
  folderId: string | null;
  /** Set for versions, and for new files once created. */
  fileId?: string;
  /** True while a file this job created would be left empty if it stops. */
  createdFile: boolean;
  file: File;
  title: string;
  status: Status;
  sentBytes: number;
  error?: string;
  versionNo?: number;
};

export type QueueResult = { queued: number; skipped: string[] };

type UploadsValue = {
  jobs: Job[];
  /** Bumps whenever a job finishes successfully, so pages can reload. */
  generation: number;
  addFiles: (projectId: string, folderId: string | null, files: File[]) => QueueResult;
  addVersion: (projectId: string, fileId: string, file: File) => QueueResult;
  cancel: (id: string) => void;
  retry: (id: string) => void;
  dismiss: (id: string) => void;
  clearFinished: () => void;
};

const UploadsCtx = createContext<UploadsValue | null>(null);

export function useUploads(): UploadsValue {
  const ctx = useContext(UploadsCtx);
  if (!ctx) throw new Error('useUploads must be used inside <UploadProvider>');
  return ctx;
}

/** Why a file can't be uploaded, or null if it can. */
export function rejectReason(file: File): string | null {
  const ext = file.name.includes('.') ? file.name.split('.').pop()!.toLowerCase() : '';
  if (!ACCEPTED_EXTENSIONS.includes(ext)) return 'not a WAV, AIFF, FLAC, MP3, M4A or ZIP file';
  if (file.size === 0) return 'empty';
  if (file.size > MAX_BYTES) return 'over 5 GB';
  return null;
}

/** "Demo v2.wav" -> "Demo v2". */
export function titleFromFileName(name: string): string {
  const dot = name.lastIndexOf('.');
  const base = (dot > 0 ? name.slice(0, dot) : name).trim();
  return (base || name).slice(0, 120);
}

let nextId = 0;

export function UploadProvider({ children }: { children: ReactNode }) {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [generation, setGeneration] = useState(0);
  const controllers = useRef(new Map<string, AbortController>());
  const running = useRef(false);

  const patch = useCallback((id: string, changes: Partial<Job>) => {
    setJobs((all) => all.map((j) => (j.id === id ? { ...j, ...changes } : j)));
  }, []);

  const enqueue = useCallback((make: (file: File) => Omit<Job, 'id' | 'status' | 'sentBytes' | 'file'>, files: File[]) => {
    const skipped: string[] = [];
    const fresh: Job[] = [];
    for (const file of files) {
      const reason = rejectReason(file);
      if (reason) {
        skipped.push(`${file.name} (${reason})`);
        continue;
      }
      fresh.push({ ...make(file), id: `u${++nextId}`, status: 'queued', sentBytes: 0, file });
    }
    if (fresh.length) setJobs((all) => [...all, ...fresh]);
    return { queued: fresh.length, skipped };
  }, []);

  const addFiles = useCallback(
    (projectId: string, folderId: string | null, files: File[]) =>
      enqueue(
        (file) => ({ kind: 'new', projectId, folderId, createdFile: false, title: titleFromFileName(file.name) }),
        files,
      ),
    [enqueue],
  );

  const addVersion = useCallback(
    (projectId: string, fileId: string, file: File) =>
      enqueue(() => ({ kind: 'version', projectId, folderId: null, fileId, createdFile: false, title: file.name }), [file]),
    [enqueue],
  );

  // Run the next queued job whenever nothing is uploading.
  useEffect(() => {
    if (running.current) return;
    const job = jobs.find((j) => j.status === 'queued');
    if (!job) return;
    running.current = true;
    const controller = new AbortController();
    controllers.current.set(job.id, controller);
    patch(job.id, { status: 'uploading', sentBytes: 0, error: undefined });

    void (async () => {
      let fileId = job.fileId;
      let created = job.createdFile;
      try {
        if (!fileId) {
          const res = await api.POST('/projects/{projectId}/files', {
            params: { path: { projectId: job.projectId } },
            body: { title: job.title, folderId: job.folderId },
          });
          if (!res.data) throw new Error(errorMessage(res.error, "Couldn't create the file."));
          fileId = res.data.fileId;
          created = true;
          patch(job.id, { fileId, createdFile: true });
        }
        const version = await uploadVersion({
          projectId: job.projectId,
          fileId,
          file: job.file,
          signal: controller.signal,
          onProgress: (p) => patch(job.id, { sentBytes: p.sentBytes }),
        });
        patch(job.id, { status: 'done', versionNo: version.versionNo, createdFile: false, sentBytes: job.file.size });
        setGeneration((g) => g + 1);
      } catch (err) {
        const cancelled = err instanceof UploadCancelled || controller.signal.aborted;
        // A file this job created has no versions now; don't leave it behind.
        if (created && fileId) {
          await api
            .DELETE('/projects/{projectId}/files/{fileId}', { params: { path: { projectId: job.projectId, fileId } } })
            .catch(() => undefined);
          fileId = undefined;
        }
        patch(job.id, {
          status: cancelled ? 'cancelled' : 'failed',
          error: cancelled ? undefined : err instanceof Error ? err.message : 'The upload failed.',
          fileId: job.kind === 'version' ? job.fileId : fileId,
          createdFile: false,
        });
        if (created) setGeneration((g) => g + 1);
      } finally {
        controllers.current.delete(job.id);
        running.current = false;
        // Nudge the effect to pick up the next job.
        setJobs((all) => [...all]);
      }
    })();
  }, [jobs, patch]);

  const active = jobs.some((j) => j.status === 'queued' || j.status === 'uploading');
  useEffect(() => {
    if (!active) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [active]);

  const value = useMemo<UploadsValue>(
    () => ({
      jobs,
      generation,
      addFiles,
      addVersion,
      cancel: (id) => {
        const c = controllers.current.get(id);
        if (c) c.abort();
        else patch(id, { status: 'cancelled' });
      },
      retry: (id) => patch(id, { status: 'queued', error: undefined, sentBytes: 0 }),
      dismiss: (id) => setJobs((all) => all.filter((j) => j.id !== id)),
      clearFinished: () => setJobs((all) => all.filter((j) => j.status === 'queued' || j.status === 'uploading')),
    }),
    [jobs, generation, addFiles, addVersion, patch],
  );

  return (
    <UploadsCtx.Provider value={value}>
      {children}
      <UploadTray />
    </UploadsCtx.Provider>
  );
}

function UploadTray() {
  const { jobs, cancel, retry, dismiss, clearFinished } = useUploads();
  const [collapsed, setCollapsed] = useState(false);
  if (jobs.length === 0) return null;

  const pending = jobs.filter((j) => j.status === 'queued' || j.status === 'uploading').length;
  const done = jobs.filter((j) => j.status === 'done').length;
  const failed = jobs.filter((j) => j.status === 'failed').length;
  const summary = pending
    ? `Uploading ${jobs.length - pending + 1} of ${jobs.length}`
    : `${done} uploaded${failed ? `, ${failed} failed` : ''}`;

  return (
    <aside className="tracks-tray" aria-label="Uploads">
      <div className="tracks-tray-head">
        <span className="tracks-card-title" role="status" aria-live="polite">
          {summary}
        </span>
        <div className="tracks-actions">
          {pending === 0 && (
            <button type="button" className="tracks-link" onClick={clearFinished}>
              Clear
            </button>
          )}
          <button
            type="button"
            className="tracks-link"
            aria-expanded={!collapsed}
            onClick={() => setCollapsed((c) => !c)}
          >
            {collapsed ? 'Show' : 'Hide'}
          </button>
        </div>
      </div>
      {!collapsed && (
        <ul className="tracks-tray-list">
          {jobs.map((j) => {
            const percent = j.file.size ? Math.floor((j.sentBytes / j.file.size) * 100) : 0;
            return (
              <li key={j.id} className="tracks-tray-item">
                <div className="tracks-tray-row">
                  <span className="tracks-tray-name" title={j.file.name}>
                    {j.kind === 'version' ? `New version: ${j.file.name}` : j.file.name}
                  </span>
                  {(j.status === 'queued' || j.status === 'uploading') && (
                    <button type="button" className="tracks-link" onClick={() => cancel(j.id)} aria-label={`Cancel ${j.file.name}`}>
                      Cancel
                    </button>
                  )}
                  {j.status === 'failed' && (
                    <button type="button" className="tracks-link" onClick={() => retry(j.id)}>
                      Retry
                    </button>
                  )}
                  {(j.status === 'done' || j.status === 'failed' || j.status === 'cancelled') && (
                    <button type="button" className="tracks-link" onClick={() => dismiss(j.id)} aria-label={`Dismiss ${j.file.name}`}>
                      &times;
                    </button>
                  )}
                </div>
                {j.status === 'uploading' && (
                  <progress max={100} value={percent} aria-label={`${j.file.name} progress`} />
                )}
                <span className={`tracks-meta ${j.status === 'failed' ? 'tracks-error' : 'tracks-dim'}`}>
                  {j.status === 'queued' && `Waiting \u00b7 ${formatBytes(j.file.size)}`}
                  {j.status === 'uploading' && `${percent}% \u00b7 ${formatBytes(j.sentBytes)} of ${formatBytes(j.file.size)}`}
                  {j.status === 'done' && j.fileId && (
                    <>
                      Uploaded as v{j.versionNo} &middot;{' '}
                      <Link
                        href={`/file?project=${encodeURIComponent(j.projectId)}&id=${encodeURIComponent(j.fileId)}`}
                        className="tracks-link"
                      >
                        Open
                      </Link>
                    </>
                  )}
                  {j.status === 'failed' && (j.error ?? 'Failed')}
                  {j.status === 'cancelled' && 'Cancelled'}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </aside>
  );
}
