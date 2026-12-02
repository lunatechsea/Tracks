'use client';

import type { components } from '@/api';
import { useEffect, useRef, useState } from 'react';

import { api } from './api';
import { formatTime, usePlayer, type QueueItem } from './player';

type Version = components['schemas']['Version'];

/**
 * The waveform for one version, driven by the app-wide player.
 * wavesurfer.js decodes the preview into its own silent media element and
 * only draws: the shared player does the playing, this follows its
 * position, and clicking or dragging seeks it (starting this version if
 * something else is playing). Originals (before processing) get a plain
 * play button, since they can be gigabytes.
 */
export type WaveMarker = { commentId: string; atSec: number; initials: string; label: string };

export function Waveform({
  item,
  version,
  isActive,
  markers = [],
  onMarker,
}: {
  item: QueueItem;
  version: Version;
  isActive: boolean;
  /** Timestamped comment threads, drawn as avatars along the waveform. */
  markers?: WaveMarker[];
  onMarker?: (commentId: string) => void;
}) {
  const player = usePlayer();
  const container = useRef<HTMLDivElement>(null);
  const ws = useRef<import('wavesurfer.js').default | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'original' | 'error'>('loading');
  const isCurrent = player.isCurrent(item.fileId, item.versionNo);
  // Interaction handlers read the latest player through a ref.
  const latest = useRef({ player, item, isCurrent });
  latest.current = { player, item, isCurrent };

  useEffect(() => {
    let cancelled = false;
    const silent = document.createElement('audio');
    silent.muted = true;
    silent.crossOrigin = 'anonymous';
    void (async () => {
      const res = await api.GET('/projects/{projectId}/files/{fileId}/versions/{versionNo}/stream', {
        params: { path: { projectId: item.projectId, fileId: item.fileId, versionNo: String(item.versionNo) } },
      });
      if (cancelled) return;
      if (!res.data) {
        setState('error');
        return;
      }
      if (res.data.source !== 'preview' || !container.current) {
        setState('original');
        return;
      }
      const { default: WaveSurfer } = await import('wavesurfer.js');
      if (cancelled || !container.current) return;
      const w = WaveSurfer.create({
        container: container.current,
        media: silent,
        height: 72,
        normalize: true,
        dragToSeek: true,
        barWidth: 2,
        barGap: 1,
        barRadius: 1,
        waveColor: cssColor('--tr-line-strong'),
        progressColor: cssColor('--tr-signal'),
        cursorColor: cssColor('--tr-fg-bright'),
      });
      ws.current = w;
      // The canvas is drawn with resolved colors, so redraw them when the theme flips.
      const recolor = () =>
        w.setOptions({
          waveColor: cssColor('--tr-line-strong'),
          progressColor: cssColor('--tr-signal'),
          cursorColor: cssColor('--tr-fg-bright'),
        });
      const observer = new MutationObserver(recolor);
      observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
      const mq = window.matchMedia('(prefers-color-scheme: light)');
      mq.addEventListener('change', recolor);
      w.on('destroy', () => {
        observer.disconnect();
        mq.removeEventListener('change', recolor);
      });
      w.on('ready', () => !cancelled && setState('ready'));
      w.on('error', () => !cancelled && setState('error'));
      w.on('interaction', (t: number) => {
        const { player: p, item: it, isCurrent: cur } = latest.current;
        if (cur) p.seek(t);
        else p.play([it], 0, t);
      });
      await w.load(res.data.url).catch(() => undefined);
    })();
    return () => {
      cancelled = true;
      ws.current?.destroy();
      ws.current = null;
      silent.removeAttribute('src');
    };
  }, [item.projectId, item.fileId, item.versionNo]);

  // Follow the shared player's position while this version is the one playing.
  useEffect(() => {
    const w = ws.current;
    if (!w || state !== 'ready') return;
    w.setTime(isCurrent ? player.currentTime : 0);
  }, [isCurrent, player.currentTime, state]);

  const playing = isCurrent && player.playing;
  return (
    <section className="tracks-section tracks-player" aria-label={`Version ${version.versionNo}`}>
      <div className="tracks-player-head">
        <button
          type="button"
          className="tracks-icon-button tracks-play-button tracks-play-big"
          aria-label={playing ? 'Pause' : `Play version ${version.versionNo}`}
          onClick={() => (isCurrent ? player.toggle() : player.play([item]))}
        >
          <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
            <path d={playing ? 'M8 5h3v14H8zM13 5h3v14h-3z' : 'M8 5l11 7-11 7z'} fill="currentColor" />
          </svg>
        </button>
        <div className="tracks-version-main">
          <span className="tracks-card-title">
            v{version.versionNo}
            {isActive ? ' \u00b7 active' : ''} &middot; {version.fileName}
          </span>
          <span className="tracks-dim tracks-meta">
            {isCurrent ? `${formatTime(player.currentTime)} / ${formatTime(player.duration)}` : version.durationSec != null ? formatTime(version.durationSec) : ''}
          </span>
        </div>
      </div>
      <div className="tracks-wave-wrap" hidden={state === 'original' || state === 'error'}>
        <div ref={container} className="tracks-wave" aria-hidden="true" />
        {state === 'ready' && version.durationSec ? (
          <div className="tracks-markers">
            {markers.map((m) => (
              <button
                key={m.commentId}
                type="button"
                className="tracks-marker"
                style={{ left: `${Math.min(100, (m.atSec / version.durationSec!) * 100)}%` }}
                title={m.label}
                aria-label={m.label}
                onClick={() => {
                  if (isCurrent) {
                    player.seek(m.atSec);
                    if (!player.playing) player.toggle();
                  } else player.play([item], 0, m.atSec);
                  onMarker?.(m.commentId);
                }}
              >
                {m.initials}
              </button>
            ))}
          </div>
        ) : null}
      </div>
      {state === 'loading' && <p className="tracks-dim tracks-meta">Drawing the waveform&hellip;</p>}
      {state === 'original' && (
        <p className="tracks-dim tracks-meta">Plays the original file; the waveform appears once processing finishes.</p>
      )}
      {state === 'error' && <p className="tracks-dim tracks-meta">The waveform couldn&apos;t be drawn; playback still works.</p>}
    </section>
  );
}

/** A theme token resolved to a color the canvas understands (tokens may be color-mix()). */
function cssColor(token: string): string {
  const probe = document.createElement('span');
  probe.style.color = `var(${token})`;
  probe.style.display = 'none';
  document.body.appendChild(probe);
  const color = getComputedStyle(probe).color;
  probe.remove();
  return color;
}

