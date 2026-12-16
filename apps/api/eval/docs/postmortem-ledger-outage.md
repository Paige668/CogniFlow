# Postmortem: Ledger Service Outage on 12 August 2026

Status: final. Author: Priya Raman. Reviewed in the reliability review on 19 August 2026.

## Summary

On 12 August 2026 the ledger service, which records every card payment before it is settled, returned errors for 47 minutes. Payments that reached the ledger during that window were declined. The outage was caused by a database migration that removed a column while the previous version of the service was still running and reading it. Service was restored by deploying a hotfix that added the column back; a plain rollback did not work.

## Impact

During the outage 3,180 card payments failed, affecting 212 merchants. No payment was recorded twice and no data was lost: every failed payment was declined cleanly, so customers were not charged. Four merchants with high volume asked for a written incident report, which account management sent on 14 August. We did not breach any contractual service level, but the outage used up most of the quarter's error budget for the payments API.

## Timeline (UTC)

- 09:02 — Deployment of ledger v4.18 starts. The release includes a migration that drops the column `settled_at_legacy`.
- 09:04 — The migration finishes. About half of the pods are still running v4.17.
- 09:06 — The error-rate alarm fires for the payments API.
- 09:15 — An incident is declared; Priya Raman is incident commander.
- 09:31 — A rollback to v4.17 is started. It fails, because v4.17 also reads `settled_at_legacy`, which no longer exists.
- 09:43 — A hotfix that re-creates the column as nullable is approved.
- 09:49 — The hotfix is deployed and error rates return to normal. The incident is closed at 10:20 after an hour of monitoring.

## Root cause

The v4.18 migration dropped `settled_at_legacy` in the same release that stopped using it. Our deployments are rolling: old and new pods serve traffic side by side for several minutes. The migration ran at the start of the deployment, so the old pods, which still selected the column, started failing on every write. Nothing in our pipeline checks whether a migration is compatible with the version of the code that is still running.

## What went well

The error-rate alarm fired four minutes after the migration finished, and the on-call engineer acknowledged it within two minutes. Because the ledger declines a payment when it cannot record it, the failure was clean: no partial writes had to be repaired afterwards.

## What went badly

The status page was updated 25 minutes after the incident was declared, so merchants learned about the problem from their own dashboards first. The rollback runbook assumes that any release can be rolled back, which is not true once a migration has removed data or columns, and we lost 12 minutes finding that out.

## Action items

- Adopt an expand-and-contract policy for schema changes: a column is removed only in a release after the one that stops reading it. Owner: Daniel Mbeki. Due: 30 September 2026.
- Add a CI check that blocks a migration from dropping a column that the currently deployed version still references. Owner: Sara Voss. Due: 15 October 2026.
- Require a status page update within 10 minutes of declaring an incident that affects merchants. Owner: Priya Raman. Due: 31 August 2026.
- Rewrite the rollback runbook to cover releases that contain migrations. Owner: Kenji Arora. Due: 31 October 2026.
