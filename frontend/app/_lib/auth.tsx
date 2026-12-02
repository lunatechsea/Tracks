'use client';

/**
 * Auth state from Cognito via Amplify v6, shared through React context.
 * Static export means no server-side gate: pages read `useAuth()` and
 * redirect to /sign-in themselves.
 */
import { fetchAuthSession, signOut as amplifySignOut } from 'aws-amplify/auth';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';

import { configureAmplify } from './amplify';

export type AuthUser = {
  sub: string;
  email: string;
  name: string;
};

type AuthValue = {
  user: AuthUser | null;
  loading: boolean;
  refresh: () => Promise<void>;
  signOut: () => Promise<void>;
};

const AuthCtx = createContext<AuthValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    configureAmplify();
    try {
      const session = await fetchAuthSession();
      const claims = session.tokens?.idToken?.payload;
      if (!claims?.sub) {
        setUser(null);
      } else {
        const email = String(claims.email ?? '');
        setUser({ sub: String(claims.sub), email, name: String(claims.name ?? '') || email });
      }
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  const signOut = useCallback(async () => {
    configureAmplify();
    try {
      await amplifySignOut({ global: true });
    } catch {
      // A revoked or expired session still needs clearing locally.
      await amplifySignOut();
    }
    setUser(null);
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const value = useMemo(() => ({ user, loading, refresh, signOut }), [user, loading, refresh, signOut]);
  return <AuthCtx.Provider value={value}>{children}</AuthCtx.Provider>;
}

export function useAuth(): AuthValue {
  const ctx = useContext(AuthCtx);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}
