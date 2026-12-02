# Backup and restore

What protects Tracks' data, what doesn't, and how to recover. Region us-east-1, using your AWS CLI profile for the account (`--profile <profile>` or `AWS_PROFILE`).

## What's protected

| Data | Protection | Recovery window |
| --- | --- | --- |
| DynamoDB `tracks-prod-table` (projects, memberships, tracks, versions) | Point-in-time recovery, deletion protection, `DeletionPolicy: Retain` | Any second in the last 35 days |
| Cognito user pool `tracks-prod` | Deletion protection, `DeletionPolicy: Retain` | None for deleted users (see below) |
| Media bucket `tracks-prod-media-<account>` (originals, previews) | Private, `DeletionPolicy: Retain` | **None.** Versioning is off, so a deleted object is gone |
| SSM signing key | Re-creatable with `generate-cf-signing-key.sh --force` | n/a |

Previews can always be rebuilt from originals with `requeue-unprocessed.sh` (set the versions back to `processing` first). Originals are the only copy of each upload: deleting a track or project in the app deletes them for good, by design.

## Restore the table to a point in time

PITR restores into a **new** table; it never overwrites the live one.

1. Pick the time just before the damage (UTC), then restore:

   ```bash
   aws dynamodb restore-table-to-point-in-time \
     --source-table-name tracks-prod-table \
     --target-table-name tracks-prod-table-restore \
     --restore-date-time 2026-12-01T15:00:00Z
   aws dynamodb wait table-exists --table-name tracks-prod-table-restore
   ```

   The restored table has the same keys and GSI1, but not PITR, TTL, deletion protection or tags.

2. Copy back only what was lost. For one project, query its partition in the restored table and `put-item` each item into the live table (`PK = PROJECT#<id>`, plus `PK = TRACK#<trackId>` for each of its tracks' versions). Don't swap tables: every stack reads the table name from SSM, and the stacks own the live table.

3. Media for restored versions must still exist in the bucket. Versions whose originals are gone will show but won't play or download; delete them.

4. Delete the restore table when done:

   ```bash
   aws dynamodb delete-table --table-name tracks-prod-table-restore
   ```

## Lost or deleted users

Cognito can't export or restore passwords. Re-invite the person with `infra/scripts/seed-user.sh prod <email> "<name>"` (or from a project's member form). Their memberships are keyed by their old `sub`, so after re-inviting, re-add them to their projects; a table restore of the old memberships won't attach to the new account.

## Checks

- PITR status: `aws dynamodb describe-continuous-backups --table-name tracks-prod-table`
- Dead-lettered processing jobs: the `tracks-prod-processing-dlq` alarm; fix the cause, then `infra/scripts/requeue-unprocessed.sh prod`.
