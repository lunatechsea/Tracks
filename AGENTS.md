AGENTS.md - agent operating contract for tracks
This repo is the backend, infrastructure and frontend for Tracks, a private track-sharing app for small invite-only projects. The frontend is a Next.js static export in frontend/, a separate npm project (not a workspace) served by the 50-frontend stack.

Rules
No ClickOps. Every AWS resource is CloudFormation in infra/cfn/, mirrored in Terraform in infra/terraform/. A change to one goes in the other in the same change. The only exceptions are SSM parameters written by infra/scripts/ operator scripts (SecureString secrets, plus the URL-signing public key that goes with one), and the SES production-access request.
No wildcard IAM. One execution role per Lambda, scoped to explicit resource ARNs. No dynamodb:* / s3:*, no AWS-managed broad policies, no shared Lambda role.
No secrets in source, build env or templates. SSM SecureString under /tracks/<env>/... only.
Routes live in one place. Declare a route in services/shared/src/routes.ts, add its RouteKey to infra/cfn/40-api.yaml (a test checks they match) and regenerate services/openapi/openapi.json. Terraform reads its routes from that file, so it needs no edit.
Authorization is membership or admin. Every handler that takes a projectId runs the one shared access check before doing anything else: members pass, admins (Cognito group, from the cognito:groups claim) pass as owners, everyone else gets 403. Admin-only routes check the same claim.
Idle cost stays under $5/month. Flag any new always-on cost before adding it.
Locked decisions
Frontend: Next.js static export (output: 'export'), Amplify Auth for Cognito SRP sign-in, a typed openapi-fetch client generated from services/openapi/openapi.json. No server rendering.
IaC: CloudFormation, operator-run deploys, no hosted CI. infra/terraform/ is an equivalent Terraform option for the same resources; use one or the other per environment, never both (they create resources with the same names).
Runtime: Node.js 24 (nodejs24.x, arm64), TypeScript, async handlers only.
Region / account: us-east-1, a single AWS account, default AWS CLI profile (override with AWS_PROFILE).
Conventions
Stacks tracks-<env>-<stack> (e.g. tracks-prod-10-data), deployed with infra/scripts/deploy.sh <env> <stack>.
Physical names tracks-<env>-<resource>; Lambdas tracks-<env>-<service>; IAM roles Tracks<Service><Purpose>Role. Bucket names add -<AccountId> (S3 names are global).
Cross-stack and cross-repo handles are SSM String parameters at /tracks/<env>/<domain>/<key>, not CloudFormation exports.
Tags: infra/cfn/00-shared-tags.yaml + Tags in infra/cfn/params/<env>/<stack>.json, applied by deploy.sh. In Terraform, the provider's default_tags. Don't add per-resource tag blocks.
Stateful resources (tables, buckets) get DeletionPolicy: Retain and UpdateReplacePolicy: Retain in CloudFormation, and prevent_destroy in Terraform.
Terraform is one root module, one .tf file per CloudFormation stack (see infra/terraform/README.md). It writes the same SSM handles, so infra/scripts/ work with either.
Conventional commits.
Definition of done
npm run verify passes (lint, typecheck, unit tests, OpenAPI drift check, cfn-lint).
If infra/terraform/ changed: terraform fmt -check, terraform validate and terraform test pass there (the test plans against mocked AWS; build dist/ and the ffmpeg layer first).
Affected stacks deploy cleanly to prod and a re-deploy reports no changes (with Terraform: terraform plan shows no changes).
If frontend/ or openapi.json changed: in frontend/, npm run api-types leaves api/types.ts unchanged, and npm run typecheck and npm run build pass.
This file is updated if a decision changed.
