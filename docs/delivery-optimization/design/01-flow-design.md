# Technical Design 01 · Scheduling, checks and review

Design for PRD [01 Flow](../01-flow.md) · Draft v0.5 · Status: proposed, no runtime code changed by this document
Applies to: `PolyForge-Stacks` (Stacks, shared definitions and Portable Agent Harness) and `Paperclip-PolyForge-Graph` (Graph, Paperclip Graph Runner)
Audience: Principal Engineers, Lead Engineers, host maintainers, QA

## 0. How to read this document

| Section | Answers |
|---|---|
| 1 | What is decided, in one page |
| 2 | What exists today, grounded in the two checkouts (files, symbols, tests) |
| 3 | Architecture: one pure kernel, two thin host adapters |
| 4 | Versioned Pack and workflow policy, F27 baseline comparator |
| 5 | Shared scheduling contract and deterministic fixtures |
| 6 | Capacity, admission, quota, rate, clocks (P1-01, P1-02) |
| 7 | Dependencies, Waves, worktrees, Lead dispatch, promotion, review binding (P1-03 to P1-05) |
| 8 | Repair time estimation, segmentation, counters (P1-06) |
| 9 | Critical behavior priority (P1-07) |
| 10 | Finding ledger and convergence (P1-08) |
| 11 | Scheduler self-tests, invariants, replay (P1-09) |
| 12 | Host adapters: Portable and Graph |
| 13 | File-by-file change plan, both repositories |
| 14 | Test plan, F01 to F27 |
| 15 | Rollout, rollback, migration |
| 16 | Risks, assumptions, open items, work packages |
| A | Traceability matrix P1-01..P1-09 to modules and tests |

Normative words: **must**, **must not**, **may** carry their usual meaning. Every "must" that restates a PRD rule cites the PRD item (for example `P1-01.2` is rule 2 of section P1-01 in [01-flow.md](../01-flow.md)). Every symbol or path named without "new" exists today and was inspected.

## 1. Decisions in one page

| # | Decision | Why |
|---|---|---|
| D1 | All scheduling semantics live in **one pure, deterministic kernel** at `PolyForge-Stacks/shared/adlc/scheduling/` (no I/O, no clock, no randomness, only `node:crypto` and relative imports). Portable calls it directly. Graph bundles it through the existing trusted-Pack import path (`src/plugin/trusted-pack-adapters.mjs`, `scripts/trusted-pack-imports.mjs`). | "Same ready set, blocks, reservations and next action on both hosts" becomes true by construction. Parity tests then check **adapters**, not two implementations. The distribution scan (`scripts/distribution.mjs`) already forbids anything but `node:` and literal relative imports, which the kernel obeys. |
| D2 | Hosts own only **persistence, atomicity and observation**. State is event-sourced: `(state, event) -> (state', effects)`. Each host commits the new state with compare-and-swap on a revision (Portable: lock plus atomic rename, as in `runtime/engine.mjs` `lock`/`save`; Graph: PostgreSQL row locks in sorted order). | Atomic multi-scope reservation (P1-01.2) needs one commit point per scope set. |
| D3 | Scheduling is **additive and opt-in per project and per pinned run**. Disabled by default. A run records `scheduling = {policyVersion, policyDigest, baselineReportDigest}` at start and never changes it. Legacy admission (`createDispatchAdmission`, `DELIVERY_LIMITS`) stays byte-for-byte when no policy is pinned. | README "Compatibility and non-regression"; pinned old runs. |
| D4 | New workflow versions rather than edits: `implementation@0.2.0` (scheduled build loop) and `implementation-continue@0.1.0` (resume segment). `verification` is **unchanged** in Phase 01. Pack `adlc` goes `1.0.0 -> 1.1.0`. Core gains only an additive capability `delivery-scheduling@^1.0.0` (Graph patch line `0.8.x`). | Published definitions are never edited in place. |
| D5 | **F27 comparator is a release gate and a runtime gate.** `compareBaseline()` in the kernel extracts every obligation (gate, approver, seat, scope, check, evidence, retry limit, stop, exception) from the pinned baseline and from the proposal and proves `target >= baseline` per obligation, failing closed on anything weaker, missing or unprovable. It runs at project enablement, at run start and in CI on both hosts. | README: "Reject missing, weaker or unprovable mappings on either host." |
| D6 | The Lead never launches agents. Lead **requests**, the scheduler **reserves**, the host **starts**, and the host **verifies** that a non-Lead execution produced the receipt. A parent that needs capacity **checkpoints, exits (confirmed), releases, and later reacquires**. | P1-01.3, P1-04, F11. |
| D7 | Candidate promotion is a **per (repository, target branch) serial queue** to the delivery integration branch. It never writes the default branch. The existing G5 `mergeImplementation` path is the only way to main. Internal review binds `(deliveryKey, candidateId, base, sha)` and creates no PR or comment; official PR review is a different binding type that cannot be substituted either way. | P1-04.3, P1-05. |
| D8 | Findings live in **two physically separate stores**: immutable per-seat originals, and a restricted PE ledger. Dispositions have no write path to votes. Convergence is a counter that only defined progress can reset. | P1-08; seat independence. |
| D9 | The scheduler is verified by a **bounded explorer plus real-adapter replay**. Each rule family ships an isolated faulty control that must produce a shortest counterexample. | P1-09, F26. |
| D10 | Three-valued verdicts (`pass`, `fail`, `unknown`) with a monotone combinator are the only way any kernel function combines evidence. Nothing converts `unknown` to `pass`. | "Never ... turn unknown into passed." |

## 2. Grounding: what exists today

### 2.1 PolyForge-Stacks

| Area | Files and symbols inspected | Relevance |
|---|---|---|
| Definitions | `shared/definitions.mjs` (`definitions = [adlc, creative]`), `shared/adlc/index.mjs` (`pack` v`1.0.0`, `graphs`, `policies`, `graphStartRoles`, `runtimeRequirements`, `pack.release.digest`), `shared/workflows.json` (implementation versions `0.1.7`..`0.1.11`, verification `0.1.7`..`0.1.11`), `shared/definitions.lock.json` | Pack versioning, workflow mapping, lock refreshed by `npm run snapshot` only |
| Graphs | `shared/adlc/engineering-graphs.mjs` (`implementation@0.1.7`, `verification@0.1.7`, `small-change@0.2.1`), `shared/adlc/target-technical-graphs.mjs` (`build` -> `leadBuild 0.1.9` -> `buildMilestone 0.1.10` -> `handoffBuild 0.1.11`; nodes `plan-tickets`, `build-tickets`, `ticket-route`, `amendment-request`, `integrate-candidate`, `independent-implementation-review`, `implementation-gate`; `technicalSeats` incl. `council-a/b/c`; `compatibilityVerify 0.1.11` with `review-head`, `security-review`, `verify-head`, `g5`) | Where the scheduled loop plugs in and what the F27 baseline contains |
| Evidence contracts | `shared/adlc/evidence-contracts.mjs` (byte copy of Graph `src/core/evidence-contracts.mjs`; `readyWorkTickets(plan, completedIds)`, `workPlan` cycle and ID validation) synced by `scripts/sync-core.mjs` | Ticket validity and cycle checks are reused, not re-implemented (P1-03) |
| Host API and validators | `shared/adlc/runtime/host-api.mjs` (`createAdlcHostApi`, `candidatePayload`), `shared/adlc/runtime/technical-workflow.mjs` (`technicalValidators`, `reviewPasses`, `checkReviewAxes`, `checkCompatibilityProof`, `checkModernizeBasis`, `checkLeadHandoff`, `mergeEvidenceComplete`, `assessW4ImplementationRisk`), `shared/adlc/review-diversity.mjs` (`selectReviewTeam`), `shared/adlc/product-method-contracts.mjs` (`validateSeatDeclaration`, `resolveSeatOrder`, `checkSeatConstraints`, `adlcProjectConfigSchema`, `assessDeterministicRisk`, `metricDefinitions`, `validateReviewFindings`) | Seats, risk floors, config schema extension point |
| Portable runtime | `runtime/engine.mjs` (`start`, `status`, `next`, `hook`, `nextRoute`, `submit`, `review`, `decide`, `recover`, `startChild`, `collectChild`, `freezeForHandoff`; `lock`, `save`, `checkpointState` with checksum; `harnessExecution()` identity), `runtime/cli.mjs`, `runtime/seats.mjs` (`checkSeat`), `runtime/domain.mjs` (`validateDomain`, `projectContractRun`), `runtime/handoff.mjs`, `runtime/project-path.mjs`, `runtime/review-evidence.mjs` (`reviewPacket`, `validateSelfReviews`) | `next/status/hook` are where "readiness, candidates, waits and host requests" are exposed; no daemon exists |
| Host differences | `shared/targets.mjs` (`differences`, `stopRules`, `coreContracts`, `checks`), `shared/validators.mjs` | New capability rows and the explicit Portable/Graph difference table |
| Build and distribution | `scripts/build.mjs` (`--build`, `--check`, `--snapshot`), `scripts/portable.mjs` (hashes every `runtime/` file), `scripts/distribution.mjs` (`dependencies()` follows literal relative imports, rejects non-`node:` externals), `package.json` (`files`, `test`, `test:portable` explicit list) | New files must be listed in `package.json` `files` and `test:portable` |
| Tests | `test/target-workflow*.test.mjs`, `test/runtime.test.mjs`, `test/portable.test.mjs`, `test/journeys.test.mjs`, `test/distribution.test.mjs`, `test/adlc-stack-integration.test.mjs` | Patterns: node:test, temp project dirs, fixtures |

### 2.2 Paperclip-PolyForge-Graph

| Area | Files and symbols inspected | Relevance |
|---|---|---|
| Delivery limits | `src/core/delivery-limits.mjs`: `DELIVERY_LIMITS` (`parallelAgents 3`, `testDatabases 2`, `fixRounds 3`, `fullRegressions 3`, `implementationCorrections 1`, `runResets 6`, `sliceMs 120m`, `idleMs 30m`, `concurrentRuns 3`, `noProgressRuns 3`, `sourceSnapshots 1`), `DELIVERY_LIMIT_HARD_MAX`, `normalizeDeliveryLimits`, `initDelivery`, `syncDeliveryClock`, `settleDeliveryTransitions`, `consumeDeliveryReset` (`RESET_EVENTS`), `deliveryExpiry`, `deliveryAdmission`, `deliveryCheckLimit`, `recordMilestone` (credits ancestors, dedupes by `[kind,id,version]`), `declaredDeliveryEvent`, `countDeliveryEvent` (`fix_reverify`, `full_regression`, `implementation_correction`, `resource`) | Legacy counters that must keep their meaning (F27, F16, F19) |
| Engine | `src/core/engine.mjs`: `consumeRunReset` (stops run with decision `run_reset_limit`), `#deliveryLimit`, `#recordDeliveryEvent`, `#stopForDeliveryLimit`, milestone hook for `node.deliveryMilestone`, `waiting_child` handling for composed workflows | Hook points for clocks, counters, receipts |
| Admission | `src/plugin/dispatch-admission.mjs` (`createDispatchAdmission(persistence, currentDispatches).prepare(companyId, run) -> {workspace, admit(nodeId, attempt, phase)}`; refusals `deferred_agent_limit`), `src/plugin/store.mjs` (`reconcileDispatchSlots`, `reserveDispatchSlot`), migration `011_dispatch_slots.sql` (`graph_dispatch_slot`, `slot BETWEEN 1 AND 5`, per `delivery_key`) | Only one scope today: per-delivery `parallelAgents` |
| Lifecycle | `src/plugin/dispatch-lifecycle.mjs` (`assessDispatchLifecycle`: host facts, `dependencyReadiness`, `workspaceFinalize`), `src/plugin/dispatch.mjs` (`createDispatch`, `dispatchReady`, `dispatchNode`, `retryNode`, `currentDispatches`, `assertAgentCallback`, effect and assignment ledgers), `src/plugin/dispatch-state.mjs` (`normalizeDispatchState`), `src/plugin/dispatch-control.mjs` (singleflight) | Every entry point must go through one admission |
| Effects | `src/plugin/effect-ledger.mjs` (`graph_external_effect`: `unknown`, `confirmed_success`, `confirmed_failure`), `src/plugin/assignment-ledger.mjs`, `src/host/workspace-lease.mjs` (fences) | Sent/unknown attempts, settle-unknown fencing |
| Seats | `src/plugin/seat-dispatch.mjs` (`createSeatDispatch`; `implementation@0.1.14` `council-a/b/c` handling), `src/plugin/model-seats.mjs` (`planModelSeats`, `seatUnavailable`, `infrastructureFailure` maps 429/5xx/timeouts to fallback), `src/plugin/review-context.mjs` (`isIndependentReview`, `reviewPacket`, `projectReviewRun` blind projection) | Seat wait vs absence, blind packets |
| Checks | `src/host/check-runner.mjs` (`runChecks`, `startChecks`, `readCheckResult`, `requiresHostReconciliation`), [host-check-runner.md](../../../../Paperclip-PolyForge-Graph/docs/host-check-runner.md) | Resource ownership by check handle |
| Implementation host | `src/plugin/adlc-implementation.mjs` (`implementationServices`, `executeImplementationRequests`, merge journal) | Official PR/merge path stays untouched |
| Plans and scripts | `src/core/work-plan.mjs`, `scripts/concurrency-replay.mjs` (`selectReady`, `replayConcurrency`), `scripts/concurrency-pilot.mjs`, `scripts/ticket-ledger.mjs` | Existing virtual-clock replay and ticket observation tooling |
| Settings | `src/plugin/settings.mjs` (`validateSettings` -> `deliveryLimits`), migration `010_delivery_limits.sql`, `ui-settings.jsx`, `ui-data.mjs` | Where project and company limits are validated |
| Trusted Pack bridge | `src/plugin/trusted-pack-adapters.mjs`, `scripts/trusted-pack-imports.mjs` (allow-list `modules`), `scripts/pack-build-source.mjs`, `tests/core/packs-packaging.test.mjs` | How the kernel reaches Graph |
| Tests | `tests/core/delivery-limits.test.mjs`, `tests/core/concurrency-replay.test.mjs`, `tests/core/node-attempt.test.mjs`, `tests/core/engine.test.mjs`, `tests/e2e/dispatch-admission.test.mjs`, `tests/e2e/dispatch-limit.test.mjs`, `tests/plugin/{effect-ledger,assignment-ledger,workspace-lease,model-seats}.test.mjs`; PostgreSQL variants gated by `POLYFORGE_RUN_POSTGRES_TESTS=1` (`tests/helpers/postgres-shadow.mjs`) | Test conventions; `npm test` globs `tests/{core,e2e,plugin}/*.test.mjs` |
| Migrations | `001`..`025` | Next number is `026` |

### 2.3 Discrepancies found while inspecting (must be resolved, not worked around)

| ID | Finding | Consequence in this design |
|---|---|---|
| X1 | Graph `README.md` and `src/plugin/{seat-dispatch,review-context}.mjs` and `tests/plugin/model-seats.test.mjs` refer to ADLC `implementation@0.1.14` with `council-a/b/c` task nodes. The Stacks checkout stops at `implementation@0.1.11` (`shared/workflows.json`); `council-a/b/c` exist only as `technicalSeats`. | The F27 baseline is extracted from the **pinned Pack content actually installed**, never from a version number. If a pinned version is not resolvable in the Pack under test, the comparator returns `unprovable` and rejects. Before Phase 01 release the owners must either land `0.1.12`..`0.1.14` in Stacks or declare them out of the baseline set (open item O1). New version numbers in this document (`0.2.0`) deliberately exceed both. |
| X2 | Graph `DELIVERY_LIMITS.parallelAgents` is **per delivery**; PRD limits are per Wave/project/pool/role. | Delivery becomes one more scope in the admission chain; it keeps its default and hard max (D3, section 6.2). |
| X3 | Graph slot storage is capped at `slot <= 5` (`graph_dispatch_slot`). | Legacy path unchanged. New capacity ledger has no slot ordinal; occupancy is counted. |
| X4 | Portable has no counterpart of `delivery-limits.mjs`. | Portable counters are implemented by the kernel and stored in shared scheduling state (section 12.1); Graph keeps `delivery-limits.mjs` as the system of record for legacy counters and mirrors into the kernel snapshot. |

## 3. Architecture

```
                      PolyForge-Stacks / shared/adlc/scheduling/  (pure kernel, versioned)
   policy.mjs  deps.mjs  ledger.mjs  admission.mjs  quota.mjs  waves.mjs  clocks.mjs
   estimate.mjs  counters.mjs  critical.mjs  findings.mjs  baseline.mjs  explain.mjs
   invariants.mjs  explore.mjs  canonical.mjs  fixtures/  controls/  properties/
                         |                                    |
        runtime/scheduler-host.mjs  (Portable)      src/plugin/capacity-service.mjs (Graph)
        state: .polyforge/local/scheduling/         state: PostgreSQL 026_* tables
        trigger: next/status/hook/schedule CLI       trigger: dispatchReady, retryNode,
        host agent starts via harness                  recovery, child issues, plugin tools
                         |                                    |
                         +----------- parity harness ---------+
                          scripts/scheduling-parity.mjs (both repos)
```

### 3.1 Kernel contract

All kernel functions are pure: same JSON in, same JSON out, key order canonical (`canonical.mjs`, sorted keys, UTF-8, sha256 digests). `now` is always an explicit argument. Randomness (jitter, IDs) is an explicit **recorded event input**, never generated inside the kernel, so replay is exact.

```
reduce(state, event)        -> { state, effects[], audit[] }      // event-sourced transition
planDispatch(snapshot)      -> Decision                           // ready set, blocks, reservations, next action
estimateTimeline(plan,pol)  -> Estimate                           // P1-06
compareBaseline(a, b)       -> BaselineReport                     // F27
evaluateInvariants(state)   -> Violation[]                        // P1-09
explore(spec)               -> ExplorationReport                  // P1-09
```

`Decision` (the object parity tests compare):

```json
{
  "schema": "polyforge.scheduling-decision/1",
  "policyRevision": 7,
  "bindingLimit": { "scope": "wave:wave-07", "key": "maxAgentsPerWave", "value": 1, "source": "waveOverrides" },
  "ready":       [{ "id": "T-A202", "class": "unlocks-dependencies", "readyAt": "e#3" }],
  "dispatched":  [{ "requestId": "r1", "ticketId": "T-A202", "role": "development", "pool": "pool-a",
                    "scopes": ["company", "project:p1", "wave:wave-07", "role:development", "pool:pool-a", "delivery:d1"],
                    "resources": [] }],
  "waits":       [{ "id": "T-I2", "state": "quota-wait", "cause": "pool-frozen", "owner": "scheduler",
                    "release": { "kind": "time-or-probe", "at": "e#9" }, "explain": "..." }],
  "blocks":      [{ "id": "T-I3", "state": "blocked", "cause": "dependency", "by": ["T-I2"], "owner": "pe", "release": { "kind": "event", "event": "ticket.verified:T-I2" } }],
  "reservations":[{ "entryId": "e-1", "state": "reserved", "holds": ["project:p1", "wave:wave-07", "pool:pool-a"] }],
  "nextAction":  { "code": "wait-quota", "owner": "scheduler", "command": "schedule plan", "reason": "pool-frozen" }
}
```

Waits and blocks use exactly the PRD object states: `ready`, `dependency-wait`, `quota-wait`, `resource-wait`, `waiting-for-person`, `running`, `awaiting-integration`, `verified`, `blocked` (section 2 of the PRD). Every wait carries `cause`, `owner`, `release` (P1 section 2).

Reason codes are a closed, versioned catalog in `explain.mjs` (`REASONS`). Hosts map code to localized text; parity compares codes, never prose.

### 3.2 Where hosts differ (and only there)

| Concern | Portable | Graph | Declared in |
|---|---|---|---|
| Persistence and atomicity | files, `O_EXCL` lock, atomic rename, checksum | PostgreSQL transaction, row locks sorted by `scope_key` | `shared/targets.mjs` `differences` |
| Trigger | invocation of `next/status/hook/schedule *` (no daemon). Every invocation runs `reconcile` first | `dispatchReady`, `retryNode`, recovery, plugin tool calls, heartbeat events | targets |
| Starting an agent | emits `hostRequests[]`; the harness starts a separate execution and calls `schedule confirm-start` | plugin creates the child issue, wakes the agent, records effect | targets |
| Execution proof | `harnessExecution()` identity plus isolation evidence (`runtime/seats.mjs`) | `agent_run_id`, heartbeat identity, `graph_dispatch`, effect ledger | targets |
| Quota observation | operator-supplied balance file or none | adapter facts, 429 from `infrastructureFailure` | capability branch in fixtures |
| Missing capability | show reason, impact, next action; serialize development explicitly; keep distinct developers and independent reviewers | wait or block; never fabricate success | PRD "Shared definitions and hosts" |

## 4. Versioned Pack and workflow policy, F27 baseline comparator

### 4.1 What is versioned

| Artifact | Old | New | Notes |
|---|---|---|---|
| Pack `adlc` | `1.0.0` | `1.1.0` | additive: new `policies.deliveryScheduling`, new graphs, new decision rules. `pack.release.digest` changes; old digest stays valid for pinned runs |
| Policy document | none | `policies.deliveryScheduling` = `{ policyVersion: "1", kernel: "1.0.0", defaults, hardBounds, reasonCatalogDigest }` | pinned into every run that enables scheduling |
| Workflow `implementation` | `0.1.11` (latest in Stacks) | `0.2.0` | scheduled build loop (4.3) |
| Workflow `implementation-continue` | none | `0.1.0` | resume segment (8.5) |
| Workflow `verification` | `0.1.11` | unchanged | Phase 01 consumes its official PR review, never replaces it |
| Core capability | none | `delivery-scheduling@^1.0.0` | required by the two new graph versions only (`compatibility.requiredCapabilities`), the same mechanism `verification@0.1.8+` uses for `shadow-review-execution` |
| `shared/workflows.json` | | add `implementation: ["...","0.2.0"]`, new `implementation-continue` entry with skills `engineering-delivery`, `ticket-planning`, `development-loop` | |
| Decision rules | | `scheduling-plan-approval`, `scheduling-amendment`, `finding-disposition` appended to `technicalDecisionRules` | same shape as existing entries; see 4.4 |

### 4.2 Policy object (shared by both hosts)

One schema, validated by the kernel, surfaced in Portable project configuration (extension of `adlcProjectConfigSchema`, new `delivery` property) and in Graph settings (`adlcProjects[projectId].delivery`, validated in `src/plugin/settings.mjs`). Pilot values are the PRD defaults (`PILOT_DEFAULTS`); `HARD_BOUNDS` hold the maximums Graph already enforces plus new ones.

```json
{
  "schema": "polyforge.delivery-policy/1",
  "revision": 7,
  "maxAgentsPerProject": 3, "maxAgentsPerWave": 3, "maxAgentsPerProvider": 2, "maxReviewers": 2,
  "maxDatabaseJobs": 2, "maxFullSuites": 1, "exclusivePerformance": true, "maxTicketsPerWave": 4,
  "maxStartsPerPoolPerMinute": 3, "finishReservePercent": 20,
  "waveOverrides": { "wave-07": { "maxAgentsPerWave": 1 } },
  "paused": false,
  "sealWaitMs": 600000,
  "convergence": { "noImprovementRounds": 2 },
  "legacy": { "parallelAgents": 3, "testDatabases": 2 }
}
```

Pool objects (account administrator authority, outside project policy):

```json
{ "poolId": "acct-main", "aliases": ["claude-a","claude-b"], "maxAgents": 3, "maxStartsPerMinute": 3,
  "shares": [{ "hostId": "h1", "projectId": "p1", "maxAgents": 2, "maxStartsPerMinute": 2 }],
  "localBudget": { "windowMinutes": 300, "maxStarts": 8, "finishReserveStarts": 2 } }
```

Validation rules (kernel `normalizePolicy`, identical on both hosts, all failures are typed `PolicyError` with code):

1. Limits are positive safe integers (P1-01.1). `finishReservePercent` is an integer 0..100; `100` means finishing only (P1-01 Preview). `localBudget` needs positive integer `windowMinutes` and `maxStarts`, integer `finishReserveStarts` in `0..maxStarts` (P1-02).
2. `effective(scope) = min(layers)`: organization/account/host, then project, then Wave override, then run/agent. Layers may only **tighten** (P1-01 intro). A Wave limit above the project limit is stored but reported with `effective = project` and `bindingLimit` naming the source (P1-01.1).
3. `legacy.parallelAgents` (default 3, hard max 5) and `legacy.testDatabases` (default 2, hard max 4) are the Graph delivery limits, always applied as the **delivery** scope and the `testDatabase` resource in addition to the new scopes (X2). Portable matched replays set the same two values.
4. A `waveOverride` expires when the Wave is `closed` (all tickets, reviews, rework and occupancy ended). The kernel computes expiry; the host never deletes it earlier (P1 Preview).
5. A limit of one never waives review (P1-01.1): `validateAgainstApprovals()` compares the minimum reachable concurrency with the approved review obligations and fails the preview if a required seat can never be scheduled (see 6.8).
6. Change authority: `classifyChange(before, after)` returns `lower`, `raise` or `mixed`. `lower`, `pause`, `resume` need the project owner. `raise` needs project settings authority (Graph: `human-owner` role through `validateSettings`; Portable: local owner confirmation via `runtime/harness-confirmation.mjs`, or a signed operator decision). Every accepted change appends an audit event `{actor, before, after, scope, at, policyRevision}` (P1-01.4).
7. Read failure: `resolvePolicy({latestVerified, readError})` uses the last **verifiable** policy (digest chain intact) and takes the stricter of it and any partially readable layer; if validity is uncertain it returns `policy_unverifiable` and the planner admits nothing new (P1-01.4).

### 4.3 `implementation@0.2.0` node changes

Derived from `handoffBuild` (`0.1.11`) in `shared/adlc/target-technical-graphs.mjs` using the same builder helpers (`task`, `gate`, `end`, `graph`). Unchanged nodes keep IDs, roles, review settings and `independentOf` constraints verbatim.

| Node | Change |
|---|---|
| `plan-tickets` (lead-engineer) | `produces` gains `scheduling_plan`: waves, membership, per-ticket `reads`/`writes`/`resources`/`risk`/`criticalBehavior` (P1-07), per-phase minute estimates, checks and retry allowance, requested segment boundaries. Purpose appends: "Declare Waves of at most `maxTicketsPerWave`; keep inseparable groups together; list dependency edges with reasons and constraint type (implementation, integration, write conflict, resource)." |
| **`schedule-gate`** (new decision, role `principal-engineer`, decisionType `scheduling-plan-approval`, outcomes `approve`/`rework`/`infeasible`, `reworkTarget: plan-tickets`, `maxReworks: 2`, `requiredInputs: ['technical_tickets','scheduling_plan']`) | Runs `estimateTimeline()` and `compareBaseline()` as evidence. `infeasible` is mandatory when any estimate is not strictly below its limit or any baseline mapping is not `equal`/`stronger` (P1-06, F27) |
| `schedule-infeasible` (new end, output `scheduling_replan_required`) | Reached on `infeasible`; no dispatch has occurred |
| `build-tickets` (lead-engineer) | Purpose replaced: "Request development, evidence, rework and integration work through the scheduler. Never create child issues or start agents. Checkpoint and end your execution when the scheduler asks you to wait. Submit `completion_ledger` only when every planned ticket appears exactly once with a promotion receipt." Produces `completion_ledger` (unchanged kind) with new row fields `candidateId`, `promotionReceipt`, `executionId`, `criticalBehaviorProof` |
| `ticket-route` | Outcomes `integrate`, `amend`, plus **`segment`** (validated by `validateSegmentBoundary`, 8.5) leading to new end `segment-complete` (output `segment_checkpoint`) |
| `integrate-candidate`, `independent-implementation-review`, `implementation-gate`, `amendment-request` + return nodes | unchanged; the full Epic ledger and gates stay (P1-04 "Only a complete ledger reaches the existing ticket-route") |
| run inputs | `requiredRunInputs` adds `delivery_scheduling: { policyVersion, baselineRef }` |
| `compatibility` | `requiredCapabilities: { 'delivery-scheduling': '^1.0.0' }` |

`implementation-continue@0.1.0` is a short graph: `resume-checkpoint` (lead-engineer task verifying `segment_resume`) -> `build-tickets` -> `ticket-route` -> same tail. It carries **no new approval node**: approvals, ledger, counters and idle time come from the pinned delivery (8.5). Alternative considered: conditional start inside `implementation@0.2.0`. Rejected: Core has a single static `start`, and replaying `inspect-spike` and `plan-tickets` per segment would burn the very agent time this program removes.

### 4.4 Decision rules (no weakening of authority)

| decisionType | allowedRoles | kinds | requiresHuman | Evidence |
|---|---|---|---|---|
| `scheduling-plan-approval` | `principal-engineer`, `product-owner`, `cpo` (same set as `technical-routing`) | agent or human per project mode | as `technical-routing` per mode | `scheduling_plan`, estimate report digest, baseline report digest |
| `scheduling-amendment` (segment boundary, extra candidate regressions, extra repair reserve) | **exactly the role and kind that recorded the original approval** (kernel `amendmentAuthority(approval)`) | same | as original | amendment diff, new estimate, usage so far |
| `finding-disposition` | per disposition (10.3): technical deferral `principal-engineer`, `cto-caio`; product deferral `product-owner`, `cpo`; rejection needs an independent confirmer who is not in the author/integrator set | human or agent as the original gate demands | deferral: yes in `manual`; no change for modes already allowing agents on `technical-routing` | finding refs, counterevidence |

Rules for human gates G1 to G5 are not edited. The comparator (4.5) proves this per run.

### 4.5 F27 baseline comparator (`baseline.mjs`)

**Purpose.** Before a project enables scheduling, before each run starts under a scheduling policy, and in CI, prove that every obligation of the pinned baseline maps to an equal or stronger obligation in the proposed workflow, plan and policy, on both hosts.

**Obligation model.** `extractObligations({ pack, graphId, graphVersion, plan, projectConfig, deliveryLimits })` returns a canonical list. Each obligation is `{ id, kind, subject, params, source }` with:

| kind | Extracted from | Strength order (target must be >=) |
|---|---|---|
| `human-gate` | gate nodes with `decisionType`, `role`, matching `decisionRules` (`requiresHuman`, `allowedKinds`, `allowedRoles`), G1 admission (`graphStartRoles`, `backlog_held` stop rule), G2..G5 | `requiresHuman` true >= false; `allowedRoles` target subset of baseline; kinds target subset |
| `diversity` (D3) | `technicalSeats`, `policies.reviewDiversity`, node `seat` declarations, `independentOf`, `selectReviewTeam` constraints | `minSeats` >=; `distinctVendor` true >= false; `judgeVendorNotIn` superset; `onUnavailable: block` >= `wait` >= none; `waitDeadlineMs` <= |
| `ticket-review` | per ticket or interaction: seats count, blind isolation, scope (`ticket` vs `candidate`), timing (before candidate review), early focused review triggers (permissions, concurrent transactions, money, idempotency, irreversible migrations, ledgers, tenant isolation) | scope `ticket` >= `candidate`; `candidate` may replace `ticket` **only if** the baseline obligation carries `groupable: true` derived from "where the approved baseline already permits that scope"; seats >=; triggers superset |
| `full-regression` | `deliveryCheck.kind === 'full_regression'`, `regressionCheck`, `fullRegressions` limit | target runs the same check ID on the frozen combined SHA; `limit` <= |
| `receipt` | exact-version binding (`pr_head`, candidate SHA, artifact `id+version`, `refKey`) | binding fields superset; "latest" never stronger than "exact version" |
| `retry-limit` | `maxReworks`, `reworkTarget`, `maxSelfReviews`, `fixRounds`, `fullRegressions`, `implementationCorrections`, `runResets`, `noProgressRuns`, `concurrentRuns`, ticket and Wave return caps | numeric target <= baseline |
| `stop` | `stopRules`, delivery stops (`slice_time_limit`, `idle_progress_limit`, `run_reset_limit`, `no_progress_run_limit`), escalate-at-deadline rules | target superset |
| `exception` | exception paths (`verification-exception`, `acceptance-proof` human-owner exception) | target set subset of baseline (no new waiver) |
| `check`/`evidence` | node `produces`, `requiredInputs`, `outputContract`, `deliveryContract`, verification plan | superset by `(kind, version/digest)` |
| `trigger`/`approver`/`scope` | `graphStartRoles`, review scope, acceptance IDs | subset/superset as above |

**Migration input** (the "mapping" a proposer supplies, which the comparator **does not trust**, it only uses it to locate the counterpart):

```json
{ "baseline": { "pack": "adlc@1.0.0", "graph": "implementation@0.1.11", "planDigest": "sha256:..." },
  "proposal": { "pack": "adlc@1.1.0", "graph": "implementation@0.2.0", "policy": "deliveryScheduling@1", "plan": "sha256:..." },
  "mappings": [ { "baseline": "ticket-review:T-I2:seats3", "target": "ticket-review:T-I2:seats3", "claim": "equal" } ] }
```

**Algorithm.**

1. Extract baseline and proposal obligations independently from the Pack snapshots and plans. If either pinned version or plan digest cannot be resolved, emit one `unprovable` finding and reject.
2. Index proposal obligations by canonical subject key `(kind, subject)`. For each baseline obligation find the counterpart via `mappings[]` **and** verify the counterpart's extracted parameters. Unmapped, mapped to nothing, or mapped with a `claim` the extracted parameters do not support: `missing`, `weaker` or `unprovable` respectively.
3. Compare with the strength order above. Verdict per obligation: `equal`, `stronger`, `weaker`, `missing`, `unprovable`.
4. Reject if **any** verdict is not `equal`/`stronger`. The report is `{ status, findings[], baselineDigest, proposalDigest, comparatorVersion, reportDigest }`.
5. An eligible new grouped plan (candidate review where the baseline permits it) must still contain an independent candidate-review obligation (three independent seats, blind, exact SHA, internal binding). Absence of that obligation is `missing` (F27 final sentence).
6. Counting rules: old events keep `rulesVersion: 1` semantics (see 8.4). `compareBaseline` additionally checks that the proposal's counter definitions never relabel a legacy `runResets`, correction or regression event (`counterRelabel` finding).

**Enforcement points.**

| Where | Portable | Graph |
|---|---|---|
| Project enable | `schedule preview --enable` (CLI) | settings validation (`validateSettings`) calls the kernel through the trusted adapter; refuses to persist `delivery.enabled=true` on `reject` |
| Run start | `start` in `runtime/engine.mjs` when graph is `implementation@0.2.0` or `implementation-continue@0.1.0` or `inputs.delivery_scheduling` is set; stores `baselineReportDigest` in the checkpoint | `engine.startRun` pre-check (additive, capability-gated); stores the report digest on the run |
| Plan approval | `schedule-gate` evidence | same |
| CI | `test/scheduling-baseline.test.mjs` runs the comparator over a **baseline corpus** (`scheduling/fixtures/baselines/*.json`: one entry per historical implementation/verification version and a plan with per-ticket three-seat sign-off) | `tests/core/scheduling-baseline.test.mjs` runs the same corpus through the bundled kernel |

The comparator never edits anything; it cannot approve. A `stronger` result is information, not a waiver.

**Fail-closed rule for new baseline sources.** When a Pack ships a new obligation kind the comparator does not know, extraction yields kind `unknown:<name>` and every proposal lacking an identical counterpart is `unprovable`.

## 5. Shared scheduling contract and deterministic fixtures

### 5.1 Inputs

`planDispatch(snapshot)` takes one canonical snapshot. Hosts build it; they never add scheduling logic of their own.

```
snapshot = {
  schema, now,                         // now is a host-supplied ISO string
  policy,                              // effective policy incl. revision, waveOverrides, paused
  pools[], shares[],                   // pool health, windows, partitions
  capabilities,                        // { quotaReadable, nestedIntercept, sharedCounters, checkRunner, ... }
  delivery,                            // deliveryKey, goal/acceptance digests, approvals, segment info
  tickets[], edges[], amendments[],    // validated by readyWorkTickets semantics (acyclic, known IDs)
  waves[], candidates[],               // membership, sealed revisions, review state
  ledger[],                            // occupancy entries (all states)
  requests[],                          // dispatch requests incl. resume and retries
  counters, clocks, findingState,      // sections 8, 10
  cycle                                // monotone scheduling cycle number
}
```

Every host input that is not a fact the host can prove is carried as `unknown`, not omitted. The kernel distinguishes absent from unknown (D10).

### 5.2 Events (the only way state changes)

`reduce(state, event)` accepts a closed set (`EVENT_TYPES`), each with a required `eventId` for idempotency (a second event with the same ID and the same digest is a no-op; with a different digest it is rejected as `event_conflict`):

| Group | Events |
|---|---|
| Policy | `policy.set`, `policy.lowered`, `policy.paused`, `policy.resumed`, `policy.read_failed` |
| Tickets | `ticket.ready_observed`, `ticket.dependency_amended`, `ticket.evidence_checked`, `ticket.returned`, `ticket.verified` |
| Requests and ledger | `request.queued`, `request.cancelled`, `entry.reserved`, `entry.sent`, `entry.started`, `entry.exit_confirmed`, `entry.never_started_proved`, `entry.cancel_requested`, `entry.unknown`, `entry.settle_unknown`, `entry.termination_proof`, `entry.released` |
| Pools | `pool.start_recorded`, `pool.rate_limited`(429, optional `retryAt`), `pool.probe_result`, `pool.balance_observed`, `pool.exhausted`, `pool.reset_observed`, `pool.history_gap`, `pool.history_backfilled` |
| Waves and candidates | `wave.sealed`, `candidate.checked`, `candidate.review_verdict`, `candidate.promoted`, `candidate.returned`, `candidate.retired` |
| Clocks | `clock.wait_opened`, `clock.wait_closed`, `clock.progress` |
| Counters | `counter.charge` (with `chargeKey` and `category`) |
| Findings | `finding.archived`, `finding.linked`, `finding.disposition`, `finding.closure`, `convergence.round_completed`, `convergence.resumed` |
| Lifecycle | `host.restarted`, `cycle.advanced` |

Effects returned by `reduce` are instructions to the host (`persist`, `emit-host-request`, `invalidate-write-rights`, `stop-run`, `notify-owner`), never calls. Audit entries are append-only records produced alongside.

### 5.3 Deterministic fixture format

Location: `PolyForge-Stacks/shared/adlc/scheduling/fixtures/F01.json` ... `F27.json`, plus `baselines/` and `invariants/`. Fixtures are plain JSON. They are the only authority for expected results; neither host may carry private expected values.

```json
{
  "schema": "polyforge.scheduling-fixture/1",
  "id": "F13",
  "prd": ["P1-02"],
  "pins": { "kernel": "1.0.0", "policy": "deliveryScheduling@1", "reasons": "sha256:..." },
  "capabilities": { "quotaReadable": false, "nestedIntercept": true, "sharedCounters": true },
  "initial": { "policy": {}, "pools": [], "tickets": [], "edges": [], "waves": [], "ledger": [] },
  "steps": [
    { "at": "2026-01-01T00:00:00Z", "event": { "type": "request.queued", "...": "..." },
      "expect": { "decision": { "ready": [], "dispatched": [], "waits": [], "blocks": [], "reservations": [], "nextAction": {} },
                  "invariants": "ok", "counters": {} } },
    { "restart": true }
  ],
  "branches": [ { "when": { "quotaReadable": true }, "stepsDelta": [] } ],
  "controls": [ { "id": "faulty-release-twice", "mustFailAt": 6 } ]
}
```

- `at` values are fixed; the harness feeds them as `now`. Time never comes from the wall clock.
- `restart: true` makes each host discard process memory and reload from persisted state (Portable: new process; Graph: new service instance over the same database) before the next step.
- `branches` express **explicit capability branches** (README release contract 1). A branch can only change expectations tied to a declared capability, never to a host name. The harness rejects a fixture whose branch condition names `portable` or `graph`.
- `controls` are faulty reducer variants (section 11.4) that the same fixture must fail.

### 5.4 Normalization and comparison

`normalizeForCompare(trace)` removes everything the README allows hosts to differ on and nothing more:

1. Absolute paths, worktree locations and host-local IDs map to ordinals by first appearance (`entry#1`, `exec#2`, `issue#3`).
2. Timestamps map to the step index of the event that produced them (`e#4`), except durations, which are compared exactly in milliseconds.
3. `prose` fields are dropped; `reasonCode`, `cause`, `owner`, `release`, `nextAction.code` are kept.
4. Arrays that the contract defines as sets (`ready`, `waits`, `blocks`) are sorted by `(rank, readyAt, id)`; arrays the contract defines as sequences (`reservations` in admission order, `audit`) are not.

Comparison is `deepStrictEqual` on normalized `Decision`, ledger projection (`state`, `holds`, `releaseCount`), counters, clocks and audit event types. Any difference fails unless the fixture declares a capability branch covering it.

### 5.5 Parity harness

`scripts/scheduling-parity.mjs` exists in both repositories (same file, Stacks is the source, Graph carries a pinned copy verified by byte-compare in a test, the pattern `scripts/sync-core.mjs` already uses). For each fixture and each of three **runners** it produces a trace:

| Runner | What executes |
|---|---|
| `reference` | the kernel only, in memory |
| `portable` | `runtime/scheduler-host.mjs` against a temporary project directory; for restart steps a fresh `node` child process; for concurrency steps N child processes racing the file lock |
| `graph` | `src/plugin/capacity-service.mjs` over an in-memory persistence double (always) and over PostgreSQL when `POLYFORGE_RUN_POSTGRES_TESTS=1` (pattern of `tests/e2e/dispatch-admission.test.mjs`); concurrency steps use `Promise.all` with a barrier |

The harness asserts `reference == portable == graph` after normalization and writes one **result record** per host per scenario:

```json
{ "scenario": "F13", "stacksCommit": "...", "definitionDigest": "sha256:...",
  "host": "portable", "hostBuild": "release digest | graph commit + storage version",
  "capabilities": {}, "observed": "pass|fail", "rawEvidence": "path-or-hash", "normalizedTraceDigest": "sha256:..." }
```

These are exactly the README release-contract "two results per scenario" records. `scripts/scheduling-release-record.mjs` (Stacks) aggregates 27 x 2 records plus the mismatch list into `docs/delivery-optimization/evidence/phase-01-<date>.json`, which QA compares and PE resolves. Missing proof, a mismatch or a bypass keeps the pilot disabled.

### 5.6 Fixture catalog

| Fixture | Content |
|---|---|
| `F01`..`F27` | one per PRD acceptance row (section 14 gives events and assertions) |
| `baselines/*.json` | each historical Pack/graph version of `implementation` and `verification` as a baseline obligation set; a plan with per-ticket three-seat sign-off; plans with grouped candidate review; negative proposals (candidate-only review, missing approver, weaker retry cap, new waiver) |
| `invariants/INV-*.json` | property specs for section 11 |
| `controls/*.mjs` | faulty reducers (section 11.4) |
| `preview-example.json` | the PRD Preview: two healthy pools, Wave 06 developers 2 of 4, Wave 07 reviewer 1 of 3, four waiting with reasons |

## 6. Capacity, admission, quota and clocks (P1-01, P1-02)

### 6.1 Scope chain and request model

A request is a unit of agent or resource work the scheduler may start:

```json
{ "requestId": "...", "idempotencyKey": "...", "deliveryKey": "...", "projectId": "...", "waveId": "wave-07|null",
  "ticketId": "T-A202|null", "candidateId": "c-3|null",
  "role": "planning|development|rework|integration|evidence|review|lead-resume",
  "class": "blocking-repair|signoff|unlocks-dependencies|other-ready",
  "pools": ["acct-main"], "seat": "council-a|null",
  "resources": [{ "kind": "databaseJob", "mode": "shared" }, { "kind": "fullSuite", "mode": "shared" }, { "kind": "performance", "mode": "exclusive" }],
  "readyAt": "...", "origin": "lead|graph|retry|recovery|nested|batch" }
```

`origin` does not change admission. A retry, a batch element, a nested request and a recovery attempt are all requests that must reserve capacity (P1-01.2 "Batch calls and new Waves cannot evade limits").

For a request, `scopesFor(request)` returns the ordered chain that must all have room:

```
organization/host share -> company -> project -> wave (if any) -> delivery -> role-class -> pool (+ project's share of the pool) -> resources[]
```

| Scope | Limit | Counts |
|---|---|---|
| organization / account / host | stricter external limits (config, never raised by a project) | all entries |
| project | `maxAgentsPerProject` | all entries of the project, all Waves, Epics, coordinators and runs (P1-01 table) |
| wave | `maxAgentsPerWave` (with override) | unsealed tickets, development, review, integration, evidence, rework, nested (P1-01 table) |
| delivery | `legacy.parallelAgents` | entries with that `deliveryKey`, legacy and new |
| role-class | `maxReviewers` for `review`; none for others | **ceiling inside the project cap, not a partition** (PRD Preview: "Do not allocate the project maximum per role") |
| provider (project share of pool) | `maxAgentsPerProvider`, min with the pool share | entries bound to that pool, combining aliases |
| pool | pool `maxAgents`, `maxStartsPerMinute` | entries across projects and hosts that share the pool |
| resource | `maxDatabaseJobs`, `maxFullSuites`, `exclusivePerformance`, `legacy.testDatabases` | holds |

Only deterministic coordinators that do no model work are exempt (P1-01.3): a request kind `coordinator` is accepted by the kernel only with `modelWork: false` and a non-empty `deterministicProof` string; otherwise it is an ordinary request. Planning, Lead and integration agents are ordinary requests.

### 6.2 Ledger states and the counting rule

```
queued --reserve--> reserved --sent--> starting --started--> running
   |                    |                  |                    |
   | (no slot held)     +--never_started_proved-->----+          +--exit_confirmed--> exited
   |                                                  |          +--cancel_requested--> cancel-pending
   |                                                  v                                    |
   |                                              released <-- settled-verified <----------+
   |                                                  ^
   +--cancelled (no slot ever held)                   +-- termination_proof (after settled-abandoned)
unknown (any sent+ entry without ack) --reconcile--> running|exited|settled-abandoned
```

- **Occupying states**: `reserved`, `sent`, `starting`, `running`, `cancel-pending`, `unknown`, `settled-abandoned` (until proof). `queued` consumes nothing (P1-01.2).
- **Release once** (`INV-CAP-03`): `release(entry, cause)` sets `releasedAt` and `releaseCause` on first call; later calls with the same `(entryId, cause)` are no-ops that return the first receipt; later calls with another cause are `duplicate_release_rejected` and audited. Causes accepted: `exit_confirmed`, `never_started_proved`, `settled_verified`, `termination_proof`. No timeout is a cause.
- **Reconcile before retry** (P1-01.2): `planDispatch` refuses any retry for `(ticket, role, attempt)` while an entry with the same key is in `sent`, `starting`, `cancel-pending` or `unknown`; it emits `next: reconcile`.
- **Graph mapping**: `reserved` ~ a `graph_dispatch` row in `claimed`/`issued` plus capacity entry; `sent` ~ `graph_external_effect.outcome = unknown`; `running` ~ `agent_run_id` present (`normalizeDispatchState` = `started`/`dispatched`); `exited` ~ `dispatchExecutionFinished`. **Portable mapping**: entry file state advanced by `schedule confirm-start|confirm-exit` and by reconcile on every invocation.

### 6.3 Admission algorithm (`planDispatch`)

Deterministic, single pass over a canonical order, all-or-nothing per request:

1. **Gate**: if `policy.paused`, `policy_unverifiable`, share unassigned for this host, or the writer lease is not held, return no admissions with reason code; never an exception.
2. **Eligibility** per request (not capacity): dependencies satisfied (section 7.1), pre-review evidence pass for `review` requests (section 9), pinned seats resolvable (D3 diversity evaluated **before** availability, P1-02 "Clocks and reviewer availability"), baseline report `accept`, no open reconcile on the same key. Ineligible requests become `blocks`/`waits` with cause and owner and never count as skipped for aging.
3. **Order** eligible requests by `priorityKey` (6.4).
4. **Try** each request in order against a **working copy** of occupancy: for every scope in `scopesFor(request)`, require `occupied(scope) < effective(scope)` (strict, so a cap of 2 with 4 active admits nothing until the count is 1; at 1 it admits one), `poolAdmission` (6.7) permits a start, and every resource is grantable (exclusive holders exclude all; a database suite requires both `databaseJob` and `fullSuite`). If any scope fails, **no scope of that request is taken**, the request gets the most binding failure as `bindingLimit`, and scanning continues with the next request (backfill past unavailable resources, P1-01.5).
5. **Coupled groups**: requests carrying the same `groupId` are admitted together or not at all; at the finish reserve (6.7) a group that cannot be fully admitted holds all members.
6. **Emit** `reservations` in admission order; compute `waits` and `blocks` for the rest; compute `nextAction` (6.3.1).

The host commits `entry.reserved` events atomically (12). Between plan and commit another coordinator may have changed state: the commit carries `expectedRevision`; on mismatch the host re-reads and re-plans. The kernel is a pure function so re-planning is cheap and deterministic. The CAS and the strict `<` check make `INV-CAP-01` true even if two coordinators plan the same snapshot (F01, F03, F12).

#### 6.3.1 Next action vocabulary (closed set)

`dispatch`, `confirm-start`, `wait-capacity`, `wait-quota`, `wait-cooldown`, `wait-resource`, `wait-dependency`, `wait-human`, `wait-seat`, `seal-candidate`, `run-checks`, `request-review`, `promote`, `return-to-owner`, `reconcile`, `checkpoint-parent`, `resume-parent`, `replan`, `stop`. `nextAction` is chosen as: first reservation emitted ? `confirm-start` : highest-priority wait's cause ? its action : first block's owner action.

### 6.4 Priority, fairness, aging (P1-01.5)

`priorityKey(request) = (agedRank, classRank, readyAtMs, ticketId, requestId)` ascending:

| classRank | class |
|---|---|
| 0 | `blocking-repair`, `signoff` (final reviewer requests, candidate promotion work) |
| 1 | `unlocks-dependencies` (ticket on at least one other ticket's blocker list) |
| 2 | `other-ready` |

`agedRank = 0` when the request has been **eligible and skipped for two scheduling cycles** (`skips >= 2`), else `1`. A cycle is one `planDispatch` pass persisted as `cycle`. `skips` increments only when the request was eligible and lost for capacity or resource reasons while a lower-ranked or equal request was admitted. An aged request still competes inside its class order, so aging cannot reorder two blocking repairs. Final reviewers cannot be starved: `signoff` is always rank 0 and, when a candidate is `awaiting-final-review` and a scope has exactly one free unit, the kernel sets that unit aside (`holdback`) against new `other-ready` development until the review request is admitted or becomes ineligible (`INV-QUE-01`, `INV-QUE-02`).

Bounded progress claim (`INV-QUE-02`): given continued scheduling and eventual availability of every resource a head request needs, the head is admitted within `K = (number of requests ranked ahead) + 2` cycles. The explorer checks this with fairness assumption "after a release, a `cycle.advanced` event follows".

### 6.5 Reductions, drains, increases (P1-01.4)

- `policy.lowered` never produces a stop effect. The kernel marks scopes `draining` while `occupied > effective`; `draining` scopes admit nothing; the PRD example (four active, cap two) admits one only after the count falls to one.
- Increases are queued: a raised limit takes effect at the next `cycle.advanced`, never retroactively inside a plan already emitted.
- `waveOverrides` can only lower; expiry is evaluated each cycle (`waveClosed()`), and expiry never releases entries.
- A paused policy admits nothing but does not cancel running work. Resuming needs only the project owner.
- Audit: every change produces `{actor, scope, before, after, at, policyRevision}`; preview (`previewPolicy`) returns effects on active and queued work and the next dispatch without persisting.

### 6.6 Pools, shares, legacy occupancy, lost attempts (P1-01.6, shared accounts)

- **Pool identity**: an account administrator assigns `poolId` across aliases, projects and hosts. Portable keeps pool state in shared host state outside worktrees (`${POLYFORGE_HOME:-~/.polyforge}/pools/<poolId>.json`, same family as `~/.polyforge/confirmations`). Graph keeps pools in instance-level tables (no company foreign key). Project values `maxAgentsPerProvider` and `maxStartsPerPoolPerMinute` only tighten the pool.
- **Counters shared or partitioned**: if all hosts of a project can use one counter store, `sharedCounters = true`. If not, the administrator partitions into non-overlapping `shares`; `validateShares(pool, shares)` requires `sum(share.maxAgents) <= pool.maxAgents`, `sum(share.maxStartsPerMinute) <= pool.maxStartsPerMinute`, and the same for the rolling budget. A host with no share cannot dispatch (`share_unassigned`). Visibility into unmanaged external usage is never claimed; the explanation says `unmanaged-usage-not-observed`.
- **Legacy occupancy**: `importLegacyOccupancy(entries)` deduplicates by **execution ID** first, attempt key second. Graph supplies `graph_dispatch` rows and `graph_dispatch_slot` keys via the existing `reconcileDispatchSlots` call; Portable supplies pending assignments from run checkpoints (`state.assignments[node].session`). Enablement requires `legacyDispatchers: drained` or `{ isolated: { maxAgents } }` so that ongoing uncontrolled starts cannot exceed capacity. A snapshot alone is rejected (`legacy_snapshot_insufficient`).
- **Lost attempts** (F17): an entry whose host lookup fails goes to `unknown` and keeps capacity. Project-owner operation `settle-unknown(entryId, evidence)` requires `lastHeartbeat`, `processChecks[]`, `revocationProof`, `workspaceIsolationProof`, `residualCostRisk`. It atomically: bumps the workspace fence (Graph `graph_workspace_lease.fence`; Portable lease file fence) to invalidate write, sign-off and merge rights; marks `settled-abandoned`; keeps capacity **frozen**. Release happens once, on `termination_proof` from the independent host administrator (or `never_started_proved`). Late results are written to `quarantine` and cannot write, sign or merge. A redo needs a newly authorized request. No timeout or verbal assurance releases capacity.

### 6.7 Rate limits and five-hour quota (P1-02)

`quota.mjs` owns a **pool state machine**, one per pool, driven only by events:

```
open --429--> frozen{until|unknown}
frozen --(retryAt reached | jittered backoff elapsed)--> probing(1)
probing --probe ok--> ramping(step) --each success--> ... --ceiling--> open
probing --probe 429--> frozen (attempt n+1, max 3 single probes, then manual-recovery)
any --exhausted{resetAt|unknown}--> exhausted --reset_observed--> probing(1)
```

1. **Rate**: a rolling 60 s window over `startLog` (includes retries and probes). Admit only if `count(now-60s, now] < min(pool, project share, policy.maxStartsPerPoolPerMinute)` (default 3). Request-level rate limits (one start issuing many requests) are tracked separately as `requestRate` observations and only ever **reduce** concurrency; they never raise it.
2. **429**: `pool.rate_limited` freezes new starts in that pool immediately. `retryAt` from the provider wins. Otherwise backoff `1, 2, 4` minutes, each scaled by `1 + jitter` where `jitter in [0, 0.25]` is a **recorded input** (`event.jitter`) chosen by the host from its own random source. Replay therefore reproduces exactly. At most three single probes, then `manual-recovery`. Running work is retained, never cancelled by a freeze.
3. **Exhaustion**: `pool.exhausted{resetAt}` waits for `resetAt`. With `resetAt = null` the explanation is `reset-unknown`; the kernel never infers five hours from the error (`INV-QUO-05`).
4. **Balance**: `pool.balance_observed{source, unit, value, total, resetAt, observedAt, ttlMs}` yields `known`, `stale`, `missing` or `conflicting` (two sources disagreeing beyond a tolerance, default 0). Anything but `known` is `unknown`.
5. **Finish reserve**: with known balance, `remainingPercent = 100 * value / total`. A `new-development` request (roles `development`, `planning`, `rework` beyond approved allowance, and **missing members of coupled groups**) is admitted only if `remainingPercent > finishReservePercent` and `estimatedCost <= value - reserveUnits`. A `finishing` request (`evidence`, `integration`, `review`/`signoff`, `blocking-repair`, `lead-resume`, work already underway) needs only `estimatedCost <= value` ("require sufficient estimated balance and capacity even for finishing work"). `finishReservePercent = 100` admits finishing only. Estimate basis: `max(policy.costEstimate[class], p90 of last N settled attempts)`, recorded with the decision; no estimate means the balance is treated as `unknown`.
6. **Unknown balance**: `maxConcurrentPerPool = 1` indefinitely unless a `localBudget` is configured. Priority order still holds, so a ready sign-off takes the single slot before new development (F05).
7. **Local rolling budget** `{windowMinutes, maxStarts, finishReserveStarts}` (e.g. 300/8/2): persisted per pool across projects and restarts, reserved atomically with the capacity reservation, counted at dispatch. `startsInWindow = count(startLog within window)`. New development needs `startsInWindow < maxStarts - finishReserveStarts` (after six starts: finishing only); finishing needs `startsInWindow < maxStarts` (at eight: wait for the oldest start to expire, `nextEligibleAt`). **History gaps**: `pool.history_gap{from}` records that starts before `from` are unknown; until `pool.history_backfilled` covers the gap or the gap ages out of the window, **no starts** are admitted (suspended). Backfill sources are host-provided (`graph_dispatch.created_at`; Portable run checkpoints and dispatch log). The budget is labelled `local-estimate` in all explanations and never claims to be provider truth. With a local budget the concurrency ceiling rises to the applicable limits (F13).
8. **Official plus local**: both apply; the stricter wins. **Known exhaustion overrides any estimate** (`INV-QUO-01`).
9. **Cooldown recovery**: after the freeze interval, exactly **one** probe pool-wide is allowed (`probing(1)`); the probe is a real request, consumes start and window budget, and its success raises concurrency one step to `2`, then `3`, up to the effective ceiling. Throttling alone charges **no** business retry and no `runResets` (`counter.charge` rejects `cause: throttle`, `INV-QUO-04`).
10. **Independent pools** proceed within authorization. A frozen pool never silently remaps a seat to another pool or model: only the existing ordered, pinned `fallback` of the seat profile (`resolveSeatOrder`, `planModelSeats`) may choose another candidate, subject to D3 (`INV` in section 11). The pool freeze is reported as `quota-wait` on the affected seat.

### 6.8 Resources: databases, suites, performance, commands, agents

- `resource` holds are separate from agent entries. A database suite holds one `databaseJob` and the single `fullSuite`; `reserveResources` is atomic over the set (F12 "no partial suite and database reservation"). `exclusivePerformance` reserves the `performance` pool exclusively; unrelated development proceeds because development needs no `performance` hold.
- **Commands use execution resources only**: a check that runs through the host check runner (`runChecks`/`startChecks`) is a `check` request with `role: evidence` and `agent: false`. It holds resources but no agent, project or Wave slot.
- **Return the agent before queuing additional requirements**: a developer who needs a resource not yet held must finish or checkpoint; the agent entry is released on confirmed exit, then the resource request is queued with `requiresAgentOnGrant: false` (the check runs as a command) or as a `resume` request if an agent is needed to read the result.
- **Independent checks retain resources after agent exit**: the check handle (Graph: `startChecks` manifest, `readCheckResult`; Portable: recorded check manifest) owns the hold. Release is on `settled_verified` of that handle. A manifest still `running` after restart returns `requiresHostReconciliation` and keeps the hold (matches [host-check-runner.md](../../../../Paperclip-PolyForge-Graph/docs/host-check-runner.md)).
- **Review feasibility with limit 1** (P1-01.1): `minimumReachableConcurrency(policy)` is computed against the approved plan: a baseline obligation requiring three independent seats with `maxReviewers = 1` is feasible sequentially, so the preview passes with a warning `sequential-review`; `maxAgentsPerProject = 1` with a Lead that cannot exit (no checkpoint support) is infeasible (`lead-cannot-yield`) and the preview fails.

### 6.9 Clocks and reviewer availability (P1-02 last section)

**Controlled wait.** `clock.wait_opened{waitId, reason, from}` / `clock.wait_closed{waitId, to}` with `reason` in `capacity`, `resource`, `cooldown`, `quota`, `dependency:<cause>`, `human-hold`, `seat-queue`. The kernel keeps `waits[]` as persisted intervals with the next check time.

- **Pause rule**: `sliceMs` and `idleMs` (defaults 120 and 30 minutes) are paused **only** while every unfinished path is in a controlled wait and no entry is `running`, `sent`, `starting`, `cancel-pending` or `unknown`. Dependency waits are classified by cause: a dependency wait whose upstream is itself running or unknown does not pause. Execution time, unknown attempts and unexplained stalls count normally.
- **Overlap**: `mergeIntervals()` unions waits; time is deducted once (`INV-CLK-01`). Reconstruction on restart folds the persisted intervals; open intervals extend to `now` and are closed by `host.restarted` with the same `waitId` (no new wait, no loss).
- **Wall time** always includes waits (`wallMs`). Human holds, authorization expiry, stops and execution timeouts are never paused by a controlled wait.
- **Pure waits** create no failed run and reset no progress (no `noProgressRuns` increment: `settleDeliveryTransitions` is told the run had a controlled wait).
- **Graph integration**: `deliveryClock` gains `waits: [{id, reason, from, to?}]` and `pausedMs`; `elapsed()` subtracts `pausedMs` from `activeMs`; `syncDeliveryClock(run, ticking, at)` receives `ticking = isClockTicking(state, run) && !allPathsInControlledWait(state, run)`. Legacy runs have no `waits` field; behavior is identical (`clock.waits ??= []`).
- **Reviewer availability** (D3 before availability): `seatAvailability(seat, pool, waits)` returns `{ eligible, present, blockedBy }`. A queued or cooling pool leaves the seat **preserved**: it does not consume the 15-minute absence allowance (`seats[].waitDeadlineMs = 900000` for council seats) and does not trigger fallback. Only genuine absence (no eligible agent bound or reachable, observed as `seat_absent`) starts the absence clock or permits a policy-approved fallback. `absenceElapsed = (now - firstAbsentAt) - overlap(controlledWaits, [firstAbsentAt, now])`; escalate at the original deadline. Graph change: `seatUnavailable(declaration, firstWaitAt, now)` in `src/plugin/model-seats.mjs` gains an optional `excludedMs` argument; `createSeatDispatch` computes it from the delivery's controlled-wait intervals when the plan failed only because of capacity or cooldown, and records a `model-seat-unavailable` decision with `cause: absence|capacity|cooldown` (F14).
- **Progress receipts**: versioned, deduplicated within the delivery, credited to waiting ancestors through the existing `recordMilestone(run, nodeId, artifacts, at, delivery, ancestors)`. Receipt keys: `["first-check", ticketId]`, `["promotion", candidateId]`, `["verified-repair", scopeKey, round]` where `scopeKey` is the responsible ticket or the combined `waveId`; the same repair counts once across levels (`INV-CLK-03`). Only these refresh idle time. Returns, heartbeats, test starts, self-reports, repeated uploads and redispatch do not. Reaching either limit stops the delivery; segmentation (8.5) cannot undo it.

### 6.10 Nested dispatch and unmanaged work

`capabilities.nestedIntercept = false` disables nested dispatch: requests with `origin: nested` become `waits` with `cause: nested-unmanaged` and are routed to a **controlled manual queue** (`manualQueue[]`, visible, owner = project owner) instead of starting. The preview lists unmanaged calls it cannot count. Local controls never claim to guarantee provider quota (`explain: local-controls-only`).

## 7. Dependencies, Waves, worktrees, Lead dispatch, promotion, review binding (P1-03 to P1-05)

### 7.1 Ready set and constraints (`deps.mjs`, P1-03)

- **Validity**: `deps.validatePlan(plan)` delegates to `readyWorkTickets` / `workPlan` semantics already shared by both repositories (`shared/adlc/evidence-contracts.mjs` = `src/core/evidence-contracts.mjs`): known IDs, unique IDs, acyclic. The kernel never re-implements the cycle check; it imports the synced module, so a Core change flows through `scripts/sync-core.mjs`.
- **Two edge families** resolved separately (P1-03): legacy `blockers` (hard edges, preserved until amended) and technical `blockedBy` (typed). Conflicts between them go to PE as `blocks[].owner = "pe"`. A missing legacy field never releases an edge (matches the Graph companion text).
- **Typed constraints**:

| Constraint | Kernel rule |
|---|---|
| `implementation-prerequisite` | ready only after the upstream gate success **and** an accessible version (`ticket.verified` or `candidate.promoted` per declared gate) |
| `integration-prerequisite` | development may start against `frozenInterface{ref, digest}`; the ticket is not `integrable` until the actual upstream is promoted; integration re-verifies against the real upstream |
| `write-conflict` | tickets whose `writes` overlap (normalized, case-folded, prefix overlap, the same rule as `selectReady` in `scripts/concurrency-replay.mjs`) are serialized by owner; for shared files the plan must name `boundaries` and a `combinedCheck`, otherwise serialize |
| `resource-conflict` | development proceeds, **checks** queue for resources |

- **Preflight** (`preflightGaps(contracts, observations)`): pinned contracts against tables, fields, migrations, interfaces, events, permissions, toolchains and external capabilities; a shared gap is grouped by baseline into **one blocker** naming affected Epics, owner and recovery check; inaccessible dependencies are `unverified`; independent offline work (for example rendering) continues during storage outages (F09). Recheck is mandatory before release: the blocker's `release` is `{ kind: "recheck", check }`, not time.
- **Recompute triggers**: planning, completion, amendment, resource release, failure and recovery are events; `planDispatch` recomputes from scratch each time (pure, cheap).
- **Amendments**: an edge change is an `amendment` object `{ edge, from: {legacy, technical}, to, reason, evidence, authority, effectiveVersion }`. Disjoint paths alone never remove an edge; the proposal is `scope + comparison cases`, and only an authorized machine-readable amendment (decision type `scheduling-amendment`) changes the effective graph. Old and new edges are retained with authority and effective version (PRD section 2). An unauthorized amendment leaves the old chain in force (F06 negative branch).
- **Early-start opportunities** (`earlyStarts(plan)`): the preview lists tickets that could start earlier with the evidence, never applying them.

### 7.2 Ticket worktrees and evidence (P1-04.1)

- One **worktree and commit series per ticket**, recorded in the ticket ledger as `{ ticketId, worktree, base, scope, redCommit, implCommit, selfReview, acceptanceMap }`.
- **Portable**: worktree root `<commonRoot>/.polyforge/local/worktrees/<deliveryKey>/<ticketId>`, created by the harness; the scheduler records path, base SHA and a content fence in the entry. **Graph**: workspace via `src/host/workspace-lease.mjs` (`resolveWorkspaceIdentity`, lease with `fence`) and `workspace-admission.mjs` (`checkPinnedWorkspacePolicy`, `admitDeclaredWorkspaceWrite`); each ticket entry binds one lease. `workspace` admission stays a prerequisite of capacity admission (the existing order in `createDispatchAdmission.admit`).
- **Shared counters live outside worktrees** (P1-01.6): Portable resolves `commonRoot` with `git rev-parse --git-common-dir` (parent of the common dir) and falls back to `projectPath(project)` when not a Git repository. Existing run directories (`<project>/.polyforge/local/runs`) are untouched.
- Focused checks per ticket: unit, static, direct-caller tests. Transactions, permissions, concurrency and database constraints require **real integration evidence**; the check kind `integration` cannot be satisfied by a mock (the kernel verifies `evidence.kind` and the check runner's executable, not business meaning). Stricter contracts win.

### 7.3 Waves and candidates (P1-04.3)

States for a ticket: `planned` -> `ready` -> `dispatched` -> `developed` -> `checked` (first successful evidence check) -> `sealed(candidateId)` -> `verified` -> `promoted`; side exits `returned`, `blocked`.

- **Wave** `{ waveId, members[], maxTickets, createdBy, approvedAt, status: open|draining|closed }`. Membership is assigned before dispatch, is part of the approved `scheduling_plan` digest, and changes only through `scheduling-amendment`. A Wave that cannot fit `maxTicketsPerWave` because of an inseparable group is `replan` (never silently split).
- **Candidate** `{ candidateId, waveId, members[], base, sha, predecessorId|null, revision, status, createdAt }`. Sealing is **append-only**: a sealed candidate is never extended; a revision is a new `candidateId` with `predecessorId` set. All subsets, reviews and rework share the **original Wave allowance**; moving a ticket to another Wave requires authorization and a drain, and usage carries forward (`carryUsage`).
- **Seal triggers**: capacity pressure, a downstream unlock, no more eligible additions, or the project wait limit (`sealWaitMs`, suggested 10 minutes). Never split a coupled group: `groupId` members seal together or the seal request is `blocked: coupled-incomplete`.
- **Checks on the frozen combined SHA**: full regression, cross-ticket acceptance, registry/interface/client checks. Sensitive timing tests are queued separately (`resources: [performance]`). Results classify as `bad-environment`, `defect` or `missing-proof` (never one blob), failures are preserved, and threshold changes are audited with `{reason, authority, result}`.
- **Council only after checks pass**: the `request-review` action is a gate (INV-REV-01 for critical-behavior evidence, INV-REV-06 for check status).
- **Promotion** only with current signoff and unchanged base (7.6). Rebuild and reverify on SHA or base change; update the ticket ledger; release dependencies; Epic acceptance needs the full TDD plan, cross-Wave acceptance, current main alignment and independent implementation review (unchanged `implementation-gate` path).

### 7.4 Lead dispatch and non-Lead execution verification (P1-04, F11)

**Protocol.**

1. The Lead calls a **request interface**: Portable `schedule request --run ID --data FILE`; Graph `graph-command` with `schedule.request` (extension of the existing `graph-command` tool in `src/plugin/worker.mjs`, schema in `src/plugin/manifest.mjs`). Payload: `{ idempotencyKey, items: [{ ticketId, role, groupId? }], resumeToken? }`.
2. The scheduler enqueues requests (`request.queued`). The Lead receives `{ queued, reserved, waits, nextAction }`. **No direct child-issue dispatch**: in Graph the plugin is the only creator of child issues under the build node (it records an effect `operationId` prefix `unit:`); in Portable the Lead has no tool that starts an agent, and the harness acts only on `hostRequests[]`.
3. When a request reserves, the host starts a separate execution (Graph: create child issue with title `[ticketId] ...`, bind assignee, wake; Portable: harness opens a separate execution with isolation evidence) and confirms with `entry.sent` / `entry.started`.
4. **Verification of non-Lead execution** (`verifyUnitExecution`): a unit receipt is accepted only if (a) a reservation with the same `entryId` exists and was `started`, (b) the executing agent ID differs from the Lead's, (c) the execution ID is the host-observed identity of that reservation (Graph: `graph_dispatch.agent_run_id`; Portable: `harnessExecution()` plus session), (d) for review seats the existing independence rules (`independentOf`, `selectReviewTeam`, `checkSeat` / `planModelSeats`) hold. Any ledger row citing an execution without a reservation is rejected `unmanaged_execution`; the attempted launch is audited and the result is quarantined (F11 "bypass rejected").
5. Graph still verifies non-Lead developer receipts at `completion_ledger` submission: the validator (extension of `technicalValidators` for `completion_ledger`) cross-checks each `executionId` against the reservation table through `host.verifyUnitExecution`; a ledger cannot self-attest.

### 7.5 Waiting parent release and resume (P1-01.3, F11)

```
Lead running (entry L, role lead) --checkpoint{token, ledgerDigest, pendingRequests}--> checkpointed
   --host confirms exit--> exit_confirmed --> release(L) once --> children admitted (capacity free)
   ... children verified / need integration ...
scheduler enqueues resume request R{role: lead-resume, class: blocking-repair?no: signoff-or-unlocks, token}
   --admitted like any request--> Lead resumes from the checkpoint and reads the ledger and receipts
```

- A parent that needs capacity for a child **checkpoints and ends before the child starts**. The slot is released **only** after confirmed exit (never on the checkpoint call alone). On resume it **reacquires** through normal admission; resume requests are `class: unlocks-dependencies` unless integration is the last unmet item (then `signoff`), so resumes cannot starve behind new development.
- With project cap 1 and two tickets this yields sequential completion with peak occupancy 1 (F11). The Graph `deliveryClock` treats the interval between parent exit and resume as a **controlled wait** only if every path is in controlled wait with nothing running (6.9); a running child keeps the clock ticking.
- Checkpoint validity: `checkpoint.ledgerDigest` must equal the current ledger digest at resume (`checkpoint_stale` otherwise), preventing a stale parent from resuming against changed state. The checkpoint is stored in scheduling state, not in a Core node attempt, so Core's attempt model (`nodeAttemptNumber`, `activeDispatchAttempt`) is unchanged.
- Graph keeps the `build-tickets` task's dispatch row in place while the parent is `checkpointed`; `createDispatchAdmission` treats a `checkpointed` parent as **not occupying** after `exit_confirmed` and as **reserved for resume** by virtue of the pending resume request (it owns no slot but owns its place in the queue).

### 7.6 Ordered branch promotion (P1-04.3, F15)

- Queue key `(repositoryId, targetBranch)`. Each queue is a strictly ordered list by `(requestedAt, candidateId)`. Different queues proceed independently ("independent branches can deliver early").
- **Sealing serialization**: while a candidate of a queue is in `sealed`, `checking`, `reviewing` or `promotable`, the next candidate of that queue may be built but **cannot seal against a base that its predecessor will change**; practical rule: `candidate.base` must equal the queue's current promoted tip at seal time, and the queue head takes the latest base. A candidate behind the head waits as `awaiting-predecessor` (state `awaiting-integration`).
- **Return/retire**: a returned candidate is `retired` (immutable, kept for audit) and a repaired revision is requeued with a **new** `candidateId` and a fresh position keyed by the new request time. The next candidate takes the base after the predecessor is promoted or returned.
- **No duplicate promotion**: `promotionKey = sha256(candidateId, sha, targetBranch, base)`. The host records it before acting (Graph: `beginEffect(db, companyId, 'promote:'+key, ...)` in `src/plugin/effect-ledger.mjs`; Portable: `O_EXCL` file `promotion/<repo>/<branch>/<key>`). Recovery of stopped or lost work replays the key: `confirmed_success` is reused, `unknown` forces reconciliation, never a second promotion (`INV-PRM-01`).
- **Promotion target**: the delivery integration branch (`delivery/<deliveryKey>/integration`, created from the pinned base). It does not write the default branch; the existing G5 `mergeImplementation` path (`src/plugin/adlc-implementation.mjs`, `executeImplementationRequests`) remains the only route to main. (Assumption A3.)
- Integration order follows dependency order; conflicts return to the source ticket owners; generated outputs are regenerated centrally by the integrator in the candidate worktree, recorded as a distinct commit, so reviewers can separate them.
- **Promotable** means all of: pre-review evidence pass, regression on the exact SHA passed, `canPromote(candidate)` (10.4), `base` equals the queue's promoted tip, signoff `sha` equals candidate `sha`, policy revision unchanged since approval (`INV-APR-01`). Base or SHA movement during review produces `candidate.invalidated{cause}`, keeps the failed candidate as evidence, blocks promotion and names the scope; an old signoff never approves a new SHA (F08).

### 7.7 Internal review binding versus official PR review (P1-05)

```
ReviewBinding =
  | { kind: "internal",    deliveryKey, candidateId, base, sha, round, seat }
  | { kind: "official-pr", repository, pullNumber, headSha, round, seat }   // existing verification path
```

- `bindingDigest = sha256(canonical(binding))`. A verdict, finding, closure confirmation or recheck carries the `bindingDigest` it was produced under. Validators in `technical-workflow.mjs` (`reviewPasses`, `mergeEvidenceComplete`) and the new `findings.mjs` reject a verdict whose binding kind is wrong for the consuming gate. An internal verdict can never satisfy `pr_reviews` for `verification@0.1.11`, `implementation_review` for `implementation-gate`, or G5 evidence; an official PR review can never promote a candidate (`INV-REV-07`).
- Internal review **creates no PR and posts no comments**: Portable writes the review packet and verdicts under scheduling state; Graph creates independent reviewer issues (existing seat dispatch) whose results are stored in the finding stores, not posted to GitHub. The official PR path (`review-head`, council on the PR, GitHub App publisher described in the Graph README "PolyForge Juries") is untouched.
- **Fresh review per new candidate** (Phase 01): `reviewReuse` is `forbidden` in this phase. Phase 02 may allow restricted reuse (P2); the binding digest already supports it by keying on `candidateId`+`sha`.
- **Seats**: per ordinary candidate where the baseline permits grouping, three independent blind reviews on the same frozen change, contract, acceptance list and technical evidence; per-ticket three-seat review is kept before candidate review for tickets whose baseline obligation requires it (permissions, concurrent transactions, money, idempotency, irreversible migrations, ledgers, tenant isolation; unknown risk resolved first by PE). Each seat returns per-ticket `pass|rework|unverifiable` plus a combined verdict; missing seats, versions or ticket decisions block. Graph reuses `createSeatDispatch`, `planModelSeats`, `isIndependentReview`, `projectReviewRun`; Portable reuses `checkSeat`. Author assessments and other opinions are withheld until each initial verdict is archived (`review-context.mjs` blind projection; same rule added to Portable `reviewPacket`).
- Blockers map to `{ ticketOrInteraction, acceptanceId, reproduction, owner }`; only the affected scope is repaired; unrelated subsets are rebuilt and reverified when a candidate splits (new `candidateId`s, fresh review).

## 8. Repair time estimation, segmentation, counters (P1-06)

### 8.1 Estimator (`estimate.mjs`)

```
estimateTimeline(plan, policy, { reserve, limits }) -> {
  feasible, segments[], milestones[], activeMinutes, maxGapMinutes,
  limits: { sliceMs, idleMs, hardMaxSliceMs, hardMaxIdleMs },
  headroom: { sliceMinutes, idleMinutes }, assumptions[], warnings[], needsReplan[],
  plannedUsage, retryAllowance, remainingCounts, firstExpectedLimit
}
```

Algorithm (all inputs explicit and pinned in the plan digest):

1. **Concurrency** `C = min(maxAgentsPerWave(effective), maxAgentsPerProject, provider/pool share, DAG width of the Wave, ticket count)`. Review concurrency `Rv = min(maxReviewers, seats)`.
2. **Development schedule**: list-schedule tickets on `C` machines in priority order honoring edges, write conflicts and resource locks; each ticket has `devMinutes` (time to its first successful evidence check). Emit milestone `first-check(ticketId)` at each ticket finish.
3. **Candidate pipeline** after the last ticket of the candidate: `integrationMinutes` (integrate, full regression, cross-ticket checks), `reviewMinutes * ceil(seats / Rv)` (sequential when `Rv < seats`), `promotionMinutes`. Milestone `promotion(candidateId)`.
4. **Approved repair reserve** (`plan.repairReserve = [{ scope, serial, returnAfterMinutes, repairMinutes, verifyMinutes, rebuildMinutes, reviewMinutes, verification: { scheduled, receiptWithinMinutes } }]`): inserted serially in the **slowest approved combination**: repeated returns, candidate rebuilds, retests, review. A repair adds milestone `verified-repair(scope, round)` **only if** `verification.scheduled` is true (independent verification of the repair is on the schedule) **and** a timely receipt is planned (`receiptWithinMinutes` fits before the next milestone); otherwise no milestone is credited.
5. `activeMinutes` = end of last event in the segment. `maxGapMinutes` = max difference between consecutive credited milestones, starting from the segment start (time 0 counts as the first reference).
6. **Feasibility** (slice and idle limits are pinned in the plan digest: default 120 and 30 minutes, hard maximum 240 and 60): `activeMinutes < sliceMs` **and** `maxGapMinutes < idleMs` (strictly below, both). Required limits that exceed hard maxima (`240` and `60` minutes) are `needsReplan`. Minimal suggested limits are reported (`suggest.slice = next multiple of 5 above active`, `suggest.idle = next multiple of 5 above gap`, clipped to hard max) so the preview can say "120/45 fits".
7. **Permissible rounds versus reserves**: limits like one developer return per ticket and two combined returns per Wave are **permissions**; only entries in `repairReserve` are **reserved time**. `reworkAdmission(counters, reserve)` refuses an unreserved repair until a `scheduling-amendment` adds reserve ("Amend before unreserved rework").
8. **Warn before approval**: `plannedUsage` computes candidate starts needed = planned candidates + approved extras; if `budget.candidateRegressions < needed` the preview warns (F16 "only five candidate starts budgeted").

Worked results the kernel must reproduce exactly (they are fixtures F18, F20, F21, F22):

| Case | Milestones (min) | Active | Max gap | Result |
|---|---|---:|---:|---|
| F18 one at a time, 5 Waves of 4, ticket 15, then 20 | per Wave 15,30,45,60,80 | 80 per segment, 400 total | 20 | 5 approved 80-minute segments (each < 120); idle 30 not reached; Epic acceptance separate; a real 30-minute idle stops the delivery even after restart |
| F20 one reserved repair | 60, 95 (verified repair), 115 | 115 | 35 | `120/45` fits, `120/30` fails; without early proof gap 55 so e.g. `120/60`; a duplicate proof receipt grants no extra milestone |
| F21 two combined repairs | 60, 95, 130, 150 | 150 | 35 | `180/45` fits; without early proof gap 90 exceeds hard max 60, `needsReplan` |
| F22 first Wave promoted at 80; lower cap makes Wave 2 need 80 more | 80, then 80 more = 160 > 120 | | | requires an approved split before unstarted Wave 2; usage preserved; empty, unauthorized or mid-Wave segments rejected |

### 8.2 Re-estimation triggers

Before approval; on regrouping; before rework; on a lower limit; on unknown quota; on elapsed-time drift. `planDispatch` calls `estimateTimeline(planRemaining, policy, { elapsed, lastProgress })` with the remaining work so the result reflects actual state.

### 8.3 On lower limit or unknown quota (P1-06 last paragraph)

1. Admission tightens immediately (6.5).
2. `reestimate()` recalculates with elapsed time, last progress and remaining work.
3. If feasible: continue. If not: `stop-dispatch` for **unstarted** Waves, emit `replan` with the shortest authorized fix: an added boundary **before an unstarted Wave** by the original authority (`amendmentAuthority`).
4. The kernel rejects: splitting an in-flight Wave (`segment_mid_wave`), adding an empty segment (`segment_empty`), resetting clocks retroactively (`clock_retroactive`), a boundary without the original authority (`segment_unauthorized`). Existing timers and stops still apply.

### 8.4 Counters (`counters.mjs`)

| Counter | Rule (PRD) | Kernel representation | Graph system of record | Portable |
|---|---|---|---|---|
| `candidateRegressions` | allowance = planned candidates + approved extras; splits, failed reruns, changed SHAs consume | `{ allowance, charged: { chargeKey: {candidateId, sha, startId} } }` | new `delivery.scheduling.candidateRegressions`, stored in scheduling state | scheduling state |
| `epicRegressions` | planned Epics + retries | same shape | same | same |
| `fullRegressions` (formal) | existing default 3, max 5; `fullRegressions` in `delivery-limits.mjs` | **not duplicated**: kernel reads it | `delivery.fullRegressions` via `countDeliveryEvent({kind:'full_regression'})` | mirrored counter with identical rule |
| `matrixRuns` | Phase 02; Phase 01 schema reserves the key, charges nothing | `{ phase: 2 }` | n/a | n/a |
| `ticketReturns`, `waveReturns` | pilot max 1 per ticket, 2 combined per Wave; source change also debits responsible tickets; Epic follows `implementation-gate` | `{ perTicket, perWave }` | scheduling state; Epic stays `maxReworks` on the gate | scheduling state |
| `implementationCorrections` | per delivery and `agentId` across tickets and segments, default 1, max 2; only explicit host/graph corrections | existing `delivery.corrections[agentId]` | `countDeliveryEvent({kind:'implementation_correction'})` | mirrored |
| `runResets` | actual graph resets, manual retries, invalidation resets, once each across the **linked chain**; stricter of graph and delivery cap (default 6); last allowed reset can complete; next is rejected and stops the run with `run_reset_limit` and blocks continuations | `{ chainRoot, count, eventIds }` | `consumeDeliveryReset` plus chain aggregation (8.4.2) | mirrored counter |

Rules common to all:

- **Charge once per actual start**: `charge({ category, chargeKey })` is idempotent on `chargeKey = sha256(deliveryKey, category, startId, sha?)`. Notifications, retries of the same notification and replays do not charge twice (`INV-CNT-01`).
- **Own category, no cross-credit, no old-SHA substitution**: a regression execution charges only its own category and only against the SHA it ran on (`INV-CNT-03`).
- **Throttle never charges** business counters or `runResets` (`INV-QUO-04`).
- **Rules version**: each counter bucket stores `rulesVersion`. Events recorded under pinned legacy runs keep `rulesVersion: 1` and are counted by the old code paths (`RESET_EVENTS`, audit-derived `resetCount`). New local scheduler actions emit event types that are **not** in `RESET_EVENTS` and not `implementation_correction`; `classifyEvent()` is exhaustive and returns the categories to charge. A new local action therefore cannot relabel a legacy reset, correction or regression (`counterRelabel` check in the baseline comparator).

#### 8.4.1 Local repair vs correction vs reset (F19)

| Event | Charges |
|---|---|
| local repair of a ticket (`ticket.returned` then verified) | `ticketReturns`, `waveReturns`; **not** `implementationCorrections`, **not** `runResets` |
| explicit `implementation_correction` from host or graph | `implementationCorrections[agentId]`; plus ticket/wave return if it is also a return ("charge both if applicable") |
| `rework.started`, `work.rework_requested`, `node.retry_requested`, `evidence.invalidated` | `runResets` (once per event ID) |
| segment boundary, normal progression | none |

Expected F19: one agent repairs seven different tickets across five Waves: `runResets` remaining 6, `implementationCorrections` remaining 1. Six graph resets then a seventh: seventh rejected, run stops with `run_reset_limit`, continuations blocked. A second explicit correction stops the delivery (`implementation_correction_limit`), matching `countDeliveryEvent` and `#recordDeliveryEvent`.

#### 8.4.2 Linked chain for `runResets` (Graph)

`src/core/delivery-limits.mjs` change: `consumeDeliveryReset(state, run)` computes `count = max(run.resetCount ?? auditDerived, chain.count)` where `chain = delivery.resetChains[run.chainRoot ?? run.id]`; on allowed reset it adds the event ID to `chain.eventIds` (set semantics, once each) and updates `run.resetCount` and `chain.count`. A rejected reset marks `delivery.resetChains[root].stopped = 'run_reset_limit'`; `initDelivery` throws `Run reset limit reached for linked chain` for any new run whose `segment_resume.chainRoot` is stopped. Runs without `chainRoot` behave exactly as today. PE notification never resumes or relabels (no code path accepts such an event).

### 8.5 Segments and checkpoints

- A **development segment** is one run of `implementation@0.2.0` (first) or `implementation-continue@0.1.0` (subsequent) under one `deliveryKey`. It must start with at least one **unpromoted** Wave.
- **Normal completion** at a Wave boundary (`ticket-route` outcome `segment`) is allowed only if `validateSegmentBoundary(state)`: all Waves of the segment `promoted`; no active, unknown or unsettled entries or effects; no stop applies (`delivery.status === 'active'`, no `delivery_limit` decision, no reset-chain stop); the boundary was in the approved plan or added by the original authority before the unstarted Wave.
- **Resume** `checkSegmentResume(resume, delivery)`: same `deliveryKey`, goal and acceptance digests, verification plan digest (these are already pinned by `initDelivery`'s `delivery.boundary`), ledger digest, remaining quota, counters, **idle time** (`delivery.unproductiveActiveMs` already carries), approvals. Only `sliceMs` restarts: the new run gets `deliveryClock.activeMs = 0` and `lastProgressActiveMs = -delivery.unproductiveActiveMs`, exactly what `initDelivery` already does for additional runs.
- Epic gates are completed in the last segment or in a planned acceptance segment (a segment whose Waves list is empty **and** whose plan marks `acceptance: true` is the only permitted "empty" segment).
- Real idle of 30 minutes stops the delivery under defaults even across restart (`deliveryExpiry` -> `idle_progress_limit`); segmentation never undoes a stop (F18).

## 9. Prioritizing the behavior that must not break (P1-07)

### 9.1 Data

Part of `scheduling_plan` per ticket (PE authority):

```json
{ "ticketId": "T-I2", "risk": "high",
  "criticalBehavior": {
    "acceptanceId": "BDD-14", "outcome": "A customer cannot be charged twice for one order.",
    "affected": { "kind": "caller", "ref": "checkout.submit" },
    "callerPaths": [ { "id": "p1", "symbol": "OrderService.pay" }, { "id": "p2", "symbol": "RetryWorker.run" } ],
    "check": { "id": "chk-pay-once", "expectedFailureCause": "duplicate ledger row" },
    "negativeControl": { "ref": "nc-pay-twice" }
  } }
```

- `validateCriticalBehavior(ticket)`: `outcome` is a single sentence (one terminal punctuation, <= 240 chars), `acceptanceId` exists in the approved acceptance list, `check` and (`negativeControl` or approved `exclusion`) present. **High risk requires it**; elsewhere an omitted block needs `exclusion: { reason, approvedBy }` (P1-07 "justify exclusions"). `risk` comes from PE and may never be below the deterministic floor (`assessDeterministicRisk`, `riskRules` in project config); `unknown` risk blocks sealing until PE resolves it (P1-05 "Resolve unknown risk first").
- **Delivery-level priority**: `deliveryPriority = { ticketId, behaviorRef }`, exactly one, pinned in the plan digest, included in the final report (Phase 02 formats it).
- **Compatibility reassessment**: after `integrate-candidate` the Lead attaches the riskProbe result for the **actual PR diff** using the existing `checkModernizeBasis` / `checkCompatibilityProof` (re-exported by `trusted-pack-adapters.mjs`); the result is recorded beside the priority and never replaces other criteria (all other acceptance criteria remain required).

### 9.2 Pre-review evidence check (`critical.mjs`, gate before seat reservation)

`checkPreReview({ ticket, candidate, evidence, runnerResults })` returns, per `callerPath` and per behavior, one of `ok`, `missing`, `skipped`, `invalid`, `inapplicable`, `unverified`, each with `reason` and `owner`:

1. **Coverage**: every `callerPath` has at least one check mapped to the `acceptanceId`.
2. **Test identity**: `{file, name, contentDigest}` of the test equals the committed test at the candidate; frozen red tests unchanged (`runtime/frozen-red-tests.mjs` `verifyFrozenRedTests` in Portable; the equivalent worktree hook proof for Graph).
3. **Expected failure cause**: the red result's failure signature equals `expectedFailureCause`; an environment error is `invalid`, not `ok`.
4. **Real result**: exit code, run ID and manifest come from the host check runner (`readCheckResult`), not from an agent's text.
5. **Candidate binding**: green is bound to the candidate SHA; red is bound to `redCommit`.
6. **Readable evidence**: the artifact digest resolves and is non-empty.

Rules:

- `request-review` is **not eligible** (`planDispatch` step 2) for a candidate unless every ticket of it has `preReview.status = pass` for every critical behavior (**no seat reservation before evidence**, `INV-REV-01`). The failing path is reported at once (F23: I2 has one of two caller paths proven; the missing path is named; A202 continues; all criteria remain required).
- **Evidence gap** (`missing`, `skipped`, `invalid`) returns to the owner for **completion**; **product failure** (a check ran validly and fails) returns for **repair**; **environment unavailable** is `unverified` and only the affected work waits.
- Each **actual return** to a developer, including a request for missing evidence, charges `ticketReturns` and `waveReturns` once. `returnId = sha256(ticketId, candidateRevisionId, sorted(gapIds))`; a repeated notice with the same `returnId` is not a second return.
- Automation never decides business correctness: reviewers still judge semantics. The check proves presence, identity, cause, binding and readability only.

## 10. Finding dispositions and convergence (P1-08)

### 10.1 Two stores, two projections

| Store | Contents | Mutability | Who can read |
|---|---|---|---|
| **Originals** (`findings.original`) | `{ findingId, seat, round, candidateId, sha, bindingDigest, severity, blocking, scope, reproduction, text, digest }` | append-only, no update path (Graph: trigger rejects UPDATE/DELETE; Portable: `O_EXCL` per-record file) | the originating seat (own findings only), PE, review lead |
| **Restricted ledger** (`findings.restricted`) | `{ canonicalId, links[{findingId, relation: duplicate\|merged\|related}], mergedSeverity (max), combinedScope, dispositions[] }` | append-only events | PE and the independent review lead; **never** an active reviewer, including through links, reports or exports |
| **Votes** (`votes`) | `{ seat, round, candidateId, sha, ticketVerdicts[], combined }` | written only by that seat's own verdict submission | everyone with review authority |

`findingId = sha256(seat, round, candidateId, ordinal)`. No module that writes dispositions imports the votes module (enforced by a source-level test and by `INV-REV-02`: any sequence of disposition events leaves `votes` deep-equal).

`projectForReviewer(seat, state)` is a whitelist projection: it returns only that seat's originals, the objective evidence for its own rechecks, and nothing from the restricted ledger. `projectForPe(state)` returns both. A property test generates random ledgers and asserts that no reviewer projection contains any canonical ID, link, merged severity or foreign finding (`INV-REV-03`).

### 10.2 First verdicts and reconciliation

After **all independent first verdicts are archived** (`all(seats).firstVerdictArchivedAt`), PE reconciles criteria, scope and reproductions. Automated similarity may produce **suggestions** (`suggestLinks`) that are inert: they have no write path to dispositions or links. A disposition needs `owner`, `reason`, `verifiableEvidence`, `authority` (kernel `applyDisposition` returns `rejected: unsupported` otherwise; F24).

### 10.3 Dispositions (`findings.mjs`)

| Disposition | Preconditions enforced |
|---|---|
| `accepted` / `fixed` | ticket assigned, repair plan; closure needs fix commit, repeatable check, **independent confirmation** (confirmer not in author/integrator set) |
| `rejected` | counterevidence; independent confirmation outside development and integration; **the issuing seat reconsiders and explicitly passes the exact version** (a vote by that seat on the candidate `sha`); a replacement candidate follows **full blind review** |
| `deferred` | approval record, owner, follow-up ticket, revisit condition; product commitments and acceptance changes need the designated product owner or CPO; technical deferrals need an authorized PE or CTO within existing scope; **neither authors nor integrators approve their own disposition** |
| `duplicate` / `unverified` | link to one canonical finding, no cycles (`acyclic(links)`), retain all affected scope and the highest severity; `unverified` states missing proof and next action |

Invariants: **no disposition changes a vote**; **deferral cannot close a blocker** (`blocker.closed` requires closure evidence of type `fix` or `independent-pass`); formal scope changes need the original approval path and reassessment; existing formal PR rules (`technical-workflow.mjs`, required fixed dispositions) keep precedence. P2-05 rechecks are served by `recheckPacket(seat)`: that seat's own unchanged findings (including its duplicates) plus objective evidence; after all verdicts are archived the **independent review lead** confirms closure across every linked reproduction (`closureConfirmation{leadId, links[]}`, lead not in author/integrator set). Authorized views for export are tagged `exportScope` now so P2-09 only reads.

### 10.4 Promotion eligibility

`canPromote(candidate)` = for the exact `sha` and `bindingDigest`: all required seats' **current-round** votes are `pass`; mandatory verification complete; no open blocker (closed by closure evidence, not by deferral); no `paused-convergence`; policy revision unchanged. The per-ticket decisions required by the baseline are part of "all current passes".

### 10.5 Convergence and no-improvement stop

State per `scopeKey = waveId` (inherited through revisions, redispatch, segments, restarts and splits): `{ baselineRound, noImprovement, lastProgressAt, status: active|paused-convergence, examples[] }`.

- The **first complete review** (all first verdicts archived and reconciled) establishes the baseline; it does not count as no-improvement.
- A **completed follow-up round** for the same Wave scope with blockers but **no independently verified blocker closure and no genuinely new confirmed blocking counterexample** is `no-improvement`: `noImprovement += 1`. Renaming, score changes and minor suggestions never count as progress (`progressOf(round)` is computed from closure evidence and `confirmedBlocker` flags only).
- **Carry**: when a candidate splits, children inherit `max(noImprovement)` of the parents; revisions and redispatch keep the same `scopeKey`; `host.restarted` reloads it.
- At `noImprovement >= convergence.noImprovementRounds` (default 2) status becomes `paused-convergence`: automatic repairs and automatic reviews stop (admission eligibility `blocks: convergence-paused`, owner PE). PE receives `{ disagreement, examples[], recoveryConditions }`. `convergence.resumed` requires `newEvidence` (a new closure or confirmed blocker) **or** an authorized amendment; **resume alone does not clear the count**; only defined progress resets it (`INV-REV-05`).
- A new confirmed blocking counterexample resets the counter to 0, retains the example, and **grants no clock credit, no extra rounds, no extra passes** (the idle refresh rules of 6.9 still apply; it is not a milestone). Stricter caps and stops prevail. The rule cannot grant rounds or approval.
- **Seat independence is preserved**: pausing stops *automatic spend*; it never merges votes, never shares one seat's findings with another, and original verdicts stay immutable.

## 11. Testing the scheduler itself (P1-09)

### 11.1 Property catalog

`shared/adlc/scheduling/properties/*.json` pins, per property: `invId`, `initial`, `actions[]`, `preconditions`, `expected`, `depth`, `actors`, `revision`, `assumptions`. Phase 01 families (PRD: competing dispatch, reductions, restart, duplicate release, stale approval, budget inheritance, bounded queue progress):

| Family | INV IDs |
|---|---|
| Competing dispatch | INV-CAP-01 no scope over its effective limit after any admit; INV-CAP-02 all-or-nothing multi-scope reservation; INV-CAP-06 exclusive resources exclude others; INV-CAP-07 legacy dedupe by execution ID; INV-CAP-08 partition shares sum <= limit, unassigned host cannot dispatch |
| Reductions | INV-CAP-05 lowering never stops running work and admits nothing while occupied >= limit; INV-CAP-04 only sent/starting/running/cancel-pending/unknown occupy, queued does not |
| Restart | INV-CLK-01 overlapping waits deducted once, reconstructed after restart; INV-CLK-02 pause only when every unfinished path is in controlled wait with nothing running or unknown; INV-QUO-03 rolling budget persists across restart and counts prior starts |
| Duplicate release | INV-CAP-03 release once (duplicate receipts and duplicate causes); INV-CNT-01 one charge per start id; INV-PRM-01 at most one promotion per promotion key |
| Stale approval | INV-APR-01 plan or policy revision change invalidates admission and promotion; old signoff never approves a new SHA/base; INV-REV-04 |
| Budget inheritance | INV-BUD-01 children never exceed remaining parent budget; counters carry across segments, candidates, Waves and hosts; no restoring by changing runs; INV-CNT-02 local repairs never touch runResets/corrections; INV-CNT-03 no cross-credit |
| Bounded queue progress | INV-QUE-01 aging promotion after two skipped cycles; INV-QUE-02 head admitted within K cycles under eventual availability and continued scheduling; INV-QUO-01..05 (frozen pool admits only the single probe, rate window, no fabricated reset time, throttle charges nothing) |
| Review rules (same bounded method) | INV-REV-01 no seat reservation before evidence, INV-REV-02 votes unchanged by dispositions, INV-REV-03 reviewer projection excludes restricted ledger, INV-REV-05 convergence resets only on defined progress, INV-REV-07 binding kinds not interchangeable |
| Baseline | INV-BASE-01 accepted migration implies every baseline obligation mapped to equal or stronger |
| No waiver | INV-NOW-01 unknown never becomes pass; time segmentation, recovery or fallback never satisfy an approval |

Reserved for Phase 02: single-writer handoff (`INV-HND-*`), late receipts (`INV-LAT-*`), revocation (`INV-REV-R-*`); the explorer accepts them without code change.

### 11.2 Explorer (`explore.mjs`)

Bounded breadth-first search over a small model (default: 3 tickets, 2 pools, 2 coordinators, depth 8, action alphabet = the event types of 5.2 instantiated over the model). State identity is `sha256(canonical(state))`, duplicates pruned. BFS guarantees the **shortest** counterexample. `ExplorationReport = { invId, revision, depth, actors, states, transitions, truncated, coverage, violations: [{ trace, state }], assumptions }`. The report states its **bounds**; no claim of exhaustiveness beyond them. Exploration is a release test for the scheduler, not for business tickets (PRD).

### 11.3 Replay on real adapters

`replay(trace, adapter)` where `adapter = { apply(event), observe() }` feeds each action to the real Portable or Graph adapter and compares `normalize(observe())` to the model's projection step by step; it reports the first divergence with step index, expected and actual. Critical sequences replayed: two coordinators racing, duplicate release, restart mid-reservation, cap reduction, queue tail after reduction.

### 11.4 Isolated failing controls

For each family `controls/` holds a faulty reducer (examples: `release-twice`, `admit-ignoring-wave-scope`, `partial-resource-reserve`, `forget-reservation-on-restart`, `unknown-as-pass`, `disposition-writes-vote`, `reset-on-resume-only`). The property runner executes the **same** property against the control and requires a violation with a replay path; a control that passes fails the build (F26 "Faulty release control fails with replay path"). Controls are loaded only by tests (`controls/` is excluded from `package.json` `files`).

### 11.5 QA record

`scripts/scheduling-qa-record.mjs` emits `{ family, invIds, revision, bounds, modelResult, replayResult (per host), controlResult, reviewer }`; QA independently re-runs and signs (human or independent agent per existing evidence policy). Release needs one signed record per family.

## 12. Host adapters

### 12.1 Portable (`PolyForge-Stacks`)

**State** (all outside worktrees, rooted at `commonRoot`, see 7.2; pools under `${POLYFORGE_HOME:-~/.polyforge}`):

```
<commonRoot>/.polyforge/local/scheduling/
  policy/head.json  policy/revisions/NNNN.json          # audited, digest-chained
  deliveries/<deliveryKey>/state.json                    # tickets, waves, candidates, counters, clocks, convergence
  deliveries/<deliveryKey>/events.jsonl                  # append-only event log (replay source)
  capacity/entries/<entryId>.json                        # occupancy ledger (one file per entry, O_EXCL create)
  capacity/index.json                                    # scope -> counts (derived, rebuilt on reconcile)
  promotion/<repoId>/<branch>/<promotionKey>             # O_EXCL once-only markers
  findings/original/<seat>.jsonl  findings/restricted/pe.jsonl  findings/votes.jsonl
  quarantine/<entryId>.json
<POLYFORGE_HOME>/pools/<poolId>.json  + startLog.jsonl   # shared host state, locked
```

All writes use the existing `runtime/engine.mjs` discipline: exclusive lock file created with `wx`, temp file plus `renameSync`, checksum in the document (`save()`/`checkpointState()` pattern). A new `runtime/scheduler-store.mjs` generalizes `lock()` to a directory-scoped lock with a documented stale-lock procedure (same message style as `Run is locked`). One lock per `(scope set)` is taken in sorted order: pool, project, delivery. Multi-process atomicity is the file lock; the CAS check is `revision` equality.

**Entry points** (no daemon, advance on invocation):

| Command / surface | Behavior |
|---|---|
| `status`, `next` (existing) | add `scheduler` object: effective policy with sources and `bindingLimit`, ready set, candidates, waits, blocks, reservations, `hostRequests[]`, `nextAction`, `policyRevision`. **Read-only**: time-based transitions (cooldown expiry, seal wait, wait-interval accounting) are derived on read from persisted events and `now`; nothing is written |
| `hook` (existing, passive) | `routes[]` gets `scheduler` summary per route; still never submits work |
| `schedule preview [--enable] [--policy FILE]` | `previewPolicy` + `compareBaseline`; shows binding limit, effects on active/queued work, next dispatch (the PRD Preview) |
| `schedule plan --run ID` | runs `planDispatch`, **commits** reservations, emits `hostRequests[]` (`{entryId, role, ticketId, seat, pool, worktree, resources, instructions}`) |
| `schedule request --run ID --data F` | Lead request (7.4) |
| `schedule confirm-start\|confirm-exit\|confirm-never-started --entry ID --data F` | host/harness receipts with execution identity and isolation evidence (`checkSeat` fields) |
| `schedule checkpoint\|resume --run ID --data F` | waiting parent (7.5) |
| `schedule release-check --entry ID` | check-handle settlement |
| `schedule settle-unknown\|termination-proof --entry ID --data F` | 6.6, authority per section 12.3 |
| `schedule seal\|promote\|return --candidate ID` | candidate lifecycle with queue checks |
| `schedule policy set\|lower\|pause\|resume --data F` | audited policy changes (`raise` needs `harness-confirmation` owner approval) |
| `schedule pool set\|record-429\|observe-balance\|backfill ...` | pool administration and observations |
| `schedule reconcile` | writes derived transitions (explicit; also called by `next`) |
| `schedule replay --fixture ID\|--trace FILE` | runs the parity or replay locally |
| `schedule finding archive\|link\|disposition\|closure` | finding stores (10) |

`runtime/cli.mjs` currently parses `--option value` pairs strictly and lists commands in `usage`; the `schedule` family follows the same parser (subcommand is the first positional after `schedule`), the usage string is extended, and unknown options still fail. `runtime/engine.mjs` gains: `start()` baseline gate for the new graph versions; `nextRoute()` returns scheduler actions (`dispatch` becomes `schedule-request`/`wait-capacity`/... for `build-tickets`); `status()` merges `scheduler`; `recover()` runs `reconcile` and re-derives occupancy from entry files and the event log; `freezeForHandoff()` refuses with `scheduler_unsettled` while entries are `sent`, `starting`, `running`, `cancel-pending` or `unknown`, and records `schedulingStateDigest` in the freeze (extension point used by Phase 02; no behavior change otherwise).

**Identity and isolation**: the executing identity comes from `harnessExecution()` and the `checkSeat` fields (`actor`, `model`, `session`, `isolationEvidence`). Seat independence uses the existing `selectReviewTeam`. Reviewer packets are built by the new blind `reviewPacket` extension: before the seat's initial verdict is archived the packet excludes author assessments and other opinions.

**Capability branches** (declared in `shared/targets.mjs` `differences`): no quota API (`quotaReadable: false`) -> one active agent per pool unless local budget; no nested interception -> `nestedIntercept: false`; no separate execution support -> **explicit serialization** of development with distinct developers and independent reviewers kept, otherwise `wait-capability`.

### 12.2 Graph (`Paperclip-PolyForge-Graph`)

**Capacity service** `src/plugin/capacity-service.mjs`: wraps the bundled kernel and persistence. API:

```
createCapacityService({ db, host, kernel, clock })
  .snapshot(companyId, run)                 -> kernel snapshot (reads policy, pools, ledger, counters, clocks)
  .admit({ companyId, run, request })       -> { admitted, reservation?, refusal{status, code, bindingLimit, explain} }   // single transaction
  .markSent|markStarted|confirmExit|neverStarted|release(...)                     // ledger transitions, release once
  .reconcile(companyId, deliveryKey)        -> imports legacy slots/dispatches, settles/flags unknown
  .settleUnknown|terminationProof(...)
  .recordPoolEvent(...)                     // 429, balance, exhaustion, probe results
```

`createDispatchAdmission(persistence, currentDispatches).prepare(companyId, run)` keeps its signature and return shape `{ workspace, admit(nodeId, attempt, phase) }`. Behavior:

- When `run.scheduling` is absent: **the current code path, byte-for-byte** (`reconcileSlots`/`reserveSlot`, `deferred_agent_limit`).
- When present: `admit` builds a request from `(run, nodeId, attempt, phase)` plus the active unit context and calls `capacityService.admit`. Refusal statuses keep the `deferred_*` family so callers and UI need no new top-level states: `deferred_agent_limit` (any capacity scope), `deferred_quota`, `deferred_cooldown`, `deferred_resource`, `deferred_policy` (paused, unverifiable), each with `code`, `bindingLimit` and the kernel `explain` payload.
- `workspace` admission (`checkPinnedWorkspacePolicy`) stays first, exactly as today.

**All entry points must go through one admission** (Graph companion doc, Phase 01): `dispatchNode` (new work and supervisor phases, shadow paths), the `existing.state === 'issued' && !assignee` assignment path in `src/plugin/dispatch.mjs` (currently calls `admission.admit`), `retryNode` / `assertRetrySafe`, recovery (`company-recovery.mjs`, `pack-runtime-recovery.mjs`), plugin-created **unit** child issues (new `scheduling-commands.mjs`), review seats, shadow launches (`shadow-launch-lifecycle.mjs`) and temporary agents (`temporary-agent-runtime.mjs`). Each of those either calls `admit` or is documented as exempt with a deterministic-coordinator proof. A test (`tests/plugin/admission-coverage.test.mjs`) scans `src/plugin/**` for host calls that create issues or wake agents and fails if one bypasses `admit` (allow-list of exempt call sites).

**Unit dispatch (new)**: today dispatch is keyed `(runId, nodeId, attempt, phase)`; units add `unitId`. A new table `graph_unit_dispatch` keyed `(company_id, graph_run_id, node_id, attempt, unit_id)` mirrors `graph_dispatch` (issue, agent, run, state) so existing `graph_dispatch` PK is untouched. `currentDispatches()` is extended to include unit rows so legacy occupancy counts both (`legacyCount` logic keeps working).

**Schema** `migrations/026_delivery_scheduling.sql` (all in schema `plugin_polyforge_graph_ff7d84e8bb`):

| Table | Purpose |
|---|---|
| `graph_sched_policy(company_id, scope_kind, scope_id, revision bigint, policy jsonb, digest, actor, created_at; PK(company_id,scope_kind,scope_id,revision))` + `graph_sched_policy_head` | audited policy revisions |
| `graph_capacity_scope(company_id, scope_key text, revision bigint; PK)` | lock rows; `SELECT ... FOR UPDATE` in **sorted `scope_key` order** (org, company, pool, project, wave, delivery, resource) to avoid deadlock |
| `graph_capacity_entry(company_id, entry_id text, delivery_key, project_id, wave_id, role_class, pool_id, resources jsonb, state text CHECK(...), execution_id, reserved_at, sent_at, started_at, released_at, release_cause, fence bigint, request jsonb; PK(company_id, entry_id); UNIQUE(company_id, execution_id) WHERE execution_id IS NOT NULL)` | occupancy ledger; the partial unique index implements dedupe by execution ID |
| `graph_capacity_resource_hold(company_id, resource_kind, resource_id, entry_id, mode)` + partial unique index on exclusive holds | resources and exclusivity |
| `graph_pool(pool_id PK, config jsonb, state jsonb, revision bigint)` (instance level, **no company FK**) , `graph_pool_share(pool_id, company_id, project_id, host_id, max_agents, max_starts_per_minute)`, `graph_pool_start(pool_id, started_at, entry_id, kind)` | pools, partitions, rolling windows and local budget |
| `graph_sched_delivery(company_id, delivery_key, revision, doc jsonb)` | plan, Waves, tickets, candidates, counters, convergence, checkpoints (same CAS pattern as `graph_state_parts`, migration 023) |
| `graph_sched_event(company_id, delivery_key, seq bigint, type, payload jsonb, at; PK)` | append-only event log for replay and audit |
| `graph_promotion_queue(company_id, repository_id, target_branch, seq, candidate_id, state, promotion_key UNIQUE)` | ordered promotion |
| `graph_finding_original(...)` + BEFORE UPDATE/DELETE trigger raising; `graph_finding_restricted(...)`; `graph_vote(...)` | finding stores, physically separate |
| `graph_unit_dispatch(...)` | unit children (above) |

`graph_dispatch_slot` and `delivery_limits` stay (legacy path). New columns are added only through new tables to keep rollback trivial (15.3).

**Engine and Core hooks (additive, capability `delivery-scheduling`)** in `src/core/engine.mjs` and `src/core/delivery-limits.mjs`:

- `initDelivery`: reject a run start when the pinned graph requires `delivery-scheduling` and the baseline report is not `accept`; store `run.scheduling = {policyVersion, policyDigest, baselineReportDigest, chainRoot}`; refuse runs whose `chainRoot` is stopped (8.4.2).
- `deliveryClock`: `waits[]`, `pausedMs` (6.9); `elapsed()` subtracts paused time; `isClockTicking` callback consults `schedulingControlledWait(state, run)`.
- `recordSchedulingProgress({ runId, receipt })` new engine method: validates the receipt key (6.9), calls `recordMilestone(run, nodeId, artifactsOf(receipt), at, delivery, ancestors)` so waiting ancestors are credited; idempotent by receipt key (existing `milestoneRefs`).
- `consumeDeliveryReset`: chain aggregation (8.4.2). `countDeliveryEvent`: unchanged semantics; new kinds `candidate_regression`, `epic_regression` handled by kernel counters, not by editing existing branches.
- `deliverySnapshot`: adds `scheduling` block (counters, remaining allowance, convergence, waits) for UI.

**Seat and review integration**: `src/plugin/seat-dispatch.mjs` `createSeatDispatch` gains `resolveUnitSeat({ run, unit, request })` for internal-review requests (reuse `planModelSeats` and the `distinctVendor`/`judgeVendorNotIn` constraints, exclude developers and integrators as the 0.1.14 branch excludes `producers` and ticket `assignee`s); `seatUnavailable(declaration, firstWaitAt, now, excludedMs = 0)` (6.9); `review-context.mjs` `projectReviewRun`/`reviewPacket` gain internal binding projection and refuse restricted ledger access.

**Checks**: the UI shows checked SHA, environment, exit status and next owner for every check; unit checks run through `startChecks` with the manifest path stored on the entry; `readCheckResult` plus `requiresHostReconciliation` drive `entry.unknown` and reconcile; resources are held by the entry that owns the handle and released on `settled_verified`.

**UI/settings**: `src/plugin/settings.mjs` `validateSettings` returns `scheduling` (project and pool settings) after calling the kernel's `normalizePolicy` and `classifyChange` with the actor's authority; `ui-data.mjs`/`ui-settings.jsx`/`ui-workspace.jsx`/`ui-graph.jsx` show company, project, Wave and pool limits, reviewer capacity, rate and the **effective source**, a preview of effects on active/queued work and next dispatch, and wait causes (state, cause, owner, release). Authority is enforced server-side, never by hiding controls.

### 12.3 Authority matrix (no new powers)

| Action | Authority |
|---|---|
| lower limits, pause, resume dispatch | project owner |
| raise limits, change pool config | project settings authority (project) / account administrator (pool) |
| plan approval | `scheduling-plan-approval` rule (4.4) |
| segment boundary or extra reserve | original approver (`amendmentAuthority`) |
| settle-unknown | project owner; **release** also needs independent host-administrator termination evidence |
| defer finding | per disposition table (10.3); never authors/integrators |
| convergence resume | PE with new evidence or authorized amendment |
| raise `maxReviewers`/waive review | not possible: limit 1 never waives review; no authority grants a waiver |

## 13. File-by-file change plan

Legend: **N** new, **M** modify. "Test" lists the test file that must cover the change.

### 13.1 PolyForge-Stacks

| Path | Op | Change | Test |
|---|---|---|---|
| `shared/adlc/scheduling/index.mjs` | N | public kernel API, `KERNEL_VERSION = '1.0.0'`, schema constants | `test/scheduling-kernel-api.test.mjs` |
| `.../canonical.mjs` | N | canonical JSON, sha256, `normalizeForCompare`, ordinal aliasing | `test/scheduling-parity.test.mjs` |
| `.../policy.mjs` | N | `PILOT_DEFAULTS`, `HARD_BOUNDS`, `normalizePolicy`, `effectivePolicy`, `classifyChange`, `previewPolicy`, `resolvePolicy`, `validateShares`, `waveClosed` | `scheduling-policy.test.mjs` (F10) |
| `.../deps.mjs` | N | ready set over `readyWorkTickets`, typed constraints, amendments, preflight grouping, early starts | `scheduling-deps-waves.test.mjs` (F06, F09) |
| `.../ledger.mjs` | N | occupancy reducer, states, release-once, legacy import, settle-unknown, quarantine | `scheduling-admission.test.mjs` (F03, F12, F17) |
| `.../admission.mjs` | N | `scopesFor`, `planDispatch`, priority/aging/holdback, coupled groups, `nextAction` | `scheduling-admission.test.mjs` (F01, F02, F11, F15) |
| `.../quota.mjs` | N | pool state machine, rate window, reserve, local budget, backfill, probe/ramp | `scheduling-quota.test.mjs` (F04, F05, F13) |
| `.../waves.mjs` | N | Waves, candidates, seal, promotion queue, `promotionKey`, `canPromote` binding checks | `scheduling-deps-waves.test.mjs` (F07, F08, F15) |
| `.../clocks.mjs` | N | controlled waits, interval union, pause rule, seat absence deduction, progress receipts | `scheduling-quota.test.mjs` (F14) |
| `.../estimate.mjs` | N | `estimateTimeline`, `planSegments`, `validateSegmentBoundary`, `checkSegmentResume`, `reworkAdmission`, `plannedUsage` | `scheduling-estimate-counters.test.mjs` (F16, F18..F22) |
| `.../counters.mjs` | N | categories, `classifyEvent`, `charge`, chain aggregation helpers, `rulesVersion` | same (F16, F19) |
| `.../critical.mjs` | N | `validateCriticalBehavior`, `checkPreReview`, `returnId`, delivery priority | `scheduling-critical-findings.test.mjs` (F23) |
| `.../findings.mjs` | N | originals, restricted ledger, votes, projections, `applyDisposition`, `canPromote`, convergence | same (F24, F25) |
| `.../baseline.mjs` | N | `extractObligations`, `compareBaseline`, report digest | `scheduling-baseline.test.mjs` (F27) |
| `.../explain.mjs` | N | `REASONS` catalog and `NEXT_ACTIONS` | `scheduling-kernel-api.test.mjs` |
| `.../invariants.mjs`, `explore.mjs` | N | INV registry, bounded BFS explorer, `replay` | `scheduling-invariants.test.mjs` (F26) |
| `.../fixtures/F01.json`..`F27.json`, `baselines/*.json`, `invariants/*.json`, `preview-example.json` | N | deterministic fixtures (5.3, 5.6) | all of the above |
| `.../controls/*.mjs`, `.../properties/*.json` | N | faulty reducers, pinned property specs | `scheduling-invariants.test.mjs` |
| `runtime/scheduler-store.mjs` | N | locks, atomic writes, event log, derived-on-read time | `scheduling-portable-host.test.mjs` |
| `runtime/scheduler-host.mjs` | N | adapter: snapshot building, plan/commit, host requests, receipts, checkpoint/resume, promotion markers, finding stores | same |
| `runtime/cli.mjs` | M | `schedule` command family and usage | `scheduling-portable-host.test.mjs`, `test/runtime.test.mjs` |
| `runtime/engine.mjs` | M | baseline gate in `start`, scheduler block in `status/next/hook`, `nextRoute` for scheduled nodes, `recover` reconcile, `freezeForHandoff` refusal | `test/runtime.test.mjs`, new `scheduling-portable-host.test.mjs` |
| `runtime/seats.mjs` | M | `seatAvailability` (eligible/present/blockedBy), controlled-wait exclusion for absence clock | `scheduling-quota.test.mjs` (F14) |
| `runtime/review-evidence.mjs` | M | blind internal review packet, binding digest | `scheduling-critical-findings.test.mjs` |
| `runtime/project-path.mjs` | M | `commonRoot(project)` helper (`git rev-parse --git-common-dir`), same-path semantics preserved | `scheduling-portable-host.test.mjs` |
| `runtime/domain.mjs` | M | validate `scheduling_plan` and extended `completion_ledger` projection for `implementation@0.2.0` | `test/domain-contracts.test.mjs` |
| `runtime/handoff.mjs` | M | scheduler unsettled refusal, state digest in freeze | `test/runtime.test.mjs` |
| `shared/adlc/index.mjs` | M | `packVersion = '1.1.0'`, `policies.deliveryScheduling` (including `kernelDigest` = sha256 over the sorted kernel file bytes, computed with `readText` exactly like skill digests; the kernel imports nothing from `index.mjs`), kernel re-export, `graphStartRoles['implementation-continue']`, dashboard `delivery` view includes new graph, `runtimeRequirements.deliveryScheduling`, `compatibility.optionalCapabilities`, decision rules append | `test/adlc-stack-integration.test.mjs` |
| `shared/adlc/target-technical-graphs.mjs` | M | `implementation@0.2.0`, `implementation-continue@0.1.0` built from `handoffBuild` using existing helpers; `schedule-gate`, `schedule-infeasible`, `segment-complete`; extend `technicalDecisionRules` | new `test/target-workflow-scheduling.test.mjs` |
| `shared/adlc/runtime/technical-workflow.mjs` | M | validators for `scheduling_plan`, `completion_ledger` extra fields, `verifyUnitExecution` contract, binding-kind checks in `reviewPasses`/`mergeEvidenceComplete` | `test/target-workflow-w4.test.mjs` additions |
| `shared/adlc/runtime/host-api.mjs` | M | services `verifyUnitExecution`, `schedulingKernel` exposure through `createAdlcHostApi` | `test/adlc-stack-integration.test.mjs` |
| `shared/adlc/product-method-contracts.mjs` | M | `adlcProjectConfigSchema.delivery`, `pools`; metric definitions for dispatch, checks, reviews, rework, integration, waits (Release contract 4) | `test/product-methods.test.mjs` |
| `shared/adlc/skills/ticket-planning.md`, `development-loop.md`, `engineering-delivery.md`, `check-execution.md`, `review-handoff.md` | M | scheduling-plan fields, no-direct-dispatch, checkpoint rules, critical behavior, internal vs official review | `test/adlc-engineering-principles.test.mjs`, skill digest tests |
| `shared/adlc/skills/delivery-scheduling.md`, `skills/catalog.mjs`, role skill lists in `index.mjs` | N/M | one skill describing request/checkpoint/resume protocol for Lead, PE, QA | `test/portable.test.mjs` (skill coverage assertion) |
| `shared/adlc/roles/lead-engineer/instruction.md`, `principal-engineer/instruction.md` | M | explicit "never start agents" and plan duties | role digest tests |
| `shared/adlc/policies/operating.md` | M | scheduling policy statement | digest tests |
| `shared/workflows.json` | M | add versions and `implementation-continue` | `test/target-workflow.test.mjs` |
| `shared/targets.mjs` | M | `differences` rows (scheduling, capacity state, quota observation), `stopRules` (`scheduling_infeasible`, `convergence_paused`), `checks.adlc.host` entries | `test/target-workflow.test.mjs` |
| `shared/validators.mjs` | M | classify new validators as host-owned | `test/target-workflow.test.mjs` |
| `package.json` | M | `files` adds `shared/adlc/scheduling` (excluding `controls`), `test:portable` lists the new test files, script `test:scheduling` | `test/distribution.test.mjs` |
| `scripts/scheduling-parity.mjs`, `scheduling-release-record.mjs`, `scheduling-qa-record.mjs` | N | 5.5, 11.5 | `scheduling-parity.test.mjs` |
| `scripts/build.mjs`, `scripts/portable.mjs`, `scripts/distribution.mjs` | no code change expected | `portable.mjs` already hashes every `runtime/` file; `distribution.mjs` follows literal imports; verify with `npm run check`; run `npm run snapshot` deliberately and review `shared/definitions.lock.json` (never hand-edit) | `test/distribution.test.mjs` |
| `docs/architecture.md` | M | kernel row in "Authority and projections", maintenance step for kernel + fixtures | docs check (`scripts/check-language.mjs`) |
| `docs/running.md`, `docs/delivery-optimization/README.md` | M | `schedule` commands, link to this design and release record | language check |
| `docs/delivery-optimization/evidence/phase-01-*.json` | N | generated release records | n/a |

### 13.2 Paperclip-PolyForge-Graph

| Path | Op | Change | Test |
|---|---|---|---|
| `migrations/026_delivery_scheduling.sql` | N | tables of 12.2 | `tests/e2e/scheduling-postgres.test.mjs` (gated), `tests/plugin/paperclip-sql-validator.test.mjs` |
| `src/plugin/capacity-service.mjs` | N | kernel + persistence, transactions, lock order, reconcile, pool events | `tests/plugin/capacity-service.test.mjs` |
| `src/plugin/scheduling-store.mjs` | N | SQL for policy, entries, resources, pools, windows, events, deliveries, promotion queue | same + Postgres |
| `src/plugin/scheduling-ledger.mjs` | N | Waves, candidates, promotion queue, checkpoints over `graph_sched_delivery` | `tests/plugin/scheduling-ledger.test.mjs` |
| `src/plugin/scheduling-commands.mjs` | N | `schedule.request\|checkpoint\|resume\|seal\|promote\|return\|policy\|pool\|finding.*` handlers | `tests/plugin/scheduling-commands.test.mjs` |
| `src/plugin/scheduling-verify.mjs` | N | `verifyUnitExecution`, unmanaged execution rejection, quarantine | `tests/plugin/scheduling-verify.test.mjs` |
| `src/plugin/finding-store.mjs` | N | originals, restricted ledger, votes, projections | `tests/plugin/finding-store.test.mjs` |
| `src/plugin/pool-health.mjs` | N | maps `infrastructureFailure` (429, quota) and balance observations to pool events | `tests/plugin/pool-health.test.mjs` |
| `src/plugin/dispatch-admission.mjs` | M | delegate to capacity service when `run.scheduling` present; legacy path untouched | `tests/e2e/dispatch-admission.test.mjs` (unchanged cases must pass) + `scheduling-dispatch.test.mjs` |
| `src/plugin/dispatch.mjs` | M | unit dispatch, resume/checkpoint handling, retry/recovery admission, `currentDispatches` includes units | `tests/e2e/scheduling-dispatch.test.mjs` |
| `src/plugin/dispatch-lifecycle.mjs` | M | adds scheduling facts to `assessDispatchLifecycle` result (`capacity`, `checkpointed`) without changing existing fields | `tests/plugin/workflow-dispatch.test.mjs` |
| `src/plugin/dispatch-state.mjs` | M | normalized labels `checkpointed`, `reserved` | `tests/core/node-attempt.test.mjs` neighbors |
| `src/plugin/store.mjs` | M | thin re-exports for scheduling store; legacy `reserveDispatchSlot` unchanged | existing store tests |
| `src/plugin/model-seats.mjs`, `seat-dispatch.mjs` | M | `excludedMs`, `resolveUnitSeat`, cause recording | `tests/plugin/model-seats.test.mjs`, `scheduling-seat-wait.test.mjs` |
| `src/plugin/review-context.mjs` | M | internal binding, restricted-ledger exclusion | `tests/e2e/review-context.test.mjs` |
| `src/plugin/settings.mjs`, `ui-data.mjs`, `ui-settings.jsx`, `ui-workspace.jsx`, `ui-graph.jsx`, `ui-run-evidence.*` | M | policy validation, effective-source display, wait causes | `tests/e2e/settings-host.test.mjs`, `ui-host-support.test.mjs`, new `scheduling-ui.test.mjs` |
| `src/plugin/worker.mjs`, `manifest.mjs` | M | `graph-command` gains `schedule.*`; capability registry `delivery-scheduling` | `tests/e2e/worker-*.test.mjs`, `check-worker-rpc.mjs` |
| `src/plugin/trusted-pack-adapters.mjs` | M | `export * as schedulingKernel from '../../../PolyForge-Stacks/shared/adlc/scheduling/index.mjs'` | `tests/core/packs-packaging.test.mjs` |
| `scripts/trusted-pack-imports.mjs` | M | allow-list entry for the kernel index (and nothing else under `scheduling/`); `controls/` never allowed | `packs-packaging.test.mjs` (new negative case) |
| `src/core/delivery-limits.mjs` | M | controlled waits and `pausedMs`, chain aggregation, `chainRoot` stop, scheduling snapshot | `tests/core/delivery-limits.test.mjs` + new `delivery-limits-scheduling.test.mjs` |
| `src/core/engine.mjs` | M | `recordSchedulingProgress`, start-time baseline gate, controlled-wait tick hook, capability check | `tests/core/engine.test.mjs`, `delivery-human-wait.test.mjs` |
| `src/core/index.mjs`, `index.d.mts` | M | export new engine method types | type tests |
| `src/core/pack-activation.mjs` | M | require passing baseline report when a Pack with `deliveryScheduling` policy is enabled for a project | `tests/e2e/pack-activation.test.mjs` |
| `scripts/concurrency-replay.mjs` | M | `selectReady` delegates conflict semantics (locks, case-folded prefix overlap) to kernel `deps`; output unchanged | `tests/core/concurrency-replay.test.mjs` unchanged |
| `scripts/scheduling-parity.mjs` | N | pinned copy of the Stacks harness, byte-compared | `tests/e2e/scheduling-parity.test.mjs` |
| `docs/delivery-optimization.md` | M | Phase 01 paired-release row, link to this design | n/a |
| `docs/delivery-scheduling-operations.md` | N | runbook: enable, drain legacy, pools, settle-unknown, rollback | n/a |
| `docs/host-check-runner.md` | M | resource ownership by check handle, reconciliation hold | n/a |
| `README.md` | M | brief section | n/a |

## 14. Test plan covering F01 to F27

### 14.1 Layers

| Layer | Where | What it proves |
|---|---|---|
| L0 kernel unit | Stacks `test/scheduling-*.test.mjs` (node:test, no I/O) | semantics of each rule against fixtures |
| L1 property/explorer | `test/scheduling-invariants.test.mjs` | INV catalog with bounds, faulty controls fail |
| L2 adapter | Stacks `scheduling-portable-host.test.mjs`; Graph `tests/plugin/*scheduling*`, `capacity-service` (in-memory persistence) | adapters honor atomicity, idempotency, restart |
| L3 integration | Graph `tests/e2e/scheduling-dispatch.test.mjs` (real `createDispatch` with persistence doubles, as in `dispatch-admission.test.mjs`) and Postgres variant under `POLYFORGE_RUN_POSTGRES_TESTS=1` | all entry points share one admission |
| L4 parity | `scheduling-parity.test.mjs` (both repos) | reference == Portable == Graph per fixture; records emitted |
| L5 legacy | existing suites unchanged and green: Stacks `npm test`, Graph `npm test` | non-regression of pinned behavior |
| L6 release | `scheduling-release-record.mjs` and QA records | README release contract items 1 to 4 |

Rules for every test: no wall clock (`now` injected), no randomness (jitter recorded), no network, temp dirs removed, concurrency via explicit barriers or child processes.

### 14.2 Case matrix

| ID | Fixture steps (summary) | Expected (assert) | Kernel | Adapter tests | Control / extra |
|---|---|---|---|---|---|
| F01 | 20 ready tickets; Wave cap 2; project 3; Wave 07 override 1; two coordinators plan simultaneously on one state | peak per scope never exceeds effective limit; total admitted 3; Wave 07 holds 1; remaining 17 `queued` with `bindingLimit` named per ticket | admission, policy | Portable: two processes racing lock; Graph: `Promise.all` barrier + Postgres | `admit-ignoring-wave-scope` control fails |
| F02 | nine review requests across three tickets (three seats each); two running, project cap lowered 2 to 1 | no stop effect; no admission until active = 0, then exactly one; three blind verdict packets unchanged | admission, findings | blind packet snapshot equal before/after | `reduction-forces-stop` control |
| F03 | evidence, development, retry, nested requests race for one slot; duplicate `entry.released` receipts | exactly one admitted by class order; second release no-op; explanations name the holder | ledger, admission | duplicate receipts via both hosts | `release-twice` control |
| F04 | pool A 429 with and without `retryAt`, then exhausted with and without `resetAt`; pool B healthy | A frozen, running work retained, reset shown or `reset-unknown`; one probe after recovery; B proceeds | quota | probe recorded as real start; jitter replayed | `fabricate-reset` control |
| F05 | ten new tickets when balance is at reserve; second branch unknown balance | new development stopped, ready sign-off admitted first; unknown balance: one concurrent per pool | quota, admission | capability branch `quotaReadable` | |
| F06 | approved split of GR3: A202 verified first; I2 lacks two checks; amendment authorized and unauthorized variants | DART released through A202 only with authorized amendment; I2 returned for evidence completion, I3 held; unauthorized: old chain preserved | deps, critical | both hosts | |
| F07 | four ordinary tickets in one candidate | focused proof per ticket, **one** full regression charge, three complete verdicts each with per-ticket and combined result; a missing item blocks | waves, findings, counters | both hosts | |
| F08 | combined failure; separately base moves during review | failed candidate retained, promotion blocked, scope identified; old signoff rejected for new SHA | waves | both hosts | `stale-signoff-promotes` control |
| F09 | missing dependency shared by two Epics plus an offline task | one blocker with Epics, owner, recovery check; offline continues; recheck required before release | deps | both hosts | |
| F10 | Portable shares 2+1 across two hosts; stricter organization limit; invalid settings | effective = minimum; invalid change rejected (typed error); previous policy preserved | policy | Graph `validateSettings`; Portable `schedule policy set` | `settings-partially-applied` control |
| F11 | project cap 1, two tickets, three seats; Lead tries direct issue launch | Lead checkpoints, exits (confirmed), release once, child admitted, sequential completion, peak 1; direct launch rejected `unmanaged_execution`; resume reacquires | admission, ledger | Graph: plugin is sole creator, admission-coverage scan; Portable: no start tool | |
| F12 | three legacy executions at project cap 3; two projects (cap 2) share pool 3; DB job + suite request | no admission until a release; then exactly one; pool total never > 3; no partial DB/suite reservation | ledger, admission | legacy import by execution ID (Graph: slots + dispatch rows; Portable: run assignments) | `partial-resource-reserve` control |
| F13 | 20 ready, unknown quota -> one concurrent; enable rolling 8 starts per 300 min, reserve 2, restart mid-way | prior starts included; finishing only after six; none at eight until oldest expires; gap suspends starts until backfilled or aged out | quota | restart step; backfill from dispatch history | `forget-starts-on-restart` control |
| F14 | seats wait > 15 min behind a queue; third pool throttled one minute; pure quota wait two hours across restart | no escalation or fallback during queue/cooldown; absence clock excludes waits; remaining time resumes after restart; real stop persists | clocks | Graph `seatUnavailable(excludedMs)` + decisions; Portable `seatAvailability` | |
| F15 | Wave 07 cap 1; separate A202 and I2 candidates; another Wave on same branch | combined review+rework at most 1; A202 promoted unlocks DART; next candidate takes base after predecessor, queue order by request time and ID | waves, admission | promotion key once-only markers | `duplicate-promotion` control |
| F16 | five batches of four, one combined rerun, Epic and formal checks | candidate allowance 6 -> 0, Epic 1 -> 0, formal 3 -> 2; preview warns before approval if only five candidate starts are budgeted; notifications do not double charge | counters, estimate | Graph keeps `fullRegressions` legacy meaning | `double-charge-notification` control |
| F17 | three lost agents with failing lookup; external proof for one | none settle on timeout; owner releases one (with proof); old result cannot write or merge; two remain reserved | ledger | Graph fence bump (`workspace-lease`); Portable lease file | `release-on-timeout` control |
| F18 | one at a time, five Waves of four, ticket 15, then 20 | five approved 80-minute segments, total 400, max gap 20; Epic acceptance separate; real 30-minute idle stops after restart | estimate, clocks | Graph: segments as runs, idle carry via `initDelivery`; Portable: same via state | |
| F19 | one agent repairs seven tickets across five Waves; separately six graph resets and one explicit correction; seventh reset; second correction | remaining resets 6 and corrections 1; seventh reset stops run (`run_reset_limit`) and blocks continuations; second correction stops delivery | counters | Graph: `consumeDeliveryReset` chain; Portable: mirrored counter | `local-repair-counts-as-reset` control |
| F20 | reserve one repair; last ticket 60, return 80, verified repair 95, promotion 115; duplicate proof | 120/45 fits (gap 35), 120/30 fails; no early proof gap 55 needs 120/60; duplicate proof no credit | estimate, clocks | both hosts | |
| F21 | two combined repairs on distinct tickets, each verified after 15 then 20 review | milestones 60, 95, 130, 150; 180/45 fits; without early proof gap 90 > hard max: replan | estimate | both hosts | |
| F22 | first Wave promoted at 80; lowered cap makes unstarted Wave 2 need 80 more under 120 | approval to split required; usage preserved; empty, unauthorized, mid-Wave segments rejected | estimate | both hosts | |
| F23 | I2 has two caller paths, one with red and green; A202 independent | missing path named before any seat reservation; A202 continues; all criteria remain required | critical, admission | both hosts | `reserve-before-evidence` control |
| F24 | two seats report duplicates, third a different blocker; attempt reject/defer | three originals and two primary findings preserved; unsupported decisions fail; authorized deferral cannot promote a rework vote; after independent rejection a fresh pass is required; each seat sees only its originals | findings | Graph: trigger forbids UPDATE; projection tests; Portable: file immutability | `disposition-writes-vote` control |
| F25 | two rounds with only wording/score changes across SHA and restart; separately a new confirmed blocker | first: automatic review paused, PE package produced; second: example retained, counter reset, no clock credit, rounds or passes | findings, clocks | restart step | `reset-on-resume-only` control |
| F26 | two coordinators race; duplicate release; restart; cap reduction; queue tail | model and real adapters agree step by step; faulty release control fails with shortest replay; bounds and QA record present | invariants, explore | replay on Portable and Graph | all controls |
| F27 | replay baseline with per-ticket three-seat signoff, human approval, full regression; try candidate-only review or missing proof; eligible grouped plan | both hosts reject weaker plan before activation with identical report; every prior requirement and stop retained; eligible grouped plan accepted only with independent candidate review | baseline | `compareBaseline` at project enable (Graph `validateSettings`, Portable `schedule preview --enable`) and run start | negative corpus |

### 14.3 Additional required tests (not F-numbered)

1. **Legacy parity**: a pinned run created without `scheduling` behaves identically; Graph's existing `tests/e2e/dispatch-admission.test.mjs` and `tests/core/delivery-limits.test.mjs` pass unmodified.
2. **Kernel identity**: Graph test imports the bundled kernel and asserts its module digest equals the digest recorded in the Pack (`policies.deliveryScheduling.kernelDigest`).
3. **Distribution**: `test/distribution.test.mjs` asserts every kernel file is in the release manifest, `controls/` is not, and no external import exists.
4. **Authority**: every action in 12.3 has a positive and a negative test on each host.
5. **Counter era**: events recorded with `rulesVersion: 1` replay to identical counts.
6. **Admission coverage scan** (12.2).
7. **No-waiver**: property test that no function composition yields `pass` from an input containing `unknown`.
8. **Chaos**: Portable kill-between-steps tests (crash after `entry.reserved` before `entry.sent`, after `entry.exit_confirmed` before `entry.released`, mid-promotion) resume to a single outcome.
9. **Large fixture performance**: 200 tickets, 6 Waves: `planDispatch` completes within 50 ms median in Node 24 (budget test to catch accidental O(n^3)).

## 15. Rollout, rollback, migration

### 15.1 Enablement sequence (per project, both hosts)

1. Land kernel and fixtures (Stacks), then adapters on both hosts, then Pack `1.1.0` and graph versions. Nothing is enabled by default: `delivery.enabled = false`.
2. Pair a manifest: Stacks commit + Pack digest + kernel digest + Graph commit + storage version `026` (Graph companion paired-release table). Run parity and F27; QA compares, PE resolves discrepancies; **mismatch or missing proof keeps the pilot disabled**.
3. Per project: `schedule preview --enable` / settings preview must show `compareBaseline = accept`, legacy dispatchers drained or isolated (`legacyDispatchers`), pool shares assigned, and `quotaReadable` or a local budget present (otherwise one agent per pool is stated explicitly).
4. Enable. New runs started afterwards pin `scheduling`. Existing runs keep their pinned graphs, Packs, approvals and stops.
5. Collect the metrics of Release contract 4 (dispatch, checks, reviews, rework, integration, waits) from existing events; never erase failures or exceptions through retries; freeze caps, batch sizes and targets before the pilot.

### 15.2 Migration of active work

- `reconcile` imports occupancy (legacy dedupe by execution ID) before the first admission; if import cannot prove completeness the project stays disabled.
- Old delivery counters are read, not rewritten; `rulesVersion: 1` tags them.
- A delivery cannot switch an in-flight run from legacy admission to scheduling; only new runs, segments created by `implementation-continue`, or newly started deliveries adopt it.

### 15.3 Rollback

Close new entry (project `delivery.enabled=false`, no new runs pin scheduling); preserve pinned versions; stop incompatible writes (no new units from scheduling-enabled runs once the capability is disabled: `deferred_policy`); drain existing runs under their original rules; keep scheduling tables read-only for audit. Migration `026` is additive; a down step is **not** provided and not needed. Portable: delete nothing; disable by project config. Both hosts keep evidence for the original runs.

### 15.4 Compatibility matrix

| Component | Old | New | Rule |
|---|---|---|---|
| Pack | `1.0.0` | `1.1.0` | pinned runs keep their Pack digest |
| Graph `implementation` | `0.1.7`..`0.1.11` | `0.2.0` | new capability required only by the new version |
| Core | `0.8.x` | `0.8.x` + additive method | Pack declares `requiredCapabilities['delivery-scheduling']` on new graphs only |
| Kernel | none | `1.0.0` | any semantic change requires a new kernel version and new fixtures; hosts never mix kernel versions inside one delivery |

## 16. Risks, assumptions, open items, work packages

### 16.1 Risks

| ID | Risk | Mitigation |
|---|---|---|
| R1 | Kernel grows into a second engine | Pure functions + event reducer only; no I/O; adapters stay thin; code review gate: no host-specific branch in kernel |
| R2 | Explorer state blow-up | small default model, explicit bounds, symmetry pruning by canonical aliasing, depth configurable per family, bounds reported |
| R3 | PostgreSQL lock contention or deadlock | single lock order by sorted `scope_key`, short transactions, `lock_timeout` with typed retry |
| R4 | Portable has no daemon so time-based transitions lag | derive on read; `next` reconciles; documented limit (`next` or `schedule reconcile` must be invoked); fixtures treat reconcile as explicit event |
| R5 | No provider quota API in either host | `quotaReadable=false` is the default and safe; local rolling budget; never claims provider truth |
| R6 | Stale-lock handling on Windows | same documented manual procedure as `runtime/engine.mjs`; no auto-delete; chaos tests |
| R7 | Core change seen as breaking | additive only, capability gated, patch line; legacy test suites unchanged |
| R8 | Graph README references `implementation@0.1.14` absent from Stacks (X1) | O1 below; comparator fail-closed |
| R9 | Reviewer confusion about two review bindings | binding kind shown in UI/CLI; validators reject mixing |
| R10 | Operator misconfigures shares | `validateShares` at set time and at every plan; unassigned host cannot dispatch |

### 16.2 Assumptions (confirm with owners)

| ID | Assumption |
|---|---|
| A1 | Kernel lives in Stacks (Pack-owned) and reaches Graph through trusted Pack imports. Alternative (kernel in Graph Core, synced to Stacks via `sync-core.mjs`) was rejected because Stacks owns policy and fixtures and the bridge already exists. |
| A2 | Capability name `delivery-scheduling@^1.0.0` is acceptable to Core owners. |
| A3 | Promotion merges into a delivery integration branch, never the default branch. |
| A4 | Portable harnesses can start a separate execution with isolation evidence (required already by `checkSeat`); otherwise development is explicitly serialized. |
| A5 | Per-ticket phase estimates come from the PE plan; the kernel does not guess durations. |
| A6 | "Independent review lead" (P1-08) maps to a PE or CTO who authored and integrated nothing in the candidate; confirm role mapping. |
| A7 | A cost unit for `estimatedCost` is provided by the pool observation (`unit`); if absent the balance is `unknown`. |

### 16.3 Open items (must close before Phase 01 release)

| ID | Item | Owner |
|---|---|---|
| O1 | Reconcile `implementation@0.1.12..0.1.14` (Graph references) with Stacks `workflows.json`; decide baseline set | PE + host maintainers |
| O2 | Confirm role/authority for "independent review lead" and for `settle-unknown` evidence acceptance | product owner |
| O3 | Decide whether pool config belongs only to account administrators in both hosts (Portable has no such role today; propose signed operator config) | host maintainers |
| O4 | Agree numeric defaults for `sealWaitMs`, request-rate tracking, backoff jitter bound (0 to 0.25) | PE |
| O5 | Confirm Phase 02 interface points (`matrixRuns` reserved, `exportScope` tags, `schedulingStateDigest` in freeze) | PE |

### 16.4 Work packages and order

| WP | Deliverable | Depends on | Exit criteria |
|---|---|---|---|
| WP0 | kernel skeleton: canonical, explain, policy, ledger, admission; fixtures F01 to F03, F10 to F12, F15; parity harness reference runner | none | L0 green; INV-CAP family explored with controls failing |
| WP1 | quota, clocks, seat availability; F04, F05, F13, F14 | WP0 | rolling budget and cooldown fixtures pass with restart steps |
| WP2 | deps, waves, promotion queue; F06 to F09 | WP0 | ordered promotion and stale signoff tests |
| WP3 | estimator, counters, segments; F16 to F22 | WP0, WP1 | exact numbers of 8.1 reproduced |
| WP4 | critical behavior, findings, convergence; F23 to F25 | WP0, WP2 | restricted-ledger exclusion property, vote immutability property |
| WP5 | baseline comparator, Pack `1.1.0`, graphs `0.2.0`/`0.1.0`, rules, skills, snapshot lock; F27 | WP0 | both hosts reject weaker plans; `npm run check` clean |
| WP6 | explorer, controls, QA records; F26 | WP0 to WP4 | every family has a failing control with shortest replay |
| WP7 | Portable adapter and CLI | WP0 to WP4 | L2 green, chaos tests green |
| WP8 | Graph adapter, migration, engine hooks, settings/UI, trusted import | WP0 to WP4 | L2, L3 green, Postgres variant green, legacy suites unchanged |
| WP9 | parity runs on both hosts, release records, QA sign-off, docs, runbook | all | 27 x 2 records, zero overdispatch, zero unsupported promotion, zero double counting (PRD closing) |

WP1 to WP5 can proceed in parallel after WP0. WP7 and WP8 can start against the stable kernel API after WP0 and absorb later modules as they land (the adapter is data-driven by kernel exports).

## Appendix A. Traceability

| PRD item | Kernel | Portable | Graph | Cases |
|---|---|---|---|---|
| P1-01 concurrency | policy, ledger, admission | `scheduler-host`, CLI `policy`/`plan` | `capacity-service`, `dispatch-admission`, `settings` | F01 F02 F03 F10 F11 F12 F15 F17 |
| P1-01 shares, legacy, lost attempts | ledger, policy `validateShares` | pool files, lease fence | pool tables, `graph_capacity_entry`, `workspace-lease` | F10 F12 F17 |
| P1-02 rate, quota | quota | pool files, observations | `pool-health`, pool tables | F04 F05 F13 |
| P1-02 clocks, seats | clocks | `seats.mjs` | `delivery-limits`, `model-seats`, `seat-dispatch` | F14 F18 |
| P1-03 preflight, deps | deps | `scheduler-host` | `capacity-service` + plan store | F06 F09 |
| P1-04 tickets, candidates, promotion | waves | worktrees, promotion markers | `scheduling-ledger`, effect ledger | F06 F07 F08 F15 |
| P1-05 Council, rework, binding | findings, waves | blind packet, review stores | seat dispatch, `review-context`, `finding-store` | F02 F07 F24 |
| P1-06 budgets, estimate, segments, counters | estimate, counters, clocks | counters mirrored | `delivery-limits`, engine hooks | F16 F18 F19 F20 F21 F22 |
| P1-07 critical behavior | critical | pre-review in `schedule plan` | eligibility step in admission | F23 |
| P1-08 findings, convergence | findings | file stores | tables + triggers | F24 F25 |
| P1-09 scheduler tests | invariants, explore | replay adapter | replay adapter | F26 |
| F27 baseline | baseline | `start`, `schedule preview --enable` | `startRun`, `validateSettings`, `pack-activation` | F27 |

## Appendix B. Invariant catalog (Phase 01)

`INV-CAP-01..08` (capacity), `INV-QUO-01..05` (quota), `INV-QUE-01..02` (queue), `INV-CLK-01..03` (clocks: 01 overlap once, 02 pause rule, 03 repair progress counted once across levels), `INV-CNT-01..03` (counters), `INV-PRM-01` (promotion), `INV-APR-01` (stale approval), `INV-BUD-01` (budget inheritance), `INV-REV-01..07` (01 no seat before evidence, 02 votes unchanged, 03 restricted ledger hidden, 04 promotion needs exact SHA and all passes, 05 convergence reset only on progress, 06 Council only after checks pass, 07 binding kinds not interchangeable), `INV-BASE-01` (baseline monotone), `INV-NOW-01` (unknown never passes). Each has: statement, preconditions, check function, minimal fixture, faulty control, owner. Reserved: `INV-HND-*`, `INV-LAT-*`, `INV-REV-R-*` (Phase 02).

## Appendix C. Reason-code starter catalog (closed, versioned)

`policy_paused`, `policy_unverifiable`, `share_unassigned`, `legacy_snapshot_insufficient`, `project_cap`, `wave_cap`, `delivery_cap`, `pool_cap`, `provider_cap`, `reviewer_cap`, `resource_unavailable`, `resource_exclusive`, `rate_window`, `pool_frozen`, `pool_exhausted`, `reset_unknown`, `balance_unknown`, `finish_reserve`, `local_budget_wait`, `history_gap`, `dependency`, `integration_prerequisite_pending`, `write_conflict`, `preflight_gap`, `pre_review_evidence_missing`, `convergence_paused`, `coupled_incomplete`, `awaiting_predecessor`, `reconcile_required`, `unmanaged_execution`, `checkpoint_stale`, `segment_mid_wave`, `segment_empty`, `segment_unauthorized`, `clock_retroactive`, `baseline_weaker`, `baseline_missing`, `baseline_unprovable`, `counter_relabel`. Parity compares these codes; prose is host-localized.
