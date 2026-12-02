'use client';

/**
 * Comments on a version: a composer stamped with the playhead
 * time, @mentions of project members (emailed by the API), quick replies,
 * threads with one level of replies, and edit/delete. Clicking a comment's
 * time plays the version from there in the app-wide player.
 */
import type { components } from '@/api';
import { useEffect, useMemo, useRef, useState } from 'react';

import { api, errorMessage } from './api';
import { formatTime, usePlayer, type QueueItem } from './player';

export type Comment = components['schemas']['Comment'];
type Member = components['schemas']['ProjectMember'];

const QUICK_REPLIES = ['Sounds great!', 'Love this!', '\u{1f44d}'];

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '?') + (parts.length > 1 ? (parts.at(-1)?.[0] ?? '') : '')).toUpperCase();
}

const rtf = typeof Intl !== 'undefined' ? new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' }) : null;
function ago(iso: string): string {
  const sec = (Date.parse(iso) - Date.now()) / 1000;
  const steps: [Intl.RelativeTimeFormatUnit, number][] = [
    ['year', 31536000], ['month', 2592000], ['week', 604800], ['day', 86400], ['hour', 3600], ['minute', 60],
  ];
  for (const [unit, size] of steps) if (Math.abs(sec) >= size) return rtf?.format(Math.round(sec / size), unit) ?? iso;
  return 'just now';
}

export function CommentsPanel({
  item,
  comments,
  members,
  selfSub,
  isOwner,
  highlightId,
  onChanged,
}: {
  /** The version being discussed. */
  item: QueueItem;
  /** This version's comments. */
  comments: Comment[];
  members: Member[];
  selfSub: string;
  isOwner: boolean;
  highlightId: string | null;
  onChanged: () => void;
}) {
  const player = usePlayer();
  const [sort, setSort] = useState<'time' | 'recent'>('time');
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const threads = useMemo(() => {
    const roots = comments.filter((c) => c.parentId === null);
    const replies = (id: string) => comments.filter((c) => c.parentId === id);
    const sorted = [...roots].sort((a, b) => {
      if (sort === 'recent') {
        const last = (c: Comment) => [c, ...replies(c.commentId)].reduce((m, x) => (x.createdAt > m ? x.createdAt : m), c.createdAt);
        return last(b).localeCompare(last(a));
      }
      // By time in the song; general comments after timestamped ones, oldest first.
      if (a.atSec === null && b.atSec === null) return a.createdAt.localeCompare(b.createdAt);
      if (a.atSec === null) return 1;
      if (b.atSec === null) return -1;
      return a.atSec - b.atSec;
    });
    return sorted.map((root) => ({ root, replies: replies(root.commentId) }));
  }, [comments, sort]);

  // Scroll to a comment linked from an email (?c=...).
  useEffect(() => {
    if (!highlightId) return;
    document.getElementById(`comment-${highlightId}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [highlightId, comments.length]);

  function playAt(sec: number) {
    if (player.isCurrent(item.fileId, item.versionNo)) {
      player.seek(sec);
      if (!player.playing) player.toggle();
    } else player.play([item], 0, sec);
  }

  async function remove(c: Comment) {
    if (!window.confirm('Delete this comment?')) return;
    setError(null);
    const res = await api.DELETE('/projects/{projectId}/files/{fileId}/comments/{commentId}', {
      params: { path: { projectId: item.projectId, fileId: item.fileId, commentId: c.commentId } },
    });
    if (res.error) setError(errorMessage(res.error, "Couldn't delete the comment."));
    onChanged();
  }

  const renderComment = (c: Comment, isReply: boolean) => (
    <article
      key={c.commentId}
      id={`comment-${c.commentId}`}
      className="tracks-comment"
      data-highlight={c.commentId === highlightId || undefined}
      data-reply={isReply || undefined}
    >
      <span className="tracks-avatar" aria-hidden="true">
        {c.deleted ? '\u2013' : initials(c.authorName)}
      </span>
      <div className="tracks-comment-body">
        {c.deleted ? (
          <p className="tracks-dim tracks-meta">Comment deleted</p>
        ) : (
          <>
            <div className="tracks-comment-meta">
              <span className="tracks-card-title">{c.authorName || 'Someone'}</span>
              {c.atSec !== null && (
                <button type="button" className="tracks-time-chip" onClick={() => playAt(c.atSec!)} aria-label={`Play from ${formatTime(c.atSec)}`}>
                  {formatTime(c.atSec)}
                </button>
              )}
              <span className="tracks-dim tracks-meta" title={new Date(c.createdAt).toLocaleString()}>
                {ago(c.createdAt)}
                {c.editedAt && ' \u00b7 edited'}
              </span>
            </div>
            {editing === c.commentId ? (
              <Composer
                item={item}
                members={members}
                selfSub={selfSub}
                initial={c.body}
                submitLabel="Save"
                onCancel={() => setEditing(null)}
                onSubmit={async (body) => {
                  const res = await api.PATCH('/projects/{projectId}/files/{fileId}/comments/{commentId}', {
                    params: { path: { projectId: item.projectId, fileId: item.fileId, commentId: c.commentId } },
                    body: { body },
                  });
                  if (!res.data) throw new Error(errorMessage(res.error, "Couldn't save the comment."));
                  setEditing(null);
                  onChanged();
                }}
              />
            ) : (
              <p className="tracks-comment-text">
                <MentionText text={c.body} members={members} />
              </p>
            )}
            {editing !== c.commentId && (
              <div className="tracks-comment-actions">
                {!isReply && (
                  <button type="button" className="tracks-link" onClick={() => setReplyTo(replyTo === c.commentId ? null : c.commentId)}>
                    Reply
                  </button>
                )}
                {c.authorSub === selfSub && (
                  <button type="button" className="tracks-link" onClick={() => setEditing(c.commentId)}>
                    Edit
                  </button>
                )}
                {(c.authorSub === selfSub || isOwner) && (
                  <button type="button" className="tracks-link tracks-link-danger" onClick={() => void remove(c)}>
                    Delete
                  </button>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </article>
  );

  const total = comments.filter((c) => !c.deleted).length;
  return (
    <section className="tracks-section" aria-labelledby="comments-heading">
      <div className="tracks-title-row">
        <h2 id="comments-heading" className="tracks-subtitle">
          Comments on v{item.versionNo} {total > 0 && <span className="tracks-dim">({total})</span>}
        </h2>
        {threads.length > 1 && (
          <label className="tracks-dim tracks-meta tracks-sort">
            Sort{' '}
            <select className="tracks-select" value={sort} onChange={(e) => setSort(e.target.value as 'time' | 'recent')}>
              <option value="time">By time in the song</option>
              <option value="recent">Most recent activity</option>
            </select>
          </label>
        )}
      </div>

      <Composer
        item={item}
        members={members}
        selfSub={selfSub}
        withTime
        quickReplies
        submitLabel="Comment"
        onSubmit={async (body, mentions, atSec) => {
          const res = await api.POST('/projects/{projectId}/files/{fileId}/comments', {
            params: { path: { projectId: item.projectId, fileId: item.fileId } },
            body: { versionNo: item.versionNo, atSec, body, mentions },
          });
          if (!res.data) throw new Error(errorMessage(res.error, "Couldn't post the comment."));
          onChanged();
        }}
      />

      {error && (
        <p className="tracks-error" role="alert">
          {error}
        </p>
      )}

      {threads.length === 0 ? (
        <p className="tracks-dim tracks-meta">No comments on this version yet. Play it and leave one at the moment you mean.</p>
      ) : (
        <div className="tracks-threads">
          {threads.map(({ root, replies }) => (
            <div key={root.commentId} className="tracks-thread">
              {renderComment(root, false)}
              {replies.map((r) => renderComment(r, true))}
              {replyTo === root.commentId && (
                <div className="tracks-reply-box">
                  <Composer
                    item={item}
                    members={members}
                    selfSub={selfSub}
                    autoFocus
                    submitLabel="Reply"
                    placeholder="Reply&hellip;"
                    onCancel={() => setReplyTo(null)}
                    onSubmit={async (body, mentions) => {
                      const res = await api.POST('/projects/{projectId}/files/{fileId}/comments', {
                        params: { path: { projectId: item.projectId, fileId: item.fileId } },
                        body: { versionNo: item.versionNo, parentId: root.commentId, body, mentions },
                      });
                      if (!res.data) throw new Error(errorMessage(res.error, "Couldn't post the reply."));
                      setReplyTo(null);
                      onChanged();
                    }}
                  />
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/** "@Name" for members, highlighted. */
function MentionText({ text, members }: { text: string; members: Member[] }) {
  const names = members.map((m) => m.displayName).filter(Boolean).sort((a, b) => b.length - a.length);
  if (!names.length) return <>{text}</>;
  const pattern = new RegExp(`(@(?:${names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')}))`, 'g');
  return (
    <>
      {text.split(pattern).map((part, i) =>
        i % 2 === 1 ? (
          <span key={i} className="tracks-mention">
            {part}
          </span>
        ) : (
          part
        ),
      )}
    </>
  );
}

function Composer({
  item,
  members,
  selfSub,
  initial = '',
  withTime = false,
  quickReplies = false,
  autoFocus = false,
  submitLabel,
  placeholder = 'Comment\u2026 (@ to mention)',
  onSubmit,
  onCancel,
}: {
  item: QueueItem;
  members: Member[];
  selfSub: string;
  initial?: string;
  withTime?: boolean;
  quickReplies?: boolean;
  autoFocus?: boolean;
  submitLabel: string;
  placeholder?: string;
  onSubmit: (body: string, mentions: string[], atSec: number | null) => Promise<void>;
  onCancel?: () => void;
}) {
  const player = usePlayer();
  const [body, setBody] = useState(initial);
  const [useTime, setUseTime] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState<{ start: number; text: string } | null>(null);
  const [pick, setPick] = useState(0);
  const area = useRef<HTMLTextAreaElement>(null);

  // The time comes from the player only while this version is the one playing.
  const isCurrent = player.isCurrent(item.fileId, item.versionNo);
  const atSec = withTime && isCurrent && useTime ? Math.floor(player.currentTime * 10) / 10 : null;

  const others = members.filter((m) => m.userSub !== selfSub && m.displayName);
  const suggestions = query
    ? others.filter((m) => m.displayName.toLowerCase().includes(query.text.toLowerCase())).slice(0, 6)
    : [];

  function mentionedSubs(text: string): string[] {
    return others.filter((m) => text.includes(`@${m.displayName}`)).map((m) => m.userSub);
  }

  function onType(value: string, caret: number) {
    setBody(value);
    const before = value.slice(0, caret);
    const m = /(^|\s)@([^\s@]{0,30})$/.exec(before);
    setQuery(m ? { start: caret - m[2]!.length - 1, text: m[2]! } : null);
    setPick(0);
  }

  function insert(member: Member) {
    if (!query) return;
    const caret = area.current?.selectionStart ?? body.length;
    const next = `${body.slice(0, query.start)}@${member.displayName} ${body.slice(caret)}`;
    setBody(next);
    setQuery(null);
    requestAnimationFrame(() => {
      const pos = query.start + member.displayName.length + 2;
      area.current?.focus();
      area.current?.setSelectionRange(pos, pos);
    });
  }

  async function send(text: string) {
    const trimmed = text.trim();
    if (!trimmed) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit(trimmed, mentionedSubs(trimmed), atSec);
      if (!initial) setBody('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="tracks-composer"
      onSubmit={(e) => {
        e.preventDefault();
        void send(body);
      }}
    >
      {withTime && (
        <div className="tracks-composer-time">
          {isCurrent ? (
            <label className="tracks-dim tracks-meta">
              <input type="checkbox" checked={useTime} onChange={(e) => setUseTime(e.target.checked)} /> at{' '}
              <span className="tracks-time-chip" aria-live="off">
                {formatTime(player.currentTime)}
              </span>
            </label>
          ) : (
            <span className="tracks-dim tracks-meta">General comment &middot; play this version to comment at a moment</span>
          )}
        </div>
      )}
      <div className="tracks-composer-field">
        <textarea
          ref={area}
          value={body}
          rows={body.includes('\n') || body.length > 80 ? 3 : 1}
          maxLength={2000}
          placeholder={placeholder}
          aria-label={placeholder}
          autoFocus={autoFocus}
          onChange={(e) => onType(e.target.value, e.target.selectionStart)}
          onKeyDown={(e) => {
            if (suggestions.length) {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setPick((p) => (p + 1) % suggestions.length);
                return;
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault();
                setPick((p) => (p - 1 + suggestions.length) % suggestions.length);
                return;
              }
              if (e.key === 'Enter' || e.key === 'Tab') {
                e.preventDefault();
                insert(suggestions[pick]!);
                return;
              }
            }
            if (e.key === 'Escape') {
              if (query) setQuery(null);
              else onCancel?.();
            }
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              void send(body);
            }
          }}
        />
        {suggestions.length > 0 && (
          <ul className="tracks-mention-list" role="listbox" aria-label="Mention someone">
            {suggestions.map((m, i) => (
              <li key={m.userSub} role="option" aria-selected={i === pick}>
                <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => insert(m)}>
                  <span className="tracks-avatar tracks-avatar-sm" aria-hidden="true">
                    {initials(m.displayName)}
                  </span>
                  {m.displayName}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="tracks-actions">
        <button type="submit" className="tracks-button" disabled={busy || !body.trim()}>
          {busy ? 'Posting\u2026' : submitLabel}
        </button>
        {onCancel && (
          <button type="button" className="tracks-link" onClick={onCancel}>
            Cancel
          </button>
        )}
        {quickReplies &&
          QUICK_REPLIES.map((q) => (
            <button key={q} type="button" className="tracks-chip" disabled={busy} onClick={() => void send(q)}>
              {q}
            </button>
          ))}
      </div>
      {error && (
        <p className="tracks-error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
