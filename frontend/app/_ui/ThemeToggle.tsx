'use client';

import { useEffect, useState, type CSSProperties } from 'react';
import { THEME_STORAGE_KEY } from './theme';

type Theme = 'light' | 'dark';

function readTheme(): Theme {
  const explicit = document.documentElement.dataset.theme;
  if (explicit === 'light' || explicit === 'dark') return explicit;
  return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

/** Sun/moon toggle. Follows OS preference until clicked; once toggled, the
 * choice persists in localStorage and wins over the OS setting. */
export function ThemeToggle({ style }: { style?: CSSProperties }) {
  const [theme, setTheme] = useState<Theme>('dark');
  const [hov, setHov] = useState(false);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
    setTheme(readTheme());

    // Track OS changes only while the user hasn't set an explicit preference.
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    const onChange = () => {
      if (!localStorage.getItem(THEME_STORAGE_KEY)) setTheme(mq.matches ? 'light' : 'dark');
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const toggle = () => {
    const next: Theme = theme === 'light' ? 'dark' : 'light';
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // localStorage unavailable (private mode, etc.) - the theme still applies for this load.
    }
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', next === 'light' ? '#eef3fa' : '#0a1628');
    setTheme(next);
  };

  if (!mounted) return null;

  const isLight = theme === 'light';
  return (
    <button
      onClick={toggle}
      onMouseEnter={() => setHov(true)}
      onMouseLeave={() => setHov(false)}
      aria-label={isLight ? 'Switch to dark mode' : 'Switch to light mode'}
      title={isLight ? 'Switch to dark mode' : 'Switch to light mode'}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: 34,
        height: 34,
        padding: 0,
        cursor: 'pointer',
        background: hov ? 'var(--tr-bg-elev)' : 'transparent',
        border: `1px solid ${hov ? 'var(--tr-line-strong)' : 'var(--tr-line)'}`,
        color: 'var(--tr-body)',
        transition: 'background 200ms, border-color 200ms, color 200ms',
        ...style,
      }}
    >
      {isLight ? (
        // moon (click to go dark)
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5Z"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinejoin="round"
          />
        </svg>
      ) : (
        // sun (click to go light)
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="12" cy="12" r="4.2" stroke="currentColor" strokeWidth="1.4" />
          {Array.from({ length: 8 }).map((_, i) => {
            const a = (i * 45 * Math.PI) / 180;
            const r1 = 7.4;
            const r2 = 9.8;
            return (
              <line
                key={i}
                x1={12 + Math.cos(a) * r1}
                y1={12 + Math.sin(a) * r1}
                x2={12 + Math.cos(a) * r2}
                y2={12 + Math.sin(a) * r2}
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
              />
            );
          })}
        </svg>
      )}
    </button>
  );
}
