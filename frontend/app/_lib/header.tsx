'use client';

/** The signed-in page header: brand (links home), the user's name, an Admin badge, Sign out and the light/dark toggle. */
import Link from 'next/link';
import { useRouter } from 'next/navigation';

import { ThemeToggle } from '../_ui/ThemeToggle';
import { TracksMark } from '../_ui/TracksMark';
import type { AuthUser } from './auth';

export function AppHeader({
  user,
  signOut,
  isAdmin = false,
}: {
  user: AuthUser;
  signOut: () => Promise<void>;
  isAdmin?: boolean;
}) {
  const router = useRouter();
  return (
    <header className="tracks-header">
      <Link href="/" className="tracks-brand">
        <TracksMark size={24} />
        <span>Tracks</span>
      </Link>
      <div className="tracks-account">
        <span className="tracks-dim">{user.name}</span>
        {isAdmin && <span className="tracks-badge">Admin</span>}
        <button type="button" className="tracks-link" onClick={() => void signOut().then(() => router.replace('/sign-in'))}>
          Sign out
        </button>
        <ThemeToggle />
      </div>
    </header>
  );
}
