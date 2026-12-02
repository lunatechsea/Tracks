'use client';

/**
 * App-wide player. One <audio> element lives in the root
 * layout, so playback continues while you browse. A queue (usually the
 * files in the folder you started from) plays in order with back/next and
 * repeat; the bottom bar shows it everywhere. Stream URLs are short-lived
 * CloudFront signed URLs: a fresh one is fetched a minute before expiry and
 * swapped in at the same position.
 */
import Link from 'next/link';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import { api, errorMessage } from './api';

export type QueueItem = {
  projectId: string;
  fileId: string;
  versionNo: number;
  title: string;
};

type Repeat = 'off' | 'all' | 'one';

type PlayerValue = {
  queue: QueueItem[];
  index: number;
  current: QueueItem | null;
  /** 'preview' once processed, else a browser-playable original. */
  source: 'preview' | 'original' | null;
  playing: boolean;
  currentTime: number;
  duration: number;
  repeat: Repeat;
  error: string | null;
  /** Start playing `items` from `start`, optionally at a time in the first item. */
  play: (items: QueueItem[], start?: number, atSec?: number) => void;
  toggle: () => void;
  seek: (sec: number) => void;
  next: () => void;
  prev: () => void;
  jump: (i: number) => void;
  cycleRepeat: () => void;
  stop: () => void;
  isCurrent: (fileId: string, versionNo?: number) => boolean;
};

const PlayerCtx = createContext<PlayerValue | null>(null);

export function usePlayer(): PlayerValue {
  const ctx = useContext(PlayerCtx);
  if (!ctx) throw new Error('usePlayer must be used inside <PlayerProvider>');
  return ctx;
}

const REFRESH_MARGIN_MS = 60 * 1000;
const MAX_TIMER_MS = 24 * 60 * 60 * 1000;

export function PlayerProvider({ children }: { children: ReactNode }) {
  const audio = useRef<HTMLAudioElement>(null);
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [index, setIndex] = useState(0);
  const [source, setSource] = useState<'preview' | 'original' | null>(null);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [repeat, setRepeat] = useState<Repeat>('off');
  const [error, setError] = useState<string | null>(null);
  /** Bumped to (re)load the current item; carries where to start. */
  const [load, setLoad] = useState<{ n: number; atSec: number } | null>(null);
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const current = queue[index] ?? null;

  const play = useCallback((items: QueueItem[], start = 0, atSec = 0) => {
    if (!items.length) return;
    setQueue(items);
    setIndex(Math.min(Math.max(start, 0), items.length - 1));
    setLoad((l) => ({ n: (l?.n ?? 0) + 1, atSec }));
  }, []);

  const jump = useCallback((i: number) => {
    setIndex(i);
    setLoad((l) => ({ n: (l?.n ?? 0) + 1, atSec: 0 }));
  }, []);

  const next = useCallback(() => {
    if (index + 1 < queue.length) jump(index + 1);
    else if (repeat === 'all' && queue.length) jump(0);
  }, [index, queue.length, repeat, jump]);

  const prev = useCallback(() => {
    const el = audio.current;
    // Like most players: back restarts the track unless you're near its start.
    if (el && el.currentTime > 3) el.currentTime = 0;
    else if (index > 0) jump(index - 1);
    else if (el) el.currentTime = 0;
  }, [index, jump]);

  const stop = useCallback(() => {
    clearTimeout(refreshTimer.current);
    const el = audio.current;
    if (el) {
      el.pause();
      el.removeAttribute('src');
      el.load();
    }
    setQueue([]);
    setIndex(0);
    setSource(null);
    setPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    setError(null);
  }, []);

  // Load the current item whenever `load` bumps.
  useEffect(() => {
    if (!load || !current) return;
    const el = audio.current;
    if (!el) return;
    let cancelled = false;
    clearTimeout(refreshTimer.current);
    setError(null);
    setCurrentTime(load.atSec);

    async function streamUrl(item: QueueItem) {
      const res = await api.GET('/projects/{projectId}/files/{fileId}/versions/{versionNo}/stream', {
        params: { path: { projectId: item.projectId, fileId: item.fileId, versionNo: String(item.versionNo) } },
      });
      if (!res.data) throw Object.assign(new Error(errorMessage(res.error, "Couldn't play this file.")), { status: res.response.status });
      return res.data;
    }

    function schedule(item: QueueItem, expiresAt: string) {
      // setTimeout fires at once for delays past ~24.8 days, so cap it.
      const wait = Math.min(MAX_TIMER_MS, Math.max(10_000, Date.parse(expiresAt) - Date.now() - REFRESH_MARGIN_MS));
      refreshTimer.current = setTimeout(() => void refresh(item), wait);
    }

    async function refresh(item: QueueItem) {
      try {
        const s = await streamUrl(item);
        if (cancelled || !el) return;
        const at = el.currentTime;
        const wasPlaying = !el.paused;
        el.src = s.url;
        await new Promise((r) => el.addEventListener('loadedmetadata', r, { once: true }));
        el.currentTime = at;
        if (wasPlaying) void el.play().catch(() => {});
        schedule(item, s.expiresAt);
      } catch {
        // Next attempt happens on the next play or seek error.
      }
    }

    const item = current;
    void (async () => {
      try {
        const s = await streamUrl(item);
        if (cancelled) return;
        setSource(s.source);
        el.src = s.url;
        if (load.atSec) {
          await new Promise((r) => el.addEventListener('loadedmetadata', r, { once: true }));
          el.currentTime = load.atSec;
        }
        await el.play().catch(() => setPlaying(false));
        schedule(item, s.expiresAt);
      } catch (err) {
        if (cancelled) return;
        const status = (err as { status?: number }).status;
        setError(`${item.title}: ${err instanceof Error ? err.message : "couldn't play"}`);
        // Not playable (e.g. a ZIP or unprocessed AIFF): move on to the next item.
        if (status === 409) next();
      }
    })();

    return () => {
      cancelled = true;
    };
    // `current` is read through `load`; reloading on every queue edit would restart playback.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load]);

  // Mirror the element's state.
  useEffect(() => {
    const el = audio.current;
    if (!el) return;
    const onTime = () => setCurrentTime(el.currentTime);
    const onDur = () => setDuration(Number.isFinite(el.duration) ? el.duration : 0);
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    el.addEventListener('timeupdate', onTime);
    el.addEventListener('durationchange', onDur);
    el.addEventListener('loadedmetadata', onDur);
    el.addEventListener('play', onPlay);
    el.addEventListener('pause', onPause);
    return () => {
      el.removeEventListener('timeupdate', onTime);
      el.removeEventListener('durationchange', onDur);
      el.removeEventListener('loadedmetadata', onDur);
      el.removeEventListener('play', onPlay);
      el.removeEventListener('pause', onPause);
    };
  }, []);

  // End of an item: repeat one, else next (which honours repeat all).
  useEffect(() => {
    const el = audio.current;
    if (!el) return;
    const onEnded = () => {
      if (repeat === 'one') {
        el.currentTime = 0;
        void el.play().catch(() => {});
      } else next();
    };
    el.addEventListener('ended', onEnded);
    return () => el.removeEventListener('ended', onEnded);
  }, [repeat, next]);

  const toggle = useCallback(() => {
    const el = audio.current;
    if (!el || !current) return;
    if (el.paused) void el.play().catch(() => {});
    else el.pause();
  }, [current]);

  const seek = useCallback((sec: number) => {
    const el = audio.current;
    if (el && Number.isFinite(sec)) el.currentTime = Math.max(0, Math.min(sec, el.duration || sec));
  }, []);

  // Keyboard: space plays/pauses, arrows seek 5s, unless you're typing.
  useEffect(() => {
    if (!current) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(t.tagName))) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const el = audio.current;
      if (!el) return;
      if (e.code === 'Space') {
        e.preventDefault();
        toggle();
      } else if (e.code === 'ArrowLeft') seek(el.currentTime - 5);
      else if (e.code === 'ArrowRight') seek(el.currentTime + 5);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [current, toggle, seek]);

  // Lock-screen / headphone controls.
  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    ms.metadata = current ? new MediaMetadata({ title: current.title, artist: `Version ${current.versionNo}`, album: 'Tracks' }) : null;
    const handlers: [MediaSessionAction, MediaSessionActionHandler | null][] = [
      ['play', current ? () => void audio.current?.play() : null],
      ['pause', current ? () => audio.current?.pause() : null],
      ['previoustrack', current ? prev : null],
      ['nexttrack', current && (index + 1 < queue.length || repeat === 'all') ? next : null],
      ['seekto', current ? (d) => d.seekTime !== undefined && seek(d.seekTime) : null],
    ];
    for (const [action, handler] of handlers) {
      try {
        ms.setActionHandler(action, handler);
      } catch {
        // Unsupported action in this browser.
      }
    }
  }, [current, index, queue.length, repeat, prev, next, seek]);

  useEffect(() => () => clearTimeout(refreshTimer.current), []);

  const value = useMemo<PlayerValue>(
    () => ({
      queue,
      index,
      current,
      source,
      playing,
      currentTime,
      duration,
      repeat,
      error,
      play,
      toggle,
      seek,
      next,
      prev,
      jump,
      cycleRepeat: () => setRepeat((r) => (r === 'off' ? 'all' : r === 'all' ? 'one' : 'off')),
      stop,
      isCurrent: (fileId, versionNo) =>
        !!current && current.fileId === fileId && (versionNo === undefined || current.versionNo === versionNo),
    }),
    [queue, index, current, source, playing, currentTime, duration, repeat, error, play, toggle, seek, next, prev, jump, stop],
  );

  return (
    <PlayerCtx.Provider value={value}>
      <div className={current ? 'tracks-has-player' : undefined}>{children}</div>
      <audio ref={audio} preload="metadata" crossOrigin="anonymous" hidden />
      <PlayerBar />
    </PlayerCtx.Provider>
  );
}

export function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

function PlayerBar() {
  const p = usePlayer();
  const [showQueue, setShowQueue] = useState(false);
  const [scrub, setScrub] = useState<number | null>(null);
  if (!p.current) return null;
  const { current } = p;
  const href = `/file?project=${encodeURIComponent(current.projectId)}&id=${encodeURIComponent(current.fileId)}`;
  const shown = scrub ?? p.currentTime;
  const repeatLabel = { off: 'Repeat off', all: 'Repeat all', one: 'Repeat one' }[p.repeat];

  return (
    <section className="tracks-player-bar" aria-label="Player">
      {showQueue && (
        <div className="tracks-queue" role="dialog" aria-label="Queue">
          <div className="tracks-queue-head">
            <span className="tracks-card-title">Queue</span>
            <button type="button" className="tracks-link" onClick={() => setShowQueue(false)}>
              Close
            </button>
          </div>
          <ol className="tracks-queue-list">
            {p.queue.map((q, i) => (
              <li key={`${q.fileId}:${q.versionNo}:${i}`}>
                <button
                  type="button"
                  className="tracks-queue-item"
                  aria-current={i === p.index ? 'true' : undefined}
                  onClick={() => p.jump(i)}
                >
                  <span className="tracks-queue-n">{i + 1}</span>
                  <span className="tracks-queue-title">{q.title}</span>
                  <span className="tracks-dim tracks-meta">v{q.versionNo}</span>
                </button>
              </li>
            ))}
          </ol>
        </div>
      )}
      <div className="tracks-player-bar-inner">
        <div className="tracks-player-now">
          <Link href={href} className="tracks-player-title" title={current.title}>
            {current.title}
          </Link>
          <span className="tracks-dim tracks-meta">
            v{current.versionNo}
            {p.source === 'original' && ' \u00b7 original'}
            {p.error && <span className="tracks-error"> &middot; {p.error}</span>}
          </span>
        </div>

        <div className="tracks-player-controls">
          <button type="button" className="tracks-icon-button" aria-label="Back" onClick={p.prev}>
            <Icon d="M7 6v12M19 6l-9 6 9 6z" />
          </button>
          <button
            type="button"
            className="tracks-icon-button tracks-play-button"
            aria-label={p.playing ? 'Pause' : 'Play'}
            onClick={p.toggle}
          >
            {p.playing ? <Icon d="M8 5h3v14H8zM13 5h3v14h-3z" fill /> : <Icon d="M8 5l11 7-11 7z" fill />}
          </button>
          <button
            type="button"
            className="tracks-icon-button"
            aria-label="Next"
            disabled={p.index + 1 >= p.queue.length && p.repeat !== 'all'}
            onClick={p.next}
          >
            <Icon d="M17 6v12M5 6l9 6-9 6z" />
          </button>
        </div>

        <div className="tracks-player-seek">
          <span className="tracks-meta tracks-dim tracks-time">{formatTime(shown)}</span>
          <input
            type="range"
            min={0}
            max={p.duration || 0}
            step={0.1}
            value={Math.min(shown, p.duration || 0)}
            aria-label="Seek"
            aria-valuetext={`${formatTime(shown)} of ${formatTime(p.duration)}`}
            onChange={(e) => setScrub(Number(e.target.value))}
            onPointerUp={() => {
              if (scrub !== null) p.seek(scrub);
              setScrub(null);
            }}
            onKeyUp={() => {
              if (scrub !== null) p.seek(scrub);
              setScrub(null);
            }}
          />
          <span className="tracks-meta tracks-dim tracks-time">{formatTime(p.duration)}</span>
        </div>

        <div className="tracks-player-extra">
          <button
            type="button"
            className="tracks-icon-button"
            aria-label={repeatLabel}
            aria-pressed={p.repeat !== 'off'}
            title={repeatLabel}
            data-on={p.repeat !== 'off' || undefined}
            onClick={p.cycleRepeat}
          >
            <Icon d="M4 12V9a3 3 0 0 1 3-3h11l-3-3M20 12v3a3 3 0 0 1-3 3H6l3 3" />
            {p.repeat === 'one' && <span className="tracks-repeat-one">1</span>}
          </button>
          <button
            type="button"
            className="tracks-icon-button"
            aria-label="Queue"
            aria-expanded={showQueue}
            title={`Queue (${p.queue.length})`}
            onClick={() => setShowQueue((s) => !s)}
          >
            <Icon d="M4 6h12M4 12h12M4 18h8M18 14v6l4-3z" />
          </button>
          <button type="button" className="tracks-icon-button" aria-label="Stop and close player" title="Close" onClick={p.stop}>
            <Icon d="M6 6l12 12M18 6L6 18" />
          </button>
        </div>
      </div>
    </section>
  );
}

function Icon({ d, fill = false }: { d: string; fill?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
      <path
        d={d}
        fill={fill ? 'currentColor' : 'none'}
        stroke={fill ? 'none' : 'currentColor'}
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
