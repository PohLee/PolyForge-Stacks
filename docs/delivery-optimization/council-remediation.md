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

## Host-completion integration in progress

Remote CI passed for the committed repair pair: all four Stacks checks on
`b8cca31` and the Graph check on `373a739`. Those results do not cover the newer,
uncommitted host-completion source described below, or replace Council approval.

The current source adds a host-authenticated Graph `verify-unit-execution`
command backed by native dispatch, heartbeat, assignment and checkout facts.
Caller JSON does not establish company, actor or reservation-fence authority.
Terminal execution verification links the preceding native observations through
the host-persisted terminal transition proof after that transition advances the
fence. Review session isolation still requires independent native evidence; a
heartbeat run ID does not provide it.

Portable and Graph freeze/thaw adapters now persist control events and owner
state together. Isolated PostgreSQL coverage uses the complete migration chain
and exercises signed refusal, stale epochs, competing operations, outstanding
cost and a reservation race. These adapter tests do not establish production
worker or CLI integration, receiver-store rollback protection or live acceptance.

Shared admission now distinguishes a host-identified foreign company's pool
occupancy from local organization and project occupancy. It counts the foreign
entry's shared pool hold and outstanding cost. Missing company identity and
contradictory scope projections still block admission.

Matrix measurements reject missing or nonfinite target dimensions, malformed
geometry and invalid thresholds instead of silently passing. A console exemption
must reference the pinned rule set, and malformed bundles return rejection. The
matrix workflow remains unavailable pending its authoritative job journal and
host integration.

Portable has a private versioned TSV projection service and an after-commit
continuity wrapper. The isolation-canary tests use simulated principals; actual
protected storage, rollback anchoring and engine integration remain required.
Graph now has private plugin-table projection storage, current-access filtered
views and owner-authorized rebuild with transactional preservation of replaced
projections. Its four isolated PostgreSQL tests exercise the actual export and
continuity-store APIs. Worker-route and native access-policy wiring are still
needed. PostgreSQL JSONB changes object key order, so sidecar verification now
uses canonical content comparison rather than insertion order.

[Host release evidence](design/host-release-evidence.md) now requires protected
producer anchors, independent host signatures and retained raw trace bytes.
Synthetic signature fixtures validate the protocol only. Live Paperclip testing
is paused at the owner's request, and the required 130 live records remain an
open acceptance condition.

## Fourth review and follow-up

Council R4 reviewed Stacks `e892bd3` and Graph `b56286e`. Astra requested
changes (6/10), Haiku requested changes (5/10), and Sonnet conditionally approved
the implemented components (7.5/10) with a legacy-recovery recording fix. None
granted full PRD acceptance. Their scopes and test limits differed; Sonnet's
static approval does not overrule the other seats' reproduced counterexamples.

The follow-up targets pending-start accounting across admission calls, complete
approved coupled groups and write boundaries, valid development pool and kind,
unique execution/session starts, candidate checks rebuilt from retained approval,
contradictory candidate decisions, Graph plan-bound idempotency and native fact
bindings, terminal completion proof, unsigned matrix recovery, bounded row
attempts, legacy continuation compatibility and recovery despite observation
recording errors. Focused tests must exercise both refusal and legitimate paths.
Documentation of a missing production capability remains separate from these
correctness repairs. New test results and a fresh Council verdict are required.

One Haiku finding was not accepted as stated: `implementation-continue@0.1.0`
does not exist in the requested `bbffde3` main baseline. It is introduced by this
optimization and derives from the scheduled graph with a required scheduling
capability. Its apply refusal remains intentional until inherited obligations
and budgets are proved. A legacy `implementation@0.1.14` queue regression checks
that the real published path remains available. Durable capacity, dispatch and
ancestor bindings additionally prevent scheduled work from dropping its marker
and entering that legacy path.

## Fifth review and follow-up

R5 reviewed Stacks `e0ac836` and Graph `24fac59`. Sonnet approved the partial
delta (8/10); Astra requested changes (7/10), and Haiku requested narrow changes
(6.5/10). All remote checks on that pair passed. These independent findings
still require repair; successful CI does not override them.

The follow-up rejects missing or malformed native active-work facts before any
same-batch augmentation, retains original declared group identity alongside
derived atomic membership in admission fingerprints, and preserves proved
never-started state without releasing occupancy prematurely. Matrix rows bind
the actual attempt's provider version, signed failures survive same-build
diagnostic/pass mixtures, and journal sequences replace random-ID ordering.
Trusted resource settlement can resolve an old unknown execution without
verifying its capture; a new signed capture is still required. Unsigned failure
diagnostics and all prior attempts remain visible.

The redundant plan.groups read is removed in favor of the approved
inseparableGroups projection. Whole-Wave atomic dispatch is not introduced:
Phase 01 explicitly allows ready subsets and sequential progress. Transient
observation-write errors receive bounded retries while missing historical
execution facts remain unprovable. Durable backfill, protected production
services and live-host acceptance remain outside these correctness fixes.

## Sixth review and follow-up

R6 reviewed Stacks `0ca38e9` and Graph `735ebd5`, with green remote CI on both.
Sonnet approved the partial delta (8/10); Astra requested changes (7/10), and
Haiku requested narrow changes (6.5/10). The follow-up tests asynchronous grants
and journal-save failures, not only sequential unknown-state checks.

The local matrix journal now retains active-job and attempt holds through every
asynchronous boundary and rechecks before capture. Unused late grants need a
verified release. Retained passing captures require current provider-version
echo and sequence evidence; authentic historical failures remain blocking.
Late unsigned failure payloads remain visible diagnostics. Host diagnostic
blocking is distinguished from independent correlation and certification.

Malformed boundary arrays, references and combined-check names cannot waive a
write conflict on either side. Checkout observation transaction errors reach
the existing bounded retry instead of being swallowed by an inner catch.
These changes do not supply the missing broker, production custody or live-host
evidence. Scratch patches outside the repair repositories are not delivery
inputs and must never be staged with these repairs.

## Seventh review and follow-up

R7 reviewed Stacks `6d8f4a5` and Graph `086c872`. Astra requested changes
(7/10), Sonnet approved the partial delta (8/10), and Haiku requested narrow
changes (7/10). The earlier R6 counterexamples passed, but additional adversarial
probes found a null-attempt reconciliation race, passing evidence reused across
different matrix scopes, missing recovery for failed late releases, an unused
unverified grant that was not released, and sparse boundary arrays bypassing
overlap checks. These remain correctness repairs within the gated components,
not substitutes for production host acceptance.

The follow-up tests every native array index, including holes. PostgreSQL tests
assert the native evidence refusal code, distinguishing host validation from
later kernel conflict checks. Capture version documentation refers to the
self-consistent signed executing-attempt echo, not a later live provider version.
The installed SDK's numeric RPC errors do not establish SQLSTATE preservation;
actual cross-RPC retry remains unproven and is recorded in the host gap document.

The R8 matrix repairs compare the reconciliation snapshot inside the commit,
restrict passing reuse to its approved scope, settle exact late reservations
even for completed jobs, and verify release of invalid grants before clearing
their leases. Focused signed-journal tests cover stale proofs, contradictory
reservation identities and positive recovery. They establish protocol behavior
only, not production custody, browser capture or independent certification.

## Eighth review and follow-up

R8 reviewed Stacks `60f0101` and Graph `bf0d79c`. Astra requested changes
(7.5/10), Sonnet approved the partial delta (8.5/10), and Haiku requested narrow
changes (7/10). The R7 recovery and scope counterexamples passed. Remaining
probes found provider reuse tied to initial selection rather than destination
execution, and sparse write paths bypassing conflict validation. A sparse
active-ticket list also lacked the documented native refusal code.

R9 binds cross-job reuse to consistent destination execution and echo evidence,
rejects sparse active-ticket and write arrays in the shared kernel and host,
and handles a throwing reconciliation verifier without mutation. Explicit empty
write sets remain valid. Approved-plan optional write fields retain their schema
default, separately from strict native snapshot validation. The Stacks Core CI
fixture is refreshed and labeled as compatibility evidence; Graph CI and the
clean local paired build establish the exact host/source pairing.

## Ninth review and follow-up

R9 reviewed Stacks `9fe7eb0` and Graph `18510bc`. Sonnet approved the scoped
component (9/10), Haiku approved it (8/10), and Astra requested narrow changes
(8.5/10). Sparse snapshot and destination-version counterexamples were closed.
Two consistency cases remained: a late settlement could commit before a later
main verifier threw, and explicit source execution-version contradictions did
not invalidate an otherwise signed pass.

R10 verifies the complete reconciliation proof set before one journal
compare-and-set, and rejects explicit source execution-version contradictions.
Historical records without the separate execution field retain their documented
signed-record fallback; authenticated failure evidence keeps precedence. The
regressions failed before these repairs and pass afterward. No host capability,
budget, review gate or certification requirement is relaxed.

## Tenth review and follow-up

R10 reviewed Stacks `9627d49` and Graph `28ccad1`. All three seats scored the
scoped component 8.5/10. Astra requested changes; Sonnet and Haiku approved the
scoped delta while identifying the same low-severity late-evidence gap. Atomic
combined reconciliation passed all independent probes. Late payloads still
omitted the original attempt's explicit execution-version contradiction.

R11 resolves late passing evidence against its original job, lease and attempt
before applying execution-version consistency. A real delayed-capture fixture
reproduced the gap before the fix. Tests retain absent-field historical fallback,
failure precedence and wrong-ID refusal, and cover invalid and stale proof sets
with two late reservations and a main attempt. These remain protocol checks,
not production custody or browser certification.

## Eleventh review and follow-up

R11 reviewed Stacks `ab86d95` and Graph `7d3501a`. Sonnet approved the scoped
delta (9/10); Haiku approved it (8.5/10); Astra requested narrow changes (8.5/10).
The execution-version bypass was closed, but absent sequence, lease and matrix
metadata still passed in deliberately inconsistent retained journals. No normal
request path producing those states was demonstrated.

R12 checks the complete late-provenance contract together: positive sequence and
attempt number, nonempty identity fields, a unique source job and attempt,
source-job matrix binding, acquisition context, viewport/DPR and signed session
digest. Missing provenance prevents a pass. Only the absent execution-version
field retains its historical fallback. Authenticated failure precedence remains.
This consolidates the adjacent metadata checks rather than continuing individual
field patches; the adversarial fixture tests a specified set of missing and
contradictory bindings alongside positive and historical controls. It is not
proof of exhaustive mutation coverage.

## R12 review closure

R12 reviewed Stacks `7d5286c` and Graph `e74e1ec`; both remote CI matrices passed.
Sonnet approved the scoped delta (9/10), Haiku approved the runtime predicate
(8/10) while asking for narrower evidence claims, and Astra requested narrow
changes (8.5/10). The remaining low-severity issues required internally
inconsistent but validly signed retained metadata; no ordinary request path
was demonstrated.

The closure repair recomputes the retained source plan and row digests, binds
the plan's matrix identity, and treats malformed retained metadata as ineligible
for passing evidence without suppressing authenticated failures. Tests cover
coordinated viewport/DPR drift, missing or malformed source rows, additional
explicit binding contradictions and duplicate attempt identities. The changed
cases were reproduced before the repair. A targeted independent recheck is
requested from the finding author; the other two seats' approvals remain scoped
to their reviewed R12 commits, not silently transferred to the new commit.

## Earlier validation evidence

The host-foundation candidate passed 624 Stacks tests with one optional skip,
plus snapshot/build/check and offline ADLC, Creative and combined archive runs.
The Graph full suite passed 1,235 tests with one optional skip and actual
disposable PostgreSQL enabled. A subsequent two-test compiled-artifact check
verified the embedded immutable baseline and private export factories after the
worker packaging addition. The final paired build is checked separately against
the committed source identities. These results do not replace a new Council
verdict or any live-host acceptance record.

Focused tests include adversarial regressions at actual shared-kernel and host
boundaries, independent package import, and PostgreSQL migrations, ownership
fencing, immutable evidence and proof-backed single release. Full suite results
and paired source identities are reported in the PR descriptions after the final
validation run.
