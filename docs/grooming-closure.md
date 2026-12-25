# Grooming delivery and closure

A grooming finding is fixed only when three independent facts exist: the work reached a completed local `verification` merge request, the project evidence attestor signed the actual merge of that exact PR, head and merge commit, and an independent Principal Engineer (PE) signed the closure of that receipt. No status, claim or earlier receipt substitutes for them. This page covers [Portable](running.md#close-a-standalone-maintenance-finding). The design is in [codebase grooming](codebase-grooming.md#delivery-and-closure).

## Routes

The host derives the route from the delivery run. The caller never names it.

| Route | Delivery run | What the host also checks |
| --- | --- | --- |
| `verification` | `verification@0.1.9`–`0.1.13` carrying a `grooming_handoff` whose destination is `verification` | Product and technical `contract_pins`, and the `contract_merge_receipt` digest when present |
| `maintenance-contracted` | The same run carrying the `maintenance_admission_receipt` rebuilt from an admitted `maintenance-change` run | The signed PE admission of the exact contract, the same contract pins |
| `maintenance-standalone` | `verification@0.1.12` or `0.1.13` with `standalone_maintenance_admission` and empty pins | The signed PE admission, one finding and one delivery member. Receipts keep the original `standalone-maintenance-merge-receipt` subject |
| any other destination | none | **Hold.** `request-triage`, `bug-fast-lane`, `architecture-improvement`, `technical-design` and `implementation` have no merge request that Portable can read, and a bound PR cannot start a verification run without the handoff for `verification`. A closure for such a finding fails with `grooming_delivery_route_unproven`. `grooming inspect --run <grooming-run>` lists each unit's `deliveryRoutes` with `provable: false` and the hold |

Every route repeats the checks at record time, not at the time the run was started:

* The handoff is verified against its source run and the ledger. The approvals it names are the source run's signed `approve-remedy` and `owner-approval` decisions, unexpired and not superseded.
* The PR is the one the ledger bound to this handoff, and it belongs to an approved delivery member.
* Every subject of the handoff is a PE-confirmed finding recorded by a grooming run (`confirmed` or `reopened`).
* G5 is a signed human-owner decision on the exact verification manifest, and the completed merge request binds that decision, manifest and head.
* A signed PE review receipt for the exact head is recorded in the ledger and independent of the PR author.

## Delivery receipt

Run `polyforge grooming inspect --run <verification-run>` after `implementation-merge-requested`. It prints `delivery_route` and `delivery_receipt_subject`. A standalone run also prints `standalone_merge_receipt_subject`, the same value. A run on an unprovable route prints `delivery_unavailable` with the reason.

The attestor confirms the merge with the PR provider, copies the subject unchanged and adds `keyId`, `merged: true`, `mergedHeadSha`, `mergeCommitSha`, `mergedAt`, `observedAt` and `evidenceRef`. It signs `deliveryMergeSigningMessage(project, receipt)` and sets `signature`. The host accepts the receipt only if all of these hold:

* The signature verifies against a trust-file key of kind `attestor` with role `evidence-attestor`.
* `mergedHeadSha` equals the verified head. A merge of a later push does not ride on the earlier approval. Receipts of the current kind must state it.
* `mergedAt` is not before the verification request completed and not after `observedAt`, and `observedAt` is not in the future.
* Every subject field equals what the host derives now. The subject binds the handoff ID, revision and digest, the source run, the approved subject digest, the finding IDs, member, stage and group revision, the G5 decision, the manifest, the merge request, the contract pins, the technical merge receipt, the admission receipt and the PE receipt.
* No other verification run delivered the same PR.

Record it as `{ "type": "delivery", "findingId": "H-10", "record": <receipt> }`, once for each finding of the handoff. A replay is a no-op, even after the finding closed. Different content for a recorded event is a conflict. A `delivery` event whose record is not one of the receipt kinds is refused by every ledger write.

## Closure

An independent PE signs `findingClosureSigningMessage(project, closure)`. Record `{ "type": "finding-status", "findingId": "H-10", "status": "closed", "closure": <closure> }` after the delivery.

```json
{ "kind": "grooming-finding-closure", "version": 1, "projectId": "orders", "repository": "github.com/acme/orders", "findingId": "H-10",
  "mergeReceiptDigests": ["sha256:…"], "deliveredRevision": "<merge commit>", "verificationRef": "<verification run>",
  "verifiedBy": { "id": "pe2", "kind": "human", "roles": ["principal-engineer"] }, "executionId": "post-merge-review", "reviewedAt": "…",
  "originalCheck": "pass", "originalCheckRef": "…", "regressions": "pass", "regressionsRef": "…", "compatibility": "pass", "compatibilityRef": "…",
  "workaroundStillPrimary": false, "observationWindowElapsed": true,
  "observationWindow": { "status": "elapsed", "startedAt": "…", "endedAt": "…", "evidenceRef": "…" }, "signature": "…" }
```

The host and the ledger require:

* `mergeReceiptDigests` lists the digest of each recorded receipt of this finding. `deliveredRevision` is the last merge commit and `verificationRef` its verification run.
* The signer holds a trust-file key with role `principal-engineer`, a single role, and is not an author of the work: not the PR author, not any task assignee of the verification or maintenance run, and not the session that signed G5. The execution ID is new. A manual grooming origin needs a human key.
* The original check, regressions and compatibility each pass with their own evidence reference, distinct from each other and from the verification run. `compatibility: "unknown"` does not close.
* No workaround is still primary. A `workaround` finding also needs `workaround: { removed: true, replacementVerified: true, evidenceRef }`.
* The observation window either elapsed (`startedAt` at or after the last merge, `endedAt` before the review) or is `not-required` with its evidence reference.
* A closed finding stays closed. Replaying the recorded closure is a no-op.
* **Groups.** A multi-member handoff closes only when every approved member has a receipt, in stage order and in the approved group revision, merged in order, and the closure carries `groupEndToEnd: { verified: true, evidenceRef, verifiedAt }` between the last merge and the review.

## Other statuses, reopening and idempotency

* `finding-status` events record only `deferred`, `rejected`, `returned`, `unresolved`, `reopened` and `closed`. `fixed`, `verified`, `delivered` and similar statuses are refused. Every status except `closed` needs a `reason`. Pass an `eventId` to make a retry a no-op.
* A hold status needs a recorded finding that is not closed. `reopened` needs a closed one. Reopen after a failed rollout.
* After reopening, the old receipt cannot close the finding again. The next closure must cite a receipt whose merge happened after the reopening. Replaying the old closure is a no-op and leaves the finding reopened.

## The shared ledger rules

`checkClosure` in [grooming-ledger.mjs](../shared/adlc/runtime/grooming-ledger.mjs) has two modes. Ledgers written before closure was signed stay readable. Folding applies the old rules to those closures, so no stored event becomes invalid. A closure of kind `standalone-maintenance-closure` or `grooming-finding-closure`, and every newly written closure, must also carry the facts above, verified from the ledger itself: the receipts it cites exist for this finding, the merge commit is the delivered revision, the PE review is after the merge observation, no review time lies in the future, and a reopened finding has a later delivery.

`appendLedgerEvent` applies these write rules on both hosts. A `closure` event is not written. A `delivery` event carries a signed merge receipt or a group failure. A `finding-status` event names a recorded finding and a status from the list above. A host that wrote the old closure shape must switch to the new kinds before it appends a closure. Graph does not write closures today.

## Limits

* Portable relies on the evidence attestor's signed observation of the merge, of the head the provider merged and of the observation window. It does not call a merge provider. The trust model is the one in [running](running.md#codebase-grooming).
* Portable cannot follow a handoff to `request-triage`, `bug-fast-lane`, `architecture-improvement`, `technical-design` or `implementation` to a merge. Those findings stay open until the work is handed off again to `verification` or `maintenance-change`, or the finding is deferred, rejected or returned. The host does not infer a chain from a downstream run's status.
* A multi-PR group is verified per member by exact G5 and signed group observations. Its closure adds the group's end-to-end evidence as the PE's claim; the host cannot observe the combined state.
* A rule (prevention) is closed by its own lifecycle, not by this page.
* Test evidence: [grooming-delivery-closure.test.mjs](../test/grooming-delivery-closure.test.mjs) drives real `verification@0.1.12` runs for contracted maintenance and ordinary verification with signed merge receipts, signed closures, replay, reopening, manual human PE and the explicit hold. [grooming-closure.test.mjs](../test/grooming-closure.test.mjs) keeps the original standalone receipts and closures verifying. The merge provider is simulated.
