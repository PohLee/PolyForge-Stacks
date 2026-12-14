# PolyForge v0.5 implementation status

Assessment date: 2026-12-14. Scope: the paired delivery-optimization repair.

## Executive status

The three-phase PRD is not fully delivered. The two pull requests contain
partially implemented, activation-gated infrastructure. Component-level tests
and Council approvals do not establish operational or product acceptance.
No merge, deployment or production activation has been performed.

- Stacks: https://github.com/PohLee/PolyForge-Stacks/pull/22
- Graph: https://github.com/PohLee/Paperclip-PolyForge-Graph/pull/31

## Portable local host (owner-accepted reduced trust)

A Portable scheduling controller now has a local host: `schedule propose|enable|
plan|dispatch|confirm-start|confirm-exit|confirm-never-started|reconcile` run
through a hash-chained ledger, host-held signing keys and idempotent OpenCode
dispatch. This is a deliberate, owner-accepted reduction of the PRD's
protected-custody, broker and independent-attestor requirements; it is a tested
component, not yet proven standalone scheduled delivery. See [host capability gaps](design/host-capability-gaps.md) for exactly what it does
and does not guarantee, including known limitations. It has been tested against
a fake of the OpenCode API (session and prompt idempotency were checked on a real
2.5.1 server without a model call). No run has been driven through the real graph
to `enable`, and no real model run, Graph/Paperclip activation or live-host
acceptance record exists.

## Implemented and verified at component boundaries

Scheduling, capacity and quota accounting, continuity and handoff protocols,
restricted decision exports, and the matrix journal have implementation and
regression evidence. This does not mean every production host route is wired.
Scheduled activation and Creative 0.2 remain gated. The 77 workflow digests
present at the requested Stacks baseline remain unchanged.

The latest closure repair checks retained source-plan and matrix digests before
late evidence can supply a pass. Malformed source metadata refuses passing
evidence without interrupting authenticated failure reporting. It also extends
selected contradictory-binding and duplicate-identity regression cases.

Local changed-boundary integration: 176 passed. Matrix-host suite: 46 passed.
The two reported source-plan defects were reproduced before repair. These are
fixture and protocol results, not real browser, OS-isolation or model evidence.
Final paired-build provenance, package checks and exact-head CI outcomes are
maintained in the PR descriptions rather than copied from an older commit.

## Review status and limits

R12 reviewed Stacks `7d5286c` and Graph `e74e1ec`. Both remote CI matrices passed.
Sonnet scored 9/10 and approved the scoped delta. Haiku scored 8/10 and approved
the runtime predicate while requesting narrower test-evidence wording. Astra
scored 8.5/10 and requested two low-severity retained-metadata repairs. Neither
reported a normal request path producing those inconsistent signed-journal
states.

The closure repair receives a targeted independent recheck. The earlier two
approvals apply to their original reviewed revisions; they are not presented as
new-head approvals. Optional signature-schema and file-byte hardening remains
separate from the documented protected-journal and bundle-verification boundary.

## Work still required for full PRD acceptance

- Portable: protected atomic custody and rollback-resistant anchoring; integration
  of authenticated, idempotent dispatch and durable receipts with the harness.
  OpenCode session/message API availability is not a completed scheduling broker.
- Graph: enforceable native and legacy execution exclusion; complete authoritative
  eligibility, finishing-reserve, parent-obligation and candidate-receipt readers;
  executed-model and isolated-session proof.
- Continuity: production authority/access routes and the remaining post-thaw
  capacity and replayable takeover integration.
- Creative and matrix: mandatory production host enforcement, real capture and
  independent certification. The component cannot self-certify through fixtures.
- Acceptance: 130 accepted live-host records have not been produced. Paperclip
  live testing remains paused by the owner. No fixture run counts toward them.

These are implementation, integration and acceptance gaps, not merely missing
test configuration. Full delivery cannot be claimed while they remain open.

## Why this took longer than intended

Repairs were split into adjacent field-level invariants, with repeated Council
rounds and repeated CI matrices. The workflow should have consolidated the
evidence contract earlier. Component correctness was also insufficiently
distinguished from end-to-end host delivery in progress reporting.

The closure process now groups related provenance checks, limits local testing
to changed boundaries and package validation, and uses CI for full, cross-platform
and offline matrices. It requests a targeted recheck for the remaining small
repair rather than restarting a three-seat full review cycle. Remaining
operational work is reported separately and cannot be replaced by source approval.

## Next checkpoints

Close the targeted review and exact-head CI for the partial repair. Then address
the production host capabilities above and collect their acceptance evidence.
Resume Paperclip live testing only when the owner lifts the existing pause.
Merging a partial infrastructure PR would not mark the complete PRD delivered.
