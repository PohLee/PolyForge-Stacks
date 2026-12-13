# Implementation repair record

This worktree starts at PolyForge-Stacks main commit
`bbffde3a395fc3f0648c309c67809fee2487a17c`.
The paired Graph worktree starts at `48f1692`.
The previous PRD and implementation were migrated onto these bases before repair.
Original monitoring worktrees remain intact.

## Review findings

| Finding | Repair and regression evidence |
|---|---|
| Obsolete Stacks baseline | Retain implementation 0.1.12 through 0.1.14, including readiness, ticket self-review, owner confirmation and PR Council. Scheduled implementation and continuation derive from the current baseline. |
| Published composition modified in place | Restore architecture-review-composed 1.0.13 and its exact historical dependency. Pin the baseline graph and release digests. Add 1.0.14 for Pack 1.1.0. Tests reject unknown or altered historical references. |
| F27 weak mappings | Require canonical subjects, injective mappings, valid entry points and reachable gates. Conservative rejection remains appropriate when equivalence cannot be proved. |
| D3 incomplete team | Validate actual complete named teams, seat count, provider constraints, exclusions and isolated executions through both host adapters and the real shared kernel. |
| Missing eligibility, loose policy or forged release evidence | Require positive eligibility, writer and legacy state. Ignore agent-writable eligibility in Portable. Whitelist reservation fields. Missing trusted context cannot dispatch. |
| Continuity state and quota replay | Fold job transitions, reject terminal regressions, retain late cost provenance, emit compatible quota events and reject conflicting usage. Unknown evidence impact and deferred blockers cannot pass. |
| Writer fencing | Validate owner identity, epoch, revision, active state, freeze, event integrity and derived projection. Require an injected takeover authorizer. Real PostgreSQL tests cover contention, stale writers, freezes and legacy migration. |
| Decision history disclosure | Reject blind exports and require an explicit per-field access callback before encoding and digesting the projection. All cell values receive validation. |
| Matrix bypass | Remove design-assurance 0.2.0 from the runnable catalog and mapping while mandatory host integration is incomplete. Keep the legacy flow. Invalid matrix proof cannot acquire a new workflow verdict. |
| Project policy overriding administrator rules | Clamp model metadata, reporting permissions, sample thresholds and pilot authority. Unknown risk cannot qualify. Benefit claims require an actual efficiency improvement. |
| Graph packaging and clean build dependency | Make distributed concurrency replay independent of unpublished source. Pin CI and installation to the repaired Stacks revision. Run checks against that exact paired source. |
| Database integrity | Execute migrations against temporary PostgreSQL. Quote the reserved freeze column. Persist verified terminal proof and make votes and delivery evidence immutable. |
| Misleading parity | Nonempty comparisons require an independent host runner. Empty CLI execution cannot certify parity. Whole-delivery aggregation requires all 130 records, including continuity and efficiency. |

## Release status

These repairs do not certify a production pilot. Scheduling activation remains
disabled on both hosts until atomic admission, trustworthy legacy reconciliation
and host-derived eligibility are operationally proven. The new Creative matrix
workflow is unavailable pending authoritative enforcement.

Portable's decision export view enforces a supplied access policy. Automatic
owner-only TSV synchronization and the runtime policy integration remain
unfinished. The matrix verifier remains conservative and cannot certify a bundle
without authoritative reconciliation.

The required 65 scenarios on each host have not all been observed in live host
runs. Empty fixture lists and in-memory reference comparisons are not evidence of
that release condition. Keep those gaps visible in both PR descriptions.

## Second independent review and follow-up

The second Astra review requested changes (6/10). It reproduced clean-CI
configuration failures, historical dependency bypass, incomplete grouped review
and execution-isolation proofs, quota batch oversubscription, nonterminal
never-started proof, incomplete replay and inconsistent restricted projections.
Passing the earlier focused suites did not establish that those boundaries were
correct. Sonnet and Haiku did not produce a second-round verdict because their
shared provider quota was exhausted; a failed invocation is not an approval.

The follow-up adds adversarial checks for those exact cases. PostgreSQL tests
use the same configured driver and URL as the existing CI helper, including
timestamp round-trip and stale-revision quarantine checks. Windows owner
confirmation compares the physical project when a junction or short path names
the same directory. It still rejects unrelated projects.

Unsupported authoritative continuity events are rejected instead of silently
advancing the verified head. Recovery from a blocked job requires a trusted
receipt verifier; stores without one cannot resume that transition. This is a
visible operational limitation, not complete recovery support. The documented
event catalog still requires full host integration and live trace coverage.

## Third review and clean-runner findings

The third repair review returned Request Changes from all three seats:
Astra 6/10, Sonnet 6/10 and Haiku 5/10. These were independent reviews of
Stacks `596db1e` and Graph `6bdf38d`; their earlier targeted test successes
did not close the reproduced counterexamples.

Stacks CI exposed a setup defect when the job changed from the portable subset
to the full suite: all three operating systems lacked the Graph Core dependency,
producing 40 module-resolution failures each. The revised job checks out an
immutable Graph revision alongside Stacks, installs its locked dependencies and
sets `PINNED_CORE_ARTIFACT`. The same layout was tested outside the original
checkouts: 561 passed and one optional test skipped. The new remote result must
still be observed after the combined repair is pushed.

The next repair must cover persisted quota commitments between dispatch calls,
contradictory request bindings, execution history before never-started proofs,
independently verified execution evidence, prospective fallback eligibility,
actual grouped-candidate enforcement, authoritative decision and quota reducers,
all recovery exits through unknown states, and handcrafted event timestamps.
Tests of a helper's happy path alone are insufficient evidence for these claims.

Root-owned PostgreSQL regressions now check that raw, rehashed noncanonical
timestamps cannot change any durable record and that an unverified receipt
cannot advance a blocked job through unknown to a finished result. These checks
are required in addition to the ordinary timestamp factory round-trip test.

Cost commitments survive reservation, release and restart. Settlement needs an
independently verified no-charge result or a provider observation that accounts
for the charge. Admission rejects older observations and conflicting balances at
the same observation time after that settlement; freeing occupancy alone never
clears the cost commitment.

F27 validates planned review obligations before development. Concrete candidate
records are checked against their actual SHA after they exist; pre-development
Waves do not need to invent a future SHA. Unknown review scope is rejected even
when a caller supplies complete identity mappings. The existing queue API does
not execute work and is not evidence of production apply-gate enforcement.

## Test evidence

Focused tests include adversarial regressions at actual shared-kernel and host
boundaries, independent package import, and PostgreSQL migrations, ownership
fencing, immutable evidence and proof-backed single release. Full suite results
and paired source identities are reported in the PR descriptions after the final
validation run.
