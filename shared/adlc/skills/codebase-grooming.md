# Codebase grooming

Use this method in `codebase-grooming@0.1.0` and `maintenance-change@0.1.0`. The Lead Engineer (LE) authors the audit and remedies. An independent Principal Engineer (PE) reviews every finding and approves every proposed change. High risk also needs an authenticated human owner in every mode. The design is `docs/codebase-grooming.md` in the pinned release.

## Intent and scope

`grooming_request.auditIntent` defaults to `audit-only`. It is independent of the approval mode. An audit-only run ends at `audit-reported` with a PE-reviewed report, prevention proposals, watchlist and next actions. It never writes to a backlog, opens a PR or activates a rule. To deliver work from a completed report, start a linked `audit-and-remediate` run with `linkedReport` (source run, reviewed report digest, selected batch IDs, original mode and intent). Both intents refer P0 findings to the incident owner.

A scoped review lists its paths and exclusions and still builds the whole-repository protected input inventory. Follow references across the scope boundary.

## Evidence

* Freeze the project, repository, full baseline SHA, platforms, build variants, entry points, manifests, lockfiles and the versions of contracts, style rules, glossary, dependency policy and check configuration. Record missing inputs per check.
* Record each planned check as `run`, `failed-to-execute`, `skipped` or `inapplicable` with reason and evidence. Every tool result starts as a lead.
* Supply `evidenceRefs` for every completed check, including clean scans. Reproduce each confirmed finding at the frozen baseline SHA. Include the tool version, configuration, steps, expected and observed behavior, and durable references to the underlying evidence.
* A confirmed finding needs a precise claim, a pinned primary observation, an independent corroboration of a different fact, a disproof attempt and a reproduction another reviewer can repeat. A text search, unused warning, zero traffic sample or `FIXME` cannot confirm a finding alone.
* Keep unresolved leads, with owner and next evidence request, out of confirmed totals, remediation and deletion.
* Publish `incomplete` coverage whenever a check did not run, inputs are missing or the protected inventory is incomplete.

Run experiments in a disposable copy under sandboxed-execution. Keep proposed edits out of the delivery branch until approval.

## Removal of unused code

Name the environment and consumer for each required coverage interval and cite the underlying history in `sourceRef` or `source`. For each possible consumer, including dynamically loaded plugins, supply its `id` and an `evidenceRef` before marking it `excluded`. Record both `releasedAt` and `releaseEvidenceRef` for each completed protection. A planned release date cannot establish that an experiment, fallback or migration has ended.

Check for a continuing purpose first. A pending integration, a zero-traffic experiment arm, a disabled fallback and a compatibility adapter are protected. Start the clock from evidence, never from file or commit age. `eligibleAt = observedFrom + deadCodeGraceDays`. Eligibility needs continuous coverage of every applicable environment and consumer across the window; two endpoint snapshots or disconnected intervals are not enough. New use cancels the candidate. A shorter grace period never accelerates an existing candidate. Even at zero days require the checks, proof and review. Never delete on a timer.

## Recurring mistakes

Count distinct PE-confirmed occurrences in the ledger by fingerprint (repository, pattern, enclosing symbol, source construct). Repeated diagnostics and generated copies count once. At `lintOccurrenceThreshold`, prepare a narrow rule or a deterministic regression check, prove it on the offending example, its correction and legitimate lookalikes, and default to diagnostics without autofix. A proposal in an audit-only run stays a recommendation.

## Decisions and risk

* PE first assesses the report in a fresh execution before reading `le_self_review`. Authors never review, approve, act as owner or issue a merge grant for their own work.
* Batch risk is the highest of the policy floor, LE and PE ratings and every member. A repository-wide blocking lint rule is at least medium. At merge, take the higher of batch risk and current Verification risk.
* Unproven recovery or impact returns to LE before human routing. A change without a viable rollback stays blocked after human review.
* Only author errors, omitted fixes and missing proof count as returns. After two counted returns of one item, defer it with owner and revisit condition.
* Revalidate every decision before handoff, at downstream admission or resume, before implementation and immediately before merge. Expiry is computed from the issue time and never extended by a retry.

## Handoff and delivery

Every selected batch ends with a receipt, a recorded decline or deferral, or a durable hold with owner, reason and resume condition. Reuse the stable source event ID on retries. Carry the authenticated `grooming_handoff` through every downstream transition. Manual grooming requires a fresh human PE review receipt for every new PR head. Limited merge delegation applies only to one low-risk delivery whose intervening syncs are clean documentation-only merges outside every protected input.

`maintenance-change` delivers behavior-preserving work under a versioned `maintenance_contract`. Until implementation and verification accept a host-verified maintenance contract, the host holds the item at `verify-maintenance`.

## Portable commands

Use `polyforge grooming` for the project ledger, the architecture follow-up offer and delegation checks. See docs/running.md.
