# Technical Design 02 · Continuity and recovery

Design for PRD [02 Continuity](../02-continuity.md), [screenshot matrix](../screenshot-matrix.md) and [plain-language guide](../voice.md) · Draft v0.5 · Status: proposed, no runtime code changed by this document
Applies to: `PolyForge-Stacks` (Stacks, shared definitions and Portable Agent Harness) and `Paperclip-PolyForge-Graph` (Graph, Paperclip Graph Runner)
Builds on: [Technical Design 01](01-flow-design.md) (scheduling kernel, ledger, findings, counters, parity harness)
Audience: Principal Engineers, Lead Engineers, host maintainers, QA, design directors

## 0. How to read this document

| Section | Answers |
|---|---|
| 1 | What is decided, in one page |
| 2 | What exists today, grounded in both checkouts, discrepancies, and the additive Phase 01 changes this design needs |
| 3 | Architecture: one pure continuity kernel beside the scheduling kernel, two thin host adapters |
| 4 | Delivery ledger, resumable jobs, reconciliation preview, historical cost (P2-01 to P2-03) |
| 5 | Durable evidence, redacted views, leak isolation (P2-04) |
| 6 | Exact-version evidence gates, invalidation, review modes, amendments, generated outputs (P2-05 to P2-07) |
| 7 | Delegation and cross-host handoff: single writer, freeze binding, instance identity, refusal proof, reverse transfer, R16 controls, `schedulingStateDigest` (P2-08) |
| 8 | Decision events and `decisions.tsv` (P2-09) |
| 9 | Signed screenshot matrix (P2-10) |
| 10 | Creative `design-assurance` integration |
| 11 | Plain-language status and the four-part final message (P2-11) |
| 12 | Host adapters, commands, authority matrix |
| 13 | File-by-file change plan, both repositories |
| 14 | Test plan, R01 to R26 |
| 15 | Rollout, rollback, migration |
| 16 | Risks, assumptions, open items, work packages WP0 to WP11 |
| A to D | Traceability, invariants, reason codes, wire schemas |

Normative words **must**, **must not**, **may** carry their usual meaning. Every "must" that restates a PRD rule cites the item (for example `P2-08.3` is the third sentence group of P2-08 in [02-continuity.md](../02-continuity.md); `SM-§4` is section 4 of [screenshot-matrix.md](../screenshot-matrix.md); `V-` is [voice.md](../voice.md)). A path named without "new" exists today and was inspected. Phase 01 symbols are named as they appear in the **working tree** of both checkouts (the Phase 01 implementation is partly landed and uncommitted; section 2.4 lists what Phase 02 relies on).

## 1. Decisions in one page

| # | Decision | Why |
|---|---|---|
| D1 | All Phase 02 semantics live in **one pure, deterministic continuity kernel** at `PolyForge-Stacks/shared/adlc/continuity/` (no I/O, no clock, no randomness, imports only `node:crypto` and relative modules, including `../scheduling/index.mjs`). Portable calls it directly. Graph consumes it through the existing trusted-Pack import path. Dependency is one-way: continuity imports scheduling, never the reverse. | Same reasoning as Phase 01 D1: parity is proven by construction and adapters are tested, not two implementations. |
| D2 | **Event-sourced, delivery-scoped.** Every continuity fact (ownership, job, receipt, cost, evidence, review, amendment, handoff, decision, matrix, ask) is an event in one hash-chained **delivery event store** with a delivery-wide `seq`. State is a pure fold. Files and tables are projections. | P2-01 "derive progress and handoff summaries from events"; P2-09 "store decision events by delivery"; transfer of "last sequence and event digest". |
| D3 | **Fencing by write epoch.** A delivery has an `owner` record `{writerInstanceId, epoch, revision}`. Every continuity write carries `(epoch, revision)` and is a compare-and-swap. A takeover or thaw increments `epoch`. A stale writer fails closed. | P2-02.1 "only one contender succeeds. Stale writers cannot update, release or promote"; INV-HND-01. |
| D4 | **Intent before effect, receipt after.** A job has `intent.written` (durable) before any host side effect and `receipt.recorded` after. Unknown is a first-class state. A late or duplicate completion is **historical only**: it can add one cost row and one window consumption but can never touch the current attempt, seats, signoff or retry counts. | P2-03; R01, R02, R12. |
| D5 | **Exact-subject evidence.** Evidence binds `(kind, subject ref or SHA, subject digest, criteria, issuer, scope digest)`. A gate compares subjects by equality, never by "latest". Cross-SHA reuse exists only for the two PRD-allowed classes, inside one Wave, with fingerprints and expiry, and is disabled when no lifetime is configured. Promotion, Epic acceptance, formal verification, PR and G5 never use it. | P2-05; R06, R10. |
| D6 | **Three review modes, never merged**: `blind-full`, `differential`, `replacement`. A mode is part of the review binding, so a verdict of one mode cannot satisfy a requirement of another. | P2-05 last paragraph; R10; INV-REV-07 extended. |
| D7 | **Handoff is a two-ledger, one-decision protocol.** A freeze is bound one-to-one to a deterministic `handoffId` and a designated **receiving instance**. Each instance has a durable, signed, hash-chained **instance ledger**. The receiving ledger records exactly one irreversible decision (`accepted` or `refused`) per `handoffId` using an exclusive create. A source may thaw only with a signed refusal proof from that exact ledger. After acceptance only a reverse handoff returns writing. No credential, key or execution authority ever travels. | P2-08.3-5; R09, R11, R13, R16. |
| D8 | **Continuation is a linked run under the same delivery ledger.** Run checkpoints stay host-local (they are bound to a project path today). What continues across instances is the delivery ledger (events, counters, stops, evidence, decisions) via the existing Phase 01 `chainRoot` / `segment_resume` mechanism. | `docs/handoff.md` "direct ledger resume unavailable"; P2-08 "linked new run when direct continuation is unsupported"; avoids inventing live migration (PRD exclusion). |
| D9 | **`decisions.tsv` is a derived, rebuildable export, never an input.** Authority is checked against the approval store and the event store, never the file. The export is bound to `(visible scope, last seq, event digest)` plus a file digest in a sidecar. Edited, missing or failed exports are `out_of_sync` and are rebuilt, not repaired. | P2-09; R14, R15. |
| D10 | **The screenshot matrix is applicability-gated before anything else.** `decideApplicability` is a pure function over the real diff and a PE-approved impact map. Only `applicable` can create a matrix request. `not-applicable` and `hold-pe` write a record and **nothing else**: no browser, no Capture probe, no scheduler request, no slot, no `matrixRuns` charge. | `SM-trigger`; P2-10; R26; INV-MTX-01. |
| D11 | **Capture provider is a capability, not a trust root.** The host runner always coordinates, measures, correlates and signs. `codex-capture` may only supply the original PNG, proven to belong to the same live browser context, navigation, build, row and attempt by an echoed `observationId` and unchanged state checkpoints. Fallback to `host` happens **only before capture**, only for capability shortfall, and is recorded. | `SM-§2`; R23, R24. |
| D12 | **Attempts are append-only and the verdict is a deterministic reduction.** All attempts are retained and signed. A confirmed product failure on a build can only be cleared by a repaired build with fresh evidence; a same-build retry may replace only an interrupted or unverified attempt. Bundles are re-verified independently by both hosts against **configured** trust anchors, never against a bundled key. | `SM-§4`; R18, R25. |
| D13 | **Independent initial visual observation is structural.** Creative `design-assurance@0.2.0` splits visual review into `visual-observation` (clean frames only, persisted first) and `visual-review` (diagnostics revealed only after the observation exists). Matrix evidence is a restricted attachment bound to the exact `review_subject`, not embedded in it. | `SM-§5`; R20. |
| D14 | **One snapshot, pure renderers.** Status text, agent replies, CLI output and Graph cards all render from one versioned `DeliverySnapshot` with one `askSet`. Counts come only from the `askSet`. Prose is rendered from a closed, localizable phrase catalog keyed by structured models; parity compares models, not prose. | `V-` final message and counting rules; R21, R22. |
| D15 | **Three-valued evidence everywhere** (`pass`, `fail`, `unknown`) with the monotone combinator from Phase 01 D10. Recovery, fallback, retries, exports and time never turn unknown into pass. | README "Never ... turn unknown into passed". |
| D16 | **Additive Phase 01 changes only** (section 2.4): scheduling kernel `1.1.0` adds the `matrixRuns` category, a `browserJob` resource, a `pool.usage_recorded` event and a normalized transfer projection. F01 to F27 trace digests must stay byte-identical. | Pinned runs and legacy counting rules (README compatibility). |

## 2. Grounding: what exists today

### 2.1 PolyForge-Stacks

| Area | Files and symbols inspected | Relevance |
|---|---|---|
| Handoff | `runtime/handoff.mjs`: `exportTransfer`, `inspectTransfer(…, accept)`, `stageOnce`/`once` (link-based exclusive publish), `identity(projectId, delivery, runId, target)` where `target ∈ {paperclip, local}`, packet formats 1 and 2 (`authorization: 'none'`), `summary(state)` (now includes `schedulingStateDigest` from `state.handoff`), receipt written to `.polyforge/local/handoffs/received/<transferId>.json` | The transfer identity is **host type, not instance**. There is no receiving-instance identity, no refusal, no decision exclusivity, no reverse path. This is exactly what P2-08 forbids relying on. |
| Engine | `runtime/engine.mjs`: `lock` (exclusive `wx` lock file), `save` (checksum plus atomic rename), `checkpointState` (checksum and project-path binding), `event()` (increments `revision`), `mutation()` (rejects with `Run is frozen for handoff`), `recover()`, `freezeForHandoff(opts, stage)` (CAS on `expectedRevision`, one `transferId`, rollback on publish failure, now also takes `schedulerStatus` and refuses with `scheduler_unsettled`), `startChild`/`collectChild` | Freeze, revision CAS and rollback exist and are reused. They are run-scoped; Phase 02 adds a delivery-scoped owner/epoch record around them. |
| Scheduling (Phase 01 working tree) | `shared/adlc/scheduling/*` (`canonical.mjs` `sha256`/canonical JSON, `counters.mjs` `charge`/`chargeKey`/`classifyEvent`, `findings.mjs` `projectForReviewer`/`recheckPacket`/`projectForPe` with `exportScope: 'restricted'`, `waves.mjs` `bindingDigest`/`promotionKey`, `explore.mjs`, `invariants.mjs`, `controls/release-twice.mjs`), `runtime/scheduler-store.mjs` (`withLocks`, checksummed `readDocument`/`writeDocument` with `expectedRevision`, `appendEvent`/`readEvents`), `runtime/scheduler-host.mjs` (`schedulingSnapshot`, `schedulerStatus` with `stateDigest`, `requestSchedule`, `checkpointSchedule`, `resumeSchedule`) | Locking, CAS, canonical hashing, binding digests, counter charging and the explorer are reused unchanged. |
| Review evidence | `runtime/review-evidence.mjs`: `candidateRefs`, `validateSelfReviews`, `reviewPacket(state, nodeId, attempt, internal)` (internal branch returns `projectForReviewer`), `validateSupervisorEvidence` | Blind packet seam for differential and replacement modes. Today only the `blind-full` projection exists. |
| Seats | `runtime/seats.mjs`: `checkSeat`, `seatAvailability`, `seatAbsenceElapsed` | Reviewer identity and independence source for modelRef and independence checks. |
| Confirmation | `runtime/harness-confirmation.mjs`: `localOwner`, `confirmation(state, message)` (digest-bound pending proposal, `polyforge confirm CODE`) | Portable "local authority" and manual administrator comparison reuse this mechanism. |
| Versioned evidence | `shared/adlc/skills/versioned-evidence.md` (three steps: pin exact IDs and versions, mark dependants stale and rerun, accept only current evidence) | Narrative contract that section 6 turns into executable gates. |
| Technical validators | `shared/adlc/evidence-contracts.mjs` (byte copy of Graph core; PR head SHA staleness checks), `shared/adlc/runtime/technical-workflow.mjs` (`reviewPasses`, `mergeEvidenceComplete`, `checkCompatibilityProof`), `shared/adlc/target-technical-graphs.mjs` | Where exact-version consumption points live. |
| Creative | `shared/adlc-creative-team/graphs/catalog.mjs` (`design-assurance@0.1.0`: `pin-review-subject` → `visual-review`, `behavior-review` → join → `disposition` → `assurance-disposition` ∈ verified, revision-required, incomplete), `contracts/assurance.mjs` (`assertAssuranceConsistency`, `sameAssuranceRefs`: exact subject refs, preserved findings and coverage in visual-then-behavior order, independent reviewer identity, verified needs all relevant required coverage `pass`), `contracts/creative-artifacts.schema.json`, `runtime/host-api.mjs` (`requireServices(['design-assurance'],'loadExternalArtifact','getArtifactProvenance')`), `skills/design-assurance.md`, `docs/creative-assurance.md`, `version.mjs` (`packVersion = '1.0.0'`) | Existing coverage array, findings preservation and exact-subject rules are the integration seam. Nothing yet enforces independent observation before tool results; it is only advice in the skill text. |
| Host differences | `shared/targets.mjs` (`differences` already has scheduling rows; `stopRules`), `shared/validators.mjs`, `shared/workflows.json` (`design-assurance` entry at two places) | New difference rows and workflow versions. |
| Build | `package.json` (`files`, `test:portable` explicit list, `test:scheduling`), `scripts/portable.mjs`, `scripts/distribution.mjs` (literal relative imports only, non-`node:` externals rejected) | A browser or image library cannot be imported by runtime or kernel code. The matrix runner is therefore an operator-supplied command behind a contract (section 9.4). |
| Tests | `test/scheduling-*.test.mjs`, `test/runtime.test.mjs`, `test/portable.test.mjs`, `test/target-workflow*.test.mjs`, `shared/adlc-creative-team/tests/*` | Conventions: node:test, temp dirs, injected clock. |

### 2.2 Paperclip-PolyForge-Graph

| Area | Files and symbols inspected | Relevance |
|---|---|---|
| Review context | `src/plugin/review-context.mjs`: `isIndependentReview`, `reviewPacket(run, nodeId, phase)` (copies `run.input` and full candidate `output`/`evidence` into the packet; withholds only peer council opinions), `projectReviewRun`, `handoffSnapshot(run, {decisions, workItems})` (a run summary, **not** a transfer record) | The packet is not an allowlist today: nested self-assessment and old verdicts can ride in `output` and `evidence`. P2-04 requires an allowlist projection. |
| Dispatch state | `src/plugin/dispatch-state.mjs` `normalizeDispatchState` (labels `checkpointed`, `reserved`, `stalled`, `started`, `dispatched`, `admitted`, `requested`) | P2-01 requires `unknown`, `paused`, `frozen`, `blocked`, `failed` to be distinguishable. `frozen`, `unknown`, `conflict` are missing. |
| Recovery store | `src/plugin/pack-runtime-recovery-store.mjs` (`finalizePackRuntimeValidation`: claim the observed state revision, write an audit row, then rebind; `getLatestPackRuntimeValidation`), `src/plugin/pack-runtime-recovery.mjs` (`createPackRuntimeRecovery.revalidate`: human-owner only, sidecar attestation, never mutates Graph history) | The established pattern for read-only reconciliation and CAS-claimed audit. Delivery recovery follows it. |
| Evidence contracts | `src/core/evidence-contracts.mjs` (PR head SHA staleness, `workPlan`, design drift statuses) | Same bytes as Stacks `shared/adlc/evidence-contracts.mjs`. |
| Effects and workspace | `src/plugin/effect-ledger.mjs` (`beginEffect` exclusive right to send, `confirmEffect`, `settleAbsentEffect`), `src/host/workspace-lease.mjs` (fence, `classifyWorkspaceRecovery`), `src/plugin/assignment-ledger.mjs` | Idempotent operation IDs, unknown outcomes and fencing are reused for jobs, merges and stale writers. |
| Decisions | `src/plugin/native-decisions.mjs` (`syncGraphDecision`), `src/plugin/decision-handoff.mjs` (`cardSlot`, `createDecisionHandoff`; authenticated human-owner resolution), `src/plugin/product-decisions.mjs` | Native decision source for `approved` rows and approval validation. |
| Checks | `src/host/check-runner.mjs` (`runChecks`, `startChecks`, `readCheckResult`, `requiresHostReconciliation`, atomic manifest writes with Windows retry), `src/plugin/capability-cache.mjs` (per-company TTL cache) | Matrix jobs run as managed check jobs. Capability probing needs a **per-worker** variant of the cache. |
| Phase 01 landed | `migrations/026_delivery_scheduling.sql` (`graph_capacity_entry`, `graph_sched_event`, `graph_sched_delivery`, `graph_finding_original` with immutability trigger, `graph_vote`, `graph_sched_quarantine`, `graph_unit_dispatch`), `src/plugin/{capacity-service,scheduling-store,scheduling-ledger,scheduling-verify,finding-store,pool-health,ui-scheduling}.mjs` | Next migration number is `027`. |
| Existing handoff meaning | `src/core/engine.mjs` `input.handoffId` / `control.handoffs` refer to **cross-Pack contract handoffs** (source Pack to target Graph), unrelated to cross-host delivery handoff | Naming collision. New tables and APIs use `deliveryHandoff` / `graph_delivery_handoff`, and `handoffId` in this document always means the cross-host id. |

### 2.3 Discrepancies found while inspecting (resolve, do not work around)

| ID | Finding | Consequence in this design |
|---|---|---|
| Y1 | `runtime/handoff.mjs` derives `transferId = sha256([projectId, delivery, runId, target])` with `target ∈ {paperclip, local}`. Two Portable installs share `target: 'local'`; any Graph instance shares `paperclip`. | Replaced for format 3 by `handoffId` bound to `(project, delivery, sourceInstanceId, writeRevision)` and a designated receiving instance (7.2). Formats 1 and 2 stay readable and **cannot thaw** (7.9). |
| Y2 | `inspectTransfer(accept=true)` only writes a receipt; there is no refusal, no exclusivity between accept and anything else, and `once()` makes a repeat idempotent but not decisional. | New receiving decision table with exclusive create (7.5). The old receipt becomes a staging record. |
| Y3 | Three identifiers for "the delivery" coexist: `deliveryKey` (Phase 01, Portable uses `state.runId`), `deliveryId` (handoff `--delivery`, TSV column), `runId`. | `DeliveryRef = {projectId, deliveryId, deliveryKey, runIds[]}` is stored in the owner record. Phase 02 events and TSV use `deliveryId`; the scheduler keeps `deliveryKey`; the mapping is an event (`delivery.bound`) so both hosts agree. |
| Y4 | Phase 01 working tree sets `handoff.schedulingStateDigest = scheduler.stateDigest`, where `stateDigest = sha256(policy, delivery, ledger, events)` over **host-shaped raw documents** (paths, local IDs). | A cross-host digest must be host-independent. Phase 02 defines `schedulingStateDigest` over a normalized **transfer projection** (7.8) and keeps the raw `stateDigest` only as local integrity under a different name (`localStateDigest`). Both are recorded. |
| Y5 | Graph `reviewPacket` is not an allowlist (copies `run.input`, candidate `output`, `evidence`). `run.input` may carry any field. | New `projectAllowlisted` with per-kind view schemas (5.3). Keyword filtering is never the mechanism. |
| Y6 | `design-assurance@0.1.0` has one `visual-review` task whose purpose text asks to preserve observations "before tool results", but nothing in the graph, validators or host API enforces order. | New workflow version `0.2.0` with a structural split and phased access (10.2). `0.1.0` stays published and pinned. |
| Y7 | Phase 01 `counters.classifyEvent` throws on unknown event types and the Phase 01 policy has no browser resource. | Additive kernel `1.1.0` (2.4). |
| Y8 | `docs/delivery-optimization/02-continuity.md` R-table uses "thaw", "revoke", "refuse" without defining the receiver's decision store. Graph `docs/handoff` automation is explicitly unavailable. | Graph-originated transfer remains an operator-assisted manual path with administrator comparison (7.7). Graph-to-Graph direct protocol is specified but gated by capability `delivery-handoff`. |

### 2.4 Phase 01 surface relied on, and required additive changes

Relied on unchanged: `sha256`, canonical JSON, `charge`, `chargeKey`, `consumeChainReset`, `bindingDigest`, `projectForReviewer`, `recheckPacket`, `projectForPe`, `applyDisposition`, `canPromoteFindings`, `completeRound`, `planDispatch`, `explore`/`invariants` registries, `withLocks`, `readDocument`/`writeDocument`, `schedulerStatus`, `compareBaseline`.

Required additive changes (scheduling kernel `1.0.0` → `1.1.0`, owned by WP0 of this design, merged **before** any other Phase 02 package):

| # | Change | Compatibility rule |
|---|---|---|
| S1 | `counters.classifyEvent` handles `matrix_job.started → ['matrixRuns']` and `counters.charge` accepts category `matrixRuns` with `rulesVersion: 1` | No existing event type changes. `RESET_EVENTS` unchanged. A test asserts a matrix event never maps to `runResets`, `fullRegressions` or `candidateRegressions`. |
| S2 | New resource kind `browserJob` (mode `shared`, default limit `maxBrowserJobs = 1` per resource pool) in `policy.mjs` `HARD_BOUNDS` and `ledger.mjs` | Absent policy field means `1`. Existing fixtures never request it. |
| S3 | New event `pool.usage_recorded{poolId, entryRef, usageKey, units, window}` for historical late-completion consumption (4.6) | Reducer ignores it for admission counts except the window consumption fold. |
| S4 | New pure function `projectSchedulingForTransfer(state)` and `schedulingStateDigest(projection)` (7.8) | Read-only. Does not change `planDispatch`. |
| S5 | `bindingDigest(binding)` ignores an absent `mode`; a binding with `mode` present includes it | Digest of every Phase 01 binding unchanged. Test: all F01 to F27 binding digests identical before and after. |
| S6 | `matrixRuns` bucket shape `{allowance, charged}` fills the Phase 01 reserved row in 8.4 | Phase 01 documented the key as reserved with `{ phase: 2 }`. |

Gate: `test/scheduling-compat-1-1.test.mjs` replays F01 to F27 on kernel `1.1.0` and requires identical `normalizedTraceDigest` to the `1.0.0` records.

## 3. Architecture

```
          PolyForge-Stacks / shared/adlc/continuity/   (pure kernel, versioned, imports scheduling)
 ids.mjs  events.mjs  owner.mjs  jobs.mjs  reconcile.mjs  costs.mjs  archive.mjs  views.mjs
 evidence.mjs  impact.mjs  reviews.mjs  amendments.mjs  generated.mjs  delegation.mjs
 instance.mjs  handoff.mjs  digest.mjs  decisions.mjs  tsv.mjs  access.mjs
 matrix/{trigger,plan,provider,session,rules,sign,verify,attempts,budget,archive}.mjs
 asks.mjs  snapshot.mjs  voice.mjs  invariants.mjs  explore-handoff.mjs  fixtures/  controls/  properties/  templates/
                         |                                          |
   runtime/continuity-host.mjs  (Portable)               src/plugin/continuity-service.mjs  (Graph)
   store: <commonRoot>/.polyforge/local/continuity/       store: PostgreSQL 027_* tables
   instance: ${POLYFORGE_HOME}/instance/                  instance: graph_instance + ledger
   trigger: invocation (recover/status/next/handoff/…)    trigger: startup, receipt, heartbeat, tools
                         |                                          |
                         +--------------- parity harness -----------+
                          scripts/continuity-parity.mjs (both repos)
```

### 3.1 Kernel contract

All kernel functions are pure: same JSON in, same JSON out, canonical key order and sha256 digests from Phase 01 `canonical.mjs`. `now` and every random value (nonces, key material, context IDs) are explicit event inputs recorded in the event store so replay is exact. Cryptographic **verification** is in the kernel (`node:crypto` `verify` is a pure function of its inputs). Key generation and **signing** are host effects because they need private keys.

```
foldDelivery(events)                          -> DeliveryState            // projection of every section
apply(state, event)                           -> { state, effects[], audit[] }
previewReconciliation(snapshot)               -> ReconciliationReport    // read-only, no effects field
decideApplicability(input)                    -> ApplicabilityRecord      // matrix trigger
verifyMatrixBundle(bundle, trust, expected)   -> VerificationReport
verifyHandoff(packet, local)                  -> HandoffCheck[]
verifyRefusalProof(proof, freeze, trust)      -> { valid, reason }
renderStatus(snapshot, locale)                -> StatusModel + text
renderFinal(snapshot, locale)                 -> FinalMessageModel + text
encodeDecisionsTsv(rows, scope)               -> { bytes, digest }
evaluateInvariants(state) / exploreHandoff(spec)
```

Effects returned by `apply` are instructions to the host (`persist`, `write-intent`, `emit-host-request`, `fence-writer`, `rebuild-export`, `notify-owner`, `quarantine`), never calls. `previewReconciliation` returns a report that **has no `effects` field by type**; a test asserts the function's return object has no such key and that the adapters wrap it with a read-only data source (4.3).

### 3.2 Event store

One logical stream per delivery. Row shape (`polyforge.continuity-event/1`):

```json
{ "schema": "polyforge.continuity-event/1", "seq": 41, "eventId": "E-…", "type": "job.receipt_recorded",
  "deliveryId": "delivery-1", "epoch": 3, "at": "2026-12-13T01:00:00Z", "actor": {"ref": "agent-1", "kind": "agent"},
  "body": { }, "prev": "sha256:…", "digest": "sha256:…" }
```

- `digest = sha256(canonical({…row without digest}) )`, `prev` is the previous row's digest, genesis `prev` is `sha256:` over the delivery binding. The chain is the **event digest** P2-09 transfers.
- `eventId` is unique per delivery. Re-presenting the same `eventId` with the same digest is a no-op; with a different digest it is `event_conflict`, quarantined (never overwritten, P2-09, P2-03 "conflict").
- Event families: `delivery.*`, `owner.*`, `job.*` (intent, reserved, accepted, running, finished, verified, receipt, unknown, conflict), `cost.*`, `archive.*`, `evidence.*`, `review.*`, `amendment.*`, `handoff.*`, `decision.*`, `matrix.*`, `ask.*`, `snapshot.*`.
- Scheduler events (Phase 01 `graph_sched_event`, `events.jsonl`) stay a separate stream owned by the scheduler. The continuity store references them by `(seq, digest)` in `snapshot.taken` and in the transfer projection. Two streams, one writer fence (the epoch), so there is never a merge between them.

Persistence (differences only):

| Concern | Portable | Graph |
|---|---|---|
| Location | `<commonRoot>/.polyforge/local/continuity/deliveries/<deliveryKey>/events.jsonl` plus `owner.json`, `state.json` (derived, checksummed) | `graph_cont_event(company_id, delivery_id, seq, event_id, type, epoch, body jsonb, prev, digest, at; PK(company_id,delivery_id,seq); UNIQUE(company_id,delivery_id,event_id))` |
| Atomic append | `withLocks([continuity/<delivery>])` from `runtime/scheduler-store.mjs`, append, `writeDocument(state.json, …, expectedRevision)` | one transaction: `SELECT … FOR UPDATE` on `graph_delivery_owner`, check `epoch`, insert event, update projection |
| Immutability | file is append-only by contract; digest chain detects edits | `BEFORE UPDATE OR DELETE` trigger raising (pattern of `graph_finding_original`) |
| Stale writer | `owner.json` epoch mismatch | `WHERE epoch = $n` fence in the CAS CTE |

### 3.3 Where hosts differ (and only there)

| Concern | Portable | Graph | Declared in |
|---|---|---|---|
| Trigger | invocation of `recover`, `status`, `next`, `handoff`, `decisions`, `matrix` (no daemon). Every invocation runs read-only reconcile preview first | startup, receipt, heartbeat, plugin tool calls, `graph-command` | `shared/targets.mjs` `differences` |
| Instance identity | `${POLYFORGE_HOME:-~/.polyforge}/instance/{instance.json,ledger.jsonl}` and an owner-only key | `graph_instance`, `graph_instance_ledger`, key held by the plugin secret store | targets |
| Local authority | `harness-confirmation` confirmation code (digest-bound) | authenticated `human-owner` via `decision-handoff.answer` | targets |
| Matrix executor | operator-configured runner command run under local lock; signing via configured signer | managed check job through `startChecks` on an approved worker; worker-held signing key | targets |
| Capture capability | probed on the executing machine | probed **on the worker** (per-worker capability record); a desktop plugin grants nothing | targets |
| Decisions export | owner-only `decisions.tsv` in the delivery directory outside worktrees | versioned attachment named `decisions.tsv` with scoped downloads | targets |
| Missing capability | show reason, impact, next action; serialize; never fabricate | wait or block; never fabricate | PRD hosts table |

Only these may differ. Anything else differing is a parity failure.

## 4. Delivery ledger, resumable jobs, reconciliation, historical cost (P2-01 to P2-03)

### 4.1 Projection: what `foldDelivery` produces

`foldDelivery(events)` returns `DeliveryState` (schema `polyforge.delivery-state/1`). Each P2-01 object row is a section of that state. It is a pure fold, so Portable and Graph agree by construction.

| P2-01 object | State section | Key fields (beyond the PRD list) |
|---|---|---|
| Delivery and plan | `delivery` | `ref: DeliveryRef` (Y3), `definition`, `contractPins[]`, `policyDigest`, `amendments[]`, `writer: {instanceId, epoch, revision, mode}`, `ownerRef` |
| Wave and ticket | `tickets{}`, `waves{}` | Mirrors the Phase 01 scheduler stream by reference `(schedulerSeq, digest)`. Continuity stores **only** fields the scheduler does not own: `nextAction`, `ownerRef`, `candidateSha`, `lifecycle` |
| Attempt | `attempts{}` | `attemptId`, `rootAttemptId` (repairs link to the first attempt, so repairs are not recounted), `operationId`, `executionId`, `agent{identity, actualModel}`, `reservations[]`, `lastConfirmation`, `terminalSource` |
| Check | `checks{}` | `checkId`, `handle`, `subject{sha, buildDigest}`, `envDigest`, `commandDigest`, `resources[]`, `result: pass\|fail\|unknown`, `log{location, digest}` |
| Evidence and decisions | `evidence{}`, `decisions{}` | section 6.1 and 8.1 |
| Blocker | `blockers{}` | `reason`, `firstAt`, `latestAt`, `affected[]`, `owner`, `recovery[]`, `nextCheckAt`, `closureEvidence` |
| (added) | `jobs{}`, `costs{}`, `archives{}`, `reviews{}`, `matrix{}`, `asks{}`, `exports{}`, `handoff{}`, `delegations{}` | sections 4.2 to 11 |

**Lifecycle vocabulary** (closed, `LIFECYCLE`): `unknown`, `paused`, `frozen`, `blocked`, `failed`, `waiting`, `running`, `complete`. The PRD requires `unknown`, `paused`, `frozen`, `blocked`, `failed` to stay distinguishable. A function `lifecycleOf(entity)` is the only source. Graph's `normalizeDispatchState` is extended (section 12.2) so `frozen`, `unknown` and `conflict` exist as labels and are never inferred from `stalled`.

**Progress counts** (`progress`) are derived and never stored. Five numbers, each a count of **logical tickets** (identity `ticketId`, repairs resolve to `rootAttemptId`): `developmentComplete`, `awaitingChecks`, `awaitingReviewOrDecision`, `integrated`, `accepted`. A ticket is in exactly one of the first three at a time or in a later bucket. A repair or retry changes the attempt, not the bucket count. Filters: `wait`, `pool`, `dependency`, `owner` (pure `filterTickets(state, predicate)`).

### 4.2 Jobs (resumable work)

A **job** is one durable unit of host side effect with a deterministic operation ID. Kinds (closed): `dispatch`, `check`, `merge`, `archive`, `export`, `matrix` (one started matrix execution, section 9.3).

```
operationId = 'op_' + sha256(canonical([projectId, runId, nodeId, ticketOrBatchId, attempt, action, candidateId]))[0..32]
```

- A transport retry reuses `operationId`. A business rework creates a new `attempt` with `linkedFrom = previous attemptId` and therefore a new `operationId` (P2-03 last paragraph).
- Release is idempotent on `(operationId, receiptKey)`.

State machine (event names are the `job.*` family of section 3.2). Only forward edges and the terminal side states exist:

```
intent_written ─► reserved ─► sent ─► accepted ─► running ─► finished ─► verified ─► receipted
      │              │          │         │          │           │
      └──────────────┴──────────┴─► unknown ◄─────────┘           └─► unverified (kept, never promoted)
   side states: never_started_proved, cancelled, conflict, historical
```

| P2-03 boundary | Job state after restart | `resumePlan` action | Rule |
|---|---|---|---|
| Reserved before dispatch | `reserved` | `ask-host` | Ask the host by `operationId`. Retry with the **same** `operationId` only after `job.never_started_proved` (host receipt or explicit termination evidence). Otherwise stay `reserved`. |
| Accepted, receipt lost | `unknown` | `find-by-operation` then `settle-manual` | No blind resend. Manual P1-01 settlement uses Phase 01 `entry.settle_unknown`. |
| Agent exited, database running | `finished(agent)`, check `running` | `transfer-collection` | Release only the proven agent slot. The check handle and its resources stay held by the check job, now owned by the successor (`check.collection_transferred`). Cooldown stays closed (R03). |
| Stale or duplicate completion | `historical` | `record-historical` | 4.5. Never touches current attempt. |
| One ID, conflicting result or version | `conflict` | `quarantine` | `job.conflict_quarantined{operationId, digests[]}`. Assigned to a reconciliation owner. Never last-write-wins. |
| Merge succeeded, ledger write failed | `pending_reconciliation` | `verify-then-backfill` | Verify target branch, parents and gate receipts through the read-only observation source. Then append `job.merge_backfilled`. The merge is **never repeated**, guarded by the Phase 01 `promotionKey` marker and by `merge` job `operationId` uniqueness. |
| Stop, refusal, revocation | `blocked(authority)` | `collect-only` | No new affected actions. Only permitted results are collected. After an authorized resume everything is recomputed from the fold. |

**Finished but unreported work** (P2-02.3): `verifyJobReceipt(job, observation)` requires `exitStatus` (from the host handle, not a log), `subject` equal to the job's `subject` (SHA or build digest) and the declared evidence digests. A final log line alone yields `job.finished{verified:false}` and the job stays `finished`, never `verified`. Receipt verification is a pure check over host-supplied facts so Portable and Graph decide identically.

**Intent before effect** (D4): the host adapter must append `job.intent_written` and confirm it durable before calling any host function with an effect. A test double for each host fails the test if an effectful call is made when the last durable event for that `operationId` is not `intent_written` or later.

### 4.3 Read-only reconciliation preview (P2-02.2)

```
previewReconciliation({ state, observations, limits, now }) -> ReconciliationReport   // no `effects` key
```

`observations` come from an `ObservationSource` that has only read methods: `tasks()`, `commits(range)`, `worktrees()`, `checkHandles()`, `logs(ref)`, `decisions()`. It has no write method and the adapters construct it from read-only handles:

| Host | Read-only construction |
|---|---|
| Portable | files opened `r`, git invoked only with read verbs, the delivery lock **not** taken (reads checksummed snapshots) |
| Graph | `BEGIN READ ONLY` transaction (PostgreSQL `SET TRANSACTION READ ONLY`), no `beginEffect`, no `confirmEffect`, no heartbeat writes. Follows the `pack-runtime-recovery.mjs` pattern: observe, then claim and rebind only in an owner-confirmed commit |

Report shape (`polyforge.reconciliation-report/1`):

```json
{ "basis": { "eventSeq": 118, "eventDigest": "sha256:…", "schedulerSeq": 402 },
  "items": [ { "kind": "resumable|missing_result|evidence_gap|conflict|human_decision",
               "ref": "op_…", "reasonCode": "receipt_lost", "owner": "lead-engineer",
               "proposed": [ { "event": "job.never_started_proved", "needs": ["host_receipt"], "effectful": false } ],
               "firstSideEffect": null } ],
  "limitsReapplied": { "project": 3, "wave": 3, "pool": 2, "windowsRestored": true },
  "firstSideEffect": { "op": "dispatch", "ref": "op_…", "authorizedBy": "policy:…", "blockedBy": [] } }
```

- `proposed[]` lists events that **would** be appended. The preview appends nothing, dispatches nothing, retries nothing and consumes no approval (a test counts store writes and host calls: both zero).
- `firstSideEffect` answers the PRD question "the first side effect after recovery" for the successor. It is the first effectful proposed event after the report's ordering, or `null`.
- Committing a report (`reconcile.commit(report, expectedEpoch, expectedRevision)`) is a separate write that **requires ownership** (4.4). It appends the `proposed` events whose preconditions hold at commit time. Stale reports (basis seq differs) are rejected with `report_stale` and regenerated.
- Every invocation of `recover`, `status`, `next` (Portable) and every startup or receipt handler (Graph) computes the preview first. Reads never mutate (4.4.4 describes when writes begin).

### 4.4 Takeover (P2-02.1 to P2-02.5)

1. **Acquire.** `owner.acquire({deliveryId, expected:{epoch, revision}, contender:{instanceId, sessionId}})` is a compare-and-swap on the owner record. Exactly one contender succeeds, because the owner record is written under `withLocks` (Portable) or a `SELECT … FOR UPDATE` row (Graph). The winner increments `epoch` and `revision`. Every write carries `(epoch, revision)`. A stale writer's append, release or promotion fails closed with `stale_writer` (INV-HND-01). Same-instance restart without a competing session re-confirms with the current `epoch` and does not increment.
2. **Reconcile.** `previewReconciliation` (4.3), then `reconcile.commit`.
3. **Follow handles.** For known handles the adapter calls `job.verify` (4.2). Unknown work stays reserved pending P1-01 settlement (Phase 01 `entry.unknown`).
4. **Reapply limits.** The continuity kernel does not re-implement limits. It requires the Phase 01 snapshot builder to restore project, Wave, provider and resource limits, window history, cooldown, retries, freezes and pending approvals from the scheduler stream, then calls `planDispatch` with the normal rules. A recovery-specific rule is added only as an assertion: `recovery_holdback` is reported while any `unknown` or `conflict` job exists on the same pool or resource, so **queued work is never released all at once** (admission plans still honor per-scope limits and the rolling start window). Authority is rechecked immediately before each external action (`authority.rechecked` event, 7.13).
5. **Regenerate the handoff summary.** `summarizeForHandoff(state)` is derived from events (never an agent-authored text): confirmed results, disputes, evidence paths (by archive ID), next owner and trigger. Recovery succeeds only when `owner.state = active` for the new epoch, no job is in `dispatching-duplicate` condition (same `operationId` twice active) and `nextAction` is not empty (INV-LAT-04).

### 4.5 Historical cost without overwriting current state (P2-03 row 4)

`job.late_result_recorded{operationId, originalAttemptId, usageEventId, resultDigest}` is the only event a late or duplicate completion produces. Its reducer:

| Effect | Allowed |
|---|---|
| Append **one** `cost.recorded{costKey, attemptId, usageEventId, amount, unit, trusted:true}` where `costKey = sha256(originalAttemptId, usageEventId)`. A second event with the same `costKey` is a no-op (R12 "one historical charge"). | yes |
| Append `pool.usage_recorded{poolId, usageKey = costKey, window}` (S3) so applicable window consumption is counted once, then the next `planDispatch` sees the recalculated window. | yes |
| Change `attempts[current]`, seats, signoff, retry or reset counters, candidate state, `lifecycle` | **never** (INV-LAT-01..03) |
| Release a slot a second time | never (Phase 01 release-once) |

`trusted` is true only if the usage amount came from a host receipt, not from the late payload alone. Untrusted usage is stored as `cost.claimed` and excluded from window consumption. A "late result" that is actually a *different version* for the same ID is a conflict (4.2), not a late result.

## 5. Durable evidence, redacted views, leak isolation (P2-04)

### 5.1 Archive protocol (outside disposable worktrees)

| Step | Event | Rule |
|---|---|---|
| Stage | `archive.staged{archiveId, manifestDigest, files[{path, size, sha256}]}` | Copy to `<archiveRoot>/<archiveId>/.staging/` (Portable) or object staging rows (Graph). Per-file `.part` plus digest so an interrupted copy **resumes** per file. |
| Verify | `archive.verified{archiveId}` | Re-read every staged file: size, digest, readability, run and SHA claimed in the manifest. A failure appends `archive.mismatch{files[]}` and keeps originals untouched. |
| Publish | `archive.receipt{archiveId, manifestDigest, runRef, sha}` | Atomic rename (Portable) or single insert (Graph). A **complete receipt** exists only after verify. |
| Clean | `archive.cleaned{archiveId, paths[]}` | `mayCleanup(path)` is a pure guard that returns true only when a receipt covers the path's digest **and** the worktree has no uncommitted or untracked files. There is no automatic cleanup before a receipt (R04). |

Roots: Portable `<commonRoot>/.polyforge/local/archive/<deliveryKey>/<archiveId>/{original/,views/<audience>/}` (never inside a worktree, which `runtime/project-path.mjs` helpers keep distinct). Graph: attachments keyed by `(company_id, delivery_id, archive_id, path)` in `graph_cont_archive_file` with the digest column and an immutability trigger. Originals are written once with restrictive permissions (Portable: mode `0o600`, directory outside worktrees; Graph: restricted attachment ACL). Redacted **views** are separate files that reference `derivedFrom: <original digest>` and are never substituted for originals.

R04: a hash mismatch leaves originals intact, blocks cleanup, and the signoff stays accessible through the original record because evidence references resolve by `archiveId` and digest, not by worktree path.

### 5.2 Allowlist projections (replacing `reviewPacket`'s copy-through)

Today (Y5) Graph `reviewPacket` copies `run.input`, full candidate `output` and `evidence`; Portable `reviewPacket` returns candidate refs. Neither is an allowlist. New pure function in `continuity/views.mjs`:

```
projectAllowlisted(kind, record, audience) -> { view, withheld[] }
```

- `VIEW_SCHEMAS[kind][audience]` is a closed JSON-pointer allowlist per kind. Examples: `candidate_output.blind`, `evidence.blind`, `finding.differential(seat)`, `status.public`, `export.restricted`.
- Unknown keys at **any depth** (objects, array items, attachments, old comments, failures, links) are dropped and listed in `withheld[]` with their pointer. The default is deny. Keyword or regex filtering is never used as the mechanism and a test asserts that renaming a forbidden field to a benign name does not leak it, because only allowlisted pointers survive.
- Free-text fields on an allowlist (for example a criteria summary) pass through a length and structure check only; they are never parsed to decide visibility.
- Status and log views are built from structured models, not from log lines, so logs cannot reveal author decisions or other votes. A log reference is exposed as `{ref, digest}` only.

### 5.3 Leak isolation and repeat (R05)

When an independent reviewer's initial session is found to have seen a forbidden item (checked by comparing the session's recorded packet digest and access log against the allowlist view):

1. `review.opinion_isolated{opinionId, reason, packetDigest}`. The opinion is excluded from every aggregation and from other seats' views. The original is retained for audit (INV-REV-R-01).
2. `review.repeated{of: opinionId, sessionId, packetDigest}` requests a **fresh controlled session** with the allowlisted packet (new `sessionId`, new execution identity check).
3. The repeat verdict is the only one that can count. A verdict from the isolated session never satisfies a gate.

Graph integration: `review-context.mjs` adds `reviewPacketAllowlist(run, nodeId, phase)` and `projectReviewRunAllowlist`. Both are used only when `run.continuity` is set. The legacy path remains byte-for-byte unchanged (pinned runs, README non-regression). Portable: `runtime/review-evidence.mjs` adds `reviewPacketFor(state, nodeId, attempt, internal, mode)` that wraps the existing `reviewPacket` and the new views.

## 6. Exact-version evidence gates, invalidation, reviews, amendments, generated outputs (P2-05 to P2-07)

### 6.1 Evidence model and the exact-subject gate

```
Evidence { evidenceId, kind, subject: { type: 'sha'|'artifact', ref, version, digest },
           criteria[], issuer{ref, independentOf[]}, scopeDigest, bindingDigest?,
           validity: 'valid'|'invalidated'|'expired'|'historical',
           invalidation?: { reasonCode, byEventId, scope[] }, replacedBy?, authorityRef? }
```

`requireExact(requirement, evidenceSet)` is the only gate function. It returns `{ok, missing[], stale[], reasons[]}` and compares `subject` by equality of `(type, ref, version, digest)` against `requirement.subject`. It never picks "latest". Requirements with `exactOnly: true` (promotion, Epic acceptance, formal verification, PR, G5) **reject** evidence that carries `reusedFromSha` (INV-EVD-01). This turns `shared/adlc/skills/versioned-evidence.md` ("accept only current evidence") into code. `shared/adlc/runtime/technical-workflow.mjs` `reviewPasses` and `mergeEvidenceComplete` call `requireExact` through the Pack, so the validators reject an old signature on a new SHA (R06).

### 6.2 Impact analysis (what is reused, rerun, re-reviewed)

```
analyzeImpact({ change, map, evidence }) -> ImpactList   // one item per (evidence kind × consumer)
decision ∈ reuse < rerun < re-review-differential < re-review-full-blind < reassess     // lattice
```

Inputs: changed files with blob SHAs, caller map, contract and public-type map, generated-output map (6.7), test configuration, environment fingerprint, graph type, provenance and freshness. Each output item states `{item, decision, why, requires[]}`. Missing or incomplete inputs yield `unknown`, and `unknown` resolves to **full** (`rerun` for checks, `re-review-full-blind` for reviews). The highest class among changed files wins per item.

| Rule ID | Change | Retain (history or reuse) | Obtain again | Source row |
|---|---|---|---|---|
| IMP-1 | Missing logs, same SHA | other verifiable receipts | missing-proof check, closure review | P2-05 table row 1 |
| IMP-2 | Regression test added | failure history, unchanged implementation context | red and green results, boundary tests, required regression, signoff | row 2 |
| IMP-3 | Local function change | unrelated analysis | callers, criteria, full candidate regression, three independent decisions | row 3 |
| IMP-4 | Public interface, migration, permissions, generator input | history | all affected consumers, contracts, full regression, full independent blind review | row 4 |
| IMP-5 | Plan, identity, policy, tools or base | audit chain | reassess scope and approvals; full reverification if uncertain | row 5 |

R06: three separate changes produce three different `ImpactList` outputs, and none of them lets an old signature stand for the new SHA (the signature's `subject.digest` differs).

### 6.3 Limited cross-SHA reuse

`reuseAcrossSha(candidateCheck, prior, policy, now)` is allowed only for kinds `internal_preflight` and `unaffected_local_unit`, **within one Wave**, with all of: `reusedFromSha`, `inputFingerprint`, `dependencyFingerprint`, `envDigest`, `toolVersions`, `expiresAt`. Fingerprint:

```
fingerprint = sha256(canonical({ files:[{path, blob}], lockfileBlob, configBlobs[], migrationBlobs[], seedBlobs[], toolVersions, envDigest }))
```

Invalidated automatically when base, lockfile, configuration, migration or seed fingerprint changes, when `expiresAt` passed, or when any fingerprint is missing. `policy.crossVersionReuse.lifetimeMs` absent means reuse is **disabled** (INV-EVD-02). Promotion, Epic acceptance, formal verification, PR and G5 call `requireExact` with `exactOnly`, so reused checks never satisfy them.

### 6.4 Invalidation scope

`invalidate(state, change)` appends `evidence.invalidated{evidenceId, reasonCode, byEventId, scope[]}` for every dependant found by walking `dependsOn` edges (evidence → criteria → subject, matrix evidence → build digest, Creative review → `review_subject`). History is **retained**: `validity` becomes `invalidated`, nothing is deleted. A new `evidence.replaced{from, to}` links the replacement. Dependants of an amendment (6.6) are derived the same way and listed as `impactedWork[]` and `retained[]`.

### 6.5 Three review modes

```
ReviewBinding = Phase 01 internal binding + { mode: 'blind-full'|'differential'|'replacement', priorBindingDigest?, replacesSeat? }
selectReviewMode({ change, history, impact }) -> { mode, reasons[] }
```

S5 keeps the Phase 01 `bindingDigest` identical when `mode` is absent. A verdict carries its mode and binding digest, so a `differential` verdict cannot satisfy a `blind-full` requirement (INV-REV-R-02, extending INV-REV-07).

| Mode | Eligibility | What each seat receives | What it must produce |
|---|---|---|---|
| `differential` | **All** hold: only local repairs (IMP-2/IMP-3); Wave members and base unchanged; all prior independent verdicts archived (`review.archived`) | Net diff (prior SHA to current SHA), objective checks, **only that seat's own original findings** including those internally marked duplicate. Cross-seat aggregation and author self-assessment hidden | Fresh ticket and combined verdict on the current SHA from **each of the three seats** |
| `replacement` | A seat is replaced | The complete current blind packet (`blind-full` view) | Verification of its associated criteria and its own verdict |
| `blind-full` | Public boundary change, membership or base change, uncertain impact, or any IMP-4/IMP-5 | Complete current blind packet | Full independent verdict |

After all verdicts an **independent lead** (not a developer or integrator of the candidate; Phase 01 assumption A6) records `closure.checked{findingId, leadId}` for every linked finding. `canPromote` (Phase 01) additionally requires: no open blocker, closure checked for each finding, all verdicts on the **current** SHA. Verdicts on a prior SHA are `historical` (R10: "reject missing votes and formal SHA1 evidence").

R10 walk-through: A alone blocks SHA1; the repair on SHA2 is local, so `differential` is eligible for B and C. A is also replaced, so seat A' gets `replacement` with the full blind packet. B and C see only their own original findings (none for B and C if they passed SHA1). A' cannot see A's opinion. The gate requires three SHA2 verdicts; two are not enough. Any SHA1 verdict used for SHA2 promotion fails `requireExact`.

Stable finding ID, first commit, owner, impact, fix commit, review and closure evidence are fields of the Phase 01 finding store (`findings.mjs`) and are extended, not duplicated.

### 6.6 Amendments (P2-06)

`classifyAmendment(before, after)` is pure. It compares the semantic fields (acceptance, scope, semantics, contract pins, identity, policy, tools, base):

| Class | Condition | Process |
|---|---|---|
| `scheduling` | Only reorders authorized work or resources; every semantic field equal | Recorded as `amendment.scheduling_applied`. Needs only existing scheduling authority. |
| `formal` | Any semantic field differs | `amendment.proposed{before, after, evidence, approverRef, impactedWork, retained}` → `amendment.approved` by the original approval authority → `amendment.applied`. Replacement contracts linked after publication (`contract.linked`). Where a pin would change, a **linked run** starts (Phase 01 `implementation-continue` / `segment_resume`) instead of rewriting pins. |

Independent evidence cited after an amendment must be revalidated: `evidence.revalidated{evidenceId, ok}` or invalidated via 6.4. **Resolving a shared blocker never cancels a pause** (R08): `paused` and `blocked` are separate lifecycle facts, each cleared only by its own event; `blocker.closed` does not emit `pause.cleared`.

### 6.7 Generated artifacts (P2-07)

`generated-map.json` (versioned file per project, digest pinned in the plan) lists `{source, generator, generatorVersion, consumers[], checks[], owner}` entries. `verifyGenerated(state, observations)` returns one of `ok`, `drift`, `nondeterministic`, `missing_consumer`, `conflict` with the owning source owner.

- Developers change **sources** and verify locally. Integration regenerates in dependency order on frozen sources (a host check job, `kind: 'check'`), recomputes digests, and compares runtime output.
- Nondeterminism: regenerate twice and compare digests; a difference blocks.
- Missing consumer: a map entry with no consumer, or a consumer declared by the source (for example a permission enum referenced by an event schema, registry, OpenAPI or SDK) with no output file → `generated_output_missing` naming the missing output, source and owner **before promotion** (R07).
- Conflicts on generated paths are routed to the source owner: `generated.conflict_routed`. Hand merging generated results is rejected (`generated.hand_merge_rejected`) when a merge-conflict path matches `outputs`.
- Unrelated output stays unchanged: the verifier asserts that digests of outputs not downstream of the changed source are equal to the base.
- Generator version and inputs are recorded in `evidence.generated{generatorVersion, inputsDigest}`; a generator change stays with the accountable ticket (the map has `ticketId`).

## 7. Delegation and cross-host handoff (P2-08)

### 7.1 Delegation (the first half of P2-08)

`delegation.granted{delegationId, grantor, actions[], projects[], riskCeiling, notBefore, expiresAt}` is an owner-signed record (Portable confirmation code, Graph authenticated human-owner). `authorize(action, ctx, state, now)` is pure and returns `{allowed, reasonCode, delegationId?}`.

- `DELEGABLE` (closed): `order_within_dependencies`, `tighten_limits`, `lookup`, `archive`, `rerun_same_version_within_budget`. Anything unlisted is excluded.
- `NEVER_DELEGABLE` (closed, checked first): `remove_dependency`, `change_signoff_scope`, `raise_limit`, `settle_unknown`, `takeover`, `thaw`, `grant_exception`, `sign_for_others`, plus personal confirmation, product commitments, risk exceptions, and mandatory human decisions (G1–G5). A property test asserts no delegation can contain a `NEVER_DELEGABLE` action, and that a grant that does is rejected at write time (R12 "delegate raises limit": rejected).
- Limits are re-read per action. Revocation, expiry and tightened ceilings apply **immediately to subsequent actions** (`authorize` is evaluated at action time, never cached beyond the event store read).
- Pending actions are grouped by decision: `pendingGroups(state)` returns `[{decisionId, recommendation, impact, proposalId, actions[]}]`, keeping contract, experiment and implementation approvals separate.
- When a delegation expires or is revoked while a decision is pending, the decision stays `pending` and **no proxy confirmation** is produced (R08). The delegated actor's `approved` rows are rejected by `validateAuthority` (8.2).

### 7.2 Roles, instance identity and the instance ledger

Terminology: **source** = instance holding the writer role for the delivery; **receiver** = the designated receiving instance. Each instance (one Portable installation or one Graph deployment) owns:

| Item | Portable | Graph |
|---|---|---|
| Key pair (Ed25519, node `crypto.generateKeyPairSync`) | `${POLYFORGE_HOME}/instance/instance.key` (owner-only, outside project and outside worktrees, never exported) | plugin secret store, never in company state or Pack state |
| Instance record | `${POLYFORGE_HOME}/instance/instance.json {instanceId, spki, hostKind, createdAt}` | `graph_instance` row (one per Paperclip instance) |
| **Instance ledger** | `${POLYFORGE_HOME}/instance/ledger.jsonl` | `graph_instance_ledger(seq PK, kind, body jsonb, prev, digest, sig, at)` with update/delete trigger |
| Peer trust records | `${POLYFORGE_HOME}/instance/peers.json` | `graph_instance_peer` |

`instanceId = 'inst_' + sha256(spki)[0..32]`. Ledger entries are `{seq, kind, body, prev, digest, sig}` where `digest` chains `prev`, and `sig` is an Ed25519 signature over domain-separated canonical bytes (`polyforge.instance-ledger/1\n` + canonical JSON). Entry kinds: `instance.created`, `instance.started{bootId}`, `handoff.staged`, `handoff.accepted`, `handoff.refused`, `delivery.takeover`, `delivery.thawed`.

**Why this proves identity**: the property is "the party who can sign with the private key whose digest is the `instanceId`, and whose chained ledger a peer has previously recorded". A host type (`paperclip` or `local`, Y1), a copied project directory or an offline packet carries none of these (INV-HND-06). Identity is *established* by an administrator comparing fingerprints out of band and storing a **peer trust record** `{instanceId, spkiDigest, ledgerHeadSeen{seq, digest}, verifiedBy, verifiedAt}`. A packet or proof whose signer is not in the local peer table is `unknown_instance` and rejected. A bundled public key is never trusted by itself.

Residual risk (stated, section 16): a cloned **private key** would create a fork. Mitigations: the key never leaves the instance; the proof carries the ledger head and the verifier requires it to extend `ledgerHeadSeen` (a fork shows as same-`seq` divergence and is quarantined as `ledger_fork`); thaw always also needs source-side **local authority** (7.6).

### 7.3 Freeze binding and `handoffId`

```
freezeKey  = (projectId, deliveryId, sourceInstanceId, writeEpoch, writeRevision)   // the "source freeze"
handoffId  = 'ho_' + sha256(canonical(['handoff/3', ...freezeKey]))[0..32]
```

- A source freeze is bound **one to one** to a `handoffId` **and** to exactly one designated `receivingInstanceId`, recorded once in `handoff.frozen{handoffId, freezeKey, receivingInstanceId, frozenAuditReceiptDigest}`. The receiver cannot be changed or added. Re-export of the same record returns identical bytes (R13 "re-export H1 only").
- Another `handoffId` against the same freeze, a different receiver, or a different write revision is rejected (`freeze_bound_elsewhere`, `receiver_mismatch`). Both Portable `freezeForHandoff` and the new delivery-level wrapper (7.11) enforce this inside the existing compare-and-swap (`expectedRevision`).
- The freeze reuses `runtime/engine.mjs` `freezeForHandoff` (run scoped) and **also** writes the delivery-level owner record `state: 'frozen'` with `freeze = {handoffId, freezeKey, receivingInstanceId}`. A frozen delivery refuses dispatch, signing and writes at the continuity fence (INV-HND-02), not only inside the run (the existing `mutation()` already refuses runs).
- The legacy `transferId` of formats 1 and 2 (`sha256([projectId, delivery, runId, target])`, Y1) remains a readable field and cannot be used for thaw (7.10).

### 7.4 Packet format 3 (`polyforge.handoff-packet/3`)

Signed by the source instance (Ed25519 over canonical bytes). Fields:

| Field | Content |
|---|---|
| `handoffId`, `freezeKey`, `sourceInstanceId`, `receivingInstanceId`, `sourceLedgerHead{seq,digest}` | identities and chain position |
| `frozenAuditReceiptDigest`, `materialsDigest` | the freeze audit receipt (events `handoff.frozen` onward) and sha256 over the sorted `materials[]` list |
| `projectId`, `deliveryId`, `runIds[]`, `definitionDigest`, `contractPins[]`, `head` | scope and pins |
| `materials[] {path, blob}` | committed Git blob IDs (`format 2` rule from `runtime/handoff.mjs`, tracked regular files only) |
| `eventChain {lastSeq, lastDigest, lastDecisionSeq, decisionChainDigest}` | continuity and decision chain tails (8.4) |
| `schedulingStateDigest` | host-independent digest (7.8) |
| `remaining {allowances[], windows[], counters[]}` | remaining allowances and counters from the normalized projection |
| `pendingDecisions[]`, `completeness {materialsPresent, ledgerSettled, unsettled[]}` | pending decisions and completeness result |
| `authorization: 'none'` | always; credentials are structurally absent (7.9) |

The receiver **never** treats the packet as authority. A packet is staged read-only first.

### 7.5 Receiver decision: exclusive, durable, irreversible

State of one `handoffId` on the receiving ledger:

```
(absent) ──stage──► staged ──accept──► accepted      terminal, irreversible
                       │
                       └──────refuse──► refused       terminal, irreversible
```

- `stage` verifies (pure `verifyHandoff(packet, local)` returns a list of named checks, each `pass|fail`): signature against the source's peer record; `receivingInstanceId` equals the local instance; project and delivery match a local or newly created staging scope; `materialsDigest`, blob IDs in the local repository, `head` consistency, definition digest from `dist/portable/<stack>/definition.json` (as `inspectTransfer` does today), `schedulingStateDigest` recomputation from the packet's projection, event chain verification, `remaining` allowances, `pendingDecisions`, `completeness` and that the source ledger head extends `ledgerHeadSeen`. The result is stored as `handoff.staged{handoffId, packetDigest, checks}` in the receiving **instance ledger** and the delivery store in **read-only staging**. A packet with any failed check cannot be accepted but can be refused.
- `accept` and `refuse` are one **atomic exclusive transition**: Portable `decisions/<handoffId>.json` created with the same link-based exclusive publish used by `stageOnce` (`linkSync` of a temp file; `EEXIST` means the decision exists and is returned unchanged); Graph `graph_delivery_handoff_decision(handoff_id PK, decision, ...)` with `INSERT … ON CONFLICT DO NOTHING RETURNING` and a `BEFORE UPDATE OR DELETE` trigger raising. Whichever transition wins, the other returns `decision_exists` with the stored decision. This removes the accept versus refuse race (R11).
- The decision receipt is signed by the receiver: `{handoffId, decision, receivingInstanceId, packetDigest, ledgerSeq, ledgerHead, at}`.
- **Only a valid, unvoided `accepted` decision plus local authority can enable the next write revision**: on acceptance the receiver appends `owner.acquire` with `epoch = packet.freezeKey.writeEpoch + 1` and `revision` reset by the rule `revision = packet.freezeKey.writeRevision + 1` (strictly increasing across instances), and writes `handoff.accepted` to its ledger. `local authority` is a Portable confirmation code or a Graph human-owner decision; the receiver has re-checked authority (`authority.rechecked`) for every action later taken, since nothing transferred (7.9).
- The source issues at most **one** `handoff.issued{handoffId}`. It cannot redirect (no second receiver), and it cannot unilaterally revoke (cancel is a request, 7.6).

### 7.6 Cancellation and thaw (the refusal proof)

```
RefusalProof { schema:'polyforge.refusal-proof/1', handoffId, freezeDigest, materialsDigest,
               receivingInstanceId, sourceInstanceId, decision:'refused',
               decisionReceipt, receiverLedgerHead{seq,digest}, ledgerExcerpt[], takeoverCount:0, at, sig }
verifyRefusalProof(proof, freeze, trust) -> { valid, reason }
```

`verifyRefusalProof` requires **all** of: (1) signature valid and signer equals the designated receiver in `freeze` and in the peer table; (2) `handoffId`, `freezeDigest`, `materialsDigest`, revision and both identities equal the source's freeze record; (3) `decisionReceipt.decision = 'refused'` for that exact `handoffId`; (4) `ledgerExcerpt` is a hash-linked chain from the refusal entry to `receiverLedgerHead` containing **no** `handoff.accepted` for that `handoffId` and **no** `delivery.takeover` for `(project, delivery)` (`takeoverCount = 0`); (5) the head extends the last observed head; (6) it is checked offline too, since it needs no network.

Cancellation before or after issuance follows one path:

1. Source requests cancellation: `handoff.cancel_requested` (no thaw).
2. Source obtains a `RefusalProof` from the receiver (the receiver executes `refuse` if the ID is still `staged` or absent: absent is recorded as a **pre-refusal** `refused` decision on that ID, which blocks later staging; if the receiver already `accepted`, it can only return the acceptance).
3. Source runs `thaw`: **atomically** (one transaction or one locked write) append `handoff.voided{handoffId, proofDigest}` and `owner.thaw{epoch + 1, revision + 1}`, retain all history, and add `handoffId` plus `freezeDigest` to the `voided` set so that issuing a new packet against the **old freeze** is forbidden (`reissue_forbidden`). New writes follow at the higher revision only after **local authority** (confirmation code or human-owner). A mismatch or absent proof leaves the source frozen with reason `refusal_proof_missing` or the specific failure (R11, R13).
4. **Manual (offline) transfer**: both administrators compare original records (`handoffId`, `freezeDigest`, `materialsDigest`, both fingerprints); the comparison is recorded as `handoff.manual_compared` with two confirmations, and a proof can then be carried on removable media. A manual comparison alone never thaws without the proof (it is an additional requirement, never a substitute).

### 7.7 Reverse handoff after acceptance

After `accepted`, the source stays frozen and **read-only** for its own writes. Returning the delivery needs a **reverse handoff** from the new writer (R) to a designated receiver (S, the old source, or any trusted instance): the same protocol with `freezeKey' = (project, delivery, R, epoch', revision')` and `handoffId'`. S's acceptance appends `owner.acquire{epoch = epoch' + 1}`. Consequences:

- Old packets and old writes are rejected by epoch fence: a packet whose `freezeKey.writeEpoch < currentEpoch` is `stale_packet` (INV-HND-03).
- An old `refused` or `voided` decision cannot be revived, because decisions are keyed by `handoffId`, which includes the write revision; a new freeze has a new ID.

### 7.8 `schedulingStateDigest`: host-independent projection

Y4: today's Phase 01 `stateDigest` hashes host-shaped documents. Phase 02 adds (S4) in the scheduling kernel:

```
projectSchedulingForTransfer(state) -> TransferProjection    // pure, canonical, host-independent
schedulingStateDigest(projection)   -> 'sha256:…'
```

`TransferProjection` contains, sorted and normalized by the Phase 01 `normalizeForCompare` rules (ordinals for local IDs, no paths): policy digest and revision; counters by category with `rulesVersion`, charged and allowance (including `matrixRuns`); chain roots and stops; clocks and controlled waits (`pausedMs` and open waits); convergence state; Wave and candidate list with `bindingDigest` and review state; findings summary (originals digest, votes digest); pool window consumption **attributable to this delivery**; pending approvals; amendments; the occupancy ledger which **must be empty of unsettled entries** (otherwise the freeze is refused with the Phase 01 `scheduler_unsettled`). Fields excluded: absolute paths, host-local IDs, timestamps other than those that are semantic inputs (window starts, wait intervals, which are kept as ISO strings).

Both digests are recorded in the freeze: `localStateDigest` (the old `stateDigest`, integrity only) and `schedulingStateDigest` (portable meaning). The receiver imports the projection into its own scheduler store, folds it, recomputes `schedulingStateDigest` over **its own** state and requires equality (`digest_mismatch` keeps the packet in staging, cannot be accepted). Parity: `reference == portable == graph` digest for the same fixture (R16).

### 7.9 Zero credential transfer

- The packet schema is a closed allowlist; there is no free-form field. A `credentialScan(packet)` check (key names and high-entropy value heuristics) is a **defense in depth**, not the mechanism; the mechanism is the schema.
- The packet never contains confirmation codes, delegations, tokens, instance keys, or approval authority; `authorization: 'none'`. Imported pending decisions arrive as `pending`, never as `approved`.
- After acceptance the receiver must re-obtain local authority and re-verify every dependency (`authority.rechecked` immediately before each external action). Idempotent receipts separate **received materials** (`handoff.materials_received`) from **unauthorized actions** (a list of actions the receiver may not take until local authority exists).

### 7.10 Legacy and unsupported continuation

Format 1 and 2 packets stay inspectable by existing `inspectTransfer` but have no `receivingInstanceId`, so they **cannot thaw** (`legacy_freeze`). Their freeze stays. The work resumes under a permitted **linked run** that inherits counters, stops and chain via Phase 01 `chainRoot` and `segment_resume` (D8). Verified manual Graph-to-Portable transfer (no direct continuation) uses the same linked-run mechanism. If sole ownership is uncertain, the delivery remains frozen (`ownership_uncertain`).

### 7.11 Portable integration

`runtime/handoff.mjs` keeps `exportTransfer`, `inspectTransfer`, `stageOnce`, `once`, `identity` and packet formats 1 and 2 untouched. New file `runtime/delivery-handoff.mjs` implements format 3 using them as building blocks:

```
exportHandoff({ project, projectId, deliveryId, runId, receivingInstanceId, files })
  → instance.requireTrusted(receivingInstanceId) → continuity.withOwner(expected)
  → engine.freezeForHandoff({ transferId: handoffId, expectedRevision }, stage)   // existing CAS and rollback
  → write handoff.frozen (+owner.state frozen) → build packet 3 → sign → stageOnce('outgoing/' + handoffId)
stageHandoff / acceptHandoff / refuseHandoff / refusalProof / thawHandoff / reverseHandoff
```

`freezeForHandoff` gains an optional `delivery` hook argument so the delivery-level freeze and the run-level freeze share one lock and one rollback path. When the stage publish fails, both rollbacks occur (the existing `previous` snapshot restore plus an owner-record restore). A crash between them is repaired by `recover` (the owner record says `frozen` but the run does not: complete the freeze or, if no packet exists, roll back explicitly via `handoff.freeze_aborted` which only a **same epoch** owner can append).

### 7.12 Handoff state space, controls and R16

`continuity/explore-handoff.mjs` is a bounded model checker in the style of Phase 01 `explore.mjs`: two instances `A`, `B` (plus a third `C` for wrong-instance cases), one delivery, actions `{freeze, issue, stage, accept, refuse, cancelRequest, obtainRefusalProof, thaw(proof), takeover, reverse, replay(packet|proof|receipt), lateReceipt}` and fault points. Invariants:

| ID | Statement |
|---|---|
| INV-HND-01 | At most one instance holds a writable owner record for a delivery at any `epoch`; a stale writer's append fails. |
| INV-HND-02 | A frozen delivery accepts no dispatch, signature or decision append. |
| INV-HND-03 | Epochs only increase; a packet, proof or write from a lower epoch is rejected. |
| INV-HND-04 | For one `handoffId`, `accepted` and `refused` are mutually exclusive; the decision is immutable. |
| INV-HND-05 | `thaw` requires a valid `RefusalProof` from the exact designated receiving instance and ledger. |
| INV-HND-06 | An instance identity is established only by key and trusted ledger, never by host type, directory or packet. |
| INV-HND-07 | After acceptance the source cannot write until a reverse handoff is accepted. |
| INV-HND-08 | No credential or authority field exists in any packet, proof or receipt. |
| INV-HND-09 | The old writer cannot append decision events (8.4) after freeze or after a higher epoch. |

**R16 negative controls** (faulty implementations the explorer must **catch** with a shortest replay, same method as Phase 01 `controls/release-twice.mjs`):

| Control | Fault | Violated invariant |
|---|---|---|
| `thaw-without-proof` | thaw on cancel request alone | INV-HND-05 |
| `thaw-with-wrong-instance-proof` | accepts a proof signed by instance C, or by B at a different handoffId | INV-HND-05, INV-HND-06 |
| `accept-after-refuse` | accept overwrites `refused` | INV-HND-04 |
| `old-host-appends-decisions` | the old writer appends a `decision.*` event after freeze | INV-HND-02, INV-HND-09 |
| `late-receipt-after-thaw` | late `accepted` receipt revives the old freeze | INV-HND-03, INV-HND-04 |
| `reissue-on-old-freeze` | issue a packet on a voided freeze | INV-HND-03 |

R16 replays the R11 and R13 fixtures and late receipts through the Phase 01 P1-09 machinery (`scripts/continuity-parity.mjs` reuses `invariants.mjs` registry and `explore.mjs` driver) on both hosts, with the **wrong-instance thaw** control: the harness must report a counterexample for each control and **zero** for the correct implementation. A control that passes undetected fails the release (the same rule as Phase 01 11.4).

### 7.13 Authority rechecks

`authority.rechecked{action, authorityRef, ok, at}` is appended immediately before each external action after recovery, takeover or acceptance. If it cannot be verified, the action is not taken and the job state is `blocked(authority)`; this also implements "Recheck authority before external action" (P2-02.4).

## 8. Decision events and `decisions.tsv` (P2-09)

### 8.1 Event model and status machine

Events: `decision.proposed`, `decision.approved`, `decision.executed`, `decision.rejected`, `decision.revoked`, `decision.superseded`, mapped to TSV `status` values `proposed`, `approved`, `executed`, `rejected`, `revoked`, `superseded` (version 1). All rows of one decision share `decisionId`; each row is one event with a unique `eventId`.

```
proposed ──► approved ──► executed
   │             │            └────────► superseded (by replacement activation)
   ├──► rejected └──► revoked
   └──► executed   (policy-authorized only, authorityRef = policy:<id>@<ver>)
```

| Rule | Mechanism |
|---|---|
| Record **before** action (INV-DEC-01) | The host effect for a material action is gated on a durable `decision.proposed` (and `approved` when approval is required) in the event store. The adapter test double fails if an effect is called first. |
| Policy-authorized actions still record `proposed` with the policy first | `authorityRef = policy:<policyId>@<digest>`; no `approved` row unless a human approval is required. |
| Execution links | `executed.evidenceRef = operation:<operationId>` (job event, 4.2). The `eventId` of an `executed` row is `sha256(decisionId, 'executed', operationId)[0..24]`, so a **replayed receipt** is a no-op (R14). |
| Replacement | A replacement has a **new** `decisionId` and `supersedes = <old decisionId>`. Replacing an **approved** decision requires renewed approval, unless the original approval has `delegatesReplacement:true` within a delegation (7.1). The activation is **atomic**: `decision.approved(new)` and `decision.superseded(old)` are appended in one transaction as one `batchId`, with the same `atUtc` (see example rows 5 and 6). |
| Interrupted or rejected replacement | The old decision stays **effective** (`effectiveDecision(scopeRef, action)` returns the latest activated decision that is not superseded or revoked). Actions already performed stay as `executed` history (INV-DEC-03). |
| Material predicate | `isMaterial(action)` over the closed `ACTIONS` vocabulary: scope, risk, sequence, resources, verification, findings, handoff (plus `check-order`), alternatives, proposals, refusals and waits that affect those. Heartbeats and deterministic updates stay in operational logs. |
| Content limits | `reason` and `alternative` are concise and sanitized (`sanitizeRationale`: max 500 characters, no markdown links to unapproved destinations, the `credentialScan`). Private reasoning, full prompts, credentials and private samples are structurally unsupported. |
| `modelRef` | the **actual** model from the heartbeat or execution identity (`provider/model@version`); blank for a human actor; `unknown` for an unidentified model; never the requested model. Legacy rows: `unknown` (never invented). Enforced by `validateDecisionRow`. |
| Approval validation | `validateAuthority(authorityRef)` is run against the **approval store** (Portable `harness-confirmation` records, Graph `native-decisions` and `decision-handoff` human-owner answers), never against `decisions.tsv`. A `decision.approved` event without a verifiable authority is rejected (R14 "no unauthorized execution"). |

Because the event store is delivery-scoped and hash chained (D2), the **decision chain** is a view: `decisionSeq` is dense per delivery over `decision.*` events; `decisionChainDigest = sha256` of the chained decision event digests. These are what handoff transfers (`lastDecisionSeq`, `decisionChainDigest`, 7.4).

### 8.2 Row mapping (21 columns, fixed order)

`schemaVersion`=1, `seq`=`decisionSeq`, `eventId`, `decisionId`, `atUtc` (UTC, `Z`), `projectId`, `deliveryId`, `runId`, `scopeRef` (Wave, ticket, finding or user request), `subjectVersion`, `actorRef`, `role`, `modelRef`, `action`, `status`, `choice`, `reason`, `alternative`, `evidenceRef`, `authorityRef`, `supersedes`. Absent values are empty. `supersedes` is repeated on every row of a replacement decision (example rows 4, 5 and 7) and is empty on the `superseded` event row of the **old** decision (row 6), whose `choice` names the replacement. A validator `validateDecisionRow(row)` (pure) checks column count, enums, `modelRef` rules and ID syntax; the example file `examples/decisions.tsv` is loaded as a conformance test (`R14` fixture: encode-decode-compare for all 7 example rows, including the `\n` escape in row 4 and the atomic pair of rows 5 and 6).

### 8.3 Export: encode, bind, rebuild

`encodeDecisionsTsv(rows, scope) -> {bytes, digest}`:

- Header row with the 21 column names, one event per line in `seq` order, UTF-8 (no BOM), LF, tab separators, empty cell for absent values.
- Cell escaping order: backslash first, then literal tab, CR, LF as `\t`, `\r`, `\n`. Then, if the first non-space character is `=`, `+`, `-` or `@`, prefix a single quote `'`. Cells are text. (The format is **write-only**: verification is by regenerating and comparing digests, never by parsing and trusting; the formula-prefix decode ambiguity is therefore harmless and documented.)
- Sidecar `decisions.tsv.sync.json` (Portable, next to the TSV) or the attachment metadata (Graph): `{schema, deliveryId, scope{kind:'owner'|'filtered', audience, filterDigest}, lastSeq, decisionChainDigest, rowCount, fileDigest, generatedAt, status:'in_sync'|'out_of_sync', reason?}`.

Lifecycle:

1. After each committed decision event, an effect `rebuild-export` runs. Regeneration is atomic: temp file then rename (Portable) or a new attachment version (Graph).
2. A failure appends `export.failed{reason}` and sets `out_of_sync`. **The work is never repeated** because the export is a pure function of events; only the file is rebuilt. "Archived" is reported only after reconciliation (`export.in_sync` with matching `lastSeq` and digest) (R15).
3. On every recover or status call, `verifyExport` compares the file digest with the sidecar and with a fresh regeneration. Missing, edited, partial or wrong-digest files are `out_of_sync`; the edited file is moved to `.quarantine/` for audit and a fresh export is written. An edited file can **never** restore write authority or change state: no code path reads the TSV into state (INV-DEC-04).
4. Filtered exports for restricted readers: `filterRows(rows, audience)` by **current** access; withheld fields are labeled `redacted` and linked evidence follows the audience's access. Mixed history is **excluded** from blind reviews (the blind audience has no decisions export at all).

Transfer: the receiver verifies `lastDecisionSeq` and `decisionChainDigest` against the received chain before appending its first decision event; the old writer is read-only (INV-HND-09). Missing legacy data is `unknown`.

| Host | Export |
|---|---|
| Portable | owner-only `decisions.tsv` in `<commonRoot>/.polyforge/local/continuity/deliveries/<deliveryKey>/` (outside worktrees; mode `0o600`; on Windows the directory ACL inherits from the owner profile and the contract test checks the file is not under any worktree) |
| Graph | versioned attachment `decisions.tsv` in `graph_cont_export(company_id, delivery_id, version, scope_digest, last_seq, chain_digest, file_digest, attachment_ref)`; scoped download endpoints apply `filterRows` per authenticated viewer |

## 9. Signed screenshot matrix (P2-10, screenshot-matrix.md)

The kernel part is `continuity/matrix/*.mjs` (pure). Browser launch, PNG capture and signing are **effects** performed by an operator-supplied runner behind a contract (9.9), because `scripts/distribution.mjs` rejects non-`node:` external imports and no browser or image library may enter the kernel.

### 9.1 Trigger: frontend change only, zero cost otherwise (SM "Trigger only for frontend changes")

```
decideApplicability({ base, candidate, diff[], impactMap, ticketLabels }) -> ApplicabilityRecord
decision ∈ 'applicable' | 'not-applicable' | 'hold-pe'
```

**Algorithm (deterministic, label-blind)**: `ticketLabels` is accepted but **ignored** (SM: "A UI label on a ticket alone is insufficient"). Each changed path is classified by the approved `impactMap` (`{version, approvedBy, digest, rules[{glob, class, surfaces[]}], sharedPackages[{name, consumers[]}], generatedUi[]}`) with first-match-by-priority rules into `frontend`, `non-frontend` (`backend`, `api`, `docs`, `test`, `infra`) or `unknown`. Paths covered: components, routes, CSS, client behavior, visible assets, generated UI, and **affected consumers of shared UI packages** (the `consumers` list expands a changed shared package into dependents).

| Condition | Decision | Effects allowed |
|---|---|---|
| any path `unknown` (no matching rule, impact map missing or unapproved, diff unreadable) | `hold-pe` | none; `matrix.pe_hold_requested{owner:'principal-engineer'}`. Dispatch resumes only after `matrix.pe_confirmed{decision}` by the PE. |
| no path `frontend` and none `unknown` | `not-applicable` | a scoped record `{reason: backend_only\|api_only\|docs_only\|test_only\|infra_only, diffDigest, impactMapDigest}` and **nothing else** |
| some `frontend` (others any class except `unknown`) | `applicable` | scope = affected surfaces + required dependents; mixed changes test the frontend scope only |

The record stores `base`, `candidate`, `affectedSurfaces`, `evidence` (diff digest and rule hits) and the decision. `applicabilityDigest = sha256(canonical(record inputs))`. **Recomputed before dispatch** and again on any change of base, candidate, impact map, or generated-UI map: a mismatch invalidates a prior `applicable` record (`matrix.applicability_stale`).

**Zero-cost guarantee** (INV-MTX-01): the only code that can create a plan, probe a provider, ask the scheduler for a `browserJob`, or charge `matrixRuns` is `matrix/plan.mjs createRunPlan`, whose first line is `assertApplicable(record)` (checks decision `applicable`, matching digest, and PE confirmation if there was a hold). A property test enumerates every state reachable with `decision ≠ applicable` and asserts the count of browser starts, `matrix.provider_probed`, scheduler requests of kind `matrix` and `matrixRuns` charges is zero. A static test greps the repository for any other emitter of `matrix_job.*`. This trigger applies **only to the new matrix**: no function in `matrix/` deletes, weakens or marks `not-applicable` an existing UI, integration, regression, manual or contract check, and the not-applicable record lists `existingChecksRemainRequired: true` (R26). If a confirmed required UI change has no runnable target, the result is `unverified{no_runnable_target}`.

### 9.2 Freeze the scope: plan, rows, approval

At Creative's `pin-review-subject` (workflow `design-assurance`), the plan pins: subject refs, revision, acceptance IDs, entry point, test data, UI states, steps and expected outcomes, engineering SHA, build digest and **proof of the build actually served** (`servedBuildProof`: a host-fetched response digest or build header read from the served origin, never a repository claim). A static design with no runtime requirement is out of scope and **cannot satisfy a runtime requirement**.

```
MatrixPlan { schema:'polyforge.matrix-plan/1', planVersion, matrixId, applicabilityDigest,
  subject{refs[], revision, buildDigest, engineeringSha}, servedBuildProof,
  environments[{viewport{w,h}, orientation, zoom, dpr, input, browser{name,version}, locale, theme, fonts[], dataset, emulation:bool}],
  pages[{id, entry, states[]}], rules{overflow:{tolerancePx:1}, smallTarget:{minPx:24}, console:{}},
  exceptions[{rule, page, match, rationale, approver, expiry}], captureSettings{provider, fallback},
  policy{matrixRuns:{maxStartsPerBuild, maxStartsPerDelivery}} , rows[], matrixDigest }
```

- Default viewports: 390×844, 768×1024, 1440×900 CSS pixels; plus **both sides** of affected breakpoints (`breakpointSides(css)` derived from the diff's media queries when present, otherwise from the impact map).
- `expandRows(plan)` yields stable row IDs: `row_ + sha256(canonical([pageId, stateId, environmentId, phase]))[0..16]` for each page × state × environment, including before and after the primary action, plus empty, long-content and error states when applicable. Each row pins steps, readiness condition, timeout, applicable rules, approved exceptions and capture policy.
- `matrixDigest = sha256(canonical({plan inputs, rows}))`. The authorized owner approves the **expected set and digest** before execution (`matrix.plan_approved{matrixDigest, approver}`). Changing scope, provider, thresholds or exceptions creates `planVersion + 1`; there is no in-place edit (R19, R25 depend on this).
- `previewMatrix(plan, capabilities, policy)` returns row count, duration estimate, resources and provider selection **before** approval, and feeds P1-01 and P1-06 estimates (`matrix` rows carry `estimatedMs` so repair-time estimates include matrix time).

### 9.3 Scheduling and the independent `matrixRuns` budget

- A matrix job is a scheduler request of kind `matrix` (not an agent entry): resources `{browserJob:1, +database/suite capacity when the plan declares them}` reserved **together** under P1-01 (default one browser job per resource pool, S2). It consumes **no agent slot** and dispatches **no model per row** (a test asserts zero agent entries for a `provider:host` run).
- `matrix_job.started{operationId}` charges `matrixRuns` once per **started job** (S1), key `chargeKey(matrixId, operationId)`. A transport retry of the same start reuses the `operationId` and charges once. A resume that collects only missing rows is a **new started job** and charges one more matrix start; R25: two started matrix jobs cost two `matrixRuns` and **zero** `fullRegressions`, `candidateRegressions` and `runResets` (INV-MTX-03). A model-backed capture adapter additionally needs ordinary P1-01 and P1-02 admission for its agent entry.
- Exhausted allowance: `matrix_budget_exhausted` wait with owner and next action; no silent use of any other budget. If `policy.matrixRuns` is absent, the pilot default is `maxStartsPerBuild = 3` (open item OI7, confirm with PE; it must be frozen before pilot per README release contract 4).
- Counter display: Phase 01 counters view gains the `matrixRuns` row; Phase 03 counts rows separately by build and does not alter this key.

### 9.4 Capture provider selection and fallback (SM §2)

Settings (validated at save by both hosts; unknown keys or values rejected before saving):

```json
{ "capture": { "provider": "host | codex-capture", "fallback": "none | host" } }
```

`decideProvider({requested, fallback, approvedProviders, probe, phase})` is pure:

| requested | fallback | probe result | actual | status | recorded |
|---|---|---|---|---|---|
| `host` (default) | n/a (must be `none`) | host runner usable | `host` | ready | provider and version |
| `host` | n/a | host runner missing | none | `unverified` | `host_runner_missing`, how to select another provider |
| `codex-capture` | any | all prerequisites met on **the executing worker** | `codex-capture` | ready | provider, version, probe digest |
| `codex-capture` | `none` (default) | any prerequisite missing | none | `unverified` | missing capability and how to select an available provider |
| `codex-capture` | `host` | prerequisite missing and reason ∈ `FALLBACK_ELIGIBLE` | `host` | ready | both providers, `fallbackReason` |
| any | `host` | reason ∈ {product failure observed, invalid signature, evidence mismatch} | none | no switch | those reasons are **not** in `FALLBACK_ELIGIBLE` |

- `fallback = host` is valid **only** with `codex-capture`; `host` + `fallback:host` is rejected at save. A provider outside `approvedProviders` is never selected, and the choice is frozen into the plan (`captureSettings`); a change after approval needs `planVersion + 1`.
- `FALLBACK_ELIGIBLE` (closed): `not_installed`, `not_permitted`, `version_unsupported`, `raw_png_unavailable`, `viewport_control_unavailable`, `session_correlation_unavailable`, `instrumentation_unavailable`, `signing_unavailable`, `private_capture_unassured`, `worker_lacks_adapter`.
- `CapabilityProbe` (`polyforge.capture-probe/1`): `{providerId, version, installed, permitted, rawPngAccess, viewportControl, sessionCorrelation, instrumentation, signing, privateCapture, workerId, probedAt}`. **Rechecked before each attempt** (`matrix.provider_probed{attemptId, probeDigest}`), previewed in `previewMatrix`, and recorded in the signed row data. Plugin installation is **never** performed by the harness; nothing is published, shared or sent to an unapproved destination; if private capture cannot be assured the adapter is `unavailable`.
- **Executing worker, not the desktop** (R23): the probe is evaluated on the machine that runs the matrix. Graph stores one record per worker in `graph_cont_worker_capability(company_id, worker_id, probe jsonb, probed_at)` — a new per-worker cache beside `capability-cache.mjs` (which is per company and TTL-based and therefore unsuitable). A plugin installed on the operator's desktop grants a Graph worker nothing. Portable probes the local machine.
- **Mid-run loss**: a capability that disappears mid-attempt marks that attempt `incomplete{capability_lost}` and retains it. A permitted retry is a **fresh complete row attempt** linked by `retryOf`; it never composes two attempts. Provider selection for the retry happens before its capture, subject to the same fallback policy.
- Model-backed execution via the provider is flagged `modelBacked:true` in the probe and requires ordinary admission.

### 9.5 Same-session correlation (SM §2 paragraph 3)

The host runner coordinates every row even when Capture supplies the PNG. The runner mints:

```
SessionBinding { contextId, navigationId, buildDigest, rowId, attemptId, observationId, checkpoints[] }
```

Protocol per row attempt:

1. Create an isolated browser context (`contextId`); attach console and page-error listeners **before navigation**; navigate (`navigationId`); load fixed build and synthetic fixtures; run steps; wait for declared state, fonts and critical assets.
2. Compute `checkpoint0 = sha256(canonical({url, scrollOffsets, viewport, domDigest, buildDigestObserved, navigationId}))`. Mint `observationId` (host-supplied random recorded in the event so replay is exact). **Pause scripted changes** during measurement (the runner holds input; animation frames are not paused unless the plan declares `reduceMotion`).
3. Request the PNG from the provider with `{observationId, contextId, rowId, attemptId, buildDigest, viewport}`. The provider returns `{png, echoedObservationId, echoedContextId, providerVersion, sessionEvidence}`.
4. Compute `checkpoint1` with the same function. The row is **correlated** iff `echoedObservationId` and `echoedContextId` equal the minted ones, `navigationId` is unchanged, `checkpoint0 == checkpoint1`, `buildDigestObserved == plan.buildDigest`, and PNG pixel dimensions equal `viewport × dpr`. Otherwise the row attempt is `invalid_correlation` and the PNG becomes **diagnostic only**.
5. Navigation or material state drift between checkpoints invalidates the row attempt (`row_invalidated{reason}`).

An edited image, demo link, independent rerender, or screenshot from another session cannot enter `rows[]`: `classifyImage(imageRecord, binding)` returns `diagnostic_only` unless every binding above holds (R24). Because the checks do not rely on the plugin's API (the plugin's API is not assumed), they are carried in the signed `sessionEvidenceDigest`.

### 9.6 Rule evaluation (pure, recomputable from row facts)

`rules.mjs` evaluates three rule families over **row facts** (structured JSON produced by the runner). The verifier recomputes results from facts, never from the runner's verdict.

| Rule | Facts consumed | Result logic |
|---|---|---|
| `overflow-clipping` | `document.scrollWidth`, `viewport.width`, `clipChecks[{locator, bounds, ancestorBounds, ancestorClips}]`, `scrollContainers[{locator, axis, approved}]` | Fail if `scrollWidth − clientWidth > tolerancePx` (page overflow is checked **even when** a local scroll is approved), or if required visible content is clipped by a clipping ancestor beyond `tolerancePx`. An approved local scroll exempts **only that axis and that container**. Records locator, bounds, excess px and the image region. |
| `small-target` | `controls[{locator, accessibleName, width, height, enabled, visible, associatedLabel}]`, `measurementReliable` | Fail if either effective-clickable side `< minPx` (24 by default; projects may tighten, never loosen below the pilot threshold). `measurementReliable:false` → `unverified`. Not an accessibility assessment. |
| `console-errors` | `collection{startedBeforeNavigation, completedAtReadiness}`, `entries[{type: console.error\|uncaught\|unhandledrejection\|warning, source, count, firstAtMs, lastAtMs, message, location}]` | Fail on un-exempted errors (dedupe by row and source, keeping counts, times, sanitized messages, locations). Warnings listed separately. **`completedAtReadiness:false` or `startedBeforeNavigation:false` → `unverified`, never zero errors.** |

Outputs per applicable rule: `pass`, `fail` or `unverified`. Exceptions are plan-level (`{rule, page, match, rationale, approver, expiry}`), evaluated at run time, and raw hits are retained next to the exempt result. A missing row or invalid proof is `unverified`. Known failures are shown even with incomplete coverage. Masking: required masking runs in the trusted pipeline **before** signing and is recorded (`masks[]`); if masking prevents judgment the check is `unverified`. Synthetic data only; live credentials are never collected (the runner contract rejects any `Authorization` or cookie header capture).

### 9.7 Signing, manifest, attempts and verification (SM §4)

**Row attempt record** (`polyforge.matrix-row/1`) is canonical JSON (Phase 01 `canonical.mjs`) prefixed with the domain string `polyforge.matrix-row/1\n`; signature Ed25519 (`node:crypto`), `keyId = sha256(spki)`. Signed fields: `projectId, deliveryId, subjectVersion, buildDigest, matrixDigest, planVersion, rowId, attemptId, attemptNo, retryOf?, provider{requested, actual, version, fallbackReason?}, sessionEvidenceDigest, executor{instanceId, workerId, keyId}, environment, timestamp, checkResults[{rule, result, reasonCode?}], pngDigest | imageAbsent{reason}, geometryDigest, eventsDigest`. The PNG digest is over the **sanitized** PNG (SHA-256). A failed attempt without an image records why. The author of the subject can never be the signer or observer of independent acceptance (`signer.principal ∉ subject.authorExecutionIds`).

**Manifest** (`polyforge.matrix-manifest/1`), signed by the executor or an independent observer: `planDigest` (externally approved), `expectedRows[]` (complete set), `rowSignatureRefs[]`, **every** attempt (`attempts[]`), `selected[{rowId, attemptId}]`, `selectionProof` (the reduction inputs), `verdict` summary. It is reconciled against authoritative jobs: every started job's attempt must appear (`attempt_omitted` otherwise).

**Attempt reduction** `selectAttempt(attempts, builds)` is deterministic and has no choice parameter:

1. Group attempts by row and `defectKey = sha256([page, state, environment, rule, locatorOrSource])` (defect identity ignores plan version).
2. If any authenticated signed attempt on the same `buildDigest` records a failing measurement, the executable host conservatively blocks the row as `fail`, even when its image correlation is diagnostic only. A confirmed product failure still requires valid correlated evidence. This host blocker does not grant independent certification: the bundle verifier continues to reject uncorrelated evidence. Later same-build passes, including another plan revision covering the same defect, cannot clear the retained signed failure (INV-MTX-04).
3. A new product verdict requires a **repaired build**: a different `buildDigest` linked to the failing one by a recorded repair (`build.repair_linked{from, to, commits[]}`) and fresh evidence.
4. For the same build and row, a valid authorized retry may **replace** an interrupted (`incomplete`) or `unverified` attempt only; never a failure.
5. A checker fault independently proven (`matrix.checker_fault_proven`) allows an **authorized correction** (`matrix.checker_fault_corrected`), retains the original evidence, and demands fresh verification; the failed attempt becomes `superseded_by_correction` but stays visible.
6. Retention: all attempts persist (INV-MTX-05); selection never picks a favorable retry.

The executable matrix journal permits one active job at a time. Its local hold
includes job leases and reserving, capturing, settling, unsettled and unknown
attempts. Check it atomically when creating/acquiring a job, allocating an
attempt and transitioning to capture after asynchronous reservation calls.
Release a now-unused reservation only with verified release evidence; otherwise
keep it unsettled. Cross-journal and cross-project resource exclusion remains
the broker's responsibility.

Consuming retained passing captures requires a self-consistent signed execution
version/echo and sequence evidence. This is the executing attempt's version,
not the version returned by a later live probe. A historical signature alone
cannot supply missing version proof. Preserve old signed failures and all diagnostics, including late unsigned
payloads. Independent reconciliation changes execution settlement only; a late
capture, if separately authenticated, is a new historical evidence event rather
than a verdict inferred from that reconciliation.

Passing reuse is limited to matching approved plan, matrix, subject, comparison
context and provider scope; build and row identity alone are insufficient.
Cross-plan same-build failures retain precedence. Reconciliation uses a journal
compare-and-set over the observed attempt and lease, including the absence of
an attempt for a pre-reservation proof. Late reservations have an exact-ID
settlement path independent of the current job outcome. Unverified grants are
released without capture, and only verified release clears their holds.

**Independent verification** `verifyMatrixBundle(bundle, trust, expected)`; both hosts run it independently and parity compares the reports. Checks in order: (1) schema and canonical encoding; (2) signer trust, authority and validity window **against configured trust anchors** (`trust = {anchors:[{keyId, spki, role, validFrom, validTo, revoked}]}`); a public key inside the bundle is informational only; (3) signature validity; (4) file digests (PNG, geometry, events, logs); (5) subject, build digest, matrix digest and plan digest equal `expected`; (6) expected set complete and no duplicate selected rows; (7) every attempt present and every retry linked and authorized; (8) results recomputed from facts and equal to the signed ones; (9) selection recomputed and equal; (10) reconciliation against authoritative jobs. Output `VerificationReport{status:'verified'|'incomplete'|'rejected', perRow[], quarantined[{ref, reasonCode, explain}], diagnostics[]}`; quarantine codes: `wrong_version`, `replayed_old_version`, `duplicate_selected_row`, `missing_file`, `substitution`, `invalid_signature`, `unknown_signer`, `log_edited`, `attempt_omitted`, `row_omitted`, `partial_set_for_all`, `author_signed_independent`. Without trusted signing, diagnostics remain available but required verification is `incomplete` (R19). A successful subset **never** stands for all rows (R18).

Trust anchors: Portable `${POLYFORGE_HOME}/matrix/trust.json` changed only by an owner confirmation; Graph `graph_cont_trust_anchor` writable only by an administrator. Signing key custody: executor key on the executing machine/worker, not in the repository or run directory.

### 9.8 Archive, redacted derivatives, resume

Archive (P2-04): `<archive>/matrix/<matrixId>/plan.json`, `manifest.json`, `manifest.sig`, `rows/<rowId>/<attemptId>/{record.json, record.sig, image.png, geometry.json, events.json, diagnostics/}`. **Redacted derivatives** live in `views/<audience>/…` with `derivedFrom: <original digest>` and `signature: null` (they cannot reuse original signatures). Restricted views and exports follow section 5.2.

Resume: `resumeMatrix(manifestState)` verifies completed rows (signature, digest) and returns only **missing** rows and **authorized retries**, under **identical** subject, plan and environment digests. A changed build, version, matrix or required environment invalidates reuse for the new scope (`matrix.reuse_invalidated`), and a new `matrixId` is created with the old one retained as history (R25 "separately resume interrupted work").

### 9.9 Runner contract and host differences

The operator-supplied **runner** is an executable invoked without a shell. Contract `polyforge.matrix-runner/1`: JSON on stdin `{plan, rows[], attempt, provider, probe, binding}`; JSON on stdout `{rows:[{rowId, attemptId, facts, files{png, geometry, events}, masks[], sessionEvidence}]}`; the runner never signs. The **signer** is separate (`polyforge.matrix-signer/1`): receives the canonical bytes and returns `{keyId, alg, signature}`.

| | Portable | Graph |
|---|---|---|
| Executor | `matrix.runner.command` (array, no shell) from `.polyforge/config` under `harness-confirmation` approval, executed via `execFile` under the local delivery lock | managed check job via `startChecks` (`src/host/check-runner.mjs`) on an approved worker; manifest written with `writeJsonAtomically`; `readCheckResult` plus `requiresHostReconciliation` drive `unknown` |
| Signing | operator key `${POLYFORGE_HOME}/matrix/executor.key` created by `matrix keygen`, registered in trust | worker-held signing key; public key registered in `graph_cont_trust_anchor` |
| Capability probe | local machine | **the worker that will run** (`graph_cont_worker_capability`) |
| Verification | `matrix verify` | trusted check queue job `matrix.verify` plus the same kernel function |
| Missing capability | `unverified` with reason, impact, next action | wait or block; never fabricate |

A reference **contract-test runner** (`shared/adlc/continuity/matrix/fixtures/fake-runner.mjs`) emits canned facts so every adapter test and parity fixture runs without a browser. A real browser is never required in CI.

## 10. Creative `design-assurance` integration (SM §5)

### 10.1 Evidence attachment, not subject embedding

A **restricted attachment** `matrix_evidence` (new Creative artifact kind) references the exact `review_subject` by `{id, version, digest}` and carries `{manifestDigest, verificationReportDigest, accessPhases}`. Results are **not** embedded into the common `review_subject` (SM §5). Validators: `contracts/creative-artifacts.schema.json` gains `matrix_evidence` and `visual_observation_record`; `contracts/validate.mjs` registers them; `contracts/assurance.mjs` adds the functions below.

### 10.2 `design-assurance@0.2.0` (0.1.0 stays published and pinned)

```
pin-review-subject ─► visual-observation ─► visual-review ──┐
        │                (clean frames only)  (diagnostics)  ├─► assurance-reviews-ready ─► disposition ─► assurance-disposition
        └────────────► behavior-review ─────────────────────┘
```

| Node | Role | Needs | Produces | Access phase |
|---|---|---|---|---|
| `visual-observation` | design-qa-accessibility (independent of the subject author) | `review_subject`, clean frames | `visual_observation_record` (persisted, digest-bound, **before** anything else) | `clean`: PNG frames only, no overlays, no geometry, no automated verdicts |
| `visual-review` | **same reviewer identity** | `visual_observation_record` | `visual_review_findings` with `observationRef` and coverage for overflow and clipping | `diagnostics`: geometry, events, signed verdicts, released **after** the observation record exists |
| `behavior-review` | design-qa-accessibility (independent) | `review_subject` | `behavior_review_findings` with coverage for small targets and console and page errors | `clean` then `diagnostics` (it may see the automated details of its own rules) |

Order is **structural**: `visual-review` has the observation as a required input (graph edge and `requiredInputs`), and the host releases the `diagnostics` phase only when the reviewer's `visual_observation_record` exists and its `persistedAt` precedes the release. Enforcement points: Graph `creative-host-services.mjs` serves `matrix_evidence` through `loadExternalArtifact` by phase and logs each access with timestamp and execution identity; Portable exposes a restricted Creative bundle where phase files are released by `polyforge design release-phase --subject … --phase diagnostics` that checks the observation digest. `assertObservationFirst({observation, visual, accessLog, reviewerId})` throws unless: the observation's reviewer equals the visual reviewer; `visual.observationRef == observation.digest`; no `diagnostics` access by that reviewer precedes `observation.persistedAt`. Peer reviewers' opinions are protected by the same allowlist views (5.2); subject authors never get independent acceptance rights (`assertAssuranceConsistency` already requires reviewer not in `subjectAuthorExecutionIds`).

### 10.3 Coverage, findings, outcomes

- **Coverage rows**: `{rowId, rule, status: pass|fail|unverified|not-applicable, required, relevant, evidenceRef: matrix attempt id}`. Each owner (visual: overflow and clipping; behavior: small targets, console and page errors) records coverage for **every assigned row and rule**, including missing checks, and reproduces findings in context.
- `assertCoverageMatchesMatrix(coverage, verificationReport)`: a reviewer's coverage status must equal the matrix status for that row and rule, except `not-applicable`, which needs an approved scope reference. A reviewer text cannot upgrade `fail` or `unverified` to `pass`.
- **False positive process**: evidence, an authorized rule clarification or exception (a new plan version), and a new verified result under that plan. Prior failures are preserved. An `accepted-exception` finding keeps its approval reference. **An exception alone cannot turn a required failed check into a pass.** A plan-level exception evaluated at run time yields `pass` with `exemptionRef` plus the retained raw hit; a post-hoc exception does not.
- **Director outcome**: `deriveAllowedOutcomes({coverage, findings, report})` returns the set of outcomes the director may select: confirmed defects force `revision-required`; missing required proof forces `incomplete`; if both apply, both are shown and defects are resolved before reassessment; `verified` is allowed only if all relevant required coverage is `pass` **and** independent acceptance (author ≠ signer ≠ reviewer) holds. The director's choice must be in the set; the existing `assertAssuranceConsistency` preserves both reviewers' findings and coverage in visual-then-behavior order. A repaired subject restarts review on the **same scope**. Engineering review and merge approval stay separate: `technical-workflow.mjs` never accepts `design_verified` as a merge or review pass (explicit negative test).
- Static-only subjects: `runtimeScope:false` marks runtime rules `not-applicable(static_scope)` and the report text cannot claim runtime behavior.

### 10.4 Versioning

Creative `packVersion` `1.0.0 → 1.1.0`; `shared/workflows.json` adds `design-assurance@0.2.0` beside `0.1.0` (the file lists `design-assurance` in its stack entry and again in a version listing; both are updated); `design-assurance.md` skill text moves the "preserve independent observations before tool results" advice into the structural contract and adds the matrix procedure; role instruction updates for design-qa-accessibility. Pinned runs of `0.1.0` keep its behavior (no matrix evidence phases; unchanged assurance function).

## 11. Plain-language status and the four-part final message (P2-11, voice.md)

### 11.1 `DeliverySnapshot`

```
DeliverySnapshot (polyforge.delivery-snapshot/1) {
  snapshotId = sha256(canonical(content)),   takenAt, staleAfter,
  basis { eventSeq, eventDigest, schedulerSeq, matrixDigests[] },
  viewer { audience, visibleScopeDigest },
  outcome: 'verified_in_staging'|'partially_complete'|'blocked'|'live'|'reconciling'|…,
  asks[ {askId, requestRef, state, criteriaRefs, owner, reasonCode?, nextAction?} ], askSetDigest,
  askCounts { closed, total, state: 'counted'|'empty'|'pending' },
  progress {…4.1…}, capacity { usage, limits, source, knownRecoveryTime|'quota unknown' },
  blockers[], waits[], decisionsNeeded[],
  critical { source:'delivery'|'creative'|'none', behavior?, observedResult?, evidenceRef? }, checks[], reconciliationPending }
```

**Single source**: `buildSnapshot(state, viewer, now)` is the one function. CLI (`status`, `final`), agent replies (skill instruction `plain-status.md`) and the Graph completion card render **from that object**; each rendering includes `snapshotId` and `askSetDigest`. A cross-surface test renders all three from one snapshot and asserts identical `snapshotId`, `askSetDigest`, counts and criteria. `redactForViewer(snapshot, audience)` filters evidence and summaries by reader permission **before** rendering, including linked downloads during blind review.

### 11.2 Ask counting (V-"Counting requests")

- `ask.registered{askId, requestRef, criteriaRefs, owner}` is appended at **scope confirmation** (`askId = 'ask_' + sha256(deliveryId, requestRef)[0..16]`). Splits, repeated messages and retries are `ask.linked{askId, kind}` and **never** change the denominator. `ask.added` (approved additions) and deferred asks **count in the denominator**. `ask.withdrawn` (approved) leaves the denominator and is listed separately with its history.
- Closure is **derived, never stored**: `isClosed(ask, state)` requires all required checks, approvals and **current** evidence (`requireExact`), no open blocker, and if release was requested an actual release receipt. Self-review cannot replace independent review; a closure that rests only on author checks yields `closure: 'author_checks_only'` and is not closed. Recompute after reopen, evidence invalidation or approval withdrawal (R21: 1/3, then 0/3 after reopen, with owners and gaps listed).
- Cases: confirmed empty scope (`scopeConfirmed:true`, zero asks) → `state:'empty'`, text "No requests to reconcile (0/0)" with no percentage; missing or incomplete mapping → `state:'pending'`, text "Request count pending"; the denominator is the `askSet` size only. A stale snapshot is timestamped and renders "as of" and never declares current success (R22). **While reconciliation is pending** the model reports confirmed progress and unknowns only (`reconciliationPending:true` forces `outcome: reconciling`, hides closure claims).

### 11.3 Four-part final message (`FinalMessageModel`)

| Heading (localizable, order and meaning fixed) | Model | Rendering rule |
|---|---|---|
| The moment | `moment{kind: 'available'\|'blocked', what, where, blocker?}` | One sentence: what the reader can now do and where; if unavailable, the main blocker. |
| Try first | `tryFirst{kind:'entry'\|'recovery', entryPoint?, action, expected, owner?}` | One entry point, action and expected result from an **evidence-backed** `deliveryEntry`; else the recovery action and owner. **Never invent a link**: a link renders only if an artifact with a matching digest exists. |
| Must not break | `mustNotBreak{kind:'critical'\|'none', behavior?, observed?, evidenceRef?, gaps[]}` | Delivery-level behavior from P1-07 (`critical.mjs`), or for a Creative-only delivery its approved primary interaction; else "No critical behavior designated" plus the actual required checks. Failed or unverified required checks are flagged. A missing high-risk mapping is a **gap**, not an exemption. |
| Asks N of N closed | `asks{closed, total, state, open[{askId, reasonCode, owner, next}], decisionsNeeded[]}` | `Asks 1 of 2 closed` (or the empty and pending texts). Long lists collapse with an expand-on-demand pointer; a needed decision is written out. |

`voice.mjs` renders from a **closed, localizable phrase catalog** keyed by structured codes, with the PRD term mapping table (`waiting_slot`, `D3 pending`, `stale`, `design-assurance incomplete`, `G5 hold`) as catalog entries with parameter slots. Progress updates are `renderStatus` (≤ 6 lines: progress, current work, wait reason, who acts next, decision needed; actual usage and limits with source and known recovery time or "quota unknown"; no confirmation request when there is no decision). Technical details (versions, model identities, internal codes, evidence links) go in an expandable details section. Parity compares **models and askSetDigest**, not prose; a prose lint rejects banned internal tokens in default text (`reasonCode` values are never printed raw) and checks the catalog covers every reason code used by the model (`voice-catalog.test.mjs`).

R22: empty, all complete, partial, unknown quota, pending decision → four fields, version and counts match; no false empty success, invented balance, leaked opinion, or local-to-live claim (`outcome` is derived from receipts: `live` needs a release receipt, `verified_in_staging` needs an environment-bound receipt).

## 12. Host adapters, commands, authority matrix

### 12.1 Portable (`PolyForge-Stacks`)

**State** (all outside worktrees; `commonRoot` helper from Phase 01 `runtime/project-path.mjs`):

```
<commonRoot>/.polyforge/local/continuity/
  deliveries/<deliveryKey>/events.jsonl owner.json state.json(derived, checksummed) quarantine/
  deliveries/<deliveryKey>/decisions.tsv  decisions.tsv.sync.json
  deliveries/<deliveryKey>/handoff/{outgoing/<handoffId>.json, staged/<handoffId>.json, decisions/<handoffId>.json}
<commonRoot>/.polyforge/local/archive/<deliveryKey>/<archiveId>/{original/,views/}
<POLYFORGE_HOME>/instance/{instance.json, instance.key, ledger.jsonl, peers.json}
<POLYFORGE_HOME>/matrix/{trust.json, executor.key}
```

All writes use the Phase 01 `runtime/scheduler-store.mjs` discipline (`withLocks`, `readDocument`, `writeDocument` with `expectedRevision`, atomic temp-and-rename, checksum). The continuity lock is taken **after** the scheduler locks in sorted order (pool, project, delivery, continuity) to rule out lock-order deadlock between the two streams.

**Commands** (no daemon; every invocation runs `previewReconciliation` first and writes only after ownership is confirmed):

| Command | Behavior |
|---|---|
| `continuity status\|preview` | read-only; `preview` prints the `ReconciliationReport` including `firstSideEffect` |
| `continuity recover [--commit]` | takeover (4.4) then commit of the proposed events under a confirmation code when an approval is needed |
| `continuity cost --op ID --data FILE` | records a late result as historical (4.5) |
| `instance init\|show\|trust --fingerprint …\|peers` | creates the key and ledger, shows the fingerprint for administrator comparison, records peer trust |
| `handoff export --receiver INSTANCE …` | **format 3** when `--receiver` is present; formats 1 and 2 behave as before |
| `handoff stage\|accept\|refuse\|proof\|cancel\|thaw\|reverse --handoff ID` | the receiver and source actions of section 7 |
| `decisions export\|verify\|rebuild` | TSV export bound to scope, seq and digest |
| `matrix applicability\|preview\|approve\|run\|status\|resume\|verify\|export\|keygen\|trust` | section 9 |
| `design release-phase --subject … --phase diagnostics` | Creative phase release (10.2) |
| `status`, `final` (existing `status` extended) | render from one `DeliverySnapshot` (11) |

`runtime/cli.mjs` follows the strict `--option value` parser; the continuity families are registered through a command table so unknown options still fail. `runtime/engine.mjs` gains **only hook calls** (`continuityHooks.recover`, `.freeze`, `.status`) from WP1; the logic lives in `runtime/continuity/*.mjs`.

**Local authority**: `harness-confirmation.mjs` `localOwner` / `confirmation(state, message)` creates digest-bound pending proposals that `polyforge confirm CODE` resolves. Takeover commit, thaw, matrix plan approval, trust registration and delegation grants each have their own message template, so a confirmation for one cannot be replayed for another (the digest includes the action and the subject).

### 12.2 Graph (`Paperclip-PolyForge-Graph`)

**Services** (new files in `src/plugin/`):

| Service | Role |
|---|---|
| `continuity-service.mjs` | kernel plus persistence: `append(event)` in one transaction (fence on `graph_delivery_owner.epoch`), `fold`, `preview`, `commitReconciliation`, `recordLateResult`, snapshot builder |
| `continuity-store.mjs` | SQL for events, owner, quarantine, archive files, exports, worker capabilities, trust anchors, instance tables |
| `continuity-recovery.mjs` | startup, receipt and heartbeat recovery; follows `pack-runtime-recovery-store.mjs`: observe read-only, **claim** the observed owner revision with a CAS, write an audit row, rebind, never mutate Graph run history during preview |
| `instance-service.mjs`, `handoff-service.mjs` | key custody via the plugin secret store, instance ledger, stage, accept, refuse, proof, thaw, reverse |
| `decisions-export.mjs` | rebuild and serve `decisions.tsv` attachments with per-viewer filters; maps `native-decisions.mjs` approvals to `decision.approved` events and verifies `authorityRef` against `decision-handoff.mjs` human-owner answers |
| `matrix-service.mjs`, `matrix-capability.mjs` | plan approval, scheduler requests (`kind:'matrix'`), per-worker probes, verification jobs, trusted check queue |
| `continuity-status.mjs` | `buildSnapshot` plus card model for `ui-*` |

**Schema** (`migrations/027` to `031`, numbering reserved by this design; all additive, schema `plugin_polyforge_graph_ff7d84e8bb`; no down step):

| Migration | Tables |
|---|---|
| `027_delivery_continuity.sql` (WP1) | `graph_cont_event(company_id, delivery_id, seq, event_id, type, epoch, body jsonb, prev, digest, at; PK, UNIQUE(company_id, delivery_id, event_id))` with update/delete trigger; `graph_delivery_owner(company_id, delivery_id, writer_instance_id, epoch, revision, state, freeze jsonb)`; `graph_cont_quarantine` |
| `028_continuity_archive.sql` (WP3) | `graph_cont_archive(archive_id, manifest_digest, state)`, `graph_cont_archive_file(archive_id, path, sha256, size, attachment_ref, kind)` with immutability trigger |
| `029_delivery_handoff.sql` (WP5) | `graph_instance`, `graph_instance_ledger` (update/delete trigger), `graph_instance_peer`, `graph_delivery_handoff(handoff_id PK, freeze jsonb, receiving_instance_id, state)`, `graph_delivery_handoff_decision(handoff_id PK, decision CHECK IN ('accepted','refused'), receipt jsonb, at)` with update/delete trigger |
| `030_decisions_export.sql` (WP6) | `graph_cont_export(company_id, delivery_id, version, scope_digest, last_seq, chain_digest, file_digest, attachment_ref)` |
| `031_matrix.sql` (WP7, WP8) | `graph_cont_worker_capability(company_id, worker_id, probe jsonb, probed_at)`, `graph_cont_trust_anchor(company_id, key_id, spki, role, valid_from, valid_to, revoked)`, `graph_cont_matrix(matrix_id, plan jsonb, state)` |

Locks: `SELECT … FOR UPDATE` on `graph_delivery_owner` first; the scheduler scope rows (Phase 01 `graph_capacity_scope`, sorted by `scope_key`) are taken before it when both are needed, matching Portable's order.

**Dispatch state**: `normalizeDispatchState` is extended additively to return `frozen`, `unknown` and `conflict` when the new owner or job facts say so, **before** the legacy labels, and only when `run.continuity` is set; legacy rows keep today's output (Graph `tests/core/node-attempt.test.mjs` neighbors unchanged).

**Entry points** (all reconcile-first): plugin startup and `company-recovery.mjs`, check receipts (`readCheckResult`), heartbeats, `graph-command` tools in `worker.mjs`, UI actions. Authority is enforced server side; a hidden control is never the guard (same rule as Phase 01 12.2).

**Trusted Pack import**: `src/plugin/trusted-pack-adapters.mjs` adds `export * as continuityKernel from '…/shared/adlc/continuity/index.mjs'`; `scripts/trusted-pack-imports.mjs` allows that one file (never `controls/`, `fixtures/`, or `matrix/fixtures/fake-runner.mjs`). A Graph test asserts the kernel digest equals the Pack's `policies.deliveryContinuity.kernelDigest`.

### 12.3 Authority matrix (no new powers)

| Action | Portable authority | Graph authority |
|---|---|---|
| read-only preview and status | any local user | any authorized viewer (scoped) |
| takeover commit | local owner confirmation | project owner (authenticated) |
| record late result as historical | automatic (receipt-verified) | automatic (receipt-verified) |
| settle unknown | project owner and independent termination evidence (Phase 01) | same |
| grant, revoke delegation | local owner | project owner |
| designate receiver, export format 3 | local owner confirmation | project owner |
| stage packet | local owner | administrator |
| **accept / refuse** | local owner confirmation; one decision per `handoffId` | project owner; one decision per `handoffId` |
| thaw (needs refusal proof **and** local authority) | local owner | project owner |
| register peer or trust anchor | local owner (fingerprint comparison) | administrator |
| approve matrix plan | authorized owner (confirmation) | authorized owner |
| confirm uncertain UI impact | PE role (recorded actor) | PE role |
| approve or revoke decision | original authority (never an agent) | original authority |
| provider and fallback setting | project owner | project settings authority |
| sign matrix rows | executor key on the executing machine | worker key |
| design director outcome | existing role rules | existing role rules |
| waiver of any threshold, signature, stop or limit | **not possible** | **not possible** |

## 13. File-by-file change plan

Legend: **N** new, **M** modify. Owners are work packages (section 16.4). Shared files (`package.json`, `runtime/cli.mjs`, `runtime/engine.mjs`, `shared/targets.mjs`, `shared/validators.mjs`, `src/plugin/worker.mjs`, `src/plugin/manifest.mjs`, `src/plugin/ui*.jsx`) are edited **once by WP1** to add registries or hook calls; later WPs only add their own new module behind them.

### 13.1 PolyForge-Stacks

| Path | Op | Change | WP | Test |
|---|---|---|---|---|
| `shared/adlc/scheduling/counters.mjs`, `policy.mjs`, `ledger.mjs`, `waves.mjs`, `index.mjs`, `invariants.mjs` | M | S1 to S6 (2.4) | WP0 | `test/scheduling-compat-1-1.test.mjs` |
| `shared/adlc/scheduling/transfer.mjs` | N | `projectSchedulingForTransfer`, `schedulingStateDigest` | WP0 | `test/scheduling-transfer.test.mjs` |
| `shared/adlc/continuity/{index,ids,events,state,owner}.mjs` | N | kernel core (3.1, 3.2, 4.4) | WP1 | `test/continuity-core.test.mjs` |
| `shared/adlc/continuity/{jobs,reconcile,costs,lifecycle}.mjs` | N | 4.1 to 4.5 | WP2 | `test/continuity-jobs.test.mjs` |
| `shared/adlc/continuity/{archive,views,access}.mjs` | N | 5 | WP3 | `test/continuity-evidence-views.test.mjs` |
| `shared/adlc/continuity/{evidence,impact,reuse,reviews,amendments,generated}.mjs` | N | 6 | WP4 | `test/continuity-evidence-gates.test.mjs` |
| `shared/adlc/continuity/{delegation,instance,handoff,digest,explore-handoff}.mjs`, `controls/*.mjs` | N | 7 | WP5 | `test/continuity-handoff.test.mjs`, `test/continuity-explore.test.mjs` |
| `shared/adlc/continuity/{decisions,tsv}.mjs` | N | 8 | WP6 | `test/continuity-decisions.test.mjs` |
| `shared/adlc/continuity/matrix/{trigger,plan,provider,session,rules,budget}.mjs`, `matrix/fixtures/fake-runner.mjs` | N | 9.1 to 9.6 | WP7 | `test/continuity-matrix-core.test.mjs` |
| `shared/adlc/continuity/matrix/{sign,verify,attempts,archive}.mjs` | N | 9.7, 9.8 | WP8 | `test/continuity-matrix-verify.test.mjs` |
| `shared/adlc/continuity/{asks,snapshot,voice}.mjs`, `voice-catalog/en.mjs`, `templates/` | N | 11 | WP10 | `test/continuity-voice.test.mjs` |
| `shared/adlc/continuity/fixtures/R01.json`..`R26.json`, `properties/*.json` | N | deterministic fixtures (14.1) | each WP owns its R-cases | `test/continuity-parity.test.mjs` |
| `shared/adlc/continuity/invariants.mjs` | N | registry; each WP appends its INV file `invariants/<family>.mjs` | WP1 + each WP | `test/continuity-invariants.test.mjs` |
| `runtime/continuity-store.mjs`, `runtime/continuity-host.mjs`, `runtime/continuity-hooks.mjs` | N | file store, adapter, lazy hook registry | WP1 | `test/continuity-portable-host.test.mjs` |
| `runtime/continuity/recover.mjs` | N | recover, takeover, late costs | WP2 | same |
| `runtime/continuity/archive.mjs` | N | archive, cleanup guard | WP3 | same |
| `runtime/continuity/review-modes.mjs` | N | mode selection driver, calls kernel `reviews.mjs` | WP4 | same |
| `runtime/delivery-handoff.mjs`, `runtime/instance-store.mjs` | N | format 3 (7.11) | WP5 | `test/continuity-portable-handoff.test.mjs` |
| `runtime/continuity/decisions.mjs` | N | export effect, verify, rebuild | WP6 | same |
| `runtime/matrix-host.mjs` | N | preview, config, runner and signer execution (`execFile`) | WP7, WP8 | `test/continuity-portable-matrix.test.mjs` |
| `runtime/continuity/status.mjs` | N | `status`, `final` | WP10 | same |
| `runtime/cli.mjs` | M | registers command families (12.1) | WP1 | `test/runtime.test.mjs` |
| `runtime/engine.mjs` | M | hook calls only: `recover`, `freezeForHandoff` delivery hook, `status` merge | WP1 | `test/runtime.test.mjs` |
| `runtime/handoff.mjs` | M | `summary` records both `localStateDigest` and `schedulingStateDigest` (replacing today's `stateDigest` alias); formats 1 and 2 unchanged | WP5 | `test/runtime.test.mjs` |
| `runtime/review-evidence.mjs` | M | `reviewPacketFor(state, node, attempt, internal, mode)` over allowlist views | WP3 | `test/continuity-evidence-views.test.mjs` |
| `runtime/seats.mjs` | no change | independence source only | n/a | n/a |
| `shared/adlc/index.mjs` | M | `packVersion` `1.1.0 → 1.2.0`; `policies.deliveryContinuity {kernelDigest, schemas}`; re-export kernel; `runtimeRequirements` | WP1, bumped by WP11 | `test/adlc-stack-integration.test.mjs` |
| `shared/adlc/runtime/technical-workflow.mjs` | M | `requireExact` in `reviewPasses`/`mergeEvidenceComplete`; reject reused evidence for exact-only gates; reject `design_verified` as engineering review | WP4 | `test/target-workflow-w4.test.mjs` additions |
| `shared/adlc/skills/versioned-evidence.md`, `review-handoff.md`, `check-execution.md` | M | exact-subject gates, modes, matrix applicability step | WP4 | skill digest tests |
| `shared/adlc/skills/delivery-recovery.md`, `plain-status.md` | N | takeover and reconcile procedure; plain-language rules | WP2, WP10 | `test/portable.test.mjs` skill coverage |
| `shared/adlc/roles/lead-engineer/instruction.md`, `principal-engineer/instruction.md` | M | PE confirms uncertain UI impact; Lead never dispatches during preview | WP4 | role digest tests |
| `shared/adlc-creative-team/graphs/catalog.mjs` | M | `design-assurance@0.2.0` beside `0.1.0` | WP9 | `shared/adlc-creative-team/tests/design-assurance-matrix.test.mjs` |
| `shared/adlc-creative-team/contracts/{assurance,validate}.mjs`, `creative-artifacts.schema.json` | M | `assertObservationFirst`, `assertCoverageMatchesMatrix`, `deriveAllowedOutcomes`, kinds `visual_observation_record`, `matrix_evidence` | WP9 | same plus `test/assurance.test.mjs` |
| `shared/adlc-creative-team/runtime/host-api.mjs`, `skills/design-assurance.md`, `roles/design-qa-accessibility/*`, `version.mjs` | M | phased evidence service, procedure, role text, `packVersion 1.1.0` | WP9 | creative tests |
| `shared/workflows.json` | M | add `design-assurance@0.2.0` | WP9 | `test/target-workflow.test.mjs` |
| `shared/targets.mjs`, `shared/validators.mjs` | M | `differences` rows (3.3), stop rules `frozen_for_handoff`, `matrix_budget_exhausted`; validators classified host-owned | WP1 | `test/target-workflow.test.mjs` |
| `package.json` | M | `files` adds `shared/adlc/continuity` (excluding `controls`, `fixtures`, `matrix/fixtures`), `test:portable` list, script `test:continuity` | WP1 | `test/distribution.test.mjs` |
| `scripts/continuity-parity.mjs`, `scripts/continuity-release-record.mjs`, `scripts/continuity-qa-record.mjs` | N | parity harness and release records (14.2) | WP1, WP11 | `test/continuity-parity.test.mjs` |
| `docs/handoff.md`, `docs/architecture.md`, `docs/running.md`, `docs/delivery-optimization/README.md` | M | format 3 procedure, kernel row, commands, link to this design | WP11 | `scripts/check-language.mjs` |
| `docs/delivery-optimization/evidence/phase-02-*.json` | N | generated release records | WP11 | n/a |
| `dist/**`, `shared/definitions.lock.json` | generated | `npm run snapshot` deliberately, reviewed, never hand-edited | WP11 | `test/distribution.test.mjs` |

### 13.2 Paperclip-PolyForge-Graph

| Path | Op | Change | WP | Test |
|---|---|---|---|---|
| `migrations/027_delivery_continuity.sql` … `031_matrix.sql` | N | 12.2 | WP1, 3, 5, 6, 7/8 | `tests/e2e/continuity-postgres.test.mjs` (gated), `tests/plugin/paperclip-sql-validator.test.mjs` |
| `src/plugin/continuity-service.mjs`, `continuity-store.mjs` | N | 12.2 | WP1 | `tests/plugin/continuity-service.test.mjs` |
| `src/plugin/continuity-recovery.mjs` | N | startup, receipt, heartbeat reconcile | WP2 | `tests/plugin/continuity-recovery.test.mjs` |
| `src/plugin/continuity-archive.mjs` | N | archive and allowlist views | WP3 | `tests/plugin/continuity-archive.test.mjs` |
| `src/plugin/review-modes.mjs` | N | mode selection driver | WP4 | `tests/plugin/review-modes.test.mjs` |
| `src/plugin/instance-service.mjs`, `handoff-service.mjs` | N | 7 | WP5 | `tests/plugin/handoff-service.test.mjs` |
| `src/plugin/decisions-export.mjs` | N | 8 | WP6 | `tests/plugin/decisions-export.test.mjs` |
| `src/plugin/matrix-service.mjs`, `matrix-capability.mjs` | N | 9 | WP7, WP8 | `tests/plugin/matrix-service.test.mjs` |
| `src/plugin/continuity-status.mjs` | N | snapshot and card | WP10 | `tests/plugin/continuity-status.test.mjs` |
| `src/plugin/dispatch-state.mjs` | M | `frozen`, `unknown`, `conflict` labels (additive) | WP2 | `tests/core/node-attempt.test.mjs` neighbors |
| `src/plugin/review-context.mjs` | M | `reviewPacketAllowlist`, `projectReviewRunAllowlist`; mode packets | WP3 | `tests/e2e/review-context.test.mjs` unchanged plus `tests/core/reviewer-blind.test.mjs` extensions |
| `src/plugin/company-recovery.mjs` | M | call preview before any recovery write | WP2 | `tests/plugin/company-recovery.test.mjs` |
| `src/plugin/native-decisions.mjs`, `decision-handoff.mjs` | M | emit `decision.*` events and authority resolver | WP6 | existing plus new tests |
| `src/plugin/creative-host-services.mjs` | M | phased `matrix_evidence` access and access log | WP9 | `tests/core/design-assurance.test.mjs` extensions |
| `src/plugin/settings.mjs` | M | `validateCaptureSettings` (provider, fallback) | WP7 | `tests/e2e/settings-host.test.mjs` |
| `src/host/check-runner.mjs` | M | `kind:'matrix'` job manifest, no semantic change for existing kinds | WP8 | `tests/core/check-runner.test.mjs` |
| `src/plugin/worker.mjs`, `manifest.mjs`, `ui-data.mjs`, `ui*.jsx` | M | registries: tools and card slots | WP1 (registry), filled by WPs | `tests/e2e/worker-*.test.mjs`, `ui-host-support.test.mjs` |
| `src/plugin/trusted-pack-adapters.mjs`, `scripts/trusted-pack-imports.mjs` | M | allow `continuity/index.mjs` only | WP1 | `tests/core/packs-packaging.test.mjs` negative case |
| `src/core/engine.mjs`, `index.mjs`, `index.d.mts` | M | `run.continuity` pin at start (`{kernelDigest, policyDigest}`); no behavior change otherwise | WP1 | `tests/core/engine.test.mjs` |
| `scripts/continuity-parity.mjs` | N | byte-identical copy of the Stacks harness | WP1 | `tests/e2e/continuity-parity.test.mjs` |
| `docs/delivery-optimization.md` | M | Phase 02 row and link to this design | WP11 | n/a |
| `docs/delivery-continuity-operations.md` | N | runbook: enable, takeover, handoff, refusal, thaw, TSV rebuild, matrix, rollback | WP11 | n/a |
| `docs/host-check-runner.md`, `README.md` | M | matrix job kind; summary | WP11 | n/a |

## 14. Test plan covering R01 to R26

### 14.1 Layers and fixture format

| Layer | Where | What it proves |
|---|---|---|
| L0 kernel unit | Stacks `test/continuity-*.test.mjs` (`node:test`, no I/O, no wall clock, no randomness) | each rule over fixtures |
| L1 invariants and explorer | `test/continuity-invariants.test.mjs`, `test/continuity-explore.test.mjs` | `INV-*` families (Appendix B), controls fail with a shortest replay |
| L2 adapter | Stacks `continuity-portable-*.test.mjs`; Graph `tests/plugin/continuity-*.test.mjs` (in-memory persistence) | atomicity, idempotency, restart, read-only preview, intent-before-effect |
| L3 integration | Graph `tests/e2e/continuity-*.test.mjs` plus Postgres variant under `POLYFORGE_RUN_POSTGRES_TESTS=1` | triggers (immutability), exclusive decisions, fences, scoped downloads |
| L4 parity | `continuity-parity.test.mjs` (both repos) | `reference == portable == graph` per fixture |
| L5 legacy | existing suites unchanged and green; Phase 01 `scheduling-*` suites and F01 to F27 trace digests identical | non-regression of pinned behavior |
| L6 release | `scripts/continuity-release-record.mjs` | README release contract 1 to 4 for R01 to R26 |
| LX chaos | kill between steps at each `FAULT_POINT` | single outcome after restart |

Fixture format `polyforge.continuity-fixture/1` (same discipline as Phase 01 5.3): `{id, prd[], pins, capabilities, actors[{id, kind:'portable'|'graph-like', instance}], initial, steps[{at, actor, op, args, fault?, expect}], restarts, branches[], controls[]}`. Branch conditions may reference **capabilities only** (for example `captureAdapter`, `quotaReadable`, `localAuthority`), never `portable` or `graph`. `FAULT_POINTS` (closed): `after_intent`, `after_reserve`, `after_host_accept`, `after_completion`, `after_merge_before_ledger`, `during_archive_copy`, `after_export_before_tsv`, `during_tsv_write`, `after_freeze_before_issue`, `after_issue_before_stage`, `after_stage_before_decision`, `after_decision_before_thaw`, `mid_matrix_row`, `after_row_before_manifest`. Normalization extends Phase 01 5.4: paths, host-local IDs, timestamps (to the step index) are aliased; **instance IDs, handoff IDs and digests are compared exactly** because they are deterministic functions of fixture inputs, and signatures are verified, never compared byte-for-byte across keys (each fixture supplies fixed test keys).

### 14.2 Parity harness and release record

`scripts/continuity-parity.mjs` has three runners: `reference` (kernel in memory), `portable` (`runtime/continuity-host.mjs` against a temp project and `POLYFORGE_HOME`; multi-actor steps spawn child processes), `graph` (in-memory persistence double always, PostgreSQL when `POLYFORGE_RUN_POSTGRES_TESTS=1`). Per scenario and host it writes the release-contract record `{scenario, stacksCommit, definitionDigest, host, hostBuild, capabilities, observed, rawEvidence, normalizedTraceDigest}`. `continuity-release-record.mjs` aggregates **26 × 2** records plus mismatches into `docs/delivery-optimization/evidence/phase-02-<date>.json`; with Phases 01 and 03 the suite is 65 per host (README). Missing proof, mismatch or bypass keeps the pilot disabled.

### 14.3 Case matrix

| ID | Fixture steps (summary) | Assertions | Kernel | Adapter and extra | Control |
|---|---|---|---|---|---|
| R01 | Four runs, fault after reservation, after host acceptance, after completion, after merge; restart each | at most one effective execution and one merge; no duplicate charge; unknowns listed with `blocked` reason; merge not repeated; backfill only after parent and receipt verification | jobs, costs, reconcile | LX chaos at four `FAULT_POINT`s; Graph `effect-ledger` reused for `operationId`; Portable promotion marker | `resend-on-unknown` |
| R02 | Two contenders for one delivery; late result from the loser | exactly one `owner.acquire`; late result is `historical`; cannot update, release or promote | owner, jobs | Portable two processes racing the lock; Graph `Promise.all` plus Postgres row lock | `last-write-wins` |
| R03 | PG16 check runs after agent exit during cooldown; successor takes over | agent slot released once; resource held by the check handle; successor collects; no cooled start admitted | jobs, scheduling ledger | both hosts; Phase 01 F03/F04 fixtures remain identical | `release-resource-with-agent` |
| R04 | Archive copy interrupted mid-file; hash mismatch variant | resume per file; mismatch keeps originals; `mayCleanup` false; signoff accessible via `archiveId` | archive | Portable `.part` files; Graph triggers | `cleanup-before-receipt` |
| R05 | Nested self-assessment, old verdicts and linked attachments in candidate output; leaked review | initial view excludes all; originals audited; leaked opinion isolated and repeated in fresh session; renamed forbidden field does not leak | views, reviews | Graph `review-context` allowlist; Portable `reviewPacketFor` | `keyword-filter-only` |
| R06 | Three changes on SHA1: logs supplied; tests added; shared interface changed | three distinct `ImpactList`s with reuse and rerun split; no old signature satisfies new SHA | impact, evidence | `technical-workflow` validators | `latest-evidence-wins` |
| R07 | Permission enum changed in source, event schema output omitted | `generated_output_missing` names output, source, owner before promotion; consistency required; unrelated outputs unchanged | generated, impact | check job via host runner | `skip-consumer-check` |
| R08 | Shared blocker closes while paused; delegation expires with a decision pending | `paused` stays; decision `pending`; no proxy confirmation; `approved` by expired delegate rejected | delegation, lifecycle | both hosts | `blocker-close-clears-pause` |
| R09 | Repeat a handoff; alter digest, project, or freeze | one valid receipt; each alteration rejected with a named check; no authority imported | handoff, instance | both hosts; credential-field negative corpus | `accept-twice` |
| R10 | A alone blocks SHA1; local fix SHA2; replace A | B and C `differential` (own findings only), A' `replacement` (full blind); three SHA2 verdicts required; SHA1 evidence rejected; closure by independent lead | reviews, evidence, views | Graph vote store, Portable review stores | `differential-sees-peers` |
| R11 | Cancel before and after issuance before takeover; race accept versus refuse | no thaw without refusal proof; accepted needs reverse handoff; replay rejected; at most one writer | handoff, explore-handoff | explorer + Postgres exclusive insert; Portable `linkSync` race with N processes | `thaw-without-proof`, `accept-after-refuse` |
| R12 | Settle lost work after restart; duplicate old result and usage; delegation tries to raise a limit | no second release or signoff; **one** `cost.recorded` and one window consumption; current attempt unchanged; escalation rejected | costs, delegation | both hosts; Phase 01 window math | `double-charge-late-result` |
| R13 | Freeze bound to H1 and instance A; try H2; takeover by B; manual thaw with B's proof | re-export H1 only; H2 and B rejected; without A's proof freeze retained; after acceptance reverse handoff needed | handoff | both hosts | `thaw-with-wrong-instance-proof` |
| R14 | Approve and execute a check-order; restart; replay receipt; propose a replacement; interrupt it | one row per event, fixed order and meaning; old decision effective until authorized replacement; replay adds no row; unauthorized execution blocked; atomic pair for replacement | decisions, tsv | both hosts; `examples/decisions.tsv` conformance | `execute-before-record` |
| R15 | Tabs, newlines, formula text, restricted evidence; interrupt; edit file; rebuild after handoff | stable fields; restricted view protected; edit gives no authority; sequence and digest restored without repeating work | tsv, access | edit and rebuild on both hosts; Graph scoped download | `tsv-as-input` |
| R16 | Replay R11, R13 and late receipts with the wrong-instance thaw control | one real writer; each control yields a counterexample; old host cannot append decisions | explore-handoff, invariants | P1-09 driver on both hosts | all six controls |
| R17 | UI change over three sizes: narrow overflow, 20 px target at 768, console error at 1440; clean control row | each failure names row, element or event, threshold and observation; clean control passes; signatures verified independently | matrix/rules, verify | fake runner; both hosts verify the same bundle | `rules-ignore-tolerance` |
| R18 | Omit failed row; swap PNG; edit log; replay old version; unknown signer | no valid pass; reasons `row_omitted`, `substitution`, `log_edited`, `replayed_old_version`, `unknown_signer`; originals retained; partial success not standing for all | verify | both hosts | `trust-bundled-key` |
| R19 | Browser or signer missing; crash mid-run; static mockup; nested scrolling | required checks `unverified`; resume collects only missing rows; page overflow still checked despite approved local scroll; no runtime claim for static scope | matrix, rules | `mid_matrix_row` fault; Graph wait/block, Portable show-reason | `missing-means-pass` |
| R20 | Access diagnostics before visual judgment; then review and repair | `assertObservationFirst` fails; peers isolated; prior signatures preserved as history; new version retested; design director authority kept | Creative assurance | Creative suite; Graph phased access | `diagnostics-first` |
| R21 | Three asks: one passed, one missing proof, one deferred; replay; reopen | 1/3 then 0/3 after reopen; owners and gaps named; never complete | asks, snapshot | CLI, agent, card parity | `denominator-by-message` |
| R22 | Empty scope; all complete; partial; unknown quota; pending decision | four fields; version and counts; empty is explicit 0/0 with no percent; `pending` text; no invented balance; no leaked opinion; no local-to-live claim | snapshot, voice | CLI, agent, Graph card | `empty-means-success` |
| R23 | Approved Codex Capture and same-session host probes; repeat on a worker without it | correlated signed results; no adapter and `fallback:none` → `unverified`; with `fallback:host` record actual provider and reason; desktop plugin grants nothing | provider, session | Graph per-worker probe; Portable local probe | `desktop-plugin-counts` |
| R24 | Unrelated PNG; edited demo; cross-session log; unverified build | evidence rejected even if the image looks right; no silent fallback or sharing; diagnostic reason preserved | session, verify | both hosts | `accept-by-appearance` |
| R25 | Console failure then clean capture, same build; separate resume | failure persists; recapture completes only missing proof; repaired build needs fresh evidence; two started jobs = two `matrixRuns`, zero regression starts | attempts, budget | both hosts | `retry-clears-failure` |
| R26 | Backend, API, docs, test changes; mixed; shared UI package; uncertain | zero matrix jobs, probes, scheduler requests, charges for non-UI; mixed tests frontend scope and dependents; shared package expands consumers; uncertain waits for PE; baseline checks remain | trigger | both hosts; static grep for emitters | `label-triggers-matrix` |

### 14.4 Additional required tests (not R-numbered)

1. **Compatibility**: Phase 01 F01 to F27 `normalizedTraceDigest` identical on kernel `1.1.0`; pinned runs without `run.continuity` behave identically; Graph `tests/e2e/dispatch-admission.test.mjs` and `tests/core/delivery-limits.test.mjs` pass unmodified.
2. **Kernel identity**: Graph asserts the bundled continuity kernel digest equals `policies.deliveryContinuity.kernelDigest`.
3. **Distribution**: every kernel file is in the release manifest; `controls/`, `fixtures/` and `matrix/fixtures/` are not; no external import.
4. **Authority**: each action in 12.3 has a positive and a negative test per host.
5. **No-waiver**: property test over kernel functions that no composition yields `pass` from an input with `unknown`, and that no `NEVER_DELEGABLE` action is authorizable.
6. **Intent-before-effect** and **read-only preview** double-counting tests (zero writes, zero host calls).
7. **Crypto**: Ed25519 sign and verify with fixed test keys, domain separation (a row signature does not verify as a manifest signature), canonicalization stability across Node versions.
8. **Windows**: `0o600` best effort, `linkSync` exclusivity, stale-lock procedure unchanged from `engine.mjs`.
9. **Performance**: fold of 50k events, preview over 2k jobs, TSV rebuild of 10k rows within a documented budget (guard against O(n²)).
10. **Voice**: every `reasonCode` that can appear in a snapshot has a catalog entry in each shipped locale; banned-token lint.

## 15. Rollout, rollback, migration

### 15.1 Enablement (per project, both hosts, nothing on by default)

Flags in project config (all default `false`, validated at save): `continuity.enabled`, `continuity.handoffV3`, `decisions.enabled`, `matrix.enabled`, `finalMessage.enabled`. Sequence:

1. Land WP0 (scheduling `1.1.0`) and verify F01 to F27 digests unchanged. Land the kernel and both adapters, then migrations `027` to `031`, then Pack `1.2.0` and Creative `1.1.0`, `design-assurance@0.2.0`.
2. Pair a manifest: Stacks commit and Pack digest, continuity kernel digest, scheduling kernel digest, matrix tool and runner contract version, decision export schema, voice templates, verification policy, Creative Pack version, Graph commit and storage version `031` (README: "Pin decision export schema, templates, matrix tool, verification policy and Creative Pack in the release manifest"). Run parity; QA compares; PE resolves; **mismatch or missing proof keeps the pilot disabled**.
3. Per project: read old storage first; legacy deliveries get an owner record lazily (`epoch 1`, state `active`) at their first Phase 02 write; no historical event is rewritten; missing legacy fields are `unknown`.
4. Enable `continuity.enabled` (recovery, ledger, preview, costs, archive, gates). Then `decisions.enabled`, then `finalMessage.enabled`, then `matrix.enabled` after providers, trust anchors, runner and signer are configured and `previewMatrix` passes. `continuity.handoffV3` requires both instances to have `instance init` and peer trust.
5. Metrics from existing events (README release contract 4): recovery-to-action time, manual evidence requests, repeated suites. Freeze caps and `matrixRuns` limits before the pilot.

### 15.2 Migration of active work

- In-flight runs keep pinned graphs, Packs, approvals and stops. They do not adopt `run.continuity`; only new runs, runs created by `implementation-continue`, or deliveries that start after enablement pin it.
- Existing handoff packets (formats 1 and 2) remain valid and cannot thaw; they resume under a linked run inheriting counters and stops.
- Graph preview of old storage is read-only; a mismatch yields a read-only reconciliation report and blocks writes for that delivery (existing `pack-runtime-recovery` pattern).
- Old evidence is never re-signed: "Never fabricate signatures or approvals on old runs". Old reviews and signatures remain `historical` for new SHAs.

### 15.3 Rollback

Close new entry (project flags false; no new run pins `run.continuity`); preserve pinned versions; stop incompatible writes (continuity-dependent actions return `deferred_policy`); keep migrations `027` to `031` read-only for audit (no down step, nothing to undo). If either host cannot generate, verify or isolate required evidence: freeze new recovery work, retain events and evidence, reconcile **read-only** on the original version, and **restore sole ownership** (the delivery's `owner` record decides; a frozen delivery stays frozen until the existing procedure thaws it). Matrix: disable `matrix.enabled`; open runs drain under the original rules; all attempts and signatures stay. Decisions: the TSV stops regenerating; events remain; no authority is derived from the file at any time. Handoff: complete or refuse every open `handoffId` before disabling `handoffV3`.

### 15.4 Compatibility matrix

| Component | Old | New | Rule |
|---|---|---|---|
| Scheduling kernel | `1.0.0` | `1.1.0` | additive (S1 to S6); F01 to F27 digests identical |
| Pack (ADLC) | `1.1.0` | `1.2.0` | pinned runs keep their Pack digest |
| Creative Pack | `1.0.0` | `1.1.0` | `design-assurance@0.1.0` stays; new runs may pin `0.2.0` |
| Handoff packet | formats 1, 2 | format 3 | 1 and 2 read-only, no thaw |
| Graph storage | `026` | `031` | additive; read-only fallback on rollback |
| Decisions export | none | `schemaVersion 1` | readers accept `1` only; unknown versions rejected |
| Matrix runner contract | none | `polyforge.matrix-runner/1` | version pinned in the manifest |

## 16. Risks, assumptions, open items, work packages

### 16.1 Risks

| ID | Risk | Mitigation |
|---|---|---|
| RK1 | A cloned instance key (copied `HOME`, restored backup) creates a ledger fork and a bogus refusal proof | key stays outside project and worktrees, owner-only; Graph key in secret store; proof must extend the observed ledger head; fork detection quarantines; thaw also needs local authority; recommend hardware-backed keys as follow-up |
| RK2 | The receiver's refusal cannot prove it will **never** accept elsewhere | decision is exclusive per `handoffId` and refusal is a pre-decision for absent IDs; `takeoverCount = 0` excerpt; freeze cannot be reissued; accepted after thaw is `stale_packet` by epoch |
| RK3 | Capture plugin API is unknown | the adapter contract is capability-based and assumes no API; correlation is host-verified; fallback explicit; `unavailable` if private capture is not assured |
| RK4 | Frontend impact map is wrong or stale | PE approves the map, `hold-pe` on unknown, map digest in every record, recompute before dispatch |
| RK5 | Event store growth and fold cost | snapshots in `snapshot.taken` with `(seq, digest)`; fold from the latest snapshot; budget test |
| RK6 | Two streams (scheduler and continuity) drift | one fence (epoch), references by `(seq, digest)`, reconcile compares them and reports `stream_gap` |
| RK7 | TSV leaks restricted data through links or counts | filtered exports by current access; blind audience gets none; test with redaction corpus |
| RK8 | Windows file semantics (permissions, rename, link) | reuse `engine.mjs` and `check-runner.mjs` retry patterns; documented limits; CI on Windows |
| RK9 | Prose drift across surfaces | models compared, one catalog, banned-token lint |
| RK10 | Confusion between handoff meanings (cross-Pack vs cross-host) | names `deliveryHandoff`/`handoffId` documented; tables prefixed `graph_delivery_handoff` |

### 16.2 Assumptions (confirm with owners)

| ID | Assumption |
|---|---|
| AS1 | The continuity kernel lives in Stacks and reaches Graph through trusted Pack import, as Phase 01 A1 |
| AS2 | Node `crypto` Ed25519 is acceptable for matrix and handoff signatures; no extra dependency |
| AS3 | Delivery identity mapping `{deliveryId, deliveryKey, runIds[]}` (Y3) is accepted by both hosts |
| AS4 | The PE approves the frontend impact map per project |
| AS5 | A matrix job is one started execution; a resume is a new job (charges one `matrixRuns`) |
| AS6 | Graph admins can register trust anchors and workers can hold signing keys |
| AS7 | The "independent lead" of P2-05 is the Phase 01 A6 mapping |
| AS8 | Creative can publish `design-assurance@0.2.0` alongside `0.1.0` without affecting pinned runs |

### 16.3 Open items (close before the Phase 02 release)

| ID | Item | Owner |
|---|---|---|
| OI1 | Name the instance that may be the receiver for Graph-to-Graph automation (docs say direct automation is unavailable today); keep manual path as the baseline | host maintainers |
| OI2 | Confirm Windows permission model for owner-only files and keys (ACL versus mode bits) | host maintainers |
| OI3 | Confirm retention period and storage tier for matrix originals and PNGs | PE, product owner |
| OI4 | Confirm identity of "authorized owner" who approves a matrix plan and of the exception approvers | product owner |
| OI5 | Confirm the closed list `ACTIONS` for material decisions | PE |
| OI6 | Confirm that `decisionSeq` is dense per delivery and filtered exports keep original `seq` (gaps) | PE, QA |
| OI7 | Confirm pilot default `matrixRuns.maxStartsPerBuild = 3` | PE |
| OI8 | Confirm Creative `packVersion 1.1.0` and workflow naming with Creative owners | Creative owners |
| OI9 | Confirm whether a pilot may use the host runner only (no Capture) and sign off on pilot rows | QA, design director |

### 16.4 Work packages (small, file-disjoint)

Shared-file edits are limited to WP1 (registries and hooks). Each other WP adds only its own files and test files, plus its own fixtures `R<ids>` and invariant file. Merge order follows dependencies; WPs in the same row can proceed in parallel.

| WP | Deliverable | Cases | Depends on | Exit criteria |
|---|---|---|---|---|
| WP0 | Scheduling kernel `1.1.0` (S1 to S6), `transfer.mjs` | none directly; unlocks R12, R16, R25 | none | F01 to F27 digests identical; `matrixRuns` category and `browserJob` resource present; transfer projection digest stable |
| WP1 | Continuity core: ids, events, state fold, owner fence, file store and Postgres core tables, registries and hooks (CLI, engine, worker, manifest, ui slots, targets, validators, package.json), parity harness skeleton with reference runner, trusted-import allow-list | INV-HND-01 | WP0 | stale writer fails closed on both hosts; event conflict quarantine; parity runs an empty fixture set; `npm run check` clean |
| WP2 | Jobs, reconcile preview, takeover, late costs, lifecycle labels | R01, R02, R03, R12 (cost part) | WP1 | preview makes zero writes and host calls; one `cost.recorded` per `costKey`; chaos tests pass |
| WP3 | Archive protocol, allowlist views, leak isolation | R04, R05 | WP1 | cleanup guarded; renamed-field leak test passes; legacy review paths unchanged |
| WP4 | Exact-version gates, impact, limited reuse, review modes, amendments, generated outputs, validators | R06, R07, R10, R08 (pause part) | WP1 (soft WP3 for views) | no old evidence satisfies a new subject; modes cannot substitute for each other |
| WP5 | Delegation, instance identity and ledger, handoff format 3, refusal proof, thaw, reverse, explorer, controls | R08 (delegation), R09, R11, R13, R16 | WP1, WP2 (settled ledger), WP6 (chain transfer) | all six controls caught with replay; one writer in Postgres and Portable races |
| WP6 | Decision events, TSV encoder, export lifecycle, authority resolver | R14, R15 | WP1 | example TSV conformance; edited file gives no authority; atomic replacement pair |
| WP7 | Matrix trigger, plan, rows, provider and fallback, session correlation, rules, budget, fake runner, capture settings and worker probes | R23, R26, R19 (part), R17 (rules) | WP1, WP0 | zero cost for non-UI; fallback table verified; per-worker probe |
| WP8 | Matrix signing, manifest, attempts reduction, verification, archive, resume, runner execution and trust anchors | R17, R18, R19, R24, R25 | WP7 | all quarantine codes; same bundle verifies identically on both hosts; failure persists across retries |
| WP9 | Creative `design-assurance@0.2.0`, phased access, coverage and outcome functions, host-api | R20 | WP7 (schemas), WP8 (reports) | observation-first enforced structurally; `0.1.0` unchanged |
| WP10 | Asks, snapshot, voice catalog, CLI and card renderers, skill | R21, R22 | WP1 | one snapshot across three surfaces; every reason code has catalog text |
| WP11 | Parity and release records, QA record, docs, runbook, Pack and manifest bump, distribution snapshot | all | all | 26 × 2 records, zero duplicate effects, zero orphaned checks, zero invalid evidence reuse, recovery-to-action metric captured |

Critical path: WP0, WP1, WP2, WP5, WP11. WP3, WP4, WP6, WP7, WP10 run in parallel after WP1. A design review must precede each WP that adds a wire schema (WP5, WP6, WP8) so that Appendix D stays the single source.

## Appendix A. Traceability

| PRD item | Kernel | Portable | Graph | Cases |
|---|---|---|---|---|
| P2-01 shared record | `state`, `lifecycle`, `events` | `continuity-store`, `status` | `continuity-service`, `continuity-store`, `dispatch-state` | R01, R21, R22 |
| P2-02 takeover | `owner`, `reconcile` | `continuity recover`, `engine.recover` hook | `continuity-recovery`, `company-recovery` | R01, R02, R03 |
| P2-03 idempotency, interruption, costs | `jobs`, `costs` | `continuity/recover` | `continuity-recovery`, `effect-ledger` reuse | R01, R02, R03, R12 |
| P2-04 durable evidence, blind views | `archive`, `views`, `access` | `continuity/archive`, `review-evidence` | `continuity-archive`, `review-context` | R04, R05 |
| P2-05 incremental verification and review | `evidence`, `impact`, `reuse`, `reviews` | `continuity/review-modes` | `review-modes` | R06, R10 |
| P2-06 amendments | `amendments` | `continuity-host` | `continuity-service` | R08 |
| P2-07 generated outputs | `generated` | host check job | `check-runner` | R07 |
| P2-08 delegation, handoff | `delegation`, `instance`, `handoff`, `digest`, `explore-handoff` | `delivery-handoff`, `instance-store` | `handoff-service`, `instance-service` | R08, R09, R11, R12, R13, R16 |
| P2-09 decisions | `decisions`, `tsv` | `continuity/decisions` | `decisions-export`, `native-decisions` | R14, R15 |
| P2-10 matrix | `matrix/*`, Creative assurance | `matrix-host` | `matrix-service`, `matrix-capability`, `check-runner` | R17 to R20, R23 to R26 |
| P2-11 voice | `asks`, `snapshot`, `voice` | `continuity/status` | `continuity-status`, ui | R21, R22 |

## Appendix B. Invariant catalog (Phase 02)

Reserved Phase 01 names are used: `INV-HND-*`, `INV-LAT-*`, `INV-REV-R-*`. Each invariant has a statement, check function, minimal fixture, faulty control and owner (same schema as Phase 01).

- `INV-HND-01..09`: section 7.12.
- `INV-LAT-01` late result never changes current attempt; `-02` one cost per `costKey`; `-03` late result never alters seats, signoff or retry counts; `-04` recovery requires confirmed ownership, no duplicate dispatch and a next action.
- `INV-REV-R-01` isolated opinion never aggregates; `-02` verdict mode and binding must match the requirement; `-03` differential seat sees only its own originals; `-04` replacement seat gets the full blind packet; `-05` open blocker or unchecked closure blocks promotion.
- `INV-EVD-01` exact-only gates reject reused evidence; `-02` reuse needs fingerprints and lifetime; `-03` invalidation retains history.
- `INV-ARC-01` no cleanup before receipt; `-02` originals immutable; `-03` redacted views never reuse signatures.
- `INV-DEC-01` record before action; `-02` one row per event, eventId unique; `-03` rejected or interrupted replacement leaves the old decision effective; `-04` the TSV never changes state or authority.
- `INV-MTX-01` non-applicable means zero matrix effects; `-02` provider fallback only before capture and for eligible reasons; `-03` `matrixRuns` independent of regression counters; `-04` a confirmed failure on a build is never cleared by a same-build retry; `-05` all attempts retained; `-06` unknown or unsigned never passes; `-07` correlation or it is diagnostic only.
- `INV-ASK-01` denominator only from the ask set; `-02` closure derived; `-03` snapshot and askSet identical across surfaces.

## Appendix C. Reason-code starter catalog (closed, versioned)

Continuity: `stale_writer`, `epoch_stale`, `event_conflict`, `report_stale`, `receipt_lost`, `never_started_unproven`, `unknown_outcome`, `merge_unverified`, `authority_revoked`, `authority_unverified`, `recovery_holdback`, `stream_gap`, `ownership_uncertain`, `late_result_historical`, `cost_untrusted`.
Evidence: `subject_mismatch`, `reused_evidence_rejected`, `reuse_disabled`, `reuse_expired`, `fingerprint_missing`, `impact_unknown`, `mode_mismatch`, `closure_unchecked`, `generated_output_missing`, `generated_drift`, `generated_nondeterministic`, `hand_merge_rejected`, `archive_mismatch`, `cleanup_unsafe`, `view_withheld`.
Handoff: `unknown_instance`, `receiver_mismatch`, `freeze_bound_elsewhere`, `reissue_forbidden`, `digest_mismatch`, `legacy_freeze`, `refusal_proof_missing`, `refusal_proof_invalid`, `decision_exists`, `stale_packet`, `ledger_fork`, `credential_field`.
Decisions: `decision_unrecorded`, `authority_unverifiable`, `export_out_of_sync`, `export_edited`.
Matrix: `matrix_not_applicable`, `matrix_hold_pe`, `no_runnable_target`, `matrix_budget_exhausted`, `provider_unavailable`, `fallback_not_eligible`, `capability_lost`, `invalid_correlation`, `diagnostic_only`, `row_omitted`, `attempt_omitted`, `substitution`, `log_edited`, `replayed_old_version`, `unknown_signer`, `invalid_signature`, `author_signed_independent`, `product_failure_confirmed`, `repair_required`.
Voice: `request_count_pending`, `no_requests`, `reconciling`, `author_checks_only`, `snapshot_stale`.
Parity compares these codes; prose is localized per host and per catalog.

## Appendix D. Wire schemas

All encodings use Phase 01 canonical JSON (sorted keys, no insignificant whitespace). Signatures are over `domain + '\n' + canonical JSON` with Ed25519.

**Instance ledger entry** (`polyforge.instance-ledger/1`): `{seq, kind, body, prev, digest, sig}`; `digest = sha256(canonical({seq, kind, body, prev}))`; `sig` over the same bytes. Genesis `instance.created{instanceId, spki, hostKind, nonce, at}`.

**`handoff.frozen` body** and `freezeDigest`: `{handoffId, freezeKey{projectId, deliveryId, sourceInstanceId, writeEpoch, writeRevision}, receivingInstanceId, frozenAuditReceiptDigest}`; `freezeDigest = sha256(canonical(body))`.

**Packet 3** (`polyforge.handoff-packet/3`): section 7.4 field list plus `{schema, issuedAt, sig}`.

**Decision receipt**: `{schema:'polyforge.handoff-decision/1', handoffId, decision, receivingInstanceId, packetDigest, ledgerSeq, ledgerHead, at, sig}`.

**Refusal proof**: section 7.6.

**Matrix row record, manifest, runner and signer contracts**: sections 9.7 and 9.9.

**Decision row**: 21 columns in the order of section 8.2.

**Export sidecar**: section 8.3. **Snapshot**: section 11.1. **Fixture**: section 14.1.

**Continuity event body examples** (`type` → body):
`owner.acquire {contender, expected{epoch, revision}, epoch, revision}`; `job.intent_written {operationId, kind, subject, resources}`; `job.late_result_recorded {operationId, originalAttemptId, usageEventId, resultDigest}`; `cost.recorded {costKey, attemptId, usageEventId, amount, unit, trusted}`; `archive.receipt {archiveId, manifestDigest, runRef, sha}`; `evidence.invalidated {evidenceId, reasonCode, byEventId, scope[]}`; `review.opinion_isolated {opinionId, reason, packetDigest}`; `handoff.cancel_requested {handoffId}`; `decision.approved {decisionId, batchId?, row{…21 columns…}}`; `matrix.applicability_decided {base, candidate, diffDigest, impactMapDigest, decision, affectedSurfaces[]}`; `matrix_job.started {operationId, matrixId, planVersion}`; `ask.registered {askId, requestRef, criteriaRefs[], owner}`.
