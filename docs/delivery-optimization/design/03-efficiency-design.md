# Technical Design 03 · Models, context and efficiency

Design for PRD [03 Efficiency](../03-efficiency.md) · Draft v0.5 · Status: proposed, no runtime code changed by this document
Applies to: `PolyForge-Stacks` (Stacks, shared definitions and Portable Agent Harness) and `Paperclip-PolyForge-Graph` (Graph, Paperclip Graph Runner)
Builds on: [Technical Design 01](01-flow-design.md) (scheduling kernel, ledger, quota, clocks, findings) and [Technical Design 02](02-continuity-design.md) (continuity kernel, events, allowlist views, decisions, matrix)
Audience: Principal Engineers, Lead Engineers, host maintainers, QA, finance and platform owners

## 0. How to read this document

| Section | Answers |
|---|---|
| 1 | What is decided, in one page |
| 2 | What exists today, grounded in both checkouts, discrepancies, and the Phase 01 and 02 surface this design relies on |
| 3 | Architecture: one pure efficiency kernel beside the scheduling and continuity kernels, two thin host adapters |
| 4 | Policy, modes, preview and revisions (P3-01) |
| 5 | Identity, eligibility, routing and fallback (P3-02): requested versus executed, unknown identity, quota, price and cooldown kept apart |
| 6 | Quota and concurrency advice (P3-03) |
| 7 | Role-specific context packs and tenant isolation (P3-04) |
| 8 | Failure escalation (P3-05) |
| 9 | Usage ledger, windows and the metric engine (P3 section 4, E05, E07, E09) |
| 10 | Review and verification costs (P3-06, E11, E12) and the explicit exclusion of Bakeoff |
| 11 | Cohorts, coverage, denominators and the export (reports, JSON, readable) |
| 12 | Automation withdrawal, quarantine, history preservation (E08) |
| 13 | Host adapters, commands, authority matrix |
| 14 | File-by-file change plan, both repositories |
| 15 | Test plan covering E01 to E12 |
| 16 | Rollout, rollback, migration |
| 17 | Risks, assumptions, open items, work packages WP0 to WP9 |
| A to E | Traceability, invariants, reason codes, wire schemas, worked numeric examples |

Normative words **must**, **must not**, **may** carry their usual meaning. Every "must" that restates a PRD rule cites the item (for example `P3-02.5` is rule 5 of P3-02 in [03-efficiency.md](../03-efficiency.md); `P3-M` is the metrics table of PRD section 4; `P3-06` bullets are cited `P3-06.a`, `.b`, `.c`). A path named without "new" exists today and was inspected. Phase 01 and Phase 02 symbols are named as they appear in the **working tree** of both checkouts, which already holds the scheduling kernel `1.1.0` and a first cut of the continuity kernel (section 2.4 lists what Phase 03 relies on).

## 1. Decisions in one page

| # | Decision | Why |
|---|---|---|
| D1 | All Phase 03 semantics live in **one pure, deterministic efficiency kernel** at `PolyForge-Stacks/shared/adlc/efficiency/` (no I/O, no clock, no randomness, imports only `node:crypto` and relative modules including `../scheduling/index.mjs` and `../continuity/index.mjs`). Portable calls it directly. Graph consumes it through the existing trusted-Pack import path. The dependency is one-way: efficiency imports scheduling and continuity, never the reverse. | Phase 01 D1 and Phase 02 D1 reasoning: parity is true by construction and tests compare **adapters**, not two implementations. `scripts/distribution.mjs` already forbids non-`node:` externals. |
| D2 | **Measure by folding existing events; add no measurement event types.** E09 and P3-06 are reproduced from scheduler ledger entries, `cost.recorded`, `job.*`, `finding.*`, `review.*`, `matrix_job.started` and matrix attempts, `ticket.verified` and the Graph decision stream. When a field a metric needs is absent the metric reports `unknown` with coverage, never a guess. | PRD P3-06 ("normal authorized pilot events"), Graph companion text ("measure P3-06 from existing events only"). |
| D3 | **Routing is explanation first.** `routeSeat()` returns a closed-catalog, replayable `RoutingExplanation` (exclusions with class and reason code, waits with release condition, the winner, factors with sample sizes). A recommendation reserves nothing and is rechecked by Phase 01 admission at dispatch. | P3-01 preview, P3-02.4. |
| D4 | **Four independent axes, never merged into one flag:** `diversityEligible` (a pure function of declarations and identities), `identityState` (`verified`, `mapped-unverified`, `unknown`, `mismatch`), `quotaState` (balance known, stale, missing, conflicting) and `priceState` (`known`, `unknown`, `version-changed`). Cooldown, queue and capacity are a fifth input, **`startupDelay`**, that is excluded by construction from `diversityEligible`. A property test varies pool status over all values and requires `diversityEligible` to be byte-identical. | P3-02.1 ("Keep throttled or cooling seats eligible but waiting"); E10; Graph companion text ("Cooldown delays startup without changing diversity eligibility"). |
| D5 | **Attribution follows the executed identity.** Planning evaluates the requested identity, signing evaluates the **executed** identity from heartbeat or harness receipt. Requested A and executed B attributes to B. An executed identity that is unknown, unmapped or contradictory yields `independence: 'unproven'`, the verdict is retained as history and cannot satisfy a three-seat requirement. | P3-02.5, E01. |
| D6 | **No substitution without authority and reliable identity.** Fallback is the existing ordered, pinned `fallback` of a seat profile, additionally gated by `substitutionRules` in the efficiency policy and by D3 diversity. Aliases, roles and reasoning levels never create an identity. Missing pinned seat: show lawful options, wait for a decision. | P3-02 last paragraph, E02, E10. |
| D7 | **Tenancy is a type, not a filter.** Every read model carries `ScopeKey = {companyId, projectId}`. Kernel functions accept only a `ScopedInput` whose records all carry that same key, and **throw `scope_violation`** on a foreign record. Cross-project reporting is a separate, default-off capability with its own aggregate-only view schema. Restricted material is excluded by the Phase 02 **allowlist projections** (`projectAllowlisted`), never by keyword filtering. | P3 section 1, P3-04, Graph companion text. |
| D8 | **Context is a manifest of fragments with digests and a fit decision, never a truncation.** `buildContextPack()` fits mandatory evidence first, selects optional context by risk and relevance, and when mandatory input does not fit it returns `split`, `tracked-sections`, `approved-larger-model` or `blocked`, never a shortened criterion. Caches are keyed by `(projectId, role, visibility, version, digest)`. | P3-04, E03, E04, E07. |
| D9 | **Characters are not tokens.** Every size carries `{unit, value, basis}`; `basis` is `measured-tokens` or `characters-only`. Ratios and cost metrics refuse a `characters-only` input; comparable results compare equal on the same input and are labelled with their unit. | E07; `contextInventory()` already states `unit: 'UTF-16 code units'` and `modelRequestMeasured: false`. |
| D10 | **The metric engine is one pure function over a normalized `EfficiencyFacts` document**, built by each host adapter from its existing stores. Rounding happens once at the end. Zero denominator is `{state:'no-sample'}`, never 0 or NaN. | P3-M rounding rules; E05, E09, E11, E12. |
| D11 | **Allocation, prior attempts and window sources are first-class in the output.** Direct cost, allocated cost, shared cost split, repair cost, failed and unattributed cost, price version, window source and window boundaries appear in the export so a reader can recompute every number. | PRD "Show unfinished, failed and unattributed costs, coverage and price version"; Graph companion text ("Keep prior attempts, allocations and window sources"). |
| D12 | **Matrix rows are counted separately by build.** The dedupe key is `(projectId, deliveryId, subjectVersion, buildDigest, approvedPlanDigest, rowId)` per category. The same failure on one build counts once; the same row failing on a different build counts again. Matrix counts never feed `fullRegressions`, `runResets` or `candidateRegressions`. | P3-06.c; E12; Phase 02 INV-MTX-03. |
| D13 | **No Bakeoff.** There is no experiment arm, extra seat, shadow reviewer, control group or randomization in v0.5. Pilots read normal authorized events and a fixed-assignment baseline. A static scan test fails the build if a Bakeoff entry point appears. | README v0.5 delta, P3-06 first sentence, E12 ("No experiment starts"). |
| D14 | **Automation is a mode of a pinned policy revision.** `fixed`, `advisory`, `automatic` are values of `mode` in a revision. Withdrawing automation appends a revision with `mode: fixed` and the last approved assignments; history, active checks and prior reports are preserved and nothing is deleted. | P3 section 1, E08, section 5 Exit row. |
| D15 | **Targets are hypotheses and evidence is gated.** Pilot comparisons require 20 comparable completed tickets with full usage per group. Below that the report states facts only and the recommender is silent. Hosts are never netted against each other. | PRD "Pilot and success criteria". |
| D16 | **Three-valued evidence everywhere** (`pass`, `fail`, `unknown`) with the Phase 01 D10 combinator. Missing usage, unknown price, unknown identity and unknown balance stay `unknown` through every function. | README "Never ... turn unknown into passed". |

## 2. Grounding: what exists today

### 2.1 PolyForge-Stacks

| Area | Files and symbols inspected | Relevance to Phase 03 |
|---|---|---|
| Seat contracts | `shared/adlc/product-method-contracts.mjs`: `validateSeatDeclaration` (fields `name`, `distinctVendor`, `judgeVendorNotIn`, `minSeats`, `onUnavailable`, `waitDeadlineMs`), `resolveSeatOrder` (layer precedence `paperclip-agent` < `company-profile` < `project-profile` < `project-node-seat` < `run-override`), `checkSeatConstraints` (vendor strings only), `adlcProjectConfigSchema` (has `delivery`, `pools`, `seats`, `profiles` with `fallback`), `metricDefinitions` (automation baselines: dispatch, checks, reviews, rework, integration, waits, gateWaitTime, reworkRate, firstCIPassRate, autoMergeRevertRate) | The policy extension point and the existing metric vocabulary. `checkSeatConstraints` compares **vendor strings** and has no notion of executed identity; Phase 03 supplies effective receipts instead of editing it. |
| Diversity | `shared/adlc/review-diversity.mjs`: `differentModels` (rejects equal requested model strings, then requires **known** `identity.family`, differing family or known differing version), `independentModels` (requires known vendor), `selectReviewTeam` (prefers a full vendor split, otherwise the most vendors, labelling `diversity: 'family-or-version'`) | Already fail-closed on unknown identity. It reads `requested?.model ?? model` and the identity of the **requested** model, so it is correct only if fed the executed identity. Phase 03 feeds `effectiveReceipt()` (5.3). |
| Portable seats | `runtime/seats.mjs`: `checkSeat` (enumerates complete assignments from `trust.models`, compares `payload.actor`, `payload.model` and `isolationEvidence` to the chosen row, rejects shared sessions), `seatAvailability(seat, pool, waits)` → `{eligible, present, blockedBy}` with `blockedBy` ∈ `cooldown`, `capacity`, `seat_absent`, `seatAbsenceElapsed` | Today `eligible` and `blockedBy` are separate fields already. `checkSeat` compares `payload.model` string equality only: no provider, family, version, no identity state, no reasoning. This is the Portable seam for E01 and E02. |
| Scheduling kernel `1.1.0` | `shared/adlc/scheduling/{quota,clocks,counters,ledger,admission,findings,transfer,canonical,index}.mjs`: `poolAdmission` (causes `manual-recovery`, `exhausted`, `reset-unknown`, `cooldown`, `rate_limit`, `history_gap`, `local_budget`, `finish_reserve`, `pool_cap`), `balanceStatus` (`known`/`stale`/`missing`/`conflicting`), `reduce` for pool events including `pool.usage_recorded` (`usageKey`, `units`, `window`), `charge`/`chargeKey`, `classifyEvent` (`matrix_job.started → matrixRuns`), ledger states and `occupies`, `projectForPe` (`exportScope: 'restricted'`), `projectSchedulingForTransfer`, `normalizeForCompare`, `sha256` | Capacity, balance freshness, windows and counters are reused as inputs. No change to F01 to F27 behavior. |
| Continuity kernel `1.0.0` (first cut) | `shared/adlc/continuity/{events,fold,jobs,decisions,matrix,voice,ids,fence}.mjs`: event chain (`createEvent`, `verifyEvents`), `foldDelivery`, `recordLateResult` (`cost.recorded{costKey, attemptId, usageEventId, amount, unit, trusted}`, `cost.claimed` untrusted, optional `pool.usage_recorded`), `costKey = sha256([attemptId, usageEventId])`, `decideApplicability`, `chargeMatrixStart` (key `sha256([matrixId, operationId])` with per-build limit), `selectAttempt`, `verifyMatrixBundle` (manifest fields `planDigest`, `matrixDigest`, `buildDigest`, `subjectVersion`, rows by `rowId`/`attemptId`), `DECISION_COLUMNS` (includes `modelRef` in `provider/model@version` form or `unknown`), `buildSnapshot`, `renderFinal` | Cost, job, matrix and decision events are the **existing events** Phase 03 folds. `modelRef`'s canonical form is reused as the identity string. `foldDelivery` currently materializes only `delivery.bound`, `owner.acquire`, `job.intent_written` and `cost.recorded`; Phase 03 relies on the Phase 02 design's full fold of `attempts{}` (root attempt, ticket, role, candidate) and `matrix{}` (section 2.4). |
| Portable runtime | `runtime/scheduler-host.mjs` (`schedulingSnapshot`, `schedulerStatus`), `runtime/scheduler-store.mjs` (`withLocks`, `readDocument`, `writeDocument` with `expectedRevision`, `appendEvent`, `readEvents`), `runtime/continuity-store.mjs` (`continuityRoot`, `deliveryDirectory`, `readDelivery`, `appendContinuityEvent`, `continuityViews`), `runtime/review-evidence.mjs` (`reviewPacket`), `runtime/harness-confirmation.mjs` | State layout and locking to reuse for policy revisions and report exports. |
| Contracts and docs | `docs/handoff.md`, `docs/architecture.md`, `docs/running.md`, `docs/delivery-optimization/{README,03-efficiency,voice,screenshot-matrix}.md`, `docs/delivery-optimization/examples/decisions.tsv` | Documents to extend and a TSV example whose columns already carry `modelRef`. |
| Build and distribution | `package.json` (`files`, `test:portable` explicit list, `test:scheduling`, `test:continuity`), `scripts/portable.mjs`, `scripts/distribution.mjs`, `scripts/build.mjs`, `shared/definitions.lock.json` | New files must be listed in `package.json` `files` and the test lists. `controls/`, `fixtures/`, `properties/` stay out of the release manifest. |

### 2.2 Paperclip-PolyForge-Graph

| Area | Files and symbols inspected | Relevance to Phase 03 |
|---|---|---|
| Seat dispatch | `src/plugin/seat-dispatch.mjs` (`createSeatDispatch` → `resolveSeat({companyId, engine, run, node, config, attempt})`): builds `seats` from role bindings and the layered profile, pins prior `model-seat-dispatch` selections, derives `failureBySeat` from the previous attempt's `model-seat-runtime` record, filters code-council agents that authored or integrated, calls `planModelSeats`, and on `null` records a `model-seat-unavailable` decision (`reason: 'Model seat constraints could not be satisfied'`) and returns `waiting_seats`, `blocked` or `waiting_human` via `seatUnavailable` | The explanation is a single English string today. Why a seat was excluded (unauthorized, no identity, same vendor, pool cooling) is lost. This is the Graph seam for P3-02 and E02/E10. `excludedMs` exists in `seatUnavailable` but `createSeatDispatch` never passes it. |
| Seat planning | `src/plugin/model-seats.mjs`: `infrastructureFailure` (429, 5xx, timeouts, `auth_expired`, `model_offline`, `provider_quota`, `adapter_engine_unavailable`), `choices()` (fallback only after an infrastructure failure, `identity` taken from `project.modelIdentities[resolvedModel]`, vendor from `modelVendors`, `adapterVendors`, defaults; `actual: {harness:'unverified', model:'unverified'}`), `planModelSeats` (enumerates assignments, `valid()` requires known vendors for distinct-vendor seats, delegates to `selectReviewTeam`), `seatUnavailable(declaration, firstWaitAt, now, excludedMs = 0)` | Selection returns only the winner (or `null`). It never says which candidates it rejected or why. Identity is taken from the **requested** model. |
| Seat runtime | `src/plugin/seat-runtime.mjs` `reconcileSeatRuntime`: on `agent.run.finished|failed|cancelled` finds the dispatch by `agent_run_id`, sets `actual = {harness: reported(adapterType), model: reported(model)}` (`'unverified'` when missing), derives `failure`, records `model-seat-runtime` decision `{attempt, selection, actual, failure, fallback}`, and may `retryNode` | The heartbeat identity already reaches a durable decision. It is never compared to `selection.requested`, never mapped to a vendor or family, and never feeds independence. This is the E01 seam. |
| Review context | `src/plugin/review-context.mjs`: `reviewPacket` (copies `run.input` and full candidate `output`/`evidence`, withholds only peer council opinions), `projectReviewRun`, `contextInventory(parts)` (`unit: 'UTF-16 code units'`, `modelRequestMeasured: false`, detects `[truncated;` and `[nested content omitted;` markers), `handoffSnapshot` | `contextInventory` is the only context accounting that exists and it is characters only (E07, E03). `reviewPacket` is not an allowlist (Phase 02 Y5, fixed by `reviewPacketAllowlist` there). |
| Independence check | `src/plugin/scheduling-verify.mjs` `verifyUnitExecution({... checkReviewIndependence ...})`: verifies the reservation, fence, execution ID and agent ID, and for `role_class === 'review'` requires an injected `checkReviewIndependence(...) === true`, otherwise quarantines with `unmanaged_execution` | The injection point where **executed** independence is enforced at signing time (D5). |
| Scheduling services | `src/plugin/{capacity-service,scheduling-store,scheduling-ledger,pool-health,finding-store,ui-scheduling}.mjs`: `createCapacityService` (admission closed until legacy occupancy is provable; `recordPoolEvent` with CAS), `poolEventFromFailure`, `poolEventFromBalance`, `schedulingView(scheduling)` | Pool events and the Phase 01 UI projection to extend. |
| Continuity services | `src/plugin/continuity-store.mjs` (`createOwner`, `claimOwner`, `listEvents`, `appendEvent` with fence, quarantine), `migrations/026_delivery_scheduling.sql`, `migrations/027_delivery_continuity.sql` | Event store and migration numbering (next free number is `028`; Phase 02 reserved `028` to `031`, so Phase 03 uses `032` and later, section 14.2). |
| UI and data | `src/plugin/ui-data.mjs` (`useGraphData` fetches `/api/plugins/pohlee.polyforge-graph/api/graph?companyId&issueId&runId` with `credentials: 'same-origin'`), `ui-run-evidence.mjs`/`.jsx` (`runEvidenceReports`, renders artifact bodies, citations and related artifacts for a run), `ui-review.mjs`, `ui-scheduling.mjs`, `ui-settings.jsx` | Data route and render patterns. `RunEvidence` renders raw artifact bodies via `RecordedValue`; reports must not reuse that renderer for restricted data. |
| Company API | `src/plugin/company-api.mjs` (`identity(companyId, hostActor)`, `settings`, exposes `automationMetricDefinitions` to humans only), `src/core/automation-metrics.mjs` (`automationMetrics(state, {projectId, from, to})`, filters runs by `run.input.projectId`) | Authenticated, company-scoped entry and an existing project-scoped metrics precedent. Phase 03 reports follow its scoping rule and extend, not replace, it. |
| Pools and settings | `src/plugin/settings.mjs` (`validateSettings`), `migrations/026` (`graph_pool`, `graph_pool_share`, `graph_pool_start`, instance-level, no company FK), `adlcProjects[projectId].{seats, profiles, modelVendors, adapterVendors, modelIdentities, effortFields, sideEffectFreeNodes}` | The project configuration that already carries `modelIdentities` (family, version) and `modelVendors`. Pool tables have **no company key**, which is a tenancy hazard for reports (section 7.6). |
| Tests | `tests/plugin/model-seats.test.mjs` (aliases, fallback only after infrastructure failure, council author exclusion), `tests/core/automation-metrics.test.mjs`, `tests/core/reviewer-blind.test.mjs`, `tests/e2e/review-context.test.mjs`, `tests/e2e/scheduling-*.test.mjs`, `tests/plugin/{capacity-service,pool-health,continuity-store,scheduling-verify,finding-store}.test.mjs` | Conventions: `node:test`, in-memory persistence doubles, PostgreSQL variants under `POLYFORGE_RUN_POSTGRES_TESTS=1`. |

### 2.3 Discrepancies found while inspecting (resolve, do not work around)

| ID | Finding | Consequence in this design |
|---|---|---|
| Z1 | Graph `planModelSeats` and `choices()` assign `identity` from `project.modelIdentities[requestedModel]`; `reconcileSeatRuntime` stores `actual.model` as a bare string and never maps it. Independence is therefore computed from what was **asked for**. If the harness runs model B, vendor and family claims still describe A. | `resolveExecutedIdentity()` (5.2) maps the executed model string through the same inventory. The independence gate in `verifyUnitExecution` receives executed identities only (5.7). |
| Z2 | Portable `checkSeat` accepts a signing payload when `payload.model === chosen.model` as a string. Two aliases that resolve to one underlying model compare **unequal** and pass; a string match proves nothing about the executed model because the payload is agent-reported. | `checkSeat` keeps its contract and gains a second step: `proveExecutedIdentity()` over host-observed evidence (`harnessExecution()`), not the agent payload (5.7). The payload remains a claim. |
| Z3 | Graph `model-seat-unavailable` records one English sentence. Phase 01 design 6.9 promised `cause: absence|capacity|cooldown`; the landed `createSeatDispatch` does not compute `excludedMs` or record a cause. | Phase 03 owns the structured explanation (5.5) and closes this gap for both hosts. If Phase 01 lands the cause first, WP2 only adds fields. |
| Z4 | Graph instance-level pool tables (`graph_pool`, `graph_pool_share`, `graph_pool_start`) carry no `company_id` on the pool row or on `graph_pool_start`. A pool shared across companies leaks start times and counts to any report that reads the pool. | Reports never read pool rows directly. They read the project's **share row** and the project's own ledger. Pool-level numbers are shown only as `{occupiedByThisProject, poolCap, otherActivity: 'not-shown'}` (7.6). |
| Z5 | There is no durable token-usage event in either host today. The only usage-bearing existing events are `cost.recorded`/`cost.claimed` (continuity, from late results and receipts), `pool.usage_recorded` (units only, no unit label) and the Graph `host/experiment.mjs` metrics object (`requests`, `inputTokens`, `outputTokens`) used by shadow/experiment paths. | Phase 03 adds **no new measurement event type**. It defines the `UsageFact` view over `cost.recorded` (with optional enrichment fields, 2.5) and states precisely what becomes `unknown` without them (9.2). Where a host genuinely never records usage, coverage is low and the report says so. |
| Z6 | `pool.usage_recorded` has `units` (integer) but no unit name, so requests, tokens and time are indistinguishable in the scheduler stream. | The efficiency kernel never reads `units` as tokens. Token facts come from `cost.recorded.unit === 'tokens'` only. `pool.usage_recorded` is used solely for window-consumption context (6.4). |
| Z7 | Graph companion doc names Phase 03 as "Explain eligibility and fallback in seat dispatch" and references `ui-run-evidence.*`; `ui-run-evidence` renders research reports for discovery runs. | Phase 03 adds a **separate** report surface (`ui-efficiency.*`), and constrains the evidence UI only through the allowlist projection when a model-provenance block is attached to a run view (13.2). |
| Z8 | The Phase 02 design assigns Pack `1.2.0`, migrations `028` to `031`, scheduling kernel `1.1.0` and continuity kernel `1.0.0`. The working tree contains only a first cut of continuity (section 2.1). | Phase 03 lists the Phase 02 symbols it **requires** (2.4). Where a Phase 02 package has not landed, the dependent Phase 03 package is gated on it (17.4 dependency column), not re-implemented. |

### 2.4 Phase 01 and 02 surface relied on

Relied on unchanged:

| From | Symbols |
|---|---|
| Scheduling | `sha256`, `canonical`, `normalizeForCompare`, `poolAdmission`, `balanceStatus`, quota `reduce`, `normalizePolicy`, `effectivePolicy`, `previewPolicy`, `planDispatch`, `scopesFor`, `charge`, `chargeKey`, `classifyEvent`, `mergeIntervals`, `overlapMs`, `absenceElapsed`, `occupies`, `projectForPe`, `projectForReviewer`, `canPromoteFindings`, `compareBaseline` |
| Continuity | `createEvent`, `verifyEvents`, `foldDelivery`, `acquireOwner`, `costKey`, `recordLateResult`, `decideApplicability`, `chargeMatrixStart`, `selectAttempt`, `verifyMatrixBundle`, `encodeDecisionsTsv`, `buildSnapshot`, `projectAllowlisted`, `reviewPacketFor` (Phase 02 section 5.2) |
| Hosts | `withLocks`, `readDocument`, `writeDocument`, `appendEvent`/`readEvents`, `harness-confirmation`, Graph `createCapacityService`, `verifyUnitExecution`, `reconcileSeatRuntime`, `engine.recordDecision` |

Required from Phase 02 **before** the matching Phase 03 package merges (gates in 17.4):

| # | Requirement | Used by |
|---|---|---|
| R1 | Full `foldDelivery` projection of `attempts{}` with `attemptId`, `rootAttemptId`, `ticketId`, `candidateId`, `role`, `agent{identity, actualModel}`, `operationId` | usage attribution (9.3) |
| R2 | `matrix{}` projection with per-row attempts, `rowId`, `buildDigest`, `planDigest`, `subjectVersion`, `checkResults`, `fallbackReason`, `provider` | P3-06.c, E12 |
| R3 | `projectAllowlisted(kind, record, audience)` and `VIEW_SCHEMAS` registry open to new kinds | tenancy and export (7, 11) |
| R4 | Instance-wide attachment/export versioning pattern (`graph_cont_export`, `decisions.tsv` sidecar) | report export (11.5) |

Additive changes to Phase 01 and 02 kernels needed by Phase 03 (owned by WP0, merged first):

| # | Change | Compatibility rule |
|---|---|---|
| S1 | Continuity `cost.recorded` body accepts optional enrichment fields `occurredAt` (ISO UTC), `priceRef` (`{version, unitPrice, currency}`), `poolId`, `scope` (`{ticketId?, candidateId?, epicId?}`), `phase` (`dev|rework|integration|review|verification|handoff|orchestration`), `identityRef` (`modelRef`) | Optional. Absent fields keep Phase 02 behavior. `costKey` is unchanged, so replays stay idempotent. A fixture asserts old events fold identically. |
| S2 | `decision.recorded` rows already allow `modelRef`; add the reason code `identity_unmapped` to the closed catalog | Catalog is additive. |
| S3 | `chargeMatrixStart` additionally returns `{charged, key, buildDigest, subjectVersion}` and the continuity fold keeps `matrix.starts[]` | Return value gains fields only. |

Gate: `test/efficiency-compat.test.mjs` replays F01 to F27 and R01 to R26 and requires identical `normalizedTraceDigest` to the Phase 01 and Phase 02 records.

### 2.5 Enrichment fields: what each metric needs and what happens without it

| Metric input | Existing source | Field needed | If absent |
|---|---|---|---|
| Tokens per attempt | `cost.recorded.amount` where `unit = 'tokens'` | none | no usage: attempt is `usage: unknown` (coverage), never 0 |
| Occurrence time | `cost.recorded.occurredAt` (S1), else the ledger entry's `entry.started` time for the attempt | `occurredAt` or entry times | usage is `unbucketed`, counted in totals, excluded from per-window metrics, listed in coverage |
| Price | `cost.recorded.priceRef` (S1), else pricing table in the policy by `(model, version, at)` | `priceRef` | fees `unknown` for that attempt; token metrics unaffected |
| Executed identity | Graph `model-seat-runtime.evidence.actual` (existing), Portable `state.assignments[node].seat` + `harnessExecution()` (existing) | model string and harness | identity `unknown` |
| Ticket and candidate scope | Phase 02 `attempts{}` (R1) | none | cost is `unattributed` and reported as such |
| First readiness, integration | Phase 01 `ticket.ready_observed`, `ticket.verified`, `candidate.promoted` | none | latency `unfinished` |
| Review verdict, findings | Phase 01 `graph_vote`, `graph_finding_original`, `finding.disposition`, `finding.closure`; Portable stores | none | blocker ratios `no-sample` |

## 3. Architecture

```
            PolyForge-Stacks / shared/adlc/efficiency/   (pure kernel, versioned, imports scheduling + continuity)
 policy.mjs  identity.mjs  eligibility.mjs  routing.mjs  quota-advice.mjs  context.mjs  cache.mjs  escalation.mjs
 usage.mjs  windows.mjs  stats.mjs  metrics.mjs  review-costs.mjs  cohort.mjs  report.mjs  scope.mjs  withdraw.mjs
 explain.mjs  invariants.mjs  index.mjs  fixtures/E01..E12.json  controls/  properties/  templates/
                          |                                              |
      runtime/efficiency-host.mjs  (Portable)               src/plugin/efficiency-service.mjs  (Graph)
      store: <commonRoot>/.polyforge/local/efficiency/      store: PostgreSQL 032_* tables
      trigger: invocation (models/quota/context/report)     trigger: seat dispatch, heartbeat, report route
      reads: scheduler + continuity stores read-only        reads: scheduling + continuity tables read-only
                          |                                              |
                          +------------------ parity harness ------------+
                           scripts/efficiency-parity.mjs (both repos)
```

### 3.1 Kernel contract

All kernel functions are pure: same JSON in, same JSON out, canonical key order and sha256 digests from Phase 01 `canonical.mjs`. `now` is an explicit argument. Randomness never appears. The kernel never reads a file, a database or an environment variable, and never sees a prompt, a business payload or a secret (it receives digests, sizes and identifiers).

```
normalizeEfficiencyPolicy(doc)                     -> Policy | PolicyError
classifyPolicyChange(before, after)                -> 'tighten' | 'loosen' | 'mixed' | 'neutral'
rollbackPolicy(history, revision, userLimits)      -> { revision, clamped[] }
resolveExecutedIdentity(observation, inventory)    -> IdentityRecord               // 5.2
effectiveReceipt(selection, identity)              -> receipt for review-diversity   // 5.3
proveTeamIndependence(receipts, declarations)      -> IndependenceProof             // 5.3
explainSeats(input)                                -> RoutingExplanation            // 5.4 and 5.5
previewRouting(input)                              -> RoutingPreview                // 4.4
adviseQuota(snapshot, policy)                      -> QuotaAdvice                   // 6
buildContextPack(input)                            -> ContextPack                   // 7
classifyFailure(event) / escalationDecision(...)   -> FailureCategory / Escalation  // 8
deriveUsageLedger(facts, policy)                   -> UsageLedger                   // 9.3
computeMetrics(facts, policy, options)             -> MetricSet                     // 9.4 to 9.7
computeReviewCosts(facts, policy)                  -> ReviewCostSet                 // 10
buildReport(facts, policy, options)                -> Report { json, readable, digest, coverage }  // 11
assertScope(scopeKey, records)                     -> void | throws scope_violation // 7.5
withdrawAutomation(policyHistory, request)         -> { revision, preserved[], quarantined[] }     // 12
evaluateInvariants(state) / explore(spec)          -> Violation[] / report
```

`Report.json` is the machine export. `Report.readable` is a rendering of the **same** model from a closed phrase catalog (same discipline as Phase 02 D14): parity compares models, never prose.

### 3.2 Inputs the kernel accepts

Hosts build one canonical **`EfficiencyFacts`** document from their own stores, read-only (nothing is written while building it, the same rule as Phase 02 4.3):

```json
{
  "schema": "polyforge.efficiency-facts/1",
  "scope": { "companyId": "c1", "projectId": "p1" },
  "asOf": "2026-12-14T10:00:00Z",
  "basis": { "schedulerSeq": 402, "schedulerDigest": "sha256:...", "continuitySeq": 118, "continuityDigest": "sha256:..." },
  "deliveries": [ { "deliveryId": "d1", "deliveryKey": "run-9", "approvedAt": "...", "candidateAcceptedAt": null } ],
  "tickets":     [ { "ticketId": "T1", "deliveryId": "d1", "waveId": "w1", "risk": "medium", "readyAt": "...", "firstIntegratedAt": "...", "verified": true } ],
  "attempts":    [ { "attemptId": "a1", "rootAttemptId": "a1", "ticketId": "T1", "candidateId": null, "role": "development", "phase": "dev",
                     "startedAt": "...", "endedAt": "...", "result": "accepted|failed|cancelled|invalid-environment|pending", "provenance": { } } ],
  "ledger":      [ { "entryId": "e1", "ticketId": "T1", "waveId": "w1", "role": "development", "poolId": "p-a", "state": "released", "startedAt": "...", "exitedAt": "..." } ],
  "capacity":    [ { "at": "...", "projectCap": 3, "waveCaps": { "w1": 2 }, "poolCaps": { "p-a": 1 }, "externalOccupancy": { "p-a": 0 }, "cooling": [] } ],
  "usage":       [ { "usageKey": "...", "attemptId": "a1", "amount": 100, "unit": "tokens", "trusted": true, "occurredAt": "...", "scope": { "ticketId": "T1" }, "priceRef": null } ],
  "findings":    [ { "findingId": "...", "originalOf": null, "seat": "council-a", "candidateId": "c1", "reviewScope": "candidate", "duplicateOf": null, "transportReplayOf": null, "blocking": true, "disposition": "fixed|rejected|deferred|duplicate|open", "closure": { "verified": true, "independent": true, "reopened": false } } ],
  "reviews":     [ { "reviewId": "...", "candidateId": "c1", "fees": { "amount": 12, "currency": "unit", "complete": true }, "submittedAt": "...", "lastVerdictAt": "..." } ],
  "returns":     [ { "candidateId": "c1", "reviewScope": "candidate", "reason": "missing-evidence", "at": "..." } ],
  "stops":       [ { "candidateId": "c1", "kind": "stalled-review", "remainingBlockers": 2, "at": "..." } ],
  "matrix":      [ { "projectId": "p1", "deliveryId": "d1", "subjectVersion": "v1", "buildDigest": "sha256:b1", "planDigest": "sha256:p1", "rowId": "r1", "attemptId": "m1", "category": "failed|missing", "reasonCode": "..." } ],
  "windows":     [ { "poolId": "p-a", "source": "fixed-observation-5h", "start": "...", "end": "...", "closed": true } ],
  "prices":      [ { "version": "2026-12", "model": "provider/model@1", "unit": "tokens", "rate": 0.0 } ],
  "policy":      { "revision": 3, "digest": "sha256:..." }
}
```

Rules for the document:

1. Every record that carries a project identifier must equal `scope.projectId`; every record carries only data the viewer may see. The adapter filters **before** building; the kernel verifies again (`assertScope`, 7.5) and throws `scope_violation` on a mismatch.
2. Unknown is encoded as `null` with a reason, never omitted or zero. `usage[].amount` is `null` when the host receipt has no number.
3. `basis` states the exact event sequence numbers and digests the facts were folded from, so a report can be reproduced later (11.4).
4. Facts are built from **existing** events only (D2, 2.5). The adapter's `buildFacts()` is the only host-specific code in the measurement path and has a conformance test that every field maps to a named existing source (15.4, test T-FACTS).

### 3.3 Where hosts differ (and only there)

| Concern | Portable | Graph | Declared in |
|---|---|---|---|
| Policy storage | `<commonRoot>/.polyforge/local/efficiency/policy/{head.json, revisions/<n>.json}`; account-level inventory from `${POLYFORGE_HOME}/efficiency/inventory.json` (owner-only) | `graph_eff_policy` (revisions, immutable), `graph_eff_policy_head` per `(company_id, project_id)`; administrator inventory per company | `shared/targets.mjs` `differences` |
| Executed identity source | `harnessExecution()` of the executing process plus isolation evidence (`runtime/seats.mjs`); if the harness cannot report the model: `unknown` | `agent.run.*` heartbeat payload (`adapterType`, `model`), `graph_dispatch.agent_run_id`, `graph_unit_dispatch` | targets |
| Trigger | invocation of `models preview|explain|provenance`, `quota advise`, `context pack`, `report build|export`, plus `next`/`status` (no daemon) | seat dispatch, heartbeat reconcile, report route, UI | targets |
| Facts source | read-only snapshot of scheduler files, continuity ledger, decision rows, review stores | `BEGIN READ ONLY` transaction over `graph_*` tables filtered by `company_id` and project; Graph core state | targets |
| Export | owner-only files in `<deliveryDir>/reports/` plus sidecar | versioned attachments with scoped download (Phase 02 `graph_cont_export` pattern) | targets |
| Authority | local owner confirmation (`harness-confirmation`) | authenticated roles through `decision-handoff` and `validateSettings` | targets |
| Missing capability | show reason, impact, next action; keep distinct developers and independent reviewers | wait or block; never fabricate | PRD hosts table |

Anything else differing is a parity failure.

## 4. Policy, modes, preview and revisions (P3-01)

### 4.1 Policy document

`polyforge.efficiency-policy/1`, validated by `normalizeEfficiencyPolicy` (identical on both hosts, typed `PolicyError` codes). It is a **layered** document with two authors:

| Layer | Author | Holds |
|---|---|---|
| Administrator (company or account) | settings authority; Portable: signed operator inventory plus local owner confirmation | `models[]` inventory with identity (`modelRef`, provider, family, version, aliases), `providers` allowlist, `tools`, `dataScope`, `riskCeiling`, `pools`, `pricing.versions[]`, `substitution.rules[]`, `adapters{}` with `reportsModel` |
| Project | project owner | tighten-only subsets of the above, `mode`, `defaultOrder`, `automation.allowedSeats`, `pins` per seat or node, `pilot` freeze (`minCohortSize`, `qualityWindow`, `coverageFloor`), `reporting` |

```json
{
  "schema": "polyforge.efficiency-policy/1",
  "revision": 3,
  "scope": { "companyId": "c1", "projectId": "p1" },
  "mode": "advisory",
  "models": [
    { "modelRef": "anthropic/claude-sonnet@5.5", "provider": "anthropic", "family": "claude-sonnet", "version": "5.5",
      "aliases": ["sonnet", "claude-sonnet-5-5"], "tools": ["shell", "edit"], "dataScope": ["internal"],
      "riskCeiling": "high", "context": { "unit": "tokens", "value": 200000, "basis": "vendor-declared" },
      "provenFor": ["critical-review"], "economical": false }
  ],
  "adapters": { "claude_local": { "reportsModel": true }, "codex_local": { "reportsModel": true }, "opencode_local": { "reportsModel": "unknown" } },
  "pricing": { "versions": [ { "version": "2026-12", "effectiveFrom": "2026-12-01T00:00:00Z", "rates": { "anthropic/claude-sonnet@5.5": { "unit": "tokens", "input": 0.0, "output": 0.0 } } } ] },
  "substitution": { "rules": [ { "seat": "council-b", "allow": [ { "from": "openai/gpt@5", "to": "openai/gpt@5.1", "kind": "version" } ] } ] },
  "defaultOrder": ["anthropic/claude-sonnet@5.5"],
  "routing": { "minSamples": 20, "factors": ["firstPassAcceptance", "rework", "time", "allocatedCost", "remainingQuota"], "newModel": "neutral" },
  "automation": { "allowedSeats": [], "ceilings": { "maxAssignmentsPerWave": 3 } },
  "pins": { "council-a": "anthropic/claude-sonnet@5.5" },
  "pilot": { "minCohortSize": 20, "coverageFloor": 0.9, "qualityWindow": "frozen-at-rollout" },
  "reporting": { "crossProject": false, "windowSource": "fixed-observation-5h", "retention": "indefinite" }
}
```

Validation rules:

1. `effective(field) = intersection` of administrator and project layers for allowlists, `min` for limits, and the project value for `mode` only if it is not looser than the administrator ceiling (`modeCeiling`, default `advisory`). A project cannot reach `automatic` unless the administrator layer sets `modeCeiling: automatic`.
2. A **user pin** (`pins`, a run override by a `human-owner`, or a node seat in the project profile) takes priority over automatic or advisory choice (P3-01). A pin outside the effective allowlist is a **conflict**, not an error that silently falls back: `{code: 'pin_conflict', owner, options[]}`, the seat waits for a decision (recorded through Graph `engine.recordDecision({type:'model-policy-conflict'})` and Portable `harness-confirmation`). A pin that names an **absent** model or agent is `pin_absent` with the same handling.
3. Aliases map to exactly one `modelRef` (`aliasIndex`). Two models claiming one alias is `alias_ambiguous` and fails validation. Aliases never produce identities (P3-02 last paragraph); they only resolve names.
4. `pricing.versions[]` are append-only and ordered by `effectiveFrom`. A cost event references a `priceRef.version` or is priced by the version effective at `occurredAt`; a changed version never reprices historical events (E05).
5. `substitution.rules` can only be authored by the administrator layer. A rule names `kind ∈ {version, family, provider}`. Provider substitution additionally requires every affected seat group to still satisfy D3 after the swap (checked at use, 5.6).
6. `automation.allowedSeats` is the only list that lets automation assign. It is written only by a human policy revision; **no kernel function widens it** (INV-AUT-02), so one successful run can never expand automation.
7. `classifyPolicyChange(before, after)` returns `tighten`, `loosen`, `mixed` or `neutral` using the rules in 4.2. Authority: `tighten` needs the project owner, `loosen` or `mixed` needs settings authority (Graph `validateSettings` with the `human-owner` role; Portable local owner confirmation or a signed operator decision). Every accepted change appends `{actor, before, after, scope, at, policyRevision, authorityRef}` to the audit and becomes a new immutable revision.

### 4.2 Change classes

| Field | Loosens when |
|---|---|
| `mode` | moves `fixed → advisory → automatic` |
| allowlists (`models`, `providers`, `tools`, `dataScope`) | an entry is added or a ceiling is raised (`riskCeiling` up, `context.value` up in a way that admits more work) |
| `substitution.rules` | a rule is added or its `kind` widens |
| `automation.allowedSeats`, `ceilings` | a seat is added or a ceiling is raised |
| `pins` | a pin is removed (the seat becomes routable) |
| `pricing.versions` | never loosens; additions are `neutral` |
| `routing.minSamples`, `pilot.minCohortSize` | the value is lowered |

### 4.3 Revisions, pinning, comparison, rollback

- A delivery run pins `efficiency = {revision, digest}` at start, as scheduling does in Phase 01 D3. A run without a pinned efficiency policy takes the **legacy path byte-for-byte** (Graph `createSeatDispatch` and Portable `checkSeat` unchanged), which preserves pinned old runs (README non-regression).
- `comparePolicyRevisions(a, b)` returns a field-level diff with each change classified (4.2) and the **effect preview** (4.4) for the active and queued work.
- `rollbackPolicy(history, targetRevision, userLimits)` never edits history. It appends a **new** revision whose content is the target's, then clamps every field to the current project-owner limits and the administrator ceilings. Anything clamped is returned in `clamped[]` and shown. Rollback to a looser revision therefore cannot weaken current user limits.
- Reading failure: `resolveEfficiencyPolicy({latestVerified, readError})` uses the last **verifiable** revision (digest chain intact) and the stricter of it and any partial layer; unverifiable means `mode` is forced to `fixed` and no new automatic assignment is made (the same fail-closed rule as Phase 01 4.2.7).

### 4.4 Preview (`previewRouting`)

The preview is read-only, reserves nothing and persists nothing. Input: the task (ticket or review request, role, risk class, data scope, required tools), candidates (from the inventory plus bound agents), seats and their declarations, the effective policy, the context pack summary (7), pool facts and the Phase 01 snapshot. Output:

```json
{
  "schema": "polyforge.routing-preview/1",
  "policyRevision": 3, "mode": "advisory",
  "task": { "id": "T-A202", "role": "review", "seat": "council-c", "risk": "high", "dataScope": "internal" },
  "candidates": [
    { "modelRef": "openai/gpt@5", "agentId": "agent-x",
      "state": "waiting",
      "exclusions": [],
      "waits": [ { "code": "cooldown", "owner": "scheduler", "release": { "kind": "time-or-probe", "at": "2026-12-14T10:07:00Z" } } ],
      "identity": { "state": "verified", "source": "config" },
      "quota":    { "state": "unknown", "lastTrustedAt": "2026-12-14T08:00:00Z" },
      "price":    { "state": "known", "version": "2026-12" },
      "context":  { "unit": "tokens", "need": null, "have": 200000, "basis": "characters-only", "fits": "unknown" } }
  ],
  "seats": [ { "seat": "council-c", "pinned": "openai/gpt@5", "diversityEligible": true, "startup": { "state": "waiting", "cause": "cooldown" } } ],
  "earliestStart": { "state": "known", "at": "2026-12-14T10:07:00Z", "basis": "retryAt" },
  "recommendedParallelism": { "value": 2, "effective": 2, "basis": "policy-cap", "unknowns": ["quota"] },
  "unknowns": ["quota", "context.need"],
  "reserves": "nothing",
  "previewDigest": "sha256:..."
}
```

Every unknown is listed in `unknowns[]` and rendered as unknown (P3-01 "Display unknowns explicitly"). `recommendedParallelism.effective = min(value, Phase 01 effective limits)`; the preview can never display a number larger than the binding limit as if it were runnable (E06).

## 5. Identity, eligibility, routing and fallback (P3-02)

### 5.1 Four axes plus one input, kept apart

```
                       +---------------------------------------------------------------+
 declarations,         |  diversityOf(identities, declarations)  -> diversityEligible  |  uses NO pool, quota, price, cooldown field
 identities  -------->|  (selectReviewTeam / checkSeatConstraints)                    |
                       +---------------------------------------------------------------+
 observations -------> resolveExecutedIdentity -> identityState   (verified | mapped-unverified | unmapped | unknown | mismatch)
 balance facts ------> balanceStatus           -> quotaState      (known | stale | missing | conflicting)
 price table --------> priceOf                 -> priceState      (known | unknown | version-changed)
 pool status --------> poolAdmission/seatAvail -> startupDelay    (ready | waiting{cause, nextEligibleAt}) -- never feeds diversityEligible
```

`diversityOf` has a signature that does not accept pool, balance or price data. That makes D4 a **type-level** guarantee: TypeScript declaration `index.d.mts` in the kernel exports `DiversityInput` without those fields, and a test (`INV-RTE-01`) fuzzes pool status over every value.

### 5.2 `resolveExecutedIdentity(observation, inventory)`

```
observation = { executionId, source: 'heartbeat'|'harness-receipt'|'agent-claim'|'config', harness, model, observedAt, evidenceDigest }
inventory   = { aliasIndex, models[], adapters{} }
IdentityRecord = { ref: modelRef|null, provider|null, family|null, version|null, model, harness,
                   state, source, observedAt, evidenceDigest, reasons[] }
```

| Condition | `state` | Reason code |
|---|---|---|
| source ∈ `heartbeat`, `harness-receipt`, host-originated; `model` maps to exactly one inventory `modelRef`; adapter `reportsModel === true` | `verified` | n/a |
| host-originated, model string known and maps, adapter `reportsModel` is `'unknown'` or false | `mapped-unverified` | `adapter_reports_unverified` |
| host-originated, model string known but not in inventory | `unmapped` | `identity_unmapped` |
| `model` missing, `'unverified'`, `'default'`, `'latest'`, empty (same tokens as `review-diversity.known()`) | `unknown` | `identity_missing` |
| `source === 'agent-claim'` (the signing payload in Portable `checkSeat`) | `unknown` | `identity_agent_claim` |
| two observations for one `executionId` disagree | `mismatch` and revalidate | `identity_changed` |

Only `verified` can prove independence. `mapped-unverified` and `unmapped` keep their **cost** attribution to the observed model string but contribute `independence: unproven`. The classification of requested versus executed is separate:

```
relation = same | different | unknown
  same:      executed.ref === requested.ref
  different: both known and unequal        -> attribute to executed (D5), reason 'executed_differs'
  unknown:   executed unknown or unmapped  -> attribute to none for identity-dependent claims
```

If `different` and the executed `ref` is **not** allowed by the effective policy, the execution is `unauthorized_execution`: it follows the quarantine path of 12.2 (E08) and no verdict or artifact from it is promoted.

### 5.3 Receipts for diversity and the independence proof

`review-diversity.mjs` reads `requested?.model ?? model` and `identity` of the receipt. Phase 03 does **not** edit it. The efficiency kernel feeds it an effective receipt:

```
effectiveReceipt(selection, identity) = {
  agentId: selection.agentId, name: selection.name,
  vendor: identity.state === 'verified' ? identity.provider : 'unverified',
  model: identity.model, requested: { model: identity.model },
  identity: identity.state === 'verified' ? { family: identity.family, version: identity.version } : undefined }
```

Because `known('unverified') === false`, `independentModels` returns false for any team that contains an unproven member, and `differentModels` returns false without an identity. The existing fail-closed behavior is reused instead of duplicated.

```
proveTeamIndependence(receipts, declarations) -> {
  status: 'proven' | 'unproven' | 'violated',
  seats: [ { seat, attributedTo: modelRef|null, state, reasons[] } ],
  team:  { distinctVendor, distinctFamilyOrVersion, checkedWith: 'executed' } }
```

- `violated`: two seats resolve to the same provider and model (or same family and version when vendors are equal), or `judgeVendorNotIn` fails, **using executed identities**. Planning satisfied them with requested identities, execution did not.
- `unproven`: at least one seat has no `verified` executed identity.
- `proven`: every seat verified, constraints met.

Only `proven` allows a verdict to count toward the three-seat requirement (D5). A verdict from an `unproven` seat is stored (immutable originals stay as in Phase 01 D8) and shown as **recorded, not independent**; it is neither deleted nor promoted.

### 5.4 Eligibility and availability separated: `explainSeats`

`explainSeats(input)` composes three pure stages. Stage 2 cannot see stage 3.

| Stage | Function | Inputs | Output |
|---|---|---|---|
| 1 Static eligibility | `staticEligibility(candidate, seat, task, policy, context)` | policy, inventory, task, role exclusions | `exclusions[]` with closed codes (below) |
| 2 Diversity | `diversityOf(survivors, declarations)` | candidate identities and declarations only | `{team|null, diversityEligible, tier: 'vendor-split'|'family-or-version'|null, reasons[]}` |
| 3 Startup | `startupOf(candidate, poolState, now)` | pool status, balance, rate window, ramp | `{state:'ready'|'waiting', cause, nextEligibleAt, owner}` |

Exclusion codes, closed and versioned (`explain.mjs`), each tagged with a class and an owner who can act:

| Code | Class | Meaning | Owner |
|---|---|---|---|
| `not_allowlisted`, `provider_not_allowed` | policy | model or provider not in the effective allowlist | administrator |
| `data_scope`, `risk_ceiling` | policy | task data scope or risk exceeds the model entry | administrator |
| `tool_missing`, `access_missing`, `context_insufficient` | capability | required tools, repository access or window | PE |
| `capability_unproven` | capability | critical task and the model has no `provenFor` entry or comparable evidence | PE |
| `adapter_unavailable` | availability | agent `paused`, `terminated` or `error` (the existing `available()` test in `model-seats.mjs`) | host maintainer |
| `author_conflict` | independence | candidate authored or integrated the subject (existing code-council exclusion) | PE |
| `identity_unknown`, `identity_unmapped`, `adapter_reports_unverified` | identity | the seat needs independence and the identity cannot be proven | administrator |
| `diversity_violation`, `alias_collapse` | independence | selected assignment fails D3 (including aliases that map to one `modelRef`) | PE |
| `pin_other` | pin | a pinned seat requires another identity | project owner |
| `pin_absent` | pin | the pinned identity has no available agent (genuine absence) | project owner |

Startup causes come from Phase 01 `poolAdmission`: `cooldown`, `rate_limit`, `local_budget`, `history_gap`, `finish_reserve`, `pool_cap`, `exhausted`, `reset-unknown`, `manual-recovery`. A candidate with a startup cause but **no** exclusion has state `waiting`, **not** `excluded`.

`quotaState` and `priceState` are reported per candidate but are **not exclusions**: unknown quota yields Phase 01's single-concurrency rule (P1-02), unknown price only blanks the cost factor. Budget never removes a required check or seat (INV-AUT-03).

### 5.5 `routeSeats`: the five steps of P3-02

```
routeSeats({ task, seats, candidates, policy, facts, pools, now })
```

| Step | PRD | Implementation |
|---|---|---|
| R1 | 1 | `staticEligibility` over all candidates, then `diversityOf` over survivors, then `startupOf`. Waiting candidates remain in the pool of choice. Pinned requests preserved (`pin_other`/`pin_absent` and `pin_conflict` as in 4.1.2). |
| R2 | 2 | `riskTier(task)` from Phase 01 `critical` data and `assessDeterministicRisk` floor. `capabilityMatch(tier, candidate)`: cross-Epic design, dependency changes, concurrency, critical review require `provenFor ∋ tier-need`. Economical models (`economical: true`) are admitted for **local** work only when the comparable cohort has `n ≥ routing.minSamples` (9.8). Deterministic work is **not routed to a model**: `deterministicTasks = {evidence-digest-summary, manifest-build, deduplication, quota-accounting}` run in the kernel or the host (`executor: 'deterministic'`). |
| R3 | 3 | `rankPeers(eligible, facts, policy)`: factors `firstPassAcceptance`, `rework`, `time`, `allocatedCost`, `remainingQuota`, each `{value, n, source, window}`. A factor with `n < routing.minSamples` is `insufficient` and ignored; if every factor is insufficient the order is `policy.defaultOrder`. A model with no history is neutral (`newModel: 'neutral'`): it sorts by `defaultOrder` position, never last by default. Sample sizes and factor values are in the explanation. |
| R4 | 4 | The result is a **recommendation** (`reserves: nothing`). The host calls Phase 01 `planDispatch` again before dispatch, with the selected seat, pool and role. `mode: 'automatic'` may assign only seats in `automation.allowedSeats`, only from approved lists and within `ceilings`; otherwise the recommendation is shown. No eligible candidate produces `NoEligible{reason, owner, options[]}`. |
| R5 | 5 | The provenance record (5.6) is written at dispatch (requested) and at execution (executed, relation, fallback). |

`NoEligible.options[]` lists only **lawful** next actions, each with owner and authority: `wait-pinned` (nothing changes), `request-allowlist-addition` (administrator), `approve-fallback` (policy authority, only if a rule and reliable identity exist), `provide-capability` (host maintainer). It never offers to merge aliases, lower seat counts, skip independence or raise a limit. A test enumerates the option catalog and fails if any code would weaken a requirement (INV-RTE-04).

`RoutingExplanation` (the object parity compares; prose is dropped by `normalizeForCompare`):

```json
{ "schema": "polyforge.routing-explanation/1", "policyRevision": 3, "mode": "advisory",
  "seats": [ { "seat": "council-c",
      "selected": { "modelRef": "openai/gpt@5", "agentId": "agent-x", "why": ["pinned"] },
      "candidates": [ { "modelRef": "openai/gpt@5.1", "agentId": "agent-y", "state": "excluded", "exclusions": [ { "code": "pin_other", "owner": "project-owner" } ] } ],
      "diversityEligible": true, "diversityTier": "vendor-split",
      "startup": { "state": "waiting", "cause": "cooldown", "nextEligibleAt": "e#4", "owner": "scheduler" },
      "factors": [ { "name": "firstPassAcceptance", "state": "insufficient", "n": 7, "min": 20 } ],
      "fallback": { "used": false, "available": [], "blockedBy": ["pin_other"] } } ],
  "unknowns": [], "options": [], "reserves": "nothing", "explanationDigest": "sha256:..." }
```

### 5.6 Fallback and substitution

The existing rule stays: fallback only after an infrastructure failure (`infrastructureFailure`) of the attempt, from the profile's ordered `fallback`, pinned seats kept (`planModelSeats`, `choices()`). Under a pinned efficiency policy, `canFallback(from, to, seat, policy, identity)` adds, **in this order**:

1. `to` is inside the effective allowlist (`not_allowlisted` otherwise).
2. A `substitution.rules[]` entry for the seat allows `from → to` with the right `kind`. Provider, family or version changes with no rule are `fallback_not_authorized`.
3. `to` has `reliable identity`: mapped in the inventory and its adapter has `reportsModel === true`. Otherwise `identity_unreliable`.
4. After the swap, the whole seat group still satisfies D3 using **requested identities for planning**; independence is proven again at signing with the **executed** identity (5.3).
5. The fallback reason, authority and index are recorded as separate fields (`fallback{used, reason, fromIndex, toIndex, ruleRef}`), not merged into `requested`.

A cooling or queued pool is **not** a failure of the seat: `startupOf` yields a wait and the seat keeps its identity (E10). Cooldown consumes the original wait deadline only in the way Phase 01 6.9 defines; `seatUnavailable(declaration, firstWaitAt, now, excludedMs)` receives `excludedMs` computed from the delivery's controlled-wait intervals when the plan failed only for capacity or cooldown. The recorded cause is `absence | capacity | cooldown | policy | identity` so a cooldown is never reported as absence.

### 5.7 Provenance record and integration points

`polyforge.seat-provenance/1`, one per `(runId or deliveryId, seat, attempt)`:

```json
{ "schema": "polyforge.seat-provenance/1",
  "seat": "council-b", "attempt": 1, "policyRevision": 3,
  "requested": { "modelRef": "openai/gpt@5", "alias": "gpt", "provider": "openai", "family": "gpt", "version": "5", "reasoning": "high", "layer": "project-profile" },
  "executed":  { "modelRef": "openai/gpt@5.1", "model": "gpt-5.1", "harness": "codex_local", "state": "verified", "source": "heartbeat", "executionId": "run-77", "evidenceDigest": "sha256:..." },
  "relation": "different", "attributedTo": "openai/gpt@5.1",
  "fallback": { "used": false, "reason": null },
  "independence": "proven|unproven|violated", "reasons": ["executed_differs"] }
```

Where it lives (no new store; additive fields on existing records):

| Host | Requested block | Executed block | Independence gate |
|---|---|---|---|
| Graph | additive `provenance.requested` on the existing `model-seat-dispatch` decision evidence written by `createSeatDispatch` | additive `provenance.executed` and `relation` on the existing `model-seat-runtime` decision written by `reconcileSeatRuntime`, which already holds `actual` | new `src/plugin/seat-independence.mjs` supplies `checkReviewIndependence` to `verifyUnitExecution`: it loads the team's provenance, calls `proveTeamIndependence`, returns `true` only for `proven`; any other result makes `verifyUnitExecution` quarantine with `unmanaged_execution`/`review_not_independent` as today |
| Portable | `state.assignments[nodeId].seat.provenance.requested`, written where `checkSeat` returns its chosen row | `state.assignments[nodeId].seat.provenance.executed` from `harnessExecution()` of the executing process, **not** from `payload.model`; the payload value is stored as `claim` and never raises `state` above `unknown` | `checkSeat` still returns `chosen`, and a new `proveSeatIndependence(state, group)` in `runtime/seats.mjs` is called by the review gate (`runtime/review-evidence.mjs` `validateSupervisorEvidence` path) before counting a verdict |

`modelRef` (`provider/model@version`) is also the value written to the Phase 02 `decision.recorded.modelRef` column, so the decision log, the report and the provenance agree. `identity_unmapped` is added to the Phase 02 reason catalog (S2).

Revalidation (P3-02.5 "Revalidate changes"): a changed model, harness or version for the same seat triggers `identity_changed`; the executed block returns to `unknown`, the team to `unproven`, and the next verdict waits for a fresh observation. Nothing is overwritten: the earlier block remains as history with its `evidenceDigest`.

### 5.8 Worked fixtures for E01, E02, E10

| Case | Setup | Expected |
|---|---|---|
| E01 | Three seats. Seat a requested model A, executed B (verified). Seat b requested and executed C (verified). Seat c requested D, heartbeat `model: 'unverified'`. | Seat a attributed to B (usage, verdict, decision `modelRef`). Seat c `unknown`. Team `unproven`, reason `identity_missing`, seat c verdict recorded but **not independent**; promotion check fails. Variant: seat b also executes B → team `violated`. |
| E02 | (i) three seats whose names are aliases of one `modelRef`. (ii) a pinned seat whose agent is absent. | (i) `alias_collapse`, `diversityEligible: false`, no substitution, options `request-allowlist-addition` and `wait-pinned`. (ii) `pin_absent`, absence clock starts only because the agent is genuinely absent, no silent replacement, options listed. |
| E10 | Seat c pinned to P; pool of P cooling (`pool.rate_limited`, `retryAt`); P at versions 5.1 and 5.2 exist in other pools; no substitution rule. | `startup: waiting/cooldown`, `diversityEligible` identical to the pool-open run, `fallback.used = false`, `fallback.blockedBy = [fallback_not_authorized]`; on `pool.probe_succeeded` the next `planDispatch` rechecks project, Wave, provider, pool and resource limits before reserving. |

## 6. Quota and concurrency advice (P3-03)

`adviseQuota(snapshot, policy)` is a **read-only explanation** of what Phase 01 already decides. It never schedules, never reserves, never changes a limit. It consumes the Phase 01 `Decision` (`bindingLimit`, `waits`, `reservations`, `nextAction`), pool state (`status`, `until`, `resetAt`, `probeInFlight`, `rampLimit`, `startLog`, `observations`, `historyGap`) and the project's own ledger.

### 6.1 Views

| View | Contents (each number carries `{unit, source, freshness}`) |
|---|---|
| Project | active agents by role, reservations, queue depth by cause, completions in the window, binding limit and its source (`project`, `waveOverrides`, `legacy`, `share`, `organization`), reviewer capacity, first-delivery status |
| Pool (for this project) | `occupiedByThisProject`, `projectShare`, `poolCap`, status (`open`, `frozen`, `probing`, `ramping`, `exhausted`, `manual-recovery`), `resetAt` actual vs unknown, balance `{state: known|stale|missing|conflicting, value, total, unit, observedAt, ttlMs, source}`, finish reserve, `windowSource`, `otherActivity: 'not-shown'` (Z4) |

Requests, tokens, time and other units are separate keys of a `units` object and are **never summed**. A pool observation without a unit name is `unit: 'unknown'` and excluded from any arithmetic. Estimates from the local rolling budget are labelled `basis: 'local-estimate'` and never presented as official (P3-03 table row 4).

### 6.2 Guidance table, implemented

| PRD condition | `adviseQuota` output | Source in Phase 01 |
|---|---|---|
| 20 ready, project cap 3, Wave cap 2 | `parallel: {effective: 2 per Wave, 3 combined}`, `bindingLimit`, `preferNearComplete: [ticketIds…]` ordered signoff, blocking repair, unlocks-dependencies, then other ready | `planDispatch` priority classes and `bindingLimit` |
| Balance nearing reserve | `finishing[]` (starts that may proceed) and `held[]` (new development held), both inside hard limits | `poolAdmission` cause `finish_reserve` |
| Repeated 429 or zero delivery in a known five-hour window | `evidence: {times[], peaks, startRate, incompleteWork[]}` and `recommendation {kind:'lower-limit', proposed, applies:false, needs:'settings-authority'}` | pool event history, `startLog`, ledger |
| Missing, stale or inconsistent balance | `balance.state` with `lastTrustedAt`; effective rule `single-concurrency` or `local-rolling-budget`; label `local-estimate` | `balanceStatus`, `poolAdmission` `ceiling` |
| Recovered pool with backlog | `probe: {inFlight, attempts, nextProbeAt}`, `ramp: {limit, ceiling}`, `backlog: {waiting, alreadyCompleted: excluded}` | pool `status`, `rampLimit` |

For each recommendation the output includes `effects: {firstDelivery, queue, review}` computed with Phase 01 `previewPolicy` against the active and queued work, and a lifecycle `proposed → accepted | refused | withdrawn`. A refusal or withdrawal is recorded (Graph `engine.recordDecision({type:'efficiency-recommendation'})`, Portable a `decision.recorded` row with action `resources`) and the same recommendation (`recommendationKey = sha256([kind, scope, inputsDigest])`) is suppressed until its inputs change. Raising a ceiling needs settings authority (4.1.7); automatic recovery (the probe and ramp) stays inside existing limits.

### 6.3 E06: cap 2, recommendation 5, 20 waiting, restart at reset

The recommendation of 5 is a **proposal** with `applies: false`. After the pool event `pool.reset_observed` the pool is `probing`; exactly one probe starts (Phase 01 6.7.9); after `pool.probe_succeeded` the ramp limit is 2 and `min(rampLimit, policy cap) = 2`. The advice view shows `effective: 2`, `proposed: 5 (needs settings authority)`, `probe` progress, and `backlog.alreadyCompleted` entries excluded from redispatch because the Phase 01 ledger already shows released entries and `ticket.verified`. Invariant `INV-ADV-01`: at every step of the fixture `dispatched.length ≤ 2` and `policyRevision` is unchanged.

### 6.4 Windows

`windows.mjs` owns `windowSource ∈ {fixed-observation-5h, provider-window, local-budget}`. A provider boundary is used only when the pool observation carries an official `resetAt`/window; otherwise `bucketOf(at)` is the left-closed, right-open UTC interval of 18,000 seconds from the Unix epoch with `windowSource = 'fixed-observation-5h'` (P3-M). Results from different sources or boundaries are **never compared or merged** (`comparable(a, b)` is false). `pool.usage_recorded` windows are shown only as context for window consumption; they are not a token source (Z6).

## 7. Role-specific context packs and tenant isolation (P3-04)

### 7.1 Context pack manifest

```json
{
  "schema": "polyforge.context-pack/1",
  "scope": { "companyId": "c1", "projectId": "p1" },
  "role": "independent-reviewer",
  "subject": { "ticketId": "T-A202", "candidateId": "c-3", "sha": "..." },
  "frozen": { "version": "v7", "digest": "sha256:...", "contractPins": [ { "id": "PRC-12", "digest": "sha256:..." } ] },
  "fragments": [
    { "fragmentId": "f1", "source": "criteria", "sourceRef": "PRC-12#3", "revision": "r4", "digest": "sha256:...",
      "locator": { "kind": "pointer", "ref": "/acceptance/3" }, "tier": "mandatory", "atomic": true,
      "reason": "mandatory:criteria", "visibility": "reviewer-blind",
      "size": { "unit": "characters", "value": 812, "basis": "characters-only" } }
  ],
  "withheld": [ { "pointer": "/candidate/output/selfReview", "reason": "view_withheld" } ],
  "omitted":  [ { "fragmentId": "f9", "reason": "budget", "expandable": true } ],
  "fit": { "state": "fits|split|tracked-sections|approved-larger-model|blocked|unknown-fit", "window": { "unit": "tokens", "value": 200000, "basis": "vendor-declared" }, "gaps": [] },
  "freshness": { "state": "current|stale", "staleBecause": [] },
  "packDigest": "sha256:..."
}
```

Every fragment states source, revision, digest, locator and reason (P3-04). The manifest holds **no content**; fragments are fetched by locator under the viewer's source permissions. A pack is built on the **frozen version** of the subject.

### 7.2 Role profiles

| Role | Mandatory | Optional or on demand | Excluded by construction |
|---|---|---|---|
| Developer | scope, criteria, specifications, dependencies, write boundaries, decisions, tests | relevant callers, complete upstream evidence (on demand) | other tickets' private history, restricted ledger |
| Integrator | base, parents, diff, shared files, generators, gaps, validation matrix | evidence IDs followed to logs within source permissions | author self-assessments of unrelated tickets |
| Independent reviewer | same candidate, change, contracts, criteria, evidence, verdict template | none beyond the allowlist; rechecks use Phase 02 `recheckPacket` and modes | author self-assessment, other seats, historical verdicts, **indirect access** (see 7.4), developer-private history |
| Successor | valid plan, state, resources, decisions, last failures, next actions | durable history by expansion | an entire prior conversation |

`ROLE_PROFILES` is a frozen table in `context.mjs`; a test compares it to the PRD table by role and category.

### 7.3 Fit, not truncation: `buildContextPack`

1. **Mandatory first.** All `tier: mandatory` fragments are placed before any optional fragment. `atomic: true` fragments (criteria, negations, exceptions, contract terms) are never partial: a source whose text carries a truncation marker (`[truncated;`, `[nested content omitted;`, the markers `contextInventory` already detects) yields `fragment.truncated = true` and a **gap**, not a pass.
2. **Measure.** Sizes carry `{unit, value, basis}`. With `basis: 'characters-only'` the fit is `unknown-fit` unless the host measured tokens; the pack then requires measurement or tracked sections. Characters and tokens are never converted by a constant (D9, E07).
3. **Decide the fit.** If mandatory fits: optional fragments are added by a deterministic order `(riskScore desc, proximity asc, fragmentId)` until `window − reserve`; the rest are `omitted[]` and expandable. If mandatory does not fit, in this order and only within policy: `split` (batches cut at ticket boundaries, each batch with its own mandatory set), `tracked-sections` (every mandatory section gets a read receipt `{sectionId, digest, readBy, at}`; the pack is complete only when all receipts exist), `approved-larger-model` (a candidate that is eligible under 5.4 and whose window fits), else `blocked`.
4. **Block, never degrade.** `blocked` carries `gaps[]` naming each mandatory fragment, source and owner (inaccessible source, missing permission, missing artifact). Affected work stops; unaffected work continues.
5. **Authorized expansion.** `expandContext(pack, request, viewer)` appends fragments only if the viewer's role profile and the source permissions allow them; the result is a **new** pack digest, never an in-place edit.
6. **Recompare.** `packFreshness(pack, current)` compares frozen digest, contract pin digests, candidate SHA, task digest and policy revision. Any difference is `stale` with `staleBecause[]`. A stale pack cannot support sign-off: `requireFreshPack` throws `context_stale` (E03).

### 7.4 Isolation of caches and indirect access

- `cacheKey = sha256([projectId, role, visibility, version, digest])`. Entries live in a store scoped by `(companyId, projectId)`. `cacheGet` takes the requester's scope, role and visibility and returns a hit only if all components of the key match; a reviewer can never read an entry built for a developer, even for identical bytes, because `role` and `visibility` differ. Private developer history has `visibility: 'developer-private'` and is **never** added to a reviewer or PE-restricted pack.
- **Indirect access** (E04): when a fragment links to or embeds other material (nested attachments, linked issues, comments, old verdicts), the builder resolves the closure of references and applies `projectAllowlisted(kind, target, audience)` to **each** target. A target that is not allowlisted for the audience is dropped, listed in `withheld[]` by pointer and digest only, and its own references are not followed. Keyword filtering is never the mechanism; renaming a forbidden field cannot make it appear (Phase 02 R05 corpus is reused).
- **Leak detection**: `detectLeak(pack, accessLog)` compares the recorded packet digest and the session's access log with the allowlist view. A leak returns a finding that the host forwards to the Phase 02 flow (`review.opinion_isolated`, then `review.repeated` in a fresh session). Phase 03 does not reimplement isolation; it adds the cache dimension and the closure walk.

### 7.5 Multi-tenant isolation

| Rule | Mechanism |
|---|---|
| Scope is part of every record | `ScopeKey = {companyId, projectId}`. Portable uses `companyId = 'local'` and the registered project id. Kernel entry points call `assertScope(scope, records)` and throw `scope_violation` naming the first foreign record (counts only, no content). |
| Reads are scoped at the source | Graph adapter helpers `scoped(db, companyId, projectId)` build every SQL statement with `company_id = $1` and a project predicate (delivery ownership for `graph_cont_*` and `graph_sched_*`, `request->>'projectId'` for `graph_capacity_entry`). A unit test asserts every efficiency query string contains the company predicate; `tests/plugin/paperclip-sql-validator.test.mjs` is extended with the same check. Portable reads only the project's `<commonRoot>` stores. |
| Queues, handoffs, costs and quality stay per project | Each of the four report views (9.9) is computed from `EfficiencyFacts` of one scope. There is no function that takes two scopes except `aggregate()` (below). |
| Pools are shared infrastructure | Reports never read pool rows or other projects' shares. They show this project's share row and ledger, and `otherActivity: 'not-shown'` (Z4). |
| Cross-project reporting is off by default | `reporting.crossProject: false`. When an administrator turns it on, only `aggregate()` is available: counts and ratios grouped by project alias, **no ticket IDs, finding text, names, prompts or evidence links**. Projects the viewer cannot access collapse into `other-projects`; a group with fewer than `minGroup = 3` members is suppressed so one tenant's activity cannot be inferred. Aggregates over `characters-only` or `unknown` inputs are refused. |
| Restricted material is excluded by projection | Facts carry `restricted` tags (`finding-original`, `restricted-ledger`, `self-assessment`, `raw-prompt`, `business-content`, `secret`). `projectReport(model, audience)` uses `VIEW_SCHEMAS['report.*']` (Phase 02 R3). Default audiences: `owner` (aggregates and counts), `pe` (adds restricted drill-down refs), `reviewer-blind` (no report). Raw prompts, business content and secrets are omitted by default for every audience. |
| Issues | Graph issues for dispatch and review contain the **pack manifest** (digests and locators), not content, built through `reviewPacketAllowlist`. A test builds an issue body from a pack containing forbidden strings and asserts none appear. |
| Logs | `redactForLog(record)` is an allowlist of ids, digests, reason codes and numbers. Efficiency components log only through it; a logger-spy test runs the corpus. |
| Exports | Every export has a sidecar `{scope, basis, audience, policyRevision, digest}`; downloads are scoped by Graph's company-aware route and Portable's owner-only directory. Restricted drill-down is read through `projectAllowlisted`, and each read appends `{viewer, ref, at}` to an access log retained with the report (PE role required). |

Negative corpus (`fixtures/tenancy/*.json`): a second project's tickets in the same company, a second company's pool share, a restricted finding original with a renamed field, an issue body, a log line, an export, a drill-down by a non-PE viewer. Every case must produce zero foreign strings and counts.

## 8. Failure escalation (P3-05)

### 8.1 Categories

`classifyFailure(event)` maps one source event to exactly one category, with its sub-reason:

| Category | Source | Counts toward business retry? |
|---|---|---|
| `refusal` | agent result states refusal or policy block | yes, per approved limit |
| `incompatible-tools` | `tool_missing`, tool error before work | yes, per approved limit |
| `context-overflow` | provider overflow or `context_insufficient` from 7.3 | yes, per approved limit; also triggers the fit decision |
| `throttling` | `http_429`, `provider_quota`, rate window | **no** (Phase 01 `counter.charge` rejects `cause: 'throttle'`; INV-QUO-04) |
| `insufficient-evidence` | Phase 02 `evidence_gap`, missing receipts | yes, per approved limit |
| `implementation-failure` | failing tests or checks on the candidate | yes, per Phase 01 counters |
| `host-fault` | 5xx, timeout, `auth_expired`, `model_offline`, `adapter_engine_unavailable`, crash | **no** business retry; reconcile under Phase 02 |

### 8.2 Counting and escalation

- Counts are keyed by `(rootAttemptId, category)` with `failureKey = sha256([rootAttemptId, category, eventOrOperationId])`, so a transport replay or a duplicate heartbeat is idempotent and a model switch (new `attemptId`, same root; Phase 02 4.1) **cannot reset** a count.
- `escalationDecision(counts, limits)` returns `none`, `warn` or `escalate`. `limits` are the **approved** limits already in force (Phase 01 counters and policy); Phase 03 introduces no new limit. At the limit the owner receives `EscalationPacket {attemptedRemedies[], remainingQuota{state, lastTrustedAt}, options[]}` where `attemptedRemedies` comes from the attempt and provenance records.
- Options are lawful only: `approve-model-switch` (needs policy authority and 5.6), `amend-scope` (PE, existing amendment process), `raise-limit` (settings authority), `stop`. The packet has no option that resets a counter.
- `assertNoRepeat(completedOperations, request)` rejects any request whose `operationId` or `promotionKey` is already `receipted`; escalation and model switches therefore never repeat completed effects (merge, check, archive) (Phase 02 INV-LAT-04).
- Reconciliation under Phase 02: unknown outcomes stay `unknown`/`reserved`; an escalation never settles an unknown job.

## 9. Usage ledger, windows and the metric engine (P3 section 4, E05, E07, E09)

### 9.1 Principles

1. **Existing events only** (D2). `buildFacts()` in each adapter maps stores to `EfficiencyFacts` (3.2); the kernel never reads a store.
2. **Unknown is not zero.** A missing amount is `null` with a reason. A metric whose input contains `null` for a required term is `{state:'unknown', reason}` or, if a defined subset remains comparable, a value **plus** its coverage.
3. **Exact arithmetic.** Sums, shares, medians and means are computed with exact rationals (`stats.mjs` `Q = {num: BigInt, den: BigInt}`), so the two hosts cannot disagree through floating point. **Rounding happens once**, when the report model is serialized (`reporting.decimals`, default 2, half-to-even), never between steps (P3-M "Round only after aggregation").
4. **Statistics** (P3-M): median of an even count is the mean of the middle pair; P90 is the value at sorted rank `ceil(0.9 × count)` (1-based, nearest rank); a zero denominator is `{state:'no-sample'}`.
5. **Provenance on every number.** Each metric carries `sources[]` (event or record IDs and digests), `unit`, `n`, `numerator`, `denominator`, `windowSource` where relevant.

### 9.2 `UsageFact` derivation from existing events

| Existing event | Becomes | Rules |
|---|---|---|
| `cost.recorded{costKey, attemptId, usageEventId, amount, unit, trusted:true}` | `UsageFact{state:'recorded'}` | `usageKey = costKey`. Same key and equal body is a no-op. Same key and different `amount`/`unit` is `usage_conflict`: excluded from totals and listed, never summed. |
| `cost.claimed{…, trusted:false}` | `UsageFact{state:'claimed'}` | Shown in `unverifiedUsage`, excluded from every ratio. |
| Attempt with no cost event | `UsageFact{state:'missing'}` created by `deriveUsageLedger` from `attempts[]` | `amount: null`. Lowers `coverage.usage`. |
| `pool.usage_recorded` | **not a token source** (Z6) | Used only for window-consumption context. |
| Graph `host/experiment.mjs` metrics (`inputTokens`, `outputTokens`) | not read | Product experiments are out of scope (D13). |

`unit` must be `tokens` for token metrics, `currency:<code>` for fees, `requests` or `seconds` otherwise. Different units never share an arithmetic path (P3-03 "incomparable units"). A usage row with a `characters-only` basis is a **size**, not a token count, and cannot enter a token metric (D9, E07).

**Price.** `priceOf(fact, policy)` uses `fact.priceRef.version` if present, otherwise the pricing version effective at `occurredAt`; the rate is looked up by `modelRef` of the attributed identity. No rate means `fee: null`. A new price version never reprices earlier facts (E05); the report lists every `priceVersion` used and flags `priceVersionChanged` when more than one appears in a cohort. A cohort that mixes price versions is still reported, with fees summed per event version, and is marked **not comparable** for fee comparisons across versions.

**Occurrence and receipt time.** `occurredAt` comes from S1 enrichment, otherwise from the ledger entry's `entry.started`/`entry.exit_confirmed` times for the attempt; the event `at` is the receipt time and is kept separately (`receivedAt`). A fact with neither is `unbucketed`: counted in totals, excluded from per-window metrics, listed in coverage.

**Cross-window work.** A fact is assigned to **one** bucket, `bucketOf(occurredAt)`. If the receipt gives interval-level usage (`intervals[]`) each interval is its own `usageKey` and is bucketed independently. Otherwise the fact is never split speculatively and carries `spansWindows: true` with the boundary list, so a spanning attempt is visible and never billed twice.

### 9.3 Attribution and allocation

```
scopeOf(fact) : 'ticket' | 'candidate' | 'epic' | 'unattributed'
  ticket    : fact.scope.ticketId, else attempts[fact.attemptId] -> root attempt -> ticketId   (development, rework, repair, retries)
  candidate : fact.scope.candidateId or attempt.candidateId with no ticket                      (candidate regression, review, integration)
  epic      : fact.scope.epicId                                                                  (Epic regression, planning shared)
```

- **Direct** cost: ticket-scoped facts, including repairs and retries because repairs resolve to the **root attempt** (Phase 02 4.1). A model switch (new `attemptId`, same root) keeps the cost on the same ticket.
- **Shared** cost: candidate- and Epic-scoped facts are split **equally** across the members of the candidate or Epic **at event time**, once. `members(candidateId, at)` is read from the sealed membership revisions (Phase 01 `wave.sealed`, `candidate.*`) effective at `occurredAt`. `allocKey = sha256([usageKey, memberSetDigest])`; a replay or a later membership change cannot re-allocate. Shares are exact rationals; for example 80 across 4 members is 20 each, 100 across 3 is 100/3 each with no rounding until the report.
- `unattributed`: a fact that resolves to no ticket and no candidate. It is reported in totals and in `unattributedUsage`, never spread across tickets.
- **Direct median, allocated median and mean** are computed over **unique completed tickets** with `fullUsage = true` (every attempt of the ticket has recorded trusted usage). Completed means verified and integrated. Tickets that are completed with incomplete usage are listed in coverage (`excludedForUsage`) and not silently dropped. **Unfinished, failed and unattributed** usage is reported beside the medians with the price version and coverage. With zero completed tickets the section reports usage only: `{totalUsage, unfinished, failed, unattributed, medians: 'no-sample'}`.

### 9.4 Utilization

```
slices: breakpoints = union of ledger entry start/exit, capacity changes (cap edits, Wave open/close, pool cooling, external occupancy),
        ready-work boundaries (first ready, last start of ready set). Slice [t_i, t_{i+1}).
for each slice with readyWork = true:
   active      = count(ledger entries running in the slice with waveId and role in {development, rework, integration, review})
   rawCap      = min( projectCap, sum(waveCap of waves with open work),
                      sum(over non-cooling pools of  max(0, poolCap - externalOccupancy - nonWaveOccupancy)) )
   capacity    = max(active, rawCap)                        // keep capacity at least the active count during reductions
   if capacity == 0: zeroCapacityMinutes += duration; continue    // reported separately, not in the ratio
   agentMinutes    += active   * duration
   capacityMinutes += capacity * duration
utilization = agentMinutes / capacityMinutes       // no-sample when capacityMinutes == 0
```

"Non-Wave occupancy" is occupancy by entries with no `waveId` (planning, Lead, other deliveries of the same project, legacy). External occupancy comes from the capacity snapshot (Phase 01 pool observations and shares). The function is the **single** implementation; Phase 01 `scripts/concurrency-replay.mjs` is not reused for the metric, but a test compares the two on the shared replay fixtures for the slicing logic.

### 9.5 Windows and zero-delivery

`bucketOf(at, source)`: for `fixed-observation-5h`, `floor(epochSeconds(at) / 18000)` indexes a left-closed, right-open UTC interval `[k·18000, (k+1)·18000)`; the report always prints `windowSource` and the boundaries. A provider window is used only with an official `resetAt` (6.4) and is **never mixed** with fixed windows (`comparable` is false across sources or boundaries).

```
closed(w)        = w.end <= asOf
active(w)        = closed(w) AND hasReadyWork(w) AND hasStart(w)     // start: an agent or check start recorded in w
delivering(w)    = exists integration (candidate or ticket promotion) with occurredAt in w
zeroDelivery     = |{ w : active(w) AND NOT delivering(w) }| / |{ w : active(w) }|    // no-sample if the denominator is 0
spanning(w)      = tickets that started in w and integrated in a later window  (listed, not excluded)
```

### 9.6 Other metrics (P3-M), as executable definitions

| Metric | Definition implemented | Unfinished and edge handling |
|---|---|---|
| First delivery | per delivery: first ticket integration time minus first readiness time | unfinished: `{state:'unfinished', waitedMs: asOf − firstReadyAt}` shown separately |
| Ticket latency | per ticket: first readiness to first integration, waits and repairs included; median and P90 over finished | unfinished reported with elapsed, not in median |
| Delivery cycle | approval to candidate acceptance, wall time; manual holds (`human-hold` waits) subtracted into a separate field | incomplete runs listed apart |
| Queue and handoff | ready to first start; previous return to next action. `primaryCause` attributes **one** cause per dimension by largest overlap with controlled waits, ties broken by the closed order `cooldown, quota, capacity, resource, dependency, human-hold, seat-queue` | no wait interval means `cause: 'none'` |
| Review time | submission to last valid verdict, with `wait`, `execution`, `rework` components | pending reviews separate |
| First pass and rework | first-round passes and tickets reworked at least once, over tickets with first verdicts; invalid environments, pending and cancelled counted apart and excluded from the denominator | `no-sample` if no first verdicts |
| Repeated checks | resource minutes for checks with equal `(inputDigest, envDigest, checkDigest)`; classes `planned-repetition`, `fault-retry`, `unchanged-rerun` | unknown digest keeps the check out of the class and lists it |
| Utilization | 9.4 | zero capacity separately |
| Tokens and fees | 9.2 and 9.3 | usage only when zero completions |
| Zero-delivery windows | 9.5 | `no-sample` at zero denominator |
| Recovery and quality | human intervention, duplicate starts, invalid evidence, rollback, missed blockers: per 100 attempts **plus** raw counts | per-100 omitted when attempts = 0 |

Deduplication: events are keyed by their stable IDs (`eventId`, `costKey`, `findingId`, `operationId`); a replay cannot change a total. Late events produce a new report **revision** (11.4); they do not rewrite an earlier revision.

### 9.7 E05, E07, E09 mapped to the engine

| Case | What the engine does |
|---|---|
| E05 | Missing usage → `amount: null`, `coverage.usage < 1`, no zero. Changed price → per-event version, `priceVersionChanged`, no reprice. Duplicates → one `usageKey`, one allocation. Cross-window work → one bucket, `spansWindows`. Zero completion → usage-only section, medians `no-sample`, no division. Every number lists its sources. |
| E07 | Two runs over identical facts produce the same `reportDigest`. Size facts with `basis: 'characters-only'` appear under `sizes.characters`, never in a token metric; `tokens` for those items is `unknown` and listed in `unknowns[]`. |
| E09 | Appendix E.1 gives the reference timeline and the arithmetic: utilization 100%, direct median 100, allocated median 120, allocated mean 130, zero-delivery 50%, one `windowSource = fixed-observation-5h`. |

### 9.8 Cohort evidence used by routing

`routingFactors(cohort)` (5.5 R3) uses `computeMetrics` outputs: first-pass acceptance, rework, ticket latency, allocated tokens, remaining quota. A factor is only returned with `n` and `window`; routing treats `n < routing.minSamples` as `insufficient`.

### 9.9 The four views and the export model

| View | Content |
|---|---|
| Delivery progress and owners | first delivery, tickets by state, owners of waits and blocks, unfinished durations |
| Critical-path time and waits | ticket latency, queue and handoff by primary cause, review time, utilization; **elapsed time** and **cumulative parallel effort** as separate series |
| Quality by risk and actual model | first pass and rework, severe misses, recovery and quality, grouped by risk and **executed** `modelRef` (unknown executed identity is its own group `unattributed-identity`) |
| Quota and cost by scope | tokens and fees (direct, allocated, shared, repair, failed, unfinished, unattributed), reset times, zero-delivery windows, price versions, coverage |

## 10. Review and verification costs (P3-06, E11, E12)

### 10.1 Sources and scope

`computeReviewCosts(facts, policy)` reads only normal authorized pilot events and the fixed-assignment baseline cohort: Phase 01 findings (`graph_finding_original`, `graph_finding_restricted`, `graph_vote` and Portable stores), `finding.disposition`, `finding.closure`, review fee facts, candidate returns, stalled-review stops, and Phase 02 matrix manifests and attempts. It starts nothing, reserves nothing and has no write path.

### 10.2 Definitions (P3-06.a and .b)

| Metric | Formula | Rules |
|---|---|---|
| `ticketsPerThousandTokens` | `uniqueIntegratedTickets × 1000 / allCohortTokens` | `allCohortTokens` includes failures, retries and shared work **once**. Omitted with `reason: 'usage_incomplete'` or `'usage_incomparable'` when any cohort attempt has `null`, untrusted or characters-only usage, or units differ. Also report integrated tickets per window and the zero-delivery share (9.5). |
| `duplicateShare` | `confirmedDuplicateOriginals / allOriginalFindings` | Transport replays (same `findingId` appended again; `appendOriginal` returns `accepted:false`) are removed from numerator **and** denominator. A duplicate is counted only when its `duplicate` disposition is supported and confirmed in the restricted ledger. |
| `teamCostPerClosedBlocker` | `comparableReviewAndReReviewFees / independentlyClosedUniqueGenuineBlockers` | Closed means a verified, independent closure (`closure.verified && closure.independent`). Exclude rejected, deferred and duplicate items. A **reopened** closure is reversed (not counted). Never split by seat. Omitted when fees are incomplete, currencies differ or there are zero closures (`no-sample`). |
| Counts, not ratios | candidates returned for missing evidence before review; stalled review stops; remaining blockers at stop; matrix rows with missing proof or failures | deduplicated as in 10.3 |

Fees are `UsageFact`s with `unit = 'currency:<code>'` (or token usage priced by a known version) attributed to review and re-review attempts (`phase = 'review'`). "Comparable" means one currency and a recorded price version.

### 10.3 Deduplication keys

| Item | Key | Rule |
|---|---|---|
| Candidate returned for missing evidence | `sha256([candidateId, reviewScope, 'missing-evidence'])` | counted once per candidate and review scope |
| Stalled review stop | `sha256([candidateId, reviewScope, 'stalled-review'])` | once; `remainingBlockers` is the value at the stop event |
| Matrix row | `(projectId, deliveryId, subjectVersion, buildDigest, planDigest, rowId)` **plus category** | once per category on one build; a different `buildDigest` counts again (D12) |
| Finding original | `findingId` | transport replays ignored |
| Fee | `usageKey` | duplicates ignored |

Matrix categories are `missing-proof` and `failed`. A repeated report of the same missing row on the same build counts **once**; the same failed row on two builds counts **twice**. Matrix starts are counted per build in `startsByBuild` and are independent of `fullRegressions`, `runResets` and `candidateRegressions` (INV-MTX-03).

### 10.4 Reading together, and never auto-acting

The report prints review-cost metrics next to severe misses, ticket latency P90 and zero-delivery share (`readTogether`). `claimsImprovement(baseline, pilot)` returns `not-established` unless the cohorts are comparable, each has `n ≥ pilot.minCohortSize` and no regression appears in misses, latency P90 or zero-delivery share. Fewer reviews alone never establish improvement (P3-06.c). The recommenders (`rankPeers`, `adviseQuota`) refuse an `incomplete-sample` input: no limit is raised, no check is reduced and no model ranked from incomplete data (P3-06 first paragraph).

### 10.5 E11 and E12 mapped

| Case | Result |
|---|---|
| E11 | 4,000 tokens, two integrated tickets → 0.5 tickets per thousand. Four distinct originals, one confirmed duplicate → 25%. 12 currency units over two independent closures → 6. Replaying every event leaves all three unchanged (idempotent keys). Reopening one closure gives 12 per closure. |
| E12 | Missing usage on at least one attempt → `ticketsPerThousandTokens` omitted (`usage_incomplete`), coverage shown. Zero closures → `teamCostPerClosedBlocker` `no-sample`. Missing row reported twice on one build → 1 missing. Same failed row on two builds → 2 failures. `experimentsStarted = 0`. |

Appendix E.2 and E.3 give the arithmetic.

### 10.6 No Bakeoff (D13)

v0.5 contains **no** Bakeoff protocol, extra seats, shadow reviewers, randomization or ungoverned control group. Enforced three ways:

1. **Schema:** `normalizeEfficiencyPolicy` rejects unknown top-level fields, so `bakeoff`, `arms`, `control`, `experiment` fail with `unknown_field`.
2. **Behavior:** the efficiency adapters export no start, dispatch or reserve function (`index.d.mts` shows read and recommend functions only). A runtime assertion in the E12 fixture records `experimentsStarted: 0`.
3. **Static check:** `scripts/check-no-bakeoff.mjs` scans only the new Phase 03 files in both repositories for the identifiers `bakeoff`, `experimentArm`, `controlGroup`, `shadowSeat`, `randomAssign` and fails the build on a match. Existing, unrelated code such as Graph `src/host/experiment.mjs` (product experiments) is out of the scan scope and out of this feature's reach.

Comparison uses **fixed-assignment baselines** (`pilot.phase = baseline` cohorts, identified by the pinned policy revision's `mode: fixed`) against later normal pilot cohorts.

## 11. Cohorts, coverage, denominators and the export

### 11.1 Cohorts

```
cohortKey = { projectId, phase: 'baseline'|'observe'|'automatic', risk, sizeBand, checksProfile: digest, mode, host: 'portable'|'graph' }
```

A ticket's `phase` and `mode` come from the efficiency policy **pinned on its run** (`run.efficiency.revision`), so a later mode change never relabels earlier tickets. `buildCohorts` matches by risk, size and checks (PRD pilot), keeps hosts separate, and refuses to combine hosts: there is no `combine()` function; `compareHosts` returns one verdict per host (never offset one host's regression with another's gains).

### 11.2 Coverage and denominators

Every metric exposes `{numerator, denominator, denominatorSource, n, state}`. The coverage block:

```json
{ "attempts": { "total": 12, "withUsage": 10, "withIdentity": 12, "withPrice": 8 },
  "tickets":  { "total": 6, "completed": 4, "fullUsage": 4, "excludedForUsage": 0 },
  "windows":  { "closed": 3, "active": 2, "unbucketedFacts": 0 },
  "usage":    { "recorded": 10, "claimed": 0, "missing": 2, "conflicting": 0 },
  "disclosures": [ { "code": "incomplete_usage", "detail": "2 attempts have no trusted usage" }, { "code": "bias", "detail": "baseline cohort was chosen before routing hints" } ] }
```

`disclosures` are mandatory when coverage is below `pilot.coverageFloor` or cohort sizes are below `pilot.minCohortSize` (PRD: "disclose incompletion and bias and report facts only when undersampled").

### 11.3 Targets

`evaluateTargets(baseline, pilot)` returns `{state: 'undersampled' | 'not-met' | 'met-hypothesis', allocatedMedianChange, latencyP90Change, zeroDeliveryChange, firstDelivery: {portable, graph}}`. The 15% reduction and no-increase conditions are **hypotheses** and printed as such. Quality window, coverage and sampling are frozen in the policy revision before rollout (`pilot`), and changing them after rollout creates a new cohort epoch rather than mutating the old one.

Stop-and-revert triggers (PRD "Stop expansion and revert on unauthorized action, overdispatch, invalid approval, cross-project disclosure or new severe misses") are detected from existing signals: `unauthorized_execution` (5.2), Phase 01 `INV-CAP-01` violations, Phase 01 `INV-APR` stale approval, `scope_violation` (7.5), and the missed-blocker count above the frozen quality window. A tripwire calls `withdrawAutomation` (12), which only tightens.

### 11.4 Reproducibility and revisions

`buildReport` is pure. `reportDigest = sha256(canonical(reportWithoutDigest))`. The header records `basis` (scheduler and continuity sequences and digests), `policy {revision, digest, mode}`, price versions, window source and `kernelVersion`. `reproduceReport(report, facts)` recomputes and compares digests (T-REPRO). When new events arrive (late receipts, corrections), the next build has `revision + 1`, `supersedes: <digest>` and its own basis; the earlier revision stays readable and unchanged. Evidence is referenced by `archiveId` and digest (Phase 02 5.1), so IDs survive cleanup. The Portable last-reconciliation time and the Graph dashboard's revision history show the same `basis`.

### 11.5 Export artifacts

| Artifact | Content | Authority |
|---|---|---|
| `report-<rev>.json` | `polyforge.efficiency-report/1` (Appendix D) | derived, rebuildable, never an input |
| `report-<rev>.txt` | readable rendering from `templates/report.en.mjs` over the same model | derived |
| `report-<rev>.sidecar.json` | `{scope, audience, basis, policyRevision, reportDigest, fileDigests, supersedes}` | integrity only |
| Graph: `graph_eff_report` row + attachment | same, immutable, scoped download | derived |

The report always includes **policy history** (revisions with mode, authority and timestamps), **cohorts**, **coverage**, **denominators**, **prior attempts** per ticket (every attempt with root, result, usage and provenance), **allocations** (`allocKey`, scope, members, share, event time) and **window sources** with boundaries. An edited or missing export is `export_edited` or `export_out_of_sync` (Phase 02 8.3 codes) and is rebuilt, never repaired.

## 12. Automation withdrawal, quarantine and history (E08)

### 12.1 Withdraw

`withdrawAutomation(history, request)` where `request ∈ {owner, tripwire}`:

1. Appends a new revision with `mode: 'fixed'`, `automation.allowedSeats: []`, `pins` restored from the **last human-approved assignments** (`lastApproved` is the latest revision that carries an `authorityRef` and has mode `fixed` or `advisory`). Authority: the owner request needs the project owner; a tripwire is applied by `actor: system:tripwire` and is allowed because it can only tighten (`classifyPolicyChange` = `tighten`). It is audited.
2. **Preserves** every earlier revision, provenance record, report, decision, usage fact and active check. Active checks and running seats **drain under the original rules**; no work is cancelled and no counter is reset. Future assignments use fixed routing.
3. Returns `{revision, preserved[], restored[], quarantined[]}`; `preserved[]` lists digests so the preservation can be tested.

### 12.2 Unauthorized model result

An execution whose executed `modelRef` is not allowed by the effective revision, or whose identity contradicts a pin, is `unauthorized_execution`. The adapter:

1. Quarantines the result and its proof: Graph `createCapacityService.quarantine({companyId, reason: 'unauthorized_execution', record})` (existing `graph_sched_quarantine`), Portable `<continuity>/deliveries/<key>/quarantine/`.
2. Marks the seat's verdicts `independence: 'violated'`. A promotion check (`canPromote` inputs) receives `quarantined[]` and **blocks promotion** until a fresh, authorized execution produces new proof; the quarantined proof remains history and can never be waived (INV-AUT-04).
3. Still records the **usage** under the executed model in `unauthorizedUsage`, because the cost is real.
4. Notifies the owner with the explanation and the lawful options (re-run with an authorized identity, adjust policy by authority).
5. If a tripwire policy fires (11.3), calls `withdrawAutomation`.

### 12.3 E08

| Input | Expected |
|---|---|
| Withdraw automation | New revision `mode: fixed` with last approved pins; no history deleted; running work drains; report digests of earlier revisions unchanged |
| Unauthorized model result | Quarantine record, verdict `violated`, promotion blocked, usage kept under the executed model, owner notified, approved policy restored by 12.1 if a tripwire is configured |

## 13. Host adapters, commands, authority matrix

### 13.1 Portable (`PolyForge-Stacks`)

State (outside worktrees, `commonRoot` from `runtime/project-path.mjs`):

```
<commonRoot>/.polyforge/local/efficiency/
  policy/head.json  policy/revisions/<n>.json  policy/audit.jsonl
  advice/recommendations.json
  cache/<scopeDigest>/<cacheKey>.json            (owner-only; context pack cache)
  reports/<deliveryKey>/report-<rev>.{json,txt,sidecar.json}   access-log.jsonl
<POLYFORGE_HOME>/efficiency/inventory.json       (administrator inventory, owner-only; models, aliases, adapters, pricing)
```

All writes use `runtime/scheduler-store.mjs` (`withLocks`, `readDocument`, `writeDocument` with `expectedRevision`, atomic rename, checksum). The efficiency lock is taken **last** (scheduler pool, project, delivery, continuity, efficiency). Reads take no lock and use checksummed snapshots, so building facts and previews never mutate (the Phase 02 4.3 rule).

Commands (no daemon; strict `--option value` parser through the Phase 02 command table):

| Command | Behavior |
|---|---|
| `models preview \| explain --seat S` | `RoutingPreview` / `RoutingExplanation`; read-only |
| `models provenance --seat S` | requested, executed, relation, independence |
| `models policy show \| compare A B \| set \| rollback --to N \| withdraw` | revisions; changes need confirmation by authority class (13.3) |
| `models pin --seat S --model REF` | user pin (priority over advisory or automatic) |
| `quota advise \| accept \| refuse \| withdraw --key K` | advice and recommendation lifecycle |
| `context pack --role R --subject X \| verify \| expand \| refresh` | manifest, fit decision, freshness |
| `report build \| export \| verify \| show --scope project` | the four views, JSON and readable export |

`runtime/engine.mjs` gains **only hook calls**, added once by WP0: at `start` it pins `{revision, digest}` of the efficiency policy; in the `submit` path next to `checkSeat` (engine.mjs, where `const seat = n.seat ? checkSeat(...)`) it calls `efficiencyHooks.recordSeat(...)`, which writes the provenance block into `assignments[nodeId].seat.provenance`. With no pinned policy the hooks are no-ops and the legacy path is byte-for-byte unchanged.

**Executed identity in Portable.** `harnessExecution()` in `engine.mjs` returns hashes of `CODEX_THREAD_ID` and `T3CODE_THREAD_ID`: it proves **which execution**, not **which model** (Z9). Capability `executedModelReceipt` (`true` only when the harness launcher supplies a host-written model receipt, outside the agent's control) governs the source:

| Capability | Executed identity source | `state` | Independence |
|---|---|---|---|
| `executedModelReceipt = true` | harness receipt (`source: 'harness-receipt'`) mapped through the inventory | `verified` | can be `proven` |
| `false` and administrator flag `independence.acceptOperatorBinding = true` | the operator's `trust.models` row binding `agentId` to model, plus separate execution and isolation evidence | `mapped-unverified` with disclosure `identity_operator_attested` | `proven` only because the flag allows it; reported as attested, never as observed |
| `false` and flag unset (default) | none; the payload `model` is a claim | `unknown` | `unproven`; Portable shows reason, impact and next action and stops at the review gate, as `shared/targets.mjs` `differences.review` already requires ("Stop if the reviewer, model or independence cannot be verified") |

Fixtures E01 and E02 declare this as an explicit **capability branch** (`executedModelReceipt`, `acceptOperatorBinding`), never as a host name.

### 13.2 Graph (`Paperclip-PolyForge-Graph`)

Services (new files in `src/plugin/`):

| Service | Role |
|---|---|
| `efficiency-service.mjs` | kernel plus persistence: policy revisions with CAS on the head, recommendation lifecycle, report build and export |
| `efficiency-store.mjs` | SQL helpers; every statement built through `scoped(db, companyId, projectId)` |
| `efficiency-facts.mjs` | `buildFacts`: read-only transaction over `graph_sched_*`, `graph_capacity_*`, `graph_cont_*`, `graph_finding_*`, `graph_vote`, Graph core decisions; filters by company and project **before** the kernel sees any row |
| `routing-explain.mjs` | adapts `seat-dispatch.mjs` inputs into `explainSeats`, returns the explanation and writes its digest |
| `seat-independence.mjs` | `createReviewIndependenceCheck`: supplies `checkReviewIndependence` to `verifyUnitExecution`; true only for `proveTeamIndependence = proven` |
| `context-pack-service.mjs` | builds packs from `reviewPacketAllowlist` (Phase 02) and the sizes from `contextInventory`; scoped cache |
| `efficiency-report.mjs` | report route, access log, scoped download, aggregate (default off) |
| `ui-efficiency.mjs` / `ui-efficiency.jsx` | cards and report view; uses its own renderer, never `RecordedValue` for restricted data |

Schema (`migrations/032` and `033`; Phase 02 reserved `028` to `031`; additive, schema `plugin_polyforge_graph_ff7d84e8bb`, no down step). Every table starts its key with `company_id, project_id`:

| Migration | Tables |
|---|---|
| `032_efficiency_policy.sql` (WP1) | `graph_eff_policy(company_id, project_id, revision, doc jsonb, digest, actor jsonb, authority_ref, created_at; PK(company_id, project_id, revision))` with update/delete trigger; `graph_eff_policy_head(company_id, project_id, revision, digest; PK)` for CAS; `graph_eff_reco(company_id, project_id, reco_key, state, doc jsonb, updated_at; PK)` |
| `033_efficiency_reports.sql` (WP7) | `graph_eff_report(company_id, project_id, revision, audience, basis jsonb, policy_revision, report_digest, attachment_ref, supersedes, created_at; PK(company_id, project_id, revision, audience))` with immutability trigger; `graph_eff_cache(company_id, project_id, cache_key, role, visibility, version, digest, pack jsonb; PK(company_id, project_id, cache_key))`; `graph_eff_access_log(company_id, project_id, report_revision, viewer, ref, at)` append-only |

Entry points: seat dispatch (`createSeatDispatch`), heartbeat reconcile (`reconcileSeatRuntime`), report and policy routes in `worker.mjs` (registered once by WP0), UI. Authority is enforced server side with `identity(companyId, hostActor)`; a hidden control is never the guard.

Seat code changes (all in WP2):

1. `model-seats.mjs`: add `planModelSeatsExplained(input)` returning `{team, explanation}`; `choices()` pushes `{agentId, code}` to `rejections[]` at each existing filter (agent status, harness mismatch, missing effort field, unknown vendor); `planModelSeats(input)` becomes `planModelSeatsExplained(input).team`, so existing tests are unchanged. `seatUnavailable` keeps its signature.
2. `seat-dispatch.mjs`: with a pinned efficiency policy, call the explained planner, compute `excludedMs` from the delivery's controlled-wait intervals when the plan failed only for capacity or cooldown, record `model-seat-unavailable` with structured `evidence[0] = {explanationDigest, causes[], startup, diversity}` (the human sentence stays), and on selection write `provenance.requested` and `policyRevision` into the `model-seat-dispatch` decision. Without a pinned policy the function is unchanged.
3. `seat-runtime.mjs`: after computing `actual`, call `resolveExecutedIdentity` (source `heartbeat`), write `provenance.executed`, `relation`, `attributedTo`, and on `unauthorized_execution` call the quarantine path (12.2).
4. `seat-independence.mjs` is passed by the worker as `checkReviewIndependence`.

### 13.3 Authority matrix (no new powers)

| Action | Portable | Graph |
|---|---|---|
| read preview, explanation, provenance, report (own scope) | any local user | authorized viewer, scoped |
| restricted drill-down | PE role (recorded actor) | PE role; logged |
| set or change a user pin | local owner | project owner |
| tighten policy (`tighten`, `withdraw`) | local owner confirmation | project owner |
| loosen policy, raise `mode`, add allowlist entry, add substitution rule, lower `minSamples` | local owner confirmation with the signed operator inventory | settings authority |
| accept, refuse, withdraw a recommendation | local owner | project owner |
| raise a concurrency ceiling (even if recommended) | settings authority only; never from advice | settings authority only |
| assign automatically | none by a person; kernel only for seats in `allowedSeats` | system only for `allowedSeats` |
| tripwire revert | system, tightening only, audited | system, tightening only, audited |
| enable cross-project aggregate | not available (single-project store) | administrator |
| waiver of a threshold, signature, stop, limit, independence or check | **not possible** | **not possible** |

## 14. File-by-file change plan

Legend: **N** new, **M** modify. Owners are work packages (17.4). Shared files (`package.json`, `runtime/cli.mjs`, `runtime/engine.mjs`, `shared/targets.mjs`, `shared/validators.mjs`, `shared/adlc/index.mjs`, `src/plugin/{worker,manifest,trusted-pack-adapters}.mjs`, `scripts/trusted-pack-imports.mjs`, `src/plugin/ui.jsx` slot registry) are edited **once, by WP0**, to add registries or hook calls. Later WPs add only their own files behind them.

### 14.1 PolyForge-Stacks

| Path | Op | Change | WP | Test |
|---|---|---|---|---|
| `shared/adlc/efficiency/{index,stats,windows,scope,explain,invariants}.mjs`, `index.d.mts` | N | exports, exact rationals (`Q`), median/P90/mean, window buckets and comparability, `assertScope`, closed reason catalogs, invariant registry; `KERNEL_VERSION = '1.0.0'` | WP0 | `test/efficiency-core.test.mjs` |
| `shared/adlc/continuity/{jobs,fold,matrix}.mjs`, `explain.mjs` | M | S1 to S3 additive enrichment fields and `identity_unmapped` | WP0 | `test/efficiency-compat.test.mjs` (R01 to R26 digests identical) |
| `shared/adlc/efficiency/{policy,withdraw}.mjs` | N | 4 and 12.1 | WP1 | `test/efficiency-policy.test.mjs` |
| `shared/adlc/efficiency/{identity,eligibility,routing}.mjs` | N | 5 | WP2 | `test/efficiency-routing.test.mjs` |
| `shared/adlc/efficiency/quota-advice.mjs` | N | 6 | WP3 | `test/efficiency-quota-advice.test.mjs` |
| `shared/adlc/efficiency/{context,cache}.mjs` | N | 7 | WP4 | `test/efficiency-context.test.mjs`, `test/efficiency-tenancy.test.mjs` |
| `shared/adlc/efficiency/{usage,metrics}.mjs` | N | 9 | WP5 | `test/efficiency-metrics.test.mjs` |
| `shared/adlc/efficiency/{review-costs,cohort}.mjs` | N | 10, 11.1 to 11.3 | WP6 | `test/efficiency-review-costs.test.mjs` |
| `shared/adlc/efficiency/report.mjs`, `templates/report.en.mjs` | N | 11.4, 11.5, views | WP7 | `test/efficiency-report.test.mjs` |
| `shared/adlc/efficiency/escalation.mjs` | N | 8 | WP8 | `test/efficiency-escalation.test.mjs` |
| `shared/adlc/efficiency/fixtures/E01.json` … `E12.json`, `fixtures/tenancy/*.json`, `controls/*.mjs`, `properties/*.json` | N | deterministic fixtures, faulty controls, property specs (15.1); each WP owns its E-cases and controls | each WP | `test/efficiency-parity.test.mjs`, `test/efficiency-invariants.test.mjs` |
| `runtime/efficiency-store.mjs`, `runtime/efficiency-host.mjs`, `runtime/efficiency-hooks.mjs` | N | file store, adapter skeleton, lazy hook registry | WP0 | `test/efficiency-portable-host.test.mjs` |
| `runtime/efficiency/policy.mjs` | N | revisions, compare, rollback, withdraw, pins | WP1 | same |
| `runtime/efficiency/routing.mjs` | N | preview, explain, provenance writer, fallback check | WP2 | same |
| `runtime/seats.mjs` | M | `proveSeatIndependence(state, group)`; `seatExplain`; `checkSeat` returns the same row and its contract is unchanged | WP2 | `test/efficiency-portable-seats.test.mjs`, `test/runtime.test.mjs` unchanged |
| `runtime/efficiency/quota.mjs` | N | advice and recommendation lifecycle | WP3 | same |
| `runtime/efficiency/context.mjs` | N | pack builder over `reviewPacketFor` (Phase 02), cache directory | WP4 | same |
| `runtime/efficiency/facts.mjs` | N | `buildFacts` from scheduler, continuity, review stores (read-only) | WP5 | `test/efficiency-facts.test.mjs` |
| `runtime/efficiency/report.mjs` | N | build, export, verify, access log | WP7 | same |
| `runtime/efficiency/escalation.mjs` | N | failure classification driver and owner packet | WP8 | same |
| `runtime/cli.mjs` | M | register `models`, `quota`, `context`, `report` families through the command table | WP0 | `test/runtime.test.mjs` |
| `runtime/engine.mjs` | M | hook calls only (13.1) | WP0 | `test/runtime.test.mjs` |
| `shared/adlc/index.mjs` | M | `policies.deliveryEfficiency {kernelDigest, schemas, templatesDigest}`; re-export kernel; Pack `1.2.0 → 1.3.0` (bumped by WP9) | WP0, WP9 | `test/adlc-stack-integration.test.mjs` |
| `shared/adlc/product-method-contracts.mjs` | M | `adlcProjectConfigSchema.efficiency` property (object, `additionalProperties: false`), additive; `checkSeatConstraints` and `resolveSeatOrder` **unchanged** | WP0 | `test/product-methods.test.mjs` additions |
| `shared/adlc/review-diversity.mjs` | no change | fed effective receipts (5.3) | n/a | covered by routing tests |
| `shared/adlc/skills/model-routing.md`, `context-packs.md`, `efficiency-reports.md` | N | procedures for explanation, packs and reading reports | WP9 | skill digest tests |
| `shared/targets.mjs`, `shared/validators.mjs` | M | `differences` rows (3.3, 13.1 capability table); stop rule `quarantined_unauthorized_execution`; validators classified host-owned | WP0 | `test/target-workflow.test.mjs` |
| `package.json` | M | `files` adds `shared/adlc/efficiency` excluding `controls`, `fixtures`, `properties`; `test:portable` list; script `test:efficiency` | WP0 | `test/distribution.test.mjs` |
| `scripts/efficiency-parity.mjs`, `scripts/efficiency-release-record.mjs`, `scripts/check-no-bakeoff.mjs` | N | parity harness and release records (15.2); static scan (10.6) | WP0 (harness, scan), WP9 (record) | `test/efficiency-parity.test.mjs`, `test/efficiency-static.test.mjs` |
| `docs/architecture.md`, `docs/running.md`, `docs/delivery-optimization/README.md` | M | kernel row, commands, link to this design | WP9 | `scripts/check-language.mjs` |
| `docs/delivery-optimization/evidence/phase-03-*.json` | N | generated release records | WP9 | n/a |
| `dist/**`, `shared/definitions.lock.json` | generated | `npm run snapshot` deliberately, reviewed, never hand-edited | WP9 | `test/distribution.test.mjs` |

### 14.2 Paperclip-PolyForge-Graph

| Path | Op | Change | WP | Test |
|---|---|---|---|---|
| `migrations/032_efficiency_policy.sql`, `033_efficiency_reports.sql` | N | 13.2 | WP1, WP7 | `tests/e2e/efficiency-postgres.test.mjs` (gated), `tests/plugin/paperclip-sql-validator.test.mjs` |
| `src/plugin/efficiency-service.mjs`, `efficiency-store.mjs` | N | 13.2 | WP1 (policy part), WP7 (report part, extends by import, not by editing WP1 code: report logic lives in `efficiency-report.mjs`) | `tests/plugin/efficiency-service.test.mjs` |
| `src/plugin/model-seats.mjs` | M | `planModelSeatsExplained`, `rejections[]`; legacy outputs identical | WP2 | `tests/plugin/model-seats.test.mjs` unchanged plus `tests/plugin/model-seats-explain.test.mjs` |
| `src/plugin/seat-dispatch.mjs` | M | structured explanation, `excludedMs`, requested provenance (13.2) | WP2 | `tests/plugin/model-seats.test.mjs` neighbors |
| `src/plugin/seat-runtime.mjs` | M | executed identity, relation, quarantine call | WP2 | `tests/plugin/seat-runtime-identity.test.mjs` |
| `src/plugin/routing-explain.mjs`, `seat-independence.mjs` | N | adapters (13.2) | WP2 | `tests/plugin/seat-independence.test.mjs` |
| `src/plugin/scheduling-verify.mjs` | no change | accepts the injected `checkReviewIndependence` | n/a | `tests/plugin/scheduling-verify.test.mjs` unchanged |
| `src/plugin/pool-health.mjs` | M | additive: `poolEventFromUsage` is **not** added; add `poolSummaryForProject(share, entries)` that excludes other tenants (Z4) | WP3 | `tests/plugin/pool-health.test.mjs` |
| `src/plugin/ui-scheduling.mjs` | M | `schedulingView` adds `quotaAdvice` projection | WP3 | `tests/e2e/scheduling-ui.test.mjs` |
| `src/plugin/context-pack-service.mjs` | N | 7 | WP4 | `tests/plugin/context-pack-service.test.mjs` |
| `src/plugin/review-context.mjs` | M | `contextInventory` returns additional `tokens: null` and `basis: 'characters-only'` (existing fields unchanged); nothing else | WP4 | `tests/e2e/review-context.test.mjs` unchanged plus additions |
| `src/plugin/efficiency-facts.mjs` | N | 13.2 | WP5 | `tests/plugin/efficiency-facts.test.mjs` |
| `src/plugin/efficiency-report.mjs` | N | 13.2 | WP7 | `tests/plugin/efficiency-report.test.mjs` |
| `src/plugin/ui-efficiency.mjs`, `ui-efficiency.jsx` | N | views | WP7 | `tests/e2e/efficiency-ui.test.mjs` |
| `src/plugin/ui-run-evidence.mjs`, `.jsx`, `ui-data.mjs` | no change | restricted data never rendered by `RecordedValue` | n/a | `tests/e2e/ui-run-evidence.test.mjs` unchanged |
| `src/plugin/escalation-service.mjs` | N | classification driver and owner packet; uses `infrastructureFailure` | WP8 | `tests/plugin/escalation-service.test.mjs` |
| `src/plugin/worker.mjs`, `manifest.mjs`, `ui.jsx` | M | registries: efficiency routes, tools, card slots (once) | WP0 | `tests/e2e/worker-*.test.mjs`, `ui-host-support.test.mjs` |
| `src/plugin/trusted-pack-adapters.mjs`, `scripts/trusted-pack-imports.mjs` | M | allow `efficiency/index.mjs` only (never `controls/`, `fixtures/`, `properties/`) | WP0 | `tests/core/packs-packaging.test.mjs` negative case |
| `src/plugin/settings.mjs` | M | `validateSettings` accepts and validates `adlcProjects[projectId].efficiency` through the kernel; refuses `loosen` without settings authority | WP1 | `tests/e2e/settings-host.test.mjs` |
| `src/core/engine.mjs`, `index.mjs`, `index.d.mts` | M | `run.efficiency` pin at start (`{revision, digest}`); no behavior change otherwise | WP0 | `tests/core/engine.test.mjs` |
| `scripts/efficiency-parity.mjs`, `scripts/check-no-bakeoff.mjs` | N | byte-identical copies of the Stacks files, verified by a byte-compare test | WP0 | `tests/e2e/efficiency-parity.test.mjs` |
| `docs/delivery-optimization.md` | M | Phase 03 row links this design | WP9 | n/a |
| `docs/delivery-efficiency-operations.md` | N | runbook: enable, explain, pin, preview, withdraw, quarantine, export, rollback | WP9 | n/a |
| `docs/delivery-scheduling-operations.md`, `README.md` | M | cross-links | WP9 | n/a |

## 15. Test plan covering E01 to E12

### 15.1 Layers and fixture format

| Layer | Where | What it proves |
|---|---|---|
| L0 kernel unit | Stacks `test/efficiency-*.test.mjs` (`node:test`, no I/O, no wall clock) | each rule over fixtures |
| L1 invariants and properties | `test/efficiency-invariants.test.mjs` | `INV-*` families (Appendix B); each has a faulty control that fails with a shortest counterexample |
| L2 adapter | Stacks `efficiency-portable-*.test.mjs`; Graph `tests/plugin/*` with in-memory persistence | scoping, read-only facts, idempotency, restart |
| L3 integration | Graph `tests/e2e/efficiency-*.test.mjs` plus PostgreSQL under `POLYFORGE_RUN_POSTGRES_TESTS=1` | immutability triggers, scoped downloads, CAS on the head |
| L4 parity | `efficiency-parity.test.mjs` (both repos) | `reference == portable == graph` per fixture after normalization |
| L5 legacy | existing suites unchanged and green; F01 to F27 and R01 to R26 trace digests identical | non-regression of pinned behavior |
| L6 release | `scripts/efficiency-release-record.mjs` | README release contract 1 to 4 for E01 to E12 |
| LT tenancy corpus | `fixtures/tenancy/*.json` | zero foreign strings or counts in reports, issues, logs, exports, drill-downs |
| LS static scans | `scripts/check-no-bakeoff.mjs`, SQL predicate scan, import allow-list | D13, 7.5, D1 |

Fixture format `polyforge.efficiency-fixture/1`: `{id, prd[], pins{kernel, policy, reasons}, capabilities, mode: 'kernel'|'events', scope, policy, inputs, steps[{at, op, args, expect}], restarts, branches[], controls[]}`. In `mode: 'events'` the fixture supplies **existing events and records** (ledger entries, `cost.recorded`, findings, matrix attempts) and each host must build `EfficiencyFacts` itself; this is what proves "from existing events only". Branch conditions reference **capabilities only** (`executedModelReceipt`, `acceptOperatorBinding`, `quotaReadable`, `tokenMeasured`), never `portable` or `graph`. Normalization extends Phase 01 5.4: paths, host-local IDs and timestamps are aliased; `modelRef`, digests, `allocKey`, numbers and window boundaries are compared **exactly**.

### 15.2 Parity harness and release record

`scripts/efficiency-parity.mjs` has three runners: `reference` (kernel in memory), `portable` (`runtime/efficiency-host.mjs` over a temp project), `graph` (`efficiency-service` over the in-memory persistence double; PostgreSQL when `POLYFORGE_RUN_POSTGRES_TESTS=1`). Per scenario and host it writes `{scenario, stacksCommit, definitionDigest, host, hostBuild, capabilities, observed, rawEvidence, normalizedTraceDigest}`. `efficiency-release-record.mjs` aggregates **12 × 2** records plus mismatches into `docs/delivery-optimization/evidence/phase-03-<date>.json`; with Phase 01 (27) and Phase 02 (26) the suite is **65 per host** (README). Missing proof, a mismatch or a bypass keeps the pilot disabled.

### 15.3 Case matrix

| ID | Fixture steps (summary) | Assertions | Kernel | Adapter and extra | Control (must fail) |
|---|---|---|---|---|---|
| E01 | three seats; seat a requested A executed B; seat c heartbeat `model: unverified`; variant seat b executes B | a attributed to B for usage, verdict and `modelRef`; c `unknown`; team `unproven`; variant `violated`; c's verdict recorded but not independent; promotion check fails | identity, routing | Graph `seat-runtime` + `seat-independence` + `verifyUnitExecution`; Portable `proveSeatIndependence` under both capability branches | `trust-requested-identity` |
| E02 | three alias names resolving to one `modelRef`; separately a pinned seat with no available agent | `alias_collapse`, no fallback, options listed and lawful; `pin_absent` starts the absence clock only for genuine absence; no silent substitution | routing, eligibility | Graph `planModelSeatsExplained`; Portable `seatExplain` | `alias-counts-as-diverse`, `silent-substitute` |
| E03 | brief of 300k tokens, contract pin changed after pack build, window 200k, no larger model | gaps identified; `fit: split` with batches; `freshness: stale (contract_pin_changed)`; `requireFreshPack` throws; refreshed pack verifies digests; no truncation marker accepted | context | Graph pack service; Portable `context pack/refresh/verify` | `truncate-on-overflow`, `use-stale-pack` |
| E04 | reviewer pack with a nested attachment and a shared cache entry holding the author's assessment | indirect closure drops the target (listed by pointer and digest only); cache key differs by role and visibility so no hit; leak detection forwards to Phase 02 isolation and repeat; renamed forbidden field does not appear | context, cache | Graph allowlist and cache table; Portable cache dir | `cache-key-ignores-role`, `keyword-filter-only` |
| E05 | missing usage, price version change, duplicate events, cross-window attempt, zero completion | no zero fill; per-event price; one `usageKey`; one allocation; one bucket with `spansWindows`; usage-only section with `no-sample`; every number has `sources[]` | usage, metrics | `mode: events` on both hosts | `zero-fill-missing-usage`, `reprice-history`, `double-bill-replay` |
| E06 | cap 2, recommendation 5, 20 waiting, restart at `pool.reset_observed` | one probe then at most 2 dispatched at every step; recommendation `applies:false`; policy revision unchanged; completed work not redispatched | quota-advice + Phase 01 | both hosts with restart steps | `apply-recommendation` |
| E07 | identical input twice; sizes with `characters-only` | identical `reportDigest`; token metrics `unknown`; characters under `sizes.characters`; unknowns listed | metrics, context | both hosts | `chars-as-tokens` |
| E08 | withdraw automation; unauthorized executed model result | new revision `mode: fixed` with last approved pins; history digests unchanged; quarantine record; verdict `violated`; promotion blocked; usage kept; tripwire variant | withdraw, identity | Graph `quarantine`; Portable quarantine directory | `waive-quarantine`, `delete-history-on-withdraw` |
| E09 | timeline of Appendix E.1 | utilization 100%, direct median 100, allocated median 120, mean 130, zero delivery 50%, same window source | metrics, usage, windows | `mode: events` | `split-shared-twice`, `sum-across-hosts` |
| E10 | third seat pinned, pool cooling, two other versions in other pools, no substitution rule | `startup: waiting/cooldown`; `diversityEligible` identical to the pool-open run; `fallback.used = false`; on probe success a full `planDispatch` recheck precedes reservation | eligibility, routing | both hosts | `cooldown-drops-seat` |
| E11 | Appendix E.2 | 0.5, 25%, 6; replays unchanged; reopen gives 12 | review-costs | `mode: events` | `count-replays`, `omit-reopen` |
| E12 | Appendix E.3 | coverage and counts; omitted and `no-sample` ratios; 1 missing row, 2 failures; `experimentsStarted = 0` | review-costs | `mode: events`; static no-Bakeoff scan | `count-same-build-twice`, `ratio-on-incomplete` |

### 15.4 Additional required tests (not E-numbered)

1. **Compatibility**: F01 to F27 and R01 to R26 `normalizedTraceDigest` identical; runs without a pinned efficiency policy take the legacy seat path byte-for-byte; Graph `tests/plugin/model-seats.test.mjs`, `tests/e2e/dispatch-admission.test.mjs`, `tests/core/delivery-limits.test.mjs` pass unmodified.
2. **T-FACTS**: every field of `EfficiencyFacts` maps to a named existing source; a fixture with a field removed yields `unknown`, never a changed value (proves 2.5).
3. **T-REPRO**: `reproduceReport` recomputes identical digests; a late event yields `revision + 1` with `supersedes`.
4. **Cooldown independence (INV-RTE-01)**: fuzz pool status over `open, frozen, probing, ramping, exhausted, manual-recovery` and balance states; `diversityEligible` byte-identical.
5. **Authority**: each action in 13.3 has a positive and a negative test per host; no input yields a waiver (property over kernel functions: no composition turns `unknown` into `pass`).
6. **Tenancy**: SQL predicate scan (every efficiency statement has `company_id`), `assertScope` negative corpus, aggregate suppression (`minGroup`), log and issue redaction, drill-down access log.
7. **Exactness**: rational arithmetic cases (100/3), rounding only at serialization, even-count median, P90 rank for counts 1, 9, 10, 11, 20.
8. **Distribution**: every kernel file in the release manifest; `controls/`, `fixtures/`, `properties/` excluded; no external import; Graph trusted import allows only `efficiency/index.mjs`.
9. **Windows (platform)**: owner-only file modes best effort, atomic rename and stale-lock procedure unchanged from `engine.mjs`; `fixed-observation-5h` index for times around the epoch and DST dates (UTC only).
10. **Performance**: fold of 50k usage facts and report build under a documented budget; routing explanation for 50 candidates and 5 seats under budget; no quadratic path.
11. **Readable export**: every reason code that can appear in a report has a phrase in each shipped locale; banned-token lint (same as Phase 02 voice).
12. **No Bakeoff**: `scripts/check-no-bakeoff.mjs` passes on new files and fails on a planted identifier; policy rejects `bakeoff` and `arms`.

## 16. Rollout, rollback, migration

### 16.1 Enablement (per project, both hosts, nothing on by default)

Project flags (default `false`, validated at save): `efficiency.enabled`, `efficiency.explain`, `efficiency.contextPacks`, `efficiency.reports`, `efficiency.advice`, `efficiency.automation` (additionally needs the administrator `modeCeiling`). Sequence:

1. Land WP0 and prove F01 to F27 and R01 to R26 digests unchanged. Land the kernel and adapters, then migrations `032` and `033`, then Pack `1.3.0`.
2. Pair a manifest: Stacks commit and Pack digest, efficiency, scheduling and continuity kernel digests, report schema, templates digest, pricing schema, Graph commit and storage version `033`. Run parity; QA compares; PE resolves; **mismatch or missing proof keeps the pilot disabled**.
3. Per project, read old storage first. Legacy deliveries get no efficiency pin; only new runs after enablement pin `run.efficiency`. No historical event is rewritten; absent fields are `unknown`.
4. **Pilot order (PRD):** (a) collect a fixed baseline (`mode: fixed`, explain and reports on, no behavior change); (b) observe recommendations (`advisory`); (c) enable approved automatic assignments for the listed seats only after cohorts reach 20 comparable completed tickets with full usage and the administrator raises the ceiling. Freeze quality window, coverage and sampling before step (b).
5. Metrics from existing events (README release contract 4): recovery-to-action, repeated checks, allocated tokens per completed ticket, ticket latency P90, zero-delivery share, first delivery per instance.

### 16.2 Migration of active work

In-flight runs keep pinned graphs, Packs, approvals and stops and do not adopt `run.efficiency`. Existing assignments in Graph `model-seat-dispatch` decisions without provenance are read as `requested: known, executed: unknown` and shown that way; they are never back-filled. Old reports do not exist; the first report is `revision 1` with its basis. Old evidence is never re-signed.

### 16.3 Rollback

Close new entry (flags `false`, no new run pins `run.efficiency`); preserve pinned versions; stop incompatible writes (efficiency-dependent actions return `deferred_policy`); call `withdrawAutomation` (restores fixed authorized routing and hard limits); keep migrations `032` and `033` read-only (no down step); retain policies, provenance, reports and quarantine records. Graph: disable automatic writes, preserve policy, history and active checks. Portable: restore fixed routing and hard limits. If either host cannot generate, verify or isolate required evidence, follow the README rollback rules and preserve originals.

### 16.4 Compatibility matrix

| Component | Old | New | Rule |
|---|---|---|---|
| Scheduling kernel | `1.1.0` | `1.1.0` | unchanged; F01 to F27 digests identical |
| Continuity kernel | `1.0.0` | `1.0.1` | additive optional fields S1 to S3; R01 to R26 digests identical |
| Efficiency kernel | none | `1.0.0` | new |
| Pack (ADLC) | `1.2.0` | `1.3.0` | pinned runs keep their Pack digest |
| Graph storage | `031` | `033` | additive; read-only fallback on rollback |
| Report schema | none | `polyforge.efficiency-report/1` | readers accept `1` only |
| Policy schema | none | `polyforge.efficiency-policy/1` | unknown fields rejected |
| Seat decisions (Graph) | no provenance | additive `provenance` | readers treat absence as `unknown` |

## 17. Risks, assumptions, open items, work packages

### 17.1 Risks

| ID | Risk | Mitigation |
|---|---|---|
| RK1 | Portable cannot observe the executed model (Z9), so independence is `unproven` there | explicit capability branch; operator-binding path with disclosure; Portable stops at the review gate otherwise; open item OI1 |
| RK2 | Inventory drift: a new model string appears that is not mapped | state `unmapped`, cost attributed to the string, independence unproven; alert in the report |
| RK3 | Low usage coverage (Z5) makes every ratio `unknown` | coverage and disclosures are first-class; pilot gating needs full usage; OI2 |
| RK4 | Cross-project aggregate infers a single tenant | `minGroup`, aggregates only, off by default, administrator only |
| RK5 | Shared pool tables without company key leak activity (Z4) | reports never read pool rows; project share only |
| RK6 | Cohort bias (self-selected tickets) | match on risk, size, checks; mandatory bias disclosure; no cross-host netting |
| RK7 | Price drift misread as efficiency change | per-event price version; cohorts mixing versions flagged not comparable for fees |
| RK8 | Automation widens by accident | `allowedSeats` written only by human revisions; no kernel function widens; INV-AUT-02 |
| RK9 | Phase 02 packages not landed (R1 to R4) | dependency gates in 17.4; Phase 03 never re-implements them |
| RK10 | Report becomes a leak path for restricted material | allowlist projections, default omission of prompts, business content and secrets, redaction corpus |
| RK11 | Rounding or float differences between hosts | exact rationals, one rounding at serialization |
| RK12 | Reports misread as proof of improvement | `readTogether`, `claimsImprovement` gate, targets labelled hypotheses |

### 17.2 Assumptions (confirm with owners)

| ID | Assumption |
|---|---|
| AS1 | The efficiency kernel lives in Stacks and reaches Graph through the trusted Pack import (as Phase 01 A1 and Phase 02 AS1) |
| AS2 | `provider/model@version` (the Phase 02 `decision.recorded.modelRef` form) is the canonical identity string |
| AS3 | `cost.recorded` with `unit = 'tokens'` and a host receipt is the only trusted token source; hosts can attach `occurredAt` (S1) |
| AS4 | "Unique completed ticket" means verified and integrated into the delivery integration branch |
| AS5 | Equal shared-cost split uses the sealed membership revision effective at the event time |
| AS6 | "Review and re-review fees" are one currency with a recorded price version |
| AS7 | Fixed observation windows are UTC multiples of 18,000 s from the epoch when no official boundary exists |
| AS8 | `provenFor` capability entries are maintained by PE through the administrator layer |
| AS9 | The system actor may tighten a policy to `fixed` on a tripwire (a restoration, not an expansion) |

### 17.3 Open items (close before the Phase 03 release)

| ID | Item | Owner |
|---|---|---|
| OI1 | Provide a host-written executed-model receipt capability for Portable harnesses, or confirm the operator-binding path as the Portable baseline | host maintainers |
| OI2 | Confirm that Paperclip `agent.run.*` events carry token usage; if not, name the receipt that does, or accept low coverage in Graph | host maintainers |
| OI3 | Confirm the closed `provenFor` taxonomy and the deterministic task list (5.5 R2) | PE |
| OI4 | Confirm pricing authority, currency and who publishes `pricing.versions` | finance owner, administrator |
| OI5 | Confirm `minGroup = 3` for cross-project aggregate and whether the feature ships in v0.5 at all | product owner |
| OI6 | Confirm migration numbers `032` and `033` after Phase 02 final numbering | host maintainers |
| OI7 | Confirm the definition of integration for "first delivery" (ticket promotion into the delivery branch) | PE, QA |
| OI8 | Confirm retention of reports, access logs and cache entries | product owner |
| OI9 | Confirm whether `operator-binding` may count toward Portable independence by default | product owner, QA |

### 17.4 Work packages (small, file-disjoint)

Shared-file edits are limited to **WP0**. Every other WP adds only its own files, fixtures and invariants, plus tests. Merge order follows the dependency column; WPs in the same row can proceed in parallel.

| WP | Deliverable | Cases | Depends on | Exit criteria |
|---|---|---|---|---|
| WP0 | Kernel foundation (`stats`, `windows`, `scope`, `explain`, `invariants`, `index.d.mts`), S1 to S3 additive continuity changes, Portable and Graph registries and hooks (CLI, engine pin and `recordSeat` hook, worker, manifest, ui slot, targets, validators, `package.json`, trusted import, `adlcProjectConfigSchema.efficiency`), parity harness skeleton (reference runner), `check-no-bakeoff.mjs` | none directly; unlocks all | none | F01 to F27 and R01 to R26 digests identical; no-Bakeoff scan active; `npm run check` clean |
| WP1 | Policy, modes, revisions, comparison, rollback, withdraw, pins, settings validation, migration `032`, stores | E08 (withdraw half) | WP0 | tighten-only layering proven; rollback clamps; history digests preserved on withdraw |
| WP2 | Identity, eligibility, routing, provenance, independence proof; Graph `model-seats`, `seat-dispatch`, `seat-runtime`, `seat-independence`, `routing-explain`; Portable `seats.mjs` and routing adapter | E01, E02, E10, E08 (quarantine half) | WP1 | cooldown never changes `diversityEligible`; executed identity gates signing on both hosts and capability branches; legacy seat tests unchanged |
| WP3 | Quota advice, recommendation lifecycle, per-project pool summary, UI projection | E06 | WP0 | never more than the binding limit at any step; recommendation never applied |
| WP4 | Context packs, fit, freshness, cache isolation, indirect-closure walk, leak hand-off, tenancy corpus | E03, E04, E07 (size half) | WP0, Phase 02 R3 | no truncation; renamed-field leak test passes; cache key isolation |
| WP5 | Usage ledger, allocation, price handling, windows, metric engine, `buildFacts` for both hosts | E05, E07 (metric half), E09 | WP0, Phase 02 R1 | E09 numbers reproduced from events on both hosts; `T-FACTS` green |
| WP6 | Review and verification costs, dedupe keys, cohorts, targets, `claimsImprovement` | E11, E12 | WP5, Phase 02 R2 | ratios omitted on incomplete usage; matrix counted by build; no cross-host netting |
| WP7 | Report model, export, revisions, readable templates, Graph report route, migration `033`, UI, access log, aggregate (off) | all (output) | WP5, WP6, WP1 | `reproduceReport` identical; tenancy corpus zero leaks; export edit detected |
| WP8 | Failure classification and escalation, owner packet, no-repeat guard | none directly (supports E10) | WP0 | counts never reset by a model switch; throttle never charges a business retry |
| WP9 | Parity and release records, QA record, docs, runbook, skills, Pack and manifest bump, distribution snapshot | all | all | 12 × 2 records, zero cross-tenant disclosure, zero unauthorized execution accepted, zero invalid ratio |

Critical path: WP0, WP1, WP2, WP9 and WP0, WP5, WP6, WP7, WP9. WP3, WP4, WP8 run in parallel after WP0. A design review precedes each WP that adds a wire schema (WP1 policy, WP7 report) so Appendix D stays the single source.

---

## Appendix A. Traceability

| Requirement | Design section | Kernel module | Host files | Tests |
|---|---|---|---|---|
| P3-01 policy, fixed or advisory or automatic, user pins first, revisions, rollback | 4, 12 | `policy.mjs`, `withdraw.mjs` | Graph `efficiency-service`, `settings.mjs`, migration 032; Portable `efficiency/policy.mjs` | `efficiency-policy`, E08 |
| P3-02 explainable routing: eligibility, fallback, executed vs requested identity | 5 | `identity.mjs`, `eligibility.mjs`, `routing.mjs` | Graph `model-seats`, `seat-dispatch`, `seat-runtime`, `seat-independence`; Portable `seats.mjs` | E01, E02, E10 |
| P3-03 quota advice, recommendations never applied | 6 | `quota-advice.mjs` | Graph `pool-health`, `ui-scheduling`; Portable `efficiency/quota.mjs` | E06 |
| P3-04 scoped context packs, fit, freshness, isolation across tenants | 7 | `context.mjs`, `cache.mjs`, `scope.mjs` | Graph `context-pack-service`, `review-context`; Portable `efficiency/context.mjs` | E03, E04, E07, tenancy corpus |
| P3-05 escalation and failure classification | 8 | `escalation.mjs` | Graph `escalation-service`; Portable `efficiency/escalation.mjs` | `efficiency-escalation`, E10 |
| P3-06 efficiency and review costs, cohorts, coverage, export | 9 to 11 | `usage`, `metrics`, `review-costs`, `cohort`, `report` | Graph `efficiency-facts`, `efficiency-report`, migration 033; Portable `efficiency/facts`, `report` | E05, E07, E09, E11, E12 |
| No Bakeoff in v0.5 | D13, 10.6 | schema rejection | `scripts/check-no-bakeoff.mjs` | E12, `efficiency-static` |

| E-case | Primary section | Primary WP |
|---|---|---|
| E01 | 5.3, 5.8 | WP2 |
| E02 | 5.4, 5.6 | WP2 |
| E03 | 7.3, 7.4 | WP4 |
| E04 | 7.5 | WP4 |
| E05 | 9.1 to 9.4 | WP5 |
| E06 | 6.3 | WP3 |
| E07 | 7.2, 9.7 | WP4, WP5 |
| E08 | 12 | WP1, WP2 |
| E09 | 9.5, Appendix E.1 | WP5 |
| E10 | 5.5, 5.6 | WP2 |
| E11 | 10, Appendix E.2 | WP6 |
| E12 | 10.5, 11, Appendix E.3 | WP6 |

## Appendix B. Invariants (each has a faulty control that must fail)

| ID | Statement | Control |
|---|---|---|
| INV-RTE-01 | `diversityEligible` does not depend on pool status, cooldown, capacity or rate; fuzz over pool states | `cooldown-removes-candidate` |
| INV-RTE-02 | A recommendation or route never reserves capacity; `planDispatch` is always rechecked | `route-reserves` |
| INV-RTE-03 | No fallback without an allowlist entry, a `substitution.rules` entry and reliable identity | `silent-substitute` |
| INV-RTE-04 | `NoEligible.options` contains only lawful options | `unlawful-option` |
| INV-IDN-01 | Attribution follows the executed identity; the agent claim never raises trust | `requested-identity-attributed` |
| INV-IDN-02 | `unknown` and `mapped-unverified` never yield `proven` unless the documented operator-binding flag is set and disclosed | `unknown-passes` |
| INV-IDN-03 | Aliases that resolve to one `modelRef` count as one model | `alias-counts-as-diverse` |
| INV-AUT-01 | The kernel never widens `allowedSeats`, a ceiling, a cap or an allowlist | `kernel-widens` |
| INV-AUT-02 | Automatic assignment only for seats in `allowedSeats`; user pins win | `override-pin` |
| INV-AUT-03 | Withdraw appends a revision and deletes nothing; history digests unchanged | `delete-history-on-withdraw` |
| INV-AUT-04 | An unauthorized execution is quarantined; its verdicts are `violated`; no waiver | `waive-quarantine` |
| INV-ADV-01 | Advice has `applies:false` and never changes an effective limit | `recommendation-applied` |
| INV-CTX-01 | Mandatory fragments first; criteria, negations and exceptions atomic; no silent truncation | `truncate-on-overflow` |
| INV-CTX-02 | Cache key includes project, role, visibility, version and digest | `cache-key-ignores-role` |
| INV-CTX-03 | A stale pack cannot be used when `requireFreshPack` is set | `use-stale-pack` |
| INV-CTX-04 | Characters are never converted to tokens | `chars-as-tokens` |
| INV-TEN-01 | Every read and write carries `(companyId, projectId)`; `assertScope` throws `scope_violation` | `scope-bypass` |
| INV-TEN-02 | No report, issue, log or export contains foreign tenant strings or counts | `foreign-in-export` |
| INV-TEN-03 | Aggregates suppress groups under `minGroup`; reports never read pool rows | `small-group-leak` |
| INV-MET-01 | Missing usage is `unknown`, never zero; ratios with incomplete denominators are omitted | `zero-fill-missing-usage`, `ratio-on-incomplete` |
| INV-MET-02 | One `usageKey` is counted once; replays do not change totals | `double-bill-replay` |
| INV-MET-03 | Shared cost is split once at event time | `split-shared-twice` |
| INV-MET-04 | Prices are per event version; history is never repriced | `reprice-history` |
| INV-MET-05 | Windows of different sources are never mixed or netted across hosts | `sum-across-hosts` |
| INV-MET-06 | One matrix row counted once per category per build | `count-same-build-twice` |
| INV-MET-07 | Same input gives the same report digest | `nondeterministic-report` |
| INV-NOB-01 | No Bakeoff identifier or start or dispatch export exists | planted identifier in static scan |

## Appendix C. Closed reason-code catalog

| Family | Codes |
|---|---|
| Eligibility and routing | `pin_conflict`, `pin_absent`, `pin_other`, `not_allowlisted`, `provider_not_allowed`, `data_scope`, `risk_ceiling`, `tool_missing`, `access_missing`, `context_insufficient`, `capability_unproven`, `adapter_unavailable`, `author_conflict`, `fallback_not_authorized` |
| Identity | `identity_unknown`, `identity_unmapped`, `adapter_reports_unverified`, `identity_missing`, `identity_agent_claim`, `identity_changed`, `identity_operator_attested`, `identity_unreliable`, `diversity_violation`, `alias_collapse`, `unauthorized_execution` |
| Startup delay (never changes eligibility) | `cooldown`, `capacity`, `rate`, `quota_probe`, `queue` |
| Tenancy | `scope_violation`, `restricted_omitted`, `aggregate_suppressed` |
| Usage and metrics | `usage_conflict`, `usage_incomplete`, `usage_incomparable`, `price_unknown`, `price_version_changed`, `incomplete-sample`, `no-sample`, `context_stale`, `unknown-fit`, `deferred_policy` |
| Escalation | `refusal`, `incompatible-tools`, `context-overflow`, `throttling`, `insufficient-evidence`, `implementation-failure`, `host-fault` |

Every code has a one-line readable phrase per shipped locale and is listed in `explain.mjs`; an unknown code in a report fails `verifyReport`.

## Appendix D. Wire schemas (summary; the source of truth is `shared/adlc/efficiency/schemas/*.json`)

```jsonc
// polyforge.efficiency-policy/1  (unknown fields rejected)
{ "schema":"polyforge.efficiency-policy/1","revision":3,"mode":"advisory",
  "pins":[{"seat":"reviewer-b","modelRef":"p/m@v","by":"owner","at":"…"}],
  "allowlist":[{"modelRef":"…","provenFor":["review"],"dataScopes":["internal"],"riskCeiling":"medium"}],
  "substitution":{"rules":[{"seat":"…","from":"…","to":"…","on":["infrastructure"]}]},
  "automation":{"allowedSeats":[],"minSamples":20},
  "reports":{"crossProject":false,"minGroup":3},
  "authorityRef":"…","supersedes":2 }

// polyforge.seat-provenance/1  (additive fields on existing records)
{ "schema":"polyforge.seat-provenance/1","seat":"…","requested":{"modelRef":"…","state":"known"},
  "executed":{"modelRef":"…","source":"heartbeat|harness-receipt|operator-binding|agent-claim","state":"verified|mapped-unverified|unmapped|unknown|mismatch"},
  "relation":"same|alias|different|unknown","attributedTo":"modelRef|string","policyRevision":3,"explanationDigest":"sha256:…" }

// polyforge.routing-explanation/1
{ "seat":"…","candidates":[{"agentId":"…","modelRef":"…","exclusions":[{"code":"…","detail":"…"}],
  "axes":{"identityState":"…","quotaState":"…","priceState":"…","diversityEligible":true},
  "startup":{"state":"waiting|ready","causes":[{"code":"cooldown","until":"…"}]}}],
  "chosen":null,"noEligible":{"options":[{"kind":"…","needs":"authority"}]},"digest":"sha256:…" }

// polyforge.context-pack/1  (manifest only, no content)
{ "schema":"polyforge.context-pack/1","scope":{"companyId":"…","projectId":"…"},"role":"reviewer",
  "visibility":"…","fragments":[{"id":"…","source":"…","revision":"…","digest":"sha256:…",
  "locator":"…","reason":"mandatory|supporting","size":{"unit":"UTF-16 code units","value":1200,"basis":"measured-characters"}}],
  "fit":"fits|split|tracked-sections|approved-larger-model|blocked|unknown-fit","freshness":"fresh|stale","cacheKey":"sha256:…" }

// polyforge.efficiency-report/1
{ "schema":"polyforge.efficiency-report/1","revision":1,"scope":{"companyId":"…","projectId":"…"},
  "basis":{"policyRevision":3,"eventsDigest":"sha256:…","windowSource":"fixed-observation-5h","kernel":"1.0.0"},
  "views":{"quota":{},"routing":{},"efficiency":{},"reviewCosts":{}},
  "coverage":{},"denominators":{},"cohorts":{},"disclosures":[],"readTogether":[],
  "claimsImprovement":false,"experimentsStarted":0,"reportDigest":"sha256:…","supersedes":null }

// export sidecar polyforge.efficiency-export/1
{ "report":"sha256:…","audience":"project-owner","redaction":"allowlist/1","files":[{"name":"…","sha256":"…"}],
  "accessLog":"…","createdBy":"…","at":"…" }
```

## Appendix E. Worked numbers and reference timelines

### E.1 E09 reference timeline

Fixed-observation windows W1 and W2 (18,000 s each, left-closed and right-open). Project cap 3, wave caps sum 2, non-cooling pool free 1, so `capacity = max(active, min(3, 2, 1)) = 1`.

| Window | Ready work | Starts | Integration | Classification |
|---|---|---|---|---|
| W1 | yes | T1 to T4 dev starts | none | active, zero-delivery |
| W2 | yes | candidate review and integrator starts; the candidate with four members is promoted | yes | active, not zero-delivery |
| W3 and later | none | none | none | not active (excluded from the denominator) |

Zero-delivery share: 1 of 2 active windows = 50%. T1 to T4 started in W1 and finished in W2 (spanning tasks, listed).

Per-ticket tokens (direct, ticket-scoped, repairs resolved to the root attempt): T1 = 100, T2 = 100, T3 = 100, T4 = 140. Median direct = 100. Shared candidate / Epic cost 80 is split equally over four members at event time, once (20 each): allocated = [120, 120, 120, 160], median 120, mean 130. Utilization: one agent busy for the whole slice against capacity 1 gives 100%.

### E.2 E11 arithmetic

| Quantity | Input | Result |
|---|---|---|
| Review tokens per thousand | 2 reviews of 1,000 tokens / 4,000 tokens of implementation | 0.5 |
| Duplicate share | 1 duplicate finding of 4 | 25% |
| Team cost per closed blocker | 12 team cost units / 2 closed blockers | 6 per closure |
| After one closure is reopened | 12 / 1 | 12 |
| Replay of the same events | totals unchanged (dedupe by finding / usage keys) | same digest |

### E.3 E12 arithmetic

| Quantity | Input | Result |
|---|---|---|
| Matrix missing | one row missing on build b1, repeated on b1 | 1 (once per category per build) |
| Matrix failed | row r1 failed on b1 and on b2 | 2 (builds are counted separately) |
| `ticketsPerThousandTokens` | usage incomplete for one ticket | omitted with `usage_incomplete` |
| `teamCostPerClosedBlocker` | no closed blockers or incomplete costs | `no-sample` |
| `experimentsStarted` | no Bakeoff | 0 |

### E.4 E06 reference

Cap 2, recommendation 5, 20 waiting: after `pool.reset_observed` one probe starts, then ramp to at most 2 in flight at every step; the recommendation stays `proposed` with `applies:false` and policy revision does not change.
