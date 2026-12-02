/**
 * The app's API client. Sends the Cognito ID token, which the API's JWT
 * authorizer expects (it carries the caller's email and name).
 */
import { createClient } from '@/api';
import { fetchAuthSession } from 'aws-amplify/auth';

import { configureAmplify } from './amplify';

const API_BASE_URL = process.env.NEXT_PUBLIC_API_BASE_URL ?? '';

export const api = createClient(API_BASE_URL, async () => {
  configureAmplify();
  try {
    const session = await fetchAuthSession();
    return session.tokens?.idToken?.toString() ?? null;
  } catch {
    return null;
  }
});

/** Pulls the message out of an API error body, with a fallback. */
export function errorMessage(error: unknown, fallback: string): string {
  if (error && typeof error === 'object' && 'error' in error) {
    const inner = (error as { error?: { message?: unknown } }).error;
    if (typeof inner?.message === 'string') return inner.message;
  }
  return fallback;
}
