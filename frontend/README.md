# Tracks frontend

The Tracks web app: a Next.js static export (no server), served from the site bucket by the
backend's `50-frontend` stack. It signs in with Cognito (Amplify Auth, SRP) and calls the API with a
typed client generated from `../services/openapi/openapi.json`.

## Develop

```bash
npm install
cp .env.example .env.local   # fill in from the /tracks/<env>/* SSM handles
npm run dev                  # http://localhost:3008
```

Add `http://localhost:3008` to the API and media CORS origins of a non-production environment to
use it against that backend.

## Checks

```bash
npm run api-types   # regenerate api/types.ts after the backend's openapi.json changes
npm run typecheck
npm run build       # writes the static export to out/
```

## Deploy

```bash
npm run deploy -- prod
```

`scripts/deploy.sh` reads the site bucket, CloudFront distribution, API URL and Cognito IDs from
`/tracks/<env>/*` in SSM, builds with them, uploads `out/` and invalidates CloudFront.

## Layout

- `app/`: pages (`/`, `/project`, `/file`, `/sign-in`; `/track` redirects to `/file`).
  Pages take ids from the query string, since a static export can't pre-render them.
- `app/_lib/`: auth, the API client, the upload queue, the player, the waveform, comments.
- `app/_ui/`: the logo, the theme toggle and the script that applies the saved theme.
- `api/`: the typed API client; `api/types.ts` is generated, don't edit it.
