'use client';

/**
 * The project's file browser: breadcrumbs, folders then
 * files in the current folder, upload (pick or drop files anywhere on it;
 * each becomes a new file here), upload a new version from a row, new
 * folder, rename, move (dialog or drag-and-drop onto a folder or
 * breadcrumb) and delete. Any member can upload, create, rename and move;
 * deleting folders is for owners, deleting a file for owners or whoever
 * added it.
 */
import type { components } from '@/api';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { api, errorMessage } from '../_lib/api';
import { usePlayer, type QueueItem } from '../_lib/player';
import { ACCEPT_ATTR, useUploads, type QueueResult } from '../_lib/uploads';

type Folder = components['schemas']['Folder'];
type FileSummary = components['schemas']['FileSummary'];
type Tree = { folders: Folder[]; files: FileSummary[] };

/** Selection and drag keys: `d:<folderId>` or `f:<fileId>`. */
type ItemKey = `d:${string}` | `f:${string}`;
const DRAG_TYPE = 'application/x-tracks-items';

export function fileHref(projectId: string, fileId: string): string {
  return `/file?project=${encodeURIComponent(projectId)}&id=${encodeURIComponent(fileId)}`;
}

export function folderHref(projectId: string, folderId: string | null): string {
  return `/project?id=${encodeURIComponent(projectId)}${folderId ? `&folder=${encodeURIComponent(folderId)}` : ''}`;
}

/** Root-first list of folders from the project root down to `folderId`. */
export function folderPath(folders: Folder[], folderId: string | null): Folder[] {
  const byId = new Map(folders.map((f) => [f.folderId, f]));
  const path: Folder[] = [];
  for (let id = folderId; id && byId.has(id) && path.length < 100; id = byId.get(id)!.parentId) {
    path.unshift(byId.get(id)!);
  }
  return path;
}

export function FileBrowser({
  projectId,
  projectName,
  folderId,
  isOwner,
  selfSub,
  onNavigate,
}: {
  projectId: string;
  projectName: string;
  folderId: string | null;
  isOwner: boolean;
  selfSub: string;
  onNavigate: (folderId: string | null) => void;
}) {
  const [tree, setTree] = useState<Tree | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<ItemKey>>(new Set());
  const [renaming, setRenaming] = useState<ItemKey | null>(null);
  const [moving, setMoving] = useState<ItemKey[] | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [fileDrag, setFileDrag] = useState(false);
  const uploads = useUploads();
  const player = usePlayer();
  const picker = useRef<HTMLInputElement>(null);
  const versionPicker = useRef<HTMLInputElement>(null);
  const versionFor = useRef<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await api.GET('/projects/{projectId}/tree', { params: { path: { projectId } } });
      if (res.data) setTree(res.data);
      else setError(errorMessage(res.error, "Couldn't load the files."));
    } catch {
      setError("Couldn't reach Tracks. Check your connection and reload.");
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load, uploads.generation]);

  function report(result: QueueResult, success: (n: number) => string) {
    setError(result.skipped.length ? `Skipped ${result.skipped.join(', ')}.` : null);
    setNotice(result.queued ? `${success(result.queued)} Progress is in the uploads panel.` : null);
  }

  function uploadHere(files: File[]) {
    if (files.length) report(uploads.addFiles(projectId, folderId, files), (n) => `Uploading ${n === 1 ? '1 file' : `${n} files`}.`);
  }

  function pickVersion(fileId: string) {
    versionFor.current = fileId;
    versionPicker.current?.click();
  }

  // Files dragged in from the desktop (not rows being moved) upload into this folder.
  const fileDropProps = {
    onDragOver: (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes('Files') || folderMissing) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      setFileDrag(true);
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFileDrag(false);
    },
    onDrop: (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes('Files')) return;
      e.preventDefault();
      setFileDrag(false);
      uploadHere([...e.dataTransfer.files]);
    },
  };

  useEffect(() => {
    setSelected(new Set());
    setRenaming(null);
    setNotice(null);
    setError(null);
  }, [folderId]);

  const here = useMemo(() => {
    if (!tree) return null;
    return {
      folders: tree.folders.filter((f) => f.parentId === folderId),
      files: tree.files.filter((f) => f.folderId === folderId),
    };
  }, [tree, folderId]);

  const crumbs = useMemo(() => (tree ? folderPath(tree.folders, folderId) : []), [tree, folderId]);
  const folderMissing = tree !== null && folderId !== null && !tree.folders.some((f) => f.folderId === folderId);

  function itemCount(id: string): number {
    if (!tree) return 0;
    return tree.folders.filter((f) => f.parentId === id).length + tree.files.filter((f) => f.folderId === id).length;
  }

  async function run(action: () => Promise<string | null>) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const message = await action();
      if (message) setNotice(message);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong.');
    } finally {
      setBusy(false);
      await load();
    }
  }

  function move(keys: ItemKey[], to: string | null) {
    const folderIds = keys.filter((k) => k.startsWith('d:')).map((k) => k.slice(2));
    const fileIds = keys.filter((k) => k.startsWith('f:')).map((k) => k.slice(2));
    // Dropping a folder on itself (or where it already is) is a no-op, not an error.
    if (to !== null && folderIds.includes(to)) return;
    void run(async () => {
      const res = await api.POST('/projects/{projectId}/move', {
        params: { path: { projectId } },
        body: { fileIds, folderIds, toFolderId: to },
      });
      if (!res.data) throw new Error(errorMessage(res.error, "Couldn't move them."));
      setSelected(new Set());
      const where = to ? (tree?.folders.find((f) => f.folderId === to)?.name ?? 'the folder') : projectName;
      return `Moved ${res.data.moved} ${res.data.moved === 1 ? 'item' : 'items'} to ${where}.`;
    });
  }

  function remove(keys: ItemKey[]) {
    const folders = keys.filter((k) => k.startsWith('d:')).map((k) => tree!.folders.find((f) => f.folderId === k.slice(2))!);
    const files = keys.filter((k) => k.startsWith('f:')).map((k) => tree!.files.find((f) => f.fileId === k.slice(2))!);
    const what =
      keys.length === 1
        ? `"${folders[0]?.name ?? files[0]?.title}"${folders.length ? ' and everything in it' : ''}`
        : `${keys.length} items${folders.length ? ', including everything inside the folders' : ''}`;
    if (!window.confirm(`Delete ${what}? Files and all their versions are deleted for good.`)) return;
    void run(async () => {
      for (const f of folders) {
        const res = await api.DELETE('/projects/{projectId}/folders/{folderId}', {
          params: { path: { projectId, folderId: f.folderId } },
        });
        if (res.error) throw new Error(errorMessage(res.error, `Couldn't delete ${f.name}.`));
      }
      for (const f of files) {
        const res = await api.DELETE('/projects/{projectId}/files/{fileId}', {
          params: { path: { projectId, fileId: f.fileId } },
        });
        if (res.error) throw new Error(errorMessage(res.error, `Couldn't delete ${f.title}.`));
      }
      setSelected(new Set());
      return `Deleted ${keys.length === 1 ? what : `${keys.length} items`}.`;
    });
  }

  function rename(key: ItemKey, name: string) {
    void run(async () => {
      const id = key.slice(2);
      const res = key.startsWith('d:')
        ? await api.PATCH('/projects/{projectId}/folders/{folderId}', {
            params: { path: { projectId, folderId: id } },
            body: { name },
          })
        : await api.PATCH('/projects/{projectId}/files/{fileId}', {
            params: { path: { projectId, fileId: id } },
            body: { title: name },
          });
      if (res.error) throw new Error(errorMessage(res.error, "Couldn't rename it."));
      setRenaming(null);
      return null;
    });
  }

  const canDelete = (key: ItemKey) =>
    isOwner || (key.startsWith('f:') && tree?.files.find((f) => f.fileId === key.slice(2))?.createdBy === selfSub);

  // -- drag and drop ----------------------------------------------------
  function onDragStart(e: React.DragEvent, key: ItemKey) {
    const keys = selected.has(key) ? [...selected] : [key];
    e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(keys));
    e.dataTransfer.effectAllowed = 'move';
  }
  function dropProps(target: string | null) {
    const id = target ?? 'root';
    return {
      onDragOver: (e: React.DragEvent) => {
        if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        setDropTarget(id);
      },
      onDragLeave: () => setDropTarget((t) => (t === id ? null : t)),
      onDrop: (e: React.DragEvent) => {
        e.preventDefault();
        setDropTarget(null);
        const raw = e.dataTransfer.getData(DRAG_TYPE);
        if (raw) move(JSON.parse(raw) as ItemKey[], target);
      },
      'data-drop': dropTarget === id ? 'over' : undefined,
    };
  }

  function toggle(key: ItemKey) {
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  /** The playable files in this folder, in list order: the queue a row's play button starts. */
  const folderQueue: QueueItem[] = (here?.files ?? [])
    .filter((f) => f.activeVersion !== null)
    .map((f) => ({ projectId, fileId: f.fileId, versionNo: f.activeVersion!, title: f.title }));

  function playFrom(fileId: string) {
    if (player.isCurrent(fileId)) player.toggle();
    else player.play(folderQueue, folderQueue.findIndex((q) => q.fileId === fileId));
  }

  const allKeys: ItemKey[] = here
    ? [...here.folders.map((f) => `d:${f.folderId}` as const), ...here.files.map((f) => `f:${f.fileId}` as const)]
    : [];
  const selectedKeys = [...selected];

  return (
    <section
      className="tracks-section tracks-dropzone"
      aria-labelledby="files-heading"
      data-files-over={fileDrag || undefined}
      {...fileDropProps}
    >
      {fileDrag && (
        <div className="tracks-drop-hint" aria-hidden="true">
          Drop to upload into {crumbs.at(-1)?.name ?? projectName}
        </div>
      )}
      <input
        ref={picker}
        type="file"
        multiple
        accept={ACCEPT_ATTR}
        hidden
        onChange={(e) => {
          uploadHere([...(e.target.files ?? [])]);
          e.target.value = '';
        }}
      />
      <input
        ref={versionPicker}
        type="file"
        accept={ACCEPT_ATTR}
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          const target = tree?.files.find((f) => f.fileId === versionFor.current);
          if (file && target) report(uploads.addVersion(projectId, target.fileId, file), () => `Uploading ${file.name} as a new version of ${target.title}.`);
          e.target.value = '';
        }}
      />
      <h2 id="files-heading" className="tracks-visually-hidden">
        Files
      </h2>

      <nav className="tracks-crumbs tracks-browser-crumbs" aria-label="Folder">
        <button type="button" className="tracks-link tracks-crumb" onClick={() => onNavigate(null)} {...dropProps(null)}>
          All files
        </button>
        {crumbs.map((f) => (
          <span key={f.folderId} className="tracks-crumb-wrap">
            <span aria-hidden="true">/</span>
            <button
              type="button"
              className="tracks-link tracks-crumb"
              aria-current={f.folderId === folderId ? 'page' : undefined}
              onClick={() => onNavigate(f.folderId)}
              {...dropProps(f.folderId)}
            >
              {f.name}
            </button>
          </span>
        ))}
      </nav>

      <div className="tracks-toolbar">
        {selectedKeys.length > 0 ? (
          <>
            <span className="tracks-dim tracks-meta">{selectedKeys.length} selected</span>
            <button type="button" className="tracks-button tracks-button-quiet" disabled={busy} onClick={() => setMoving(selectedKeys)}>
              Move&hellip;
            </button>
            {selectedKeys.every(canDelete) && (
              <button type="button" className="tracks-link tracks-link-danger" disabled={busy} onClick={() => remove(selectedKeys)}>
                Delete
              </button>
            )}
            <button type="button" className="tracks-link" onClick={() => setSelected(new Set())}>
              Clear
            </button>
          </>
        ) : (
          <>
            <button type="button" className="tracks-button" disabled={folderMissing} onClick={() => picker.current?.click()}>
              Upload
            </button>
            <NewFolder projectId={projectId} parentId={folderId} disabled={busy || folderMissing} onCreated={() => void load()} />
          </>
        )}
      </div>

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

      {!tree && !error && <p className="tracks-dim">Loading&hellip;</p>}
      {folderMissing && (
        <p className="tracks-dim">
          This folder no longer exists.{' '}
          <button type="button" className="tracks-link" onClick={() => onNavigate(null)}>
            Back to all files
          </button>
        </p>
      )}
      {here && !folderMissing && allKeys.length === 0 && (
        <p className="tracks-dim">
          {folderId ? 'This folder is empty.' : 'No files yet.'} Upload audio or drop files here (WAV, AIFF, FLAC, MP3,
          M4A or ZIP, up to 5 GB each).
        </p>
      )}

      {here && allKeys.length > 0 && (
        <ul className="tracks-list tracks-browser" aria-label="Folders and files">
          <li className="tracks-browser-head">
            <input
              type="checkbox"
              aria-label="Select all"
              checked={selectedKeys.length === allKeys.length}
              onChange={(e) => setSelected(new Set(e.target.checked ? allKeys : []))}
            />
            <span className="tracks-dim tracks-meta">Name</span>
          </li>
          {here.folders.map((f) => {
            const key = `d:${f.folderId}` as const;
            const n = itemCount(f.folderId);
            return (
              <li
                key={key}
                className="tracks-card tracks-row"
                draggable={renaming !== key}
                onDragStart={(e) => onDragStart(e, key)}
                {...dropProps(f.folderId)}
              >
                <input type="checkbox" aria-label={`Select ${f.name}`} checked={selected.has(key)} onChange={() => toggle(key)} />
                <FolderIcon />
                {renaming === key ? (
                  <RenameField initial={f.name} max={80} onSave={(name) => rename(key, name)} onCancel={() => setRenaming(null)} />
                ) : (
                  <button type="button" className="tracks-row-name" onClick={() => onNavigate(f.folderId)}>
                    {f.name}
                  </button>
                )}
                <span className="tracks-dim tracks-meta tracks-row-meta">{n === 1 ? '1 item' : `${n} items`}</span>
                <RowMenu
                  label={f.name}
                  onRename={() => setRenaming(key)}
                  onMove={() => setMoving([key])}
                  onDelete={canDelete(key) ? () => remove([key]) : undefined}
                />
              </li>
            );
          })}
          {here.files.map((f) => {
            const key = `f:${f.fileId}` as const;
            return (
              <li key={key} className="tracks-card tracks-row" draggable={renaming !== key} onDragStart={(e) => onDragStart(e, key)}>
                <input type="checkbox" aria-label={`Select ${f.title}`} checked={selected.has(key)} onChange={() => toggle(key)} />
                {f.activeVersion !== null ? (
                  <button
                    type="button"
                    className="tracks-row-play"
                    aria-label={player.isCurrent(f.fileId) && player.playing ? `Pause ${f.title}` : `Play ${f.title}`}
                    data-current={player.isCurrent(f.fileId) || undefined}
                    onClick={() => playFrom(f.fileId)}
                  >
                    {player.isCurrent(f.fileId) && player.playing ? <PauseGlyph /> : <PlayGlyph />}
                  </button>
                ) : (
                  <FileIcon />
                )}
                {renaming === key ? (
                  <RenameField initial={f.title} max={120} onSave={(name) => rename(key, name)} onCancel={() => setRenaming(null)} />
                ) : (
                  <Link href={fileHref(projectId, f.fileId)} className="tracks-row-name" draggable={false}>
                    {f.title}
                  </Link>
                )}
                <span className="tracks-dim tracks-meta tracks-row-meta">
                  {f.versionCount === 0 ? 'No versions' : `${f.versionCount} ${f.versionCount === 1 ? 'version' : 'versions'}`} &middot;{' '}
                  {formatDate(f.updatedAt)}
                  {f.commentCount > 0 && (
                    <span className="tracks-comment-count" title={`${f.commentCount} ${f.commentCount === 1 ? 'comment' : 'comments'}`}>
                      {' \u00b7 '}
                      <svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true">
                        <path d="M4 5h16v11H9l-5 4z" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
                      </svg>{' '}
                      {f.commentCount}
                      <span className="tracks-visually-hidden"> comments</span>
                    </span>
                  )}
                </span>
                <RowMenu
                  label={f.title}
                  onUploadVersion={() => pickVersion(f.fileId)}
                  onRename={() => setRenaming(key)}
                  onMove={() => setMoving([key])}
                  onDelete={canDelete(key) ? () => remove([key]) : undefined}
                />
              </li>
            );
          })}
        </ul>
      )}

      {tree && here && allKeys.length > 1 && (
        <p className="tracks-dim tracks-meta">
          Tip: drop audio files anywhere here to upload them; drag rows onto a folder or a breadcrumb to move them.
        </p>
      )}

      {moving && tree && (
        <MoveDialog
          tree={tree}
          projectName={projectName}
          items={moving}
          current={folderId}
          onCancel={() => setMoving(null)}
          onMove={(to) => {
            const keys = moving;
            setMoving(null);
            move(keys, to);
          }}
        />
      )}
    </section>
  );
}

function RowMenu({
  label,
  onUploadVersion,
  onRename,
  onMove,
  onDelete,
}: {
  label: string;
  onUploadVersion?: () => void;
  onRename: () => void;
  onMove: () => void;
  onDelete?: () => void;
}) {
  const ref = useRef<HTMLDetailsElement>(null);
  const pick = (fn: () => void) => () => {
    ref.current?.removeAttribute('open');
    fn();
  };
  return (
    <details ref={ref} className="tracks-menu">
      <summary aria-label={`Actions for ${label}`}>&ctdot;</summary>
      <div className="tracks-menu-items" role="menu">
        {onUploadVersion && (
          <button type="button" role="menuitem" onClick={pick(onUploadVersion)}>
            Upload version&hellip;
          </button>
        )}
        <button type="button" role="menuitem" onClick={pick(onRename)}>
          Rename
        </button>
        <button type="button" role="menuitem" onClick={pick(onMove)}>
          Move&hellip;
        </button>
        {onDelete && (
          <button type="button" role="menuitem" className="tracks-link-danger" onClick={pick(onDelete)}>
            Delete
          </button>
        )}
      </div>
    </details>
  );
}

function RenameField({
  initial,
  max,
  onSave,
  onCancel,
}: {
  initial: string;
  max: number;
  onSave: (name: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <form
      className="tracks-rename"
      onSubmit={(e) => {
        e.preventDefault();
        if (value.trim() && value.trim() !== initial) onSave(value);
        else onCancel();
      }}
    >
      <input
        aria-label="New name"
        value={value}
        maxLength={max}
        autoFocus
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => e.key === 'Escape' && onCancel()}
      />
      <button type="submit" className="tracks-link">
        Save
      </button>
      <button type="button" className="tracks-link" onClick={onCancel}>
        Cancel
      </button>
    </form>
  );
}

function NewFolder({
  projectId,
  parentId,
  disabled,
  onCreated,
}: {
  projectId: string;
  parentId: string | null;
  disabled: boolean;
  onCreated: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await api.POST('/projects/{projectId}/folders', {
      params: { path: { projectId } },
      body: { name, parentId },
    });
    setBusy(false);
    if (!res.data) {
      setError(errorMessage(res.error, "Couldn't create the folder."));
      return;
    }
    setName('');
    setOpen(false);
    onCreated();
  }

  if (!open) {
    return (
      <button type="button" className="tracks-button tracks-button-quiet" disabled={disabled} onClick={() => setOpen(true)}>
        New folder
      </button>
    );
  }
  return (
    <form className="tracks-rename" onSubmit={onSubmit}>
      <input
        aria-label="Folder name"
        placeholder="Folder name"
        value={name}
        maxLength={80}
        autoFocus
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}
      />
      <button type="submit" className="tracks-link" disabled={busy || !name.trim()}>
        {busy ? 'Creating\u2026' : 'Create'}
      </button>
      <button type="button" className="tracks-link" onClick={() => setOpen(false)}>
        Cancel
      </button>
      {error && (
        <span className="tracks-error" role="alert">
          {error}
        </span>
      )}
    </form>
  );
}

/** Pick a destination folder. Folders being moved, and everything inside them, can't be picked. */
function MoveDialog({
  tree,
  projectName,
  items,
  current,
  onCancel,
  onMove,
}: {
  tree: Tree;
  projectName: string;
  items: ItemKey[];
  current: string | null;
  onCancel: () => void;
  onMove: (to: string | null) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [to, setTo] = useState<string | null>(current);

  useEffect(() => {
    ref.current?.showModal();
  }, []);

  const blocked = useMemo(() => {
    const moving = items.filter((k) => k.startsWith('d:')).map((k) => k.slice(2));
    const out = new Set(moving);
    let grew = true;
    while (grew) {
      grew = false;
      for (const f of tree.folders) {
        if (f.parentId && out.has(f.parentId) && !out.has(f.folderId)) {
          out.add(f.folderId);
          grew = true;
        }
      }
    }
    return out;
  }, [items, tree.folders]);

  const rows = useMemo(() => {
    const out: { folder: Folder; depth: number }[] = [];
    const walk = (parentId: string | null, depth: number) => {
      for (const f of tree.folders.filter((x) => x.parentId === parentId)) {
        out.push({ folder: f, depth });
        walk(f.folderId, depth + 1);
      }
    };
    walk(null, 0);
    return out;
  }, [tree.folders]);

  return (
    <dialog ref={ref} className="tracks-dialog" onClose={onCancel} aria-labelledby="move-heading">
      <form
        method="dialog"
        onSubmit={(e) => {
          e.preventDefault();
          onMove(to);
        }}
      >
        <h2 id="move-heading">
          Move {items.length === 1 ? '1 item' : `${items.length} items`} to&hellip;
        </h2>
        <fieldset className="tracks-folder-picker">
          <legend className="tracks-visually-hidden">Destination folder</legend>
          <label className="tracks-folder-option">
            <input type="radio" name="to" checked={to === null} onChange={() => setTo(null)} />
            <span>{projectName} (all files)</span>
          </label>
          {rows.map(({ folder, depth }) => (
            <label
              key={folder.folderId}
              className="tracks-folder-option"
              style={{ paddingLeft: `${12 + (depth + 1) * 18}px` }}
              data-disabled={blocked.has(folder.folderId) || undefined}
            >
              <input
                type="radio"
                name="to"
                disabled={blocked.has(folder.folderId)}
                checked={to === folder.folderId}
                onChange={() => setTo(folder.folderId)}
              />
              <span>{folder.name}</span>
            </label>
          ))}
        </fieldset>
        <div className="tracks-actions">
          <button type="submit" className="tracks-button">
            Move here
          </button>
          <button type="button" className="tracks-link" onClick={() => ref.current?.close()}>
            Cancel
          </button>
        </div>
      </form>
    </dialog>
  );
}

function PlayGlyph() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
      <path d="M8 5l11 7-11 7z" fill="currentColor" />
    </svg>
  );
}

function PauseGlyph() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
      <path d="M8 5h3v14H8zM13 5h3v14h-3z" fill="currentColor" />
    </svg>
  );
}

function FolderIcon() {
  return (
    <svg className="tracks-row-icon" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
      <path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.6l2 2h8.4A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z" fill="currentColor" />
    </svg>
  );
}

function FileIcon() {
  return (
    <svg className="tracks-row-icon" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
      <path d="M9 18V6l10-2v12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
      <circle cx="6.5" cy="18" r="2.5" fill="currentColor" />
      <circle cx="16.5" cy="16" r="2.5" fill="currentColor" />
    </svg>
  );
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}
