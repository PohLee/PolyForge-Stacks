# Codebase grooming release checks

This checklist covers the Stacks portion of the [integration requirements](codebase-grooming.md#integration-requirements). Run the listed suites on the release candidate. A fixture demonstrates a local decision or transition. It cannot establish that an external system performed the action it reports.

## Evidence to collect

| Requirement | Stacks check | Additional evidence for release |
| --- | --- | --- |
| Host support, activation and resume | Check default-off behavior in the [offline archive test](../scripts/test-archive.mjs) and run the capability tests | Record immutable host, pack and capability versions, project scope, selected level and rejection on an incompatible host |
| Audit completeness, including zero findings | [Portable](../test/grooming-portable.test.mjs) and [proof](../test/grooming-evidence.test.mjs) tests | Replay a real project with an unavailable scanner and inspect the report's named coverage gaps |
| Dynamic references and the observation period | Proof tests for a plugin consumer, continuous coverage, day 10 to day 18 use, fresh observation and dated releases. Portable tests for open PRs, zero grace, shorter settings and migration protections | Reconcile a scoped audit after restart with actual plugin registrations, deployment history, flags and rollback commitments |
| Independent decisions and escalation | Portable tests for author exclusion, withheld self-review, human roles, irreversible recovery and settings changes | Verify reviewer isolation in the dispatch environment and human-only approval of high risk in autonomous mode |
| Separate batches and retries | Portable tests for a low-risk delivery beside a held high-risk batch, linked resume, revalidation, supersession and the rework limit | Exercise a fully deferred report and concurrent handoff retries against the deployment's ledger |
| Architecture follow-up | Portable tests for authorized and held outcomes, idempotent answers and skipped offers | Race two replies on the host and recover an interrupted start without a duplicate audit |
| Recurrence across audits and rule delivery | Portable tests for distinct occurrences, dismissals and threshold changes. [Automation](../test/grooming-automation.test.mjs) checks required rule coverage | Verify an independently delivered rule on the target CI runner, including legitimate lookalikes, rename disputes, reintroduction, exemption removal and rollback |
| Scheduled follow-up | Automation tests for retries across an interrupted queue write. Portable tests for expiry, warnings and cleanup | Deliver a notice to the configured owner and verify one durable task per due date across scheduler restarts |
| Changed evidence and expiry | Portable and [verification](../test/grooming-verification.test.mjs) tests for expired approvals, changed flags, callers, manual PE receipts and distinct G5 and merge-request observations | Observe a real external change inside the freshness window. Reapprove an expired high-risk remedy against its actual revised diff |
| Contracted and standalone maintenance | Verification tests for real local pins, committed indexes, widening, amended receipts and ordinary verification without pins | Exercise a published contract checkout, current PR and approved private cleanup on each supported host |
| Ordered delivery | Verification tests for the next member, prior receipts, intermediate checks, unknown results and a failed group | Rehearse failure after the first merge, recover in the approved order and independently verify restoration |
| Closure | [Closure](../test/grooming-closure.test.mjs) tests for signatures, exact PR evidence, tampering and replay | Verify actual merge-provider receipts, delivered checks, observation windows, reopening and prevention independently of source repairs |
| Limited merge delegation | Portable requires exact approval for grooming | Graph must verify protected inputs including loaded Markdown and newly discovered policy files, highest risk, grant issuer independence, expiry, revocation, single use and exact fallback |

## Build and verify

From a clean Stacks checkout with the matching Graph repository beside it, run the following in PowerShell. The Core contract path enables the optional parity test. Record the commit, Node version, check results, skips and archive digest with the release evidence. Any failed check stops promotion.

```powershell
$env:POLYFORGE_CORE_WORKFLOW_CONTRACTS = (Resolve-Path ../Paperclip-PolyForge-Graph/src/core/workflow-contracts.mjs).Path
npm run build
npm run check
node --test test/grooming-*.test.mjs
npm test
npm run test:archive
```

Review definition changes and their lock in the same change. Keep the lock fixed during release verification. Pin a tested minimum version for each supported host before raising that capability's release level. Leave unsupported capabilities off. Recheck Graph against the published Stacks digest before updating a production installation.

## Upgrade, suspend and recover

1. Stop scheduled writes and inventory open runs, active rules, work queue receipts, exemptions and pending decisions. Keep a consistent backup of the ledger, run checkpoints, trust configuration and exact installed release under owner control.
2. Follow [installation and update](install.md). Check the selected release and `polyforge grooming capabilities --project <directory>` before starting any work. Use an isolated project for experimental verification. Review missing historical evidence rather than filling it with placeholder values.
3. To suspend, stop scheduled jobs and remove the host's activation setting. Retain the evidence and pending queue. A previously installed release may have different checks. Keep its workers stopped until their permissions have been reviewed.
4. Use the installer rollback only after checking that the earlier release can read the records and enforce the required gates. If it cannot, retain the current ledger, keep affected work on hold and reconcile with the PE. Never erase a delivery receipt or restore an older snapshot over newer decisions. Reconcile external merges and rule installations separately before resuming.
