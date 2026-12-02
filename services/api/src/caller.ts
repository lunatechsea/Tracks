import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import { HttpError } from './http.ts';

export const ADMINS_GROUP = 'admins';

/** The signed-in user, from the Cognito ID token the JWT authorizer verified. */
export type Caller = {
  sub: string;
  email: string;
  name: string;
  /** Display name for membership rows: the name, or the email if there's none. */
  displayName: string;
  isAdmin: boolean;
};

export function callerFrom(event: APIGatewayProxyEventV2WithJWTAuthorizer): Caller {
  const claims = event.requestContext.authorizer?.jwt?.claims ?? {};
  // The authorizer checks signature, issuer, expiry and audience. Only ID
  // tokens carry email and name, so access tokens are refused here.
  if (claims.token_use !== 'id' || typeof claims.sub !== 'string') {
    throw new HttpError(401, 'unauthorized', 'Sign in again.');
  }
  const email = typeof claims.email === 'string' ? claims.email : '';
  const name = typeof claims.name === 'string' ? claims.name.trim() : '';
  return {
    sub: claims.sub,
    email,
    name,
    displayName: name || email,
    isAdmin: groupsClaim(claims['cognito:groups']).includes(ADMINS_GROUP),
  };
}

/**
 * HTTP API JWT authorizers flatten array claims into a string like
 * "[admins editors]"; accept that form as well as a real array.
 */
function groupsClaim(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value !== 'string') return [];
  return value
    .replace(/^\[|\]$/g, '')
    .split(/[\s,]+/)
    .filter(Boolean);
}
