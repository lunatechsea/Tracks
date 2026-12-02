'use client';

/**
 * /file?project=...&id=... - a file's versions, a waveform player, downloads
 * and the uploader for a new version. While a version is processing the
 * page polls, and the player falls back to the original file when the
 * browser can play it (WAV, MP3, M4A, FLAC).
 */
import type { components } from '@/api';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useRef, useState } from 'react';

import { api, errorMessage } from '../_lib/api';
import { useAuth } from '../_lib/auth';
import { AppHeader } from '../_lib/header';
import { folderHref, folderPath } from '../project/browser';
import { formatBytes } from '../_lib/upload';
import { usePlayer, type QueueItem } from '../_lib/player';
import { CommentsPanel, initials, type Comment } from '../_lib/comments';
import { Waveform } from '../_lib/waveform';
import { ACCEPT_ATTR, useUploads } from '../_lib/uploads';

type FileDetail = components['schemas']['FileDetail'];
type Version = components['schemas']['Version'];

/** Originals the API will stream before a preview exists; mirrors services/api/src/delivery.ts. */
const PLAYABLE_ORIGINALS = new Set(['audio/wav', 'audio/mpeg', 'audio/mp4', 'audio/flac']);
/** How often to re-check a file while any version is processing. */
const POLL_MS = 5000;

function canPlay(v: Version): boolean {
  return v.status === 'ready' || (v.status === 'processing' && PLAYABLE_ORIGINALS.has(v.contentType));
}
const STATUS_LABEL: Record<Version['status'], string> = {
  uploading: 'Uploading',
  processing: 'Processing',
  ready: 'Ready',
  failed: 'Failed',
};

export default function FilePage() {
  return (
    <Suspense fallback={<main className="tracks-page" aria-busy="true" />}>
      <FileView />
    </Suspense>
  );
}

function FileView() {
  const router = useRouter();
  const params = useSearchParams();
  const projectId = params.get('project') ?? '';
  const fileId = params.get('id') ?? '';
  const { user, loading, signOut } = useAuth();
  const [file, setFile] = useState<FileDetail | null>(null);
  const [projectName, setProjectName] = useState<string | null>(null);
  const [projectRole, setProjectRole] = useState<'owner' | 'member' | null>(null);
  const [crumbs, setCrumbs] = useState<components['schemas']['Folder'][]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  /** The version the waveform shows: the active one unless you pick another. */
  const linkedVersion = Number(params.get('v')) || null;
  const [shownVersion, setShownVersion] = useState<number | null>(linkedVersion);
  const [highlight, setHighlight] = useState<string | null>(params.get('c'));
  const [comments, setComments] = useState<Comment[]>([]);
  const [members, setMembers] = useState<components['schemas']['ProjectMember'][]>([]);
  const player = usePlayer();
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [uploadNotice, setUploadNotice] = useState<string | null>(null);
  const uploads = useUploads();
  const versionPicker = useRef<HTMLInputElement>(null);

  async function download(v: Version) {
    setDownloadError(null);
    const res = await api.GET('/projects/{projectId}/files/{fileId}/versions/{versionNo}/download', {
      params: { path: { projectId, fileId, versionNo: String(v.versionNo) } },
    });
    if (!res.data) {
      setDownloadError(errorMessage(res.error, "Couldn't start the download."));
      return;
    }
    // The URL answers with Content-Disposition: attachment, so the page stays put.
    window.location.assign(res.data.url);
  }

  const load = useCallback(async () => {
    setLoadError(null);
    const [t, p, tree, cs] = await Promise.all([
      api.GET('/projects/{projectId}/files/{fileId}', { params: { path: { projectId, fileId } } }),
      api.GET('/projects/{projectId}', { params: { path: { projectId } } }),
      api.GET('/projects/{projectId}/tree', { params: { path: { projectId } } }),
      api.GET('/projects/{projectId}/files/{fileId}/comments', { params: { path: { projectId, fileId } } }),
    ]);
    if (cs.data) setComments(cs.data.comments);
    if (!t.data || !p.data) {
      setLoadError(errorMessage(t.error ?? p.error, "Couldn't load this file."));
      return;
    }
    setFile(t.data);
    setProjectName(p.data.name);
    setProjectRole(p.data.role);
    setMembers(p.data.members);
    setCrumbs(tree.data ? folderPath(tree.data.folders, t.data.folderId) : []);
  }, [projectId, fileId]);

  useEffect(() => {
    if (loading) return;
    if (!user) router.replace('/sign-in');
    else if (projectId && fileId) void load();
  }, [loading, user, router, load, projectId, fileId, uploads.generation]);

  const uploadingHere = uploads.jobs.some(
    (j) => j.fileId === fileId && (j.status === 'queued' || j.status === 'uploading'),
  );

  async function makeActive(versionNo: number | null) {
    setActionError(null);
    const res = await api.PATCH('/projects/{projectId}/files/{fileId}', {
      params: { path: { projectId, fileId } },
      body: { activeVersion: versionNo },
    });
    if (!res.data) setActionError(errorMessage(res.error, "Couldn't change the active version."));
    else void load();
  }

  const processing = file?.versions.some((v) => v.status === 'processing') ?? false;
  const canChooseActive = projectRole === 'owner' || (file !== null && file.createdBy === user?.sub);
  useEffect(() => {
    if (!processing) return;
    const t = setTimeout(() => void load(), POLL_MS);
    return () => clearTimeout(t);
  }, [processing, file, load]);

  if (loading || !user) return <main className="tracks-page" aria-busy="true" />;

  return (
    <main className="tracks-page">
      <AppHeader user={user} signOut={signOut} />
      <nav className="tracks-crumbs tracks-section" aria-label="Breadcrumb">
        <Link href="/" className="tracks-link">
          Projects
        </Link>
        {projectName && (
          <>
            <span aria-hidden="true">/</span>
            <Link href={folderHref(projectId, null)} className="tracks-link">
              {projectName}
            </Link>
          </>
        )}
        {crumbs.map((f) => (
          <span key={f.folderId} className="tracks-crumb-wrap">
            <span aria-hidden="true">/</span>
            <Link href={folderHref(projectId, f.folderId)} className="tracks-link">
              {f.name}
            </Link>
          </span>
        ))}
      </nav>

      {(!projectId || !fileId) && <p className="tracks-error">No file selected.</p>}
      {loadError && (
        <p className="tracks-error" role="alert">
          {loadError}{' '}
          <button type="button" className="tracks-link" onClick={() => void load()}>
            Try again
          </button>
        </p>
      )}
      {projectId && fileId && !file && !loadError && <p className="tracks-dim">Loading&hellip;</p>}

      {file && (
        <>
          <div className="tracks-title-row">
            <h1 className="tracks-title">{file.title}</h1>
            {(projectRole === 'owner' || file.createdBy === user.sub) && (
              <DeleteFile
                projectId={projectId}
                fileId={fileId}
                title={file.title}
                onDeleted={() => router.replace(folderHref(projectId, file.folderId))}
              />
            )}
          </div>
          {file.notes && <p className="tracks-dim">{file.notes}</p>}

          {(() => {
            const shown =
              file.versions.find((v) => v.versionNo === (shownVersion ?? file.activeVersion)) ??
              file.versions.find((v) => v.status !== 'uploading');
            if (!shown) return null;
            const item: QueueItem = { projectId, fileId, versionNo: shown.versionNo, title: file.title };
            const versionComments = comments.filter((c) => c.versionNo === shown.versionNo);
            const markers = versionComments
              .filter((c) => c.parentId === null && c.atSec !== null && !c.deleted)
              .map((c) => ({
                commentId: c.commentId,
                atSec: c.atSec!,
                initials: initials(c.authorName),
                label: `${c.authorName} at ${Math.floor(c.atSec! / 60)}:${String(Math.floor(c.atSec! % 60)).padStart(2, '0')}: ${c.body.slice(0, 80)}`,
              }));
            return (
              <>
                {canPlay(shown) && (
                  <Waveform
                    key={shown.versionNo}
                    item={item}
                    version={shown}
                    isActive={shown.versionNo === file.activeVersion}
                    markers={markers}
                    onMarker={setHighlight}
                  />
                )}
                <CommentsPanel
                  item={item}
                  comments={versionComments}
                  members={members}
                  selfSub={user.sub}
                  isOwner={projectRole === 'owner'}
                  highlightId={highlight}
                  onChanged={() => void load()}
                />
              </>
            );
          })()}

          <div className="tracks-toolbar">
            <button
              type="button"
              className="tracks-button"
              disabled={uploadingHere}
              onClick={() => versionPicker.current?.click()}
            >
              {uploadingHere ? 'Uploading\u2026' : 'Upload version'}
            </button>
            <input
              ref={versionPicker}
              type="file"
              accept={ACCEPT_ATTR}
              hidden
              onChange={(e) => {
                const picked = e.target.files?.[0];
                e.target.value = '';
                if (!picked) return;
                const r = uploads.addVersion(projectId, fileId, picked);
                setUploadNotice(
                  r.skipped.length ? `Skipped ${r.skipped.join(', ')}.` : `Uploading ${picked.name}; progress is in the uploads panel.`,
                );
              }}
            />
          </div>
          {uploadNotice && (
            <p className="tracks-dim" role="status">
              {uploadNotice}
            </p>
          )}

          <section className="tracks-section" aria-labelledby="versions-heading">
            <h2 id="versions-heading">Versions</h2>
            {file.versions.length === 0 ? (
              <p className="tracks-dim">No versions yet. Upload the first one above.</p>
            ) : (
              <ul className="tracks-list">
                {file.versions.map((v) => (
                  <li key={v.versionNo} className="tracks-card tracks-version">
                    <div className="tracks-version-main">
                      <span className="tracks-card-title">
                        v{v.versionNo} &middot; {v.fileName}
                      </span>
                      <span className="tracks-dim tracks-meta">
                        {v.durationSec != null && `${formatDuration(v.durationSec)} \u00b7 `}
                        {formatBytes(v.sizeBytes)} &middot; {v.uploadedByName || 'Someone'} &middot;{' '}
                        {new Date(v.createdAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
                      </span>
                    </div>
                    <div className="tracks-version-side">
                      <span className="tracks-version-badges">
                        {file.activeVersion === v.versionNo && (
                          <span className="tracks-badge tracks-badge-active" title={file.activeVersionPinned ? 'Chosen as the active version' : 'Newest ready version'}>
                            Active
                          </span>
                        )}
                        <span className={`tracks-badge tracks-status-${v.status}`}>{STATUS_LABEL[v.status]}</span>
                      </span>
                      {v.status !== 'uploading' && (
                        <div className="tracks-version-actions">
                          {canPlay(v) ? (
                            <button
                              type="button"
                              className="tracks-link"
                              aria-label={`Play version ${v.versionNo}`}
                              aria-pressed={player.isCurrent(fileId, v.versionNo) && player.playing}
                              onClick={() => {
                                setShownVersion(v.versionNo);
                                if (player.isCurrent(fileId, v.versionNo)) player.toggle();
                                else player.play([{ projectId, fileId, versionNo: v.versionNo, title: file.title }]);
                              }}
                            >
                              {player.isCurrent(fileId, v.versionNo) && player.playing ? 'Pause' : 'Play'}
                            </button>
                          ) : (
                            <span className="tracks-dim tracks-meta">
                              {v.contentType === 'application/zip' ? 'Download only' : 'Playable after processing'}
                            </span>
                          )}
                          <button
                            type="button"
                            className="tracks-link"
                            aria-label={`Download version ${v.versionNo}`}
                            onClick={() => void download(v)}
                          >
                            Download
                          </button>
                          {canChooseActive && v.status !== 'failed' && file.activeVersion !== v.versionNo && (
                            <button type="button" className="tracks-link" onClick={() => void makeActive(v.versionNo)}>
                              Make active
                            </button>
                          )}
                          {canChooseActive && file.activeVersionPinned && file.activeVersion === v.versionNo && (
                            <button type="button" className="tracks-link" onClick={() => void makeActive(null)}>
                              Follow newest
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {actionError && (
              <p className="tracks-error" role="alert">
                {actionError}
              </p>
            )}
            {downloadError && (
              <p className="tracks-error" role="alert">
                {downloadError}
              </p>
            )}
            {file.versions.some((v) => v.status === 'processing') && (
              <p className="tracks-dim tracks-meta">
                Processing makes a streaming copy and usually takes under a minute. Until then, versions play from
                the original file where the browser can.
              </p>
            )}
          </section>
        </>
      )}
    </main>
  );
}

function formatDuration(sec: number): string {
  const s = Math.round(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

function DeleteFile({
  projectId,
  fileId,
  title,
  onDeleted,
}: {
  projectId: string;
  fileId: string;
  title: string;
  onDeleted: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onClick() {
    if (!window.confirm(`Delete "${title}" and all its versions? This can't be undone.`)) return;
    setBusy(true);
    setError(null);
    const res = await api.DELETE('/projects/{projectId}/files/{fileId}', { params: { path: { projectId, fileId } } });
    setBusy(false);
    if (res.error) setError(errorMessage(res.error, "Couldn't delete the file."));
    else onDeleted();
  }

  return (
    <>
      <button type="button" className="tracks-link tracks-link-danger" disabled={busy} onClick={() => void onClick()}>
        {busy ? 'Deleting\u2026' : 'Delete file'}
      </button>
      {error && (
        <p className="tracks-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
