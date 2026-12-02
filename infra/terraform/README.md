# Terraform

A Terraform version of the CloudFormation stacks in `infra/cfn/`. It creates the same resources,
names them `<project>-<environment>-...`, and writes the same `/<project>/<environment>/...` SSM
handles, so `infra/scripts/*` and the frontend's build and deploy scripts work with either.

Use one or the other for a given environment, not both: they create resources with the same names.

## Files

One file per CloudFormation stack:

| File | Stack | What it creates |
| --- | --- | --- |
| `certificate.tf` | `05-certificate` | ACM certificate for `<app_host>` and `*.<app_host>` with DNS validation |
| `data.tf` | `10-data` | DynamoDB table, SPA site bucket and its CloudFront-only policy |
| `email.tf` | `15-email` | SES domain identity, DKIM, custom MAIL FROM and DNS records |
| `auth.tf` | `20-auth` | Invite-only Cognito user pool, SPA client, `admins` group |
| `media.tf` | `30-media` | Media bucket, processing queue + DLQ, signed-URL CloudFront distribution, DNS |
| `processor.tf` | `35-processor` | ffmpeg layer, processor Lambda, SQS event source |
| `api.tf` | `40-api` | HTTP API, JWT authorizer, API Lambda, routes, custom domain, DNS |
| `frontend.tf` | `50-frontend` | SPA CloudFront distribution, security headers, DNS |
| `observability.tf` | `60-observability` | SNS alerts topic, alarms, monthly cost budget |
| `ssm.tf` | (all) | The SSM String handles every stack publishes |

API routes are read from `services/openapi/openapi.json`, which is generated from
`services/shared/src/routes.ts`, so there is no second route list to keep in sync.

Differences from the CloudFormation version:

- Lambda code and the ffmpeg layer are uploaded directly from zip files, so there is no Lambda
  code bucket.
- `ManagedBy` is `terraform`, and `Environment`, `Owner` and `Project` are applied with the
  provider's `default_tags`.
- `aws_region` can be any region. The CloudFront certificate is always issued in us-east-1; if
  `aws_region` is somewhere else, a second certificate is issued there for the API domain.
- `deletion_protection` controls the table and user pool together. Stateful resources (table,
  buckets, SES identity) have `prevent_destroy`, the equivalent of `DeletionPolicy: Retain`.

## Prerequisites

- Terraform 1.6 or later, the AWS CLI v2, credentials for the target account.
- A Route 53 public hosted zone holding `app_host` and `mail_domain`.
- Activate `Project` as a cost allocation tag in Billing, so the budget can filter on it.
- New SES accounts are in the sandbox: request production access before inviting real users.

## Deploy

From the repo root:

1. Build the Lambda code and the ffmpeg layer (Terraform zips `dist/api`, `dist/processor` and
   `build/layers/ffmpeg`):

   ```bash
   infra/scripts/build-lambdas.sh
   infra/scripts/build-ffmpeg-layer.sh
   ```

2. Create the CloudFront URL-signing key pair in SSM (once per environment):

   ```bash
   infra/scripts/generate-cf-signing-key.sh prod
   ```

3. Fill in the variables:

   ```bash
   cp infra/terraform/terraform.tfvars.example infra/terraform/terraform.tfvars
   ```

4. Apply. The first apply waits for certificate DNS validation (usually 5-30 minutes).

   ```bash
   cd infra/terraform
   terraform init
   terraform apply
   ```

5. Confirm the SNS subscription email sent to `alert_email`, then invite the first user with
   `infra/scripts/seed-user.sh` and make them an admin with `infra/scripts/set-admin.sh`.

State is local by default. For anything shared, configure the S3 backend sketched in
`versions.tf`.

The scripts in `infra/scripts/` use the `/tracks/<env>/...` SSM prefix, so keep the default
`project = "tracks"` if you use them unchanged.

## Rotating the URL-signing key

CloudFront public keys can't be edited. Run `generate-cf-signing-key.sh <env> --force`, bump
`signing_key_version`, and apply.

## Tests

`tests/plan.tftest.hcl` plans the whole configuration against mocked AWS providers, with no
credentials needed, and checks route count, naming and the second-region certificate. It needs
the build outputs from step 1.

```bash
cd infra/terraform
terraform init
terraform test
```
