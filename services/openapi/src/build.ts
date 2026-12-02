// Builds the OpenAPI 3.1 document from the route registry and zod schemas
// in services/shared (the backend is the source of truth).
//
//   node services/openapi/src/build.ts           writes services/openapi/openapi.json
//   node services/openapi/src/build.ts --check   fails if the committed file is stale
//
// The monorepo vendors openapi.json into packages/tracks-api-contracts.

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import * as schemas from '../../shared/src/schemas.ts';
import { routes, type RouteDef } from '../../shared/src/routes.ts';

const OUT = fileURLToPath(new URL('../openapi.json', import.meta.url));

// Named schemas become components; everything else is inlined.
const named = new Map<z.ZodType, string>(
  (Object.entries(schemas) as [string, unknown][])
    .filter((entry): entry is [string, z.ZodType] => entry[1] instanceof z.ZodType)
    .map(([name, schema]) => [schema, name]),
);

const ref = (schema: z.ZodType) => {
  const name = named.get(schema);
  if (!name) throw new Error('route schemas must be exported from schemas.ts');
  return { $ref: `#/components/schemas/${name}` };
};

const errorResponse = (description: string) => ({
  description,
  content: { 'application/json': { schema: ref(schemas.ApiError) } },
});

function operation(route: RouteDef) {
  const pathParams = [...route.path.matchAll(/\{(\w+)\}/g)].map((m) => ({
    name: m[1],
    in: 'path',
    required: true,
    schema: { type: 'string' },
  }));

  return {
    operationId: route.operationId,
    summary: route.summary,
    ...(pathParams.length ? { parameters: pathParams } : {}),
    ...(route.request
      ? {
          requestBody: {
            required: true,
            content: { 'application/json': { schema: ref(route.request) } },
          },
        }
      : {}),
    responses: {
      [route.status]: route.response
        ? { description: 'OK', content: { 'application/json': { schema: ref(route.response) } } }
        : { description: 'No content' },
      ...(route.request ? { 400: errorResponse('Invalid request') } : {}),
      401: errorResponse('Missing, expired or wrong kind of token'),
      ...(pathParams.length
        ? {
            403: errorResponse('Not a member of the project, or not allowed to do this'),
            404: errorResponse('No such project, file or upload'),
          }
        : {}),
      ...(route.method !== 'GET' && pathParams.length ? { 409: errorResponse('Conflicts with current state') } : {}),
      500: errorResponse('Unexpected error'),
    },
  };
}

export function buildDocument() {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const route of Object.values(routes) as RouteDef[]) {
    (paths[route.path] ??= {})[route.method.toLowerCase()] = operation(route);
  }

  const components = Object.fromEntries(
    [...named].map(([schema, name]) => {
      const json = z.toJSONSchema(schema, { io: 'input' }) as Record<string, unknown>;
      delete json.$schema;
      return [name, json];
    }),
  );

  return {
    openapi: '3.1.0',
    info: {
      title: 'Tracks API',
      version: '1.0.0',
      description: 'Private file sharing for invite-only projects. Every route needs a Cognito ID token.',
    },
    servers: [{ url: 'https://api.tracks.example.com' }],
    security: [{ cognitoIdToken: [] }],
    paths,
    components: {
      securitySchemes: {
        cognitoIdToken: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
      },
      schemas: components,
    },
  };
}

const text = JSON.stringify(buildDocument(), null, 2) + '\n';

if (process.argv.includes('--check')) {
  let current = '';
  try {
    current = readFileSync(OUT, 'utf8');
  } catch {
    // Missing file counts as stale.
  }
  if (current !== text) {
    console.error('ERROR: services/openapi/openapi.json is stale. Run `npm run openapi` and commit the result.');
    process.exit(1);
  }
  console.log('OK: openapi.json is up to date');
} else {
  writeFileSync(OUT, text);
  console.log(`OK: wrote ${OUT}`);
}
