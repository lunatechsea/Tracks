# Tracks

Backend and infrastructure for Tracks, a private track-sharing app for small invite-only projects.
The frontend, a static single-page app, is not part of this repo.

- Agent rules: [AGENTS.md](AGENTS.md)

## Setup

Needs Node 24+, jq, AWS CLI v2 and Python 3.12 (for cfn-lint).

```bash
npm install
python3.12 -m venv .venv && .venv/bin/pip install -r requirements-dev.txt
npm run verify
```

## Deploy

Operator-run from a workstation with your default AWS CLI profile (override with `AWS_PROFILE`).

```bash
infra/scripts/deploy.sh prod 05-certificate   # waits for DNS validation on first run
infra/scripts/deploy.sh prod 10-data
infra/scripts/deploy.sh prod 15-email        # SES identity; DKIM verifies within minutes
infra/scripts/deploy.sh prod 20-auth         # Cognito user pool + SPA client
infra/scripts/generate-cf-signing-key.sh prod  # once: URL-signing key pair into SSM
infra/scripts/deploy.sh prod 30-media        # media bucket + media CloudFront
infra/scripts/build-ffmpeg-layer.sh            # once per ffmpeg version; needs Docker (e.g. colima)
infra/scripts/deploy.sh prod 35-processor    # ffmpeg layer + processor Lambda
infra/scripts/deploy.sh prod 40-api          # bundles and packages the Lambda first
infra/scripts/deploy.sh prod 50-frontend
infra/scripts/deploy.sh prod 60-observability # alarms + budget; confirm the SNS email once
```

A Terraform version of the same stacks is in [infra/terraform](infra/terraform/README.md).

Then publish the frontend: upload its static build to the bucket named in
`/tracks/prod/buckets/site` and invalidate the distribution in
`/tracks/prod/cloudfront/site-distribution-id`:

```bash
aws s3 sync out/ "s3://$(aws ssm get-parameter --name /tracks/prod/buckets/site --query Parameter.Value --output text)" --delete
aws cloudfront create-invalidation --paths '/*' --distribution-id "$(aws ssm get-parameter --name /tracks/prod/cloudfront/site-distribution-id --query Parameter.Value --output text)"
```

The frontend reads its config (API URL, Cognito pool and client IDs) from the `/tracks/prod/...`
handles below.

Invite a user (Cognito emails them a temporary password):

```bash
infra/scripts/seed-user.sh prod someone@example.com "Their Name"
```

Make someone a platform admin, or remove them (applies when their token next refreshes, within 60 minutes):

```bash
infra/scripts/set-admin.sh prod someone@example.com
infra/scripts/set-admin.sh prod someone@example.com --remove
```

Versions stuck in `processing` (uploaded before processing existed, or dead-lettered) can be sent through again; it's safe to re-run:

```bash
infra/scripts/requeue-unprocessed.sh prod --dry-run
infra/scripts/requeue-unprocessed.sh prod
```

Import an unzipped Boombox Takeout export, or any folder of audio, into a project. Subfolders become folders and each audio or ZIP file becomes a file; it acts as the member you name, and re-running skips what's already there. Always dry-run first:

```bash
infra/scripts/import-takeout.sh prod ~/Downloads/boombox-takeout --project "My Project" --as you@example.com --dry-run
infra/scripts/import-takeout.sh prod ~/Downloads/boombox-takeout --project "My Project" --as you@example.com
```

Add `--into "From Boombox"` to put everything under one folder.

After changing a route or schema in `services/shared`, run `npm run openapi`, commit `services/openapi/openapi.json`, and regenerate the frontend's API client from it.

| Stack | Creates | SSM handles |
| --- | --- | --- |
| `tracks-prod-05-certificate` | ACM cert for `tracks.example.com` + `*.tracks.example.com` | `/tracks/prod/acm/certificate-arn` |
| `tracks-prod-10-data` | DynamoDB table, site bucket, Lambda code bucket | `/tracks/prod/data/*`, `/tracks/prod/buckets/*` |
| `tracks-prod-15-email` | SES identity for `example.com` (DKIM, MAIL FROM `mail.example.com`) and its DNS records | `/tracks/prod/email/*` |
| `tracks-prod-20-auth` | Cognito user pool (invite only, SES sender), SPA client and `admins` group | `/tracks/prod/cognito/*` |
| `tracks-prod-30-media` | Private media bucket (lifecycle, CORS for part uploads), processing queue + DLQ, `media.tracks.example.com` CloudFront with signed URLs (key group, cache and CORS policies), DNS | `/tracks/prod/buckets/media*`, `/tracks/prod/media/*`, `/tracks/prod/cloudfront/key-pair-id`, `/tracks/prod/cloudfront/media-distribution-id` |
| `tracks-prod-35-processor` | ffmpeg layer, processor Lambda reading the 30-media queue | `/tracks/prod/lambda/processor-function-name` |
| `tracks-prod-40-api` | HTTP API, JWT authorizer, API Lambda, `api.tracks.example.com` | `/tracks/prod/api/base-url`, `/tracks/prod/lambda/api-function-name` |
| `tracks-prod-50-frontend` | SPA CloudFront, OAC, headers, DNS | `/tracks/prod/cloudfront/site-distribution-id`, `/tracks/prod/site/host` |
| `tracks-prod-60-observability` | Ops-alerts SNS topic (email), alarms on API 5xx/errors/throttles, processor errors, DLQ and backlog, $5 monthly budget on `Project=tracks` | `/tracks/prod/observability/alerts-topic-arn` |

Recovering data: [docs/runbooks/backup-and-restore.md](docs/runbooks/backup-and-restore.md).
