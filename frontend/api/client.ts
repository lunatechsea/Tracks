/**
 * Typed Tracks API client on `openapi-fetch`. Every request and response
 * is type-checked against the generated `paths`.
 *
 * `getToken` returns the current Cognito ID token (the API's JWT
 * authorizer expects ID tokens). It runs on every request so a silently
 * refreshed token is always used.
 */
import createOpenApiClient, { type Client } from 'openapi-fetch';

import type { paths } from './types';

export type TracksClient = Client<paths>;

export function createClient(
  baseUrl: string,
  getToken: () => string | null | Promise<string | null>,
): TracksClient {
  // Look fetch up per request, so anything that replaces it later (tests, polyfills) is used.
  const client = createOpenApiClient<paths>({ baseUrl, fetch: (request) => globalThis.fetch(request) });
  client.use({
    async onRequest({ request }) {
      const token = await getToken();
      if (token) request.headers.set('authorization', `Bearer ${token}`);
      return request;
    },
  });
  return client;
}
