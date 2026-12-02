// 40-api.yaml lists routes by hand; this keeps it in step with the registry.
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { routeKey, routes, type RouteDef } from '../services/shared/src/routes.ts';

it('40-api.yaml declares exactly the registry routes', () => {
  const yaml = readFileSync(new URL('../infra/cfn/40-api.yaml', import.meta.url), 'utf8');
  const declared = [...yaml.matchAll(/RouteKey:\s*"([^"]+)"/g)].map((m) => m[1]).sort();
  const registry = (Object.values(routes) as RouteDef[]).map(routeKey).sort();
  expect(declared).toEqual(registry);
});
