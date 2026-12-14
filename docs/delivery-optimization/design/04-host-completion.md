# Host completion implementation plan

Status: implementation planning; not release certification.

This document records the proposed work packages. The verified implementation
limits and missing native interfaces are tracked in [Host capability gaps](host-capability-gaps.md).
An implementation suggestion below does not establish that its required SDK or
protected-storage capability exists.

The user has paused real Paperclip host testing. Source implementation, isolated unit tests and disposable PostgreSQL tests continue. No real Paperclip company, agent invocation or live-host trace may be used until that pause is lifted.

Integration notes from the parent:
- The requested main baseline bbffde3 and existing published graph pins determine the initial baseline table. Routine conservative mappings do not need new user approval. Continuations must prove their completed parent obligations and inherited budgets; unsupported mappings remain blocked.
- A distinct heartbeat run ID does not by itself establish a fresh isolated model session. Use documented native session/isolation evidence where available; otherwise keep independence unproven.
- Coupled SQL admission must be all-or-nothing even when one entry ID or execution ID conflicts. ON CONFLICT DO NOTHING alone can partially insert a group.
- Persist outstanding cost commitments beyond occupancy release and bind settlement to the provider observation, retaining R4's stale-observation defenses.
- Release aggregation must not trust an agent-supplied liveHost boolean. Native or attestor evidence, independent producers and bound raw trace digests are required.
- The following report is a grounded design proposal. Its listed assumptions require validation; it is not proof that the product capabilities exist.

# Delivery optimization: finish plan for all three phases

I made no edits and ran no builds or tests. I read the working trees as they stand: Stacks `596db1e` plus uncommitted R4, Graph `6bdf38d` plus uncommitted R4, and the paired SDK README and `.d.ts`. I did not read the 03-efficiency design in depth; Phase 03's host work reduces to WP3 and WP9 below.

## 1. What is inert today

**Graph**
- `capacity-service.mjs` `admit()` always returns `policy_unverifiable`.
- `worker.mjs:793` calls `createDispatch(..., undefined, ...)`, so `persistence.capacityService` is never wired. `dispatch-admission.mjs:16` therefore refuses every scheduled run.
- `core/engine.mjs:908-914` throws unconditionally for `delivery-scheduling`.
- `verifyUnitExecution` takes `leadAgentId`, `fence` and `checkReviewIndependence` from the caller. Nothing in the worker builds it. `host-api.mjs:727` calls `services.verifyUnitExecution`, but the services returned by `hostServices.forRun` (`worker.mjs:757` and `:784`) don't provide it.
- `createCapacityService({verifyExecutionProof})` takes an arbitrary injected verifier. `createReviewIndependenceCheck` trusts caller flags: `team.executionReceiptsVerified`, `capabilities.executedModelReceipt` and `source==='harness-receipt'`. No production code sets those flags. The only real Graph source is the native `agent.run.*` event, recorded by `seat-runtime.mjs` as `actual:{harness,model}`, which is `source:'heartbeat'`. The check would reject it.
- Nothing writes `graph_unit_dispatch` or `graph_capacity_entry`.
- `releaseSlot` refuses any entry that has resource-hold rows, because it has no multi-row release.

**Portable**
- `scheduler-host.mjs` hard-codes `eligibility: undefined`.
- `engine.mjs:356-359` refuses scheduled graphs.
- `compareBaseline` runs only in `previewSchedule`, on caller-supplied `baseline/proposal/mappings`.
- In personal harness mode, `seatRoster` (`engine.mjs:993`) builds the roster from the payload's own `actor/model/vendor`. `isolationEvidence` is an agent-supplied string.

**Continuity**
- `thawHandoff` ends in `fail('unsupported_thaw_persistence')`.
- Neither store can write a freeze. `fold.mjs` has no `owner.thaw` or `owner.freeze` handling.
- Nothing persists `decisions.tsv`. Only `buildExport` exists.

**Matrix**
- `verifyMatrixBundle` takes `expected` (rows, `startedAttemptIds`, digests) from its caller.
- It always returns `incomplete` or `rejected`.
- `design-assurance@0.2.0` is removed from the catalog.

## 2. Trust sources: native proof versus unverified payload

| Fact | Graph native source | Portable source | Not proof |
|---|---|---|---|
| Caller identity | `hostActor{agentId,runId}` from the tool-call context, via `trustedActor` (worker.mjs ~172) and `dispatch.assertAgentCallback`. | `harnessExecution()` (`engine.mjs:173`): a hash of `CODEX_THREAD_ID`/`T3CODE_THREAD_ID`. Signed mode adds ed25519 attestor keys from the protected `POLYFORGE_AUTHORITY` file. | Any `actor`, `session`, `executionId` or `isolationEvidence` field in a payload or ledger row. |
| Unit executor | `ctx.issues.requestWakeup` → `{queued,runId}`. `public.heartbeat_runs` (already whitelisted; see `shadow-native.mjs:47` and `adlc-implementation.mjs:217`). `ctx.issues.assertCheckoutOwner({issueId,companyId,actorAgentId,actorRunId})` returns `{assigneeAgentId,checkoutRunId,adoptedFromRunId}`. | The thread-id hash at `confirm-start`. It is harness-attributed but forgeable by a same-OS-user shell. Only an attestor-signed receipt is stronger. | The Lead's `completion_ledger` text. |
| Exit | The `agent.run.finished/failed/cancelled` events (`worker.mjs:857`) and `heartbeat_runs.finished_at`. | An attestor-signed `confirm-exit`. | A timeout. |
| Never started | Effect-ledger outcome, no `heartbeat_runs` row for the unit issue, and the wake not queued. | An attestor-signed `confirm-never-started`. | Absence of a reply. |
| Actual model | The `agent.run.*` payload `adapterType` and `model`, recorded as a system-actor `model-seat-runtime` decision. It becomes `verified` only if the operator inventory says `adapters[harness].reportsModel===true` (`routing.mjs resolveExecutedIdentity`). | None in personal mode. In signed mode, the operator `trust().models`. | A model name in a payload, or `agent-claim`. |
| Owner decision | `native-decisions` and `decision-handoff` answers from an authenticated human member. | Hook-recorded confirmation receipts. These are same-user files; see §4. | An agent-written file. |

Whether the real `agent.run.*` payload carries `model` and `adapterType` is unverified here. `seat-runtime.mjs` assumes it and falls back to `'unverified'`. That is the first spike (§7). If the payload lacks them, review seats stay `unproven`. That is fail-closed, not fabricated.

**On Portable's trust boundary.** An agent running as the same OS user that owns the repo can forge the env-var hash and write confirmation receipts. Portable parallel scheduling is therefore honest only in signed or assisted mode, where `confirm-start`, `confirm-exit` and `confirm-never-started` carry attestor signatures. The attestor keys must live outside the agents' reach. In personal harness mode the supported subset is the design's existing branch, "explicit serialization" (one active agent, owner-confirmed). Parallel scheduling is refused there, and that is stated in the output.

## 3. Work packages, in dependency order

Parallelism: WP2 and WP5 can run in parallel after WP1, and WP7 can run any time. `worker.mjs` is touched by WP3, WP4 and WP6, and Stacks `engine.mjs` by WP5 and WP6, so serialize those pairs.

### WP1: Shared eligibility and obligation kernel (Stacks, pure)

**Files**
- New `shared/adlc/scheduling/eligibility.mjs`, `candidate-obligations.mjs` and `baseline-sources.mjs`.
- Exports added to `scheduling/index.mjs`.
- New `test/scheduling-eligibility.test.mjs` and `test/scheduling-candidate-obligations.test.mjs`.

**Content**
- `deriveEligibility({request, plan, facts})` composes the existing `readySet`, `checkPreReview` and `compareBaseline` results into the `{trusted:true, requestId, dependenciesSatisfied, preReview, baselineReport, seatResolvable}` entry that `planDispatch` consumes. Only host adapters call it, with host-read facts.
- `baseline-sources.mjs` is a static table from (pack, graph, version) to the pinned baseline version. For example, `implementation@0.2.0` maps to 0.1.14. An unknown graph is `unprovable`. The owner should confirm the table, notably the `implementation-continue@0.1.0` entry.
- **Static versus actual obligations.** `extractObligations` over a plan yields planned obligation IDs with `shaBinding:'candidate'`. A planned Wave never needs a future SHA. `verifyCandidateObligations({approvedPlan, report, candidate, receipts, independence})` runs after a candidate exists. The host supplies its independently retained approved plan; candidate JSON cannot supply that authority. The verifier rebuilds the planned report and rejects removed or changed obligations even when its submitted checksum was recomputed. A candidate must retain complete approved inseparable groups. Each planned ticket-review, candidate-review, full-regression and receipt obligation must be met by a concrete receipt with `receipt.sha === candidate.sha`. Receipts are current authoritative decisions, not an unresolved history of votes: a contradictory failed decision on the same obligation, candidate and version blocks acceptance. Distinct seats and blindness come from a `proveTeamIndependence` result supplied as a fact. A missing receipt is `candidate_obligation_missing`.

**Tests**
- Positive: a per-ticket three-seat plan is accepted statically, and a candidate with all receipts at its SHA is accepted.
- Negative:
  - A grouped plan with no independent candidate review is `missing`.
  - A receipt at a different SHA is rejected.
  - A mapping that claims "equal" over weaker parameters is `weaker`.
  - An unknown obligation kind is `unprovable`.
  - A forged `trusted:true` without facts from the host builder is rejected by the host adapters, because they only accept entries from this builder (assert at both host boundaries).

**Needs from outside:** only the baseline-table confirmation.

### WP2: Graph atomic capacity ledger, using only `db.query` and `db.execute`

**Real SDK limits** (from `tests/helpers/paperclip-sql-validator.mjs`, which copies the host validator)
- No `transaction()` exists.
- `execute` must be exactly one statement beginning `INSERT INTO`, `UPDATE` or `DELETE FROM`.
- A `WITH`-led write is rejected.
- `execute` cannot reference `public`.

**Precedents already passing the validator:** `store.mjs:189` uses `INSERT … SELECT … FROM (SELECT … FOR UPDATE) locked CROSS JOIN jsonb_to_recordset($json)`. Migrations may create trigger functions (026, 027's `advance_cont_projection`).

**Files**
- New `migrations/036_capacity_admission_guard.sql`.
- Modified `src/plugin/scheduling-store.mjs` and `src/plugin/capacity-service.mjs`.
- Modified `tests/plugin/capacity-service.test.mjs`.
- New `tests/plugin/capacity-admission-postgres.test.mjs`, in the style of `continuity-postgres.test.mjs` against a real temporary PostgreSQL.

**Design**
- **Migration.** Add `graph_capacity_entry.scopes jsonb`. Add an AFTER INSERT/UPDATE trigger that bumps `graph_capacity_scope.revision` for every scope in `NEW.scopes` and `OLD.scopes`. Instance-wide `pool:*` scope rows use a nil-UUID `company_id`, because the key is `(company_id, scope_key)` and pools span companies.
- **Admission sequence:**
  1. `ensureScope` for the needed scopes.
  2. Read scope revisions `R`, then read occupancy (`listActiveOccupancy`), then plan with the kernel. Reading revisions first matters: any later entry change bumps a revision via the trigger and fails the CAS.
  3. One statement: `INSERT INTO graph_capacity_entry (…) SELECT … FROM jsonb_to_recordset($entries) e CROSS JOIN (SELECT count(*) n FROM (SELECT 1 FROM graph_capacity_scope s JOIN jsonb_to_recordset($guards) g USING(company_id,scope_key) WHERE s.revision=g.revision ORDER BY … FOR UPDATE OF s) l) c WHERE c.n=$guardCount ON CONFLICT DO NOTHING`.
  4. `rowCount 0` means a CAS conflict. Re-snapshot and replan up to 8 times, as `recordPoolEvent` already does. Deadlock or serialization errors count as a conflict. After the limit, return `deferred_policy/admission_conflict`.
- A coupled group of N seats is one multi-row INSERT, so it is all or nothing.
- **Resource holds.** Stop writing `graph_capacity_resource_hold`. `occupancyForKernel` already derives resource scopes from `entry.resources`. `releaseSlot` becomes a single fenced UPDATE.
- **Pool start rate.** Derive it from `entry.started_at` instead of a second table write.
- **Built-in proofs.** Remove the injected `verifyExecutionProof`. Exit and never-started proofs are computed in the service from `heartbeat_runs`, the effect ledger and the entry row (WP3). Termination proof for an `unknown` entry still needs a project owner plus independent administrator evidence (`delivery-scheduling-operations.md`). That is human input.
- **Writer lease** is `graph_delivery_owner.state.activeOwner.state==='active'` for this plugin instance, which is a real source (`readOwner`).
- **`legacyDispatchers`**
  - `'drained'` only if a SELECT shows no unreleased `graph_dispatch_slot` rows and no non-terminal legacy dispatch rows for the company.
  - Otherwise an owner-declared `legacy.isolated.maxAgents` from audited policy.
  - Otherwise `legacy_snapshot_insufficient`.

**Tests**
- Positive: serial admit then release then admit; a group of 2 with 2 slots admits both rows.
- Negative: 8 concurrent admits against a cap of 1 give exactly one `rowCount 1`.
- Negative: a group of 2 with 1 slot inserts nothing.
- Negative: two companies sharing one pool with cap 1 admit one.
- Negative: a stale revision after a release retries and then succeeds.
- Negative: the trigger bump is asserted directly.
- Negative: not-drained legacy with no declaration is refused.
- Negative: a duplicate `execution_id` hits the unique index.
- Negative: a release without a proof row is refused.

**Needs outside:** a real PostgreSQL in CI. Confirm that the Paperclip validator accepts the `FOR UPDATE OF s` form. `store.mjs:189` is the only precedent, and it uses a plain `FOR UPDATE`. Also needed: owner pool config and local budget, plus the legacy isolation declaration.

### WP3: Graph trusted execution facts and a host-built `verifyUnitExecution`

**Files**
- New `src/plugin/execution-facts.mjs`.
- Modified `src/plugin/scheduling-verify.mjs`, `seat-independence.mjs`, `seat-runtime.mjs` and `worker.mjs`.
- Modified `tests/plugin/scheduling-verify.test.mjs` and `seat-independence.test.mjs`.
- New `tests/plugin/unit-execution-e2e.test.mjs`, running real PostgreSQL with a fake `ctx` that implements only documented SDK methods.

**Design**
- **Native-run reader.** `readNativeRun(db,{companyId,agentId,runId})` selects from `public.heartbeat_runs`.
- **Verifier factory.** `createUnitExecutionVerifier({ctx, engineFor})` takes `ctx` and nothing else, with no callbacks to inject.
  - `leadAgentId` is read from the build node's `graph_dispatch.agent_id`.
  - `fence` and `executionId` come from the entry and unit-dispatch rows.
  - Request fields are claims only.
  - Add checks for heartbeat run company, agent and issue scope, and for run status.
  - While the run is live, call `ctx.issues.assertCheckoutOwner` and require `assigneeAgentId` to equal the agent and `checkoutRunId` to equal the run.
- **Wiring.** `worker.mjs` `forRun` adds `verifyUnitExecution` next to `implementationServices`. Subscribe to `agent.run.started` as well, for start proof. Build the capacity service with its built-in proofs.
- **Review team.** `loadTeam` is built from three sources: the pinned graph's seat declarations, unit-dispatch rows, and system-recorded `model-seat-runtime` decisions.
  - Receipts carry `sessionId` equal to the heartbeat run id.
  - `isolationEvidence` is `{kind:'paperclip-run', issueId, runId, agentId}` derived from the DB.
  - `executed` has `source:'heartbeat'`, which is the field `resolveExecutedIdentity` accepts.
  - `seat-independence.mjs` must accept it. Today it requires `harness-receipt`.
  - `executedModelReceipt` is derived from the operator `adapters[harness].reportsModel`, not passed in.

**Tests**
- Positive: a unit run started by the plugin, checkout-owned by the unit agent, then finished, verifies. A three-seat review with distinct agents, runs and vendors, all `verified`, proves independent.
- Negative:
  - The ledger cites another agent's run.
  - The cited run is the Lead's.
  - A caller-supplied `leadAgentId` or `fence` is ignored.
  - A heartbeat row is from another company.
  - `assertCheckoutOwner` mismatches.
  - The event model is `unknown`, so the seat is `unproven` and review is blocked.
  - Reviewer equals author.
  - A row with no reservation writes a quarantine row and is rejected.
  - A static test asserts `createUnitExecutionVerifier`'s parameters contain only `ctx` and `engineFor`.

**Needs outside:** a real Paperclip build, to confirm the `agent.run.*` payload fields. Also confirm that `assertCheckoutOwner` still works after a run finishes. If it doesn't, the proof is taken at `entry.started` and kept on the entry. Also needed: the operator `adapters[…].reportsModel` inventory. A fake `ctx` is source evidence, not a live run.

### WP4: Graph activation, Lead command, Core start hook, F27 enforcement

**Files**
- Modified `src/core/engine.mjs`, `dispatch-admission.mjs`, `settings.mjs`, `manifest.mjs`, `adlc-implementation.mjs`, `ui-scheduling.mjs` and `worker.mjs`.
- New `src/plugin/scheduling-commands.mjs` and `scheduling-snapshot.mjs`.
- Tests under `tests/plugin` and `tests/core`, including the existing `admission-coverage` idea.

**Design**
- **Lead request.** Add a `graph-command` `schedule.request` handler. The Lead's `hostActor` is the native agent run, and `assertCheckoutOwner` on the build-node issue binds it.
- **Unit dispatch.** The plugin calls `ctx.issues.create` for the unit child issue with a plugin `originKind`, then `ctx.issues.requestWakeup` with an idempotency key. It writes `graph_unit_dispatch` and a `reserved→sent` entry. If `runId` is null, it resolves the run later through the `findNativeShadowRun` pattern (ambiguity is quarantined).
- **Snapshot.** Build the kernel snapshot with `eligibility` from WP1, using DB facts: verified completion rows, `graph_promotion_queue`, check results and `resolveUnitSeat`. `resolveUnitSeat` is new, reusing `planModelSeats`.
- **Core start hook.** The `GraphEngine` constructor gains `deliveryScheduling`, injected by `prepareCompany` the way `candidatePayload` is. It runs inside `startRun`. It computes the report from the pinned Pack baseline plus the approved plan read from engine state, never from `input`. It stores `run.scheduling={policyVersion,policyDigest,baselineReportDigest,chainRoot}`.
- **Fail-closed gate.** With no hook, the current throw stays. The `delivery-scheduling` capability appears only if migration 036, the capacity service, the legacy snapshot, the writer lease and a project enabled with an accepted report all exist.
- **F27 enforcement points**
  - Enable: `validateSettings` refuses `delivery.enabled=true` unless the report is `accept`.
  - Start: the Core hook.
  - Apply: `executeImplementationRequests` calls `verifyCandidateObligations` before any merge or publish, when `run.scheduling` is present. Runs without it behave as today.
- The existing `admission-coverage` scan should fail if any host call creates issues or wakes agents outside `admit`.

**Tests**
- Positive: an enabled project with an accepted report starts a scheduled run, and the Lead requests three tickets under cap 2. Two units start, the third waits `deferred_agent_limit`, and release then admits it.
- Negative:
  - A non-scheduled run is byte-for-byte unchanged.
  - A forged baseline report in run input is ignored.
  - A rejected, unknown or weaker baseline refuses enable and start.
  - A merge attempt with a missing candidate receipt or a receipt at another SHA is blocked at apply.
  - A unit that bypasses admission is `unmanaged_execution`.
  - A paused policy gives `policy_paused`.

**Needs outside:** owner project settings (policy, pools, enable). Pilot sign-off.

### WP5: Portable scheduling host (signed mode)

**Files**
- Modified `runtime/scheduler-host.mjs`, `scheduler-store.mjs`, `cli.mjs` and `engine.mjs` (the start gate at `:356-359`, `status`).
- New `runtime/scheduler-facts.mjs`.
- Tests `test/scheduling-portable-host.test.mjs` and new `test/scheduling-portable-e2e.test.mjs`.

**Design**
- Replace `eligibility: undefined` with `deriveEligibility`. Facts come from `readCheckpoint` (checksum-verified): ticket receipts, review evidence, seat check with `trust(project)`, and the host-computed baseline report. They never come from `deliveries/<key>/state.json`, which agents can write.
- New CLI commands: `schedule plan` (commit reservations under `withLocks` as `capacity/entries/<id>.json` created with `wx` plus an event append), `confirm-start`, `confirm-exit`, `confirm-never-started`, `release-check` and `enable`.
- Confirm receipts need an attestor signature over `{entryId, harnessExecution, session, actor}`, verified against `trust().keys` with the same pattern as `verifyStartAttestation`.
- Pools use the kernel's existing `sharedCounters:false` plus owner-assigned `shares` branch, so no cross-process pool file is needed.
- Start gate: scheduled graphs are accepted only in signed or assisted mode, with the host-computed report accepted and the project enabled. Otherwise the message is explicit: serialize one agent, or switch to signed mode.

**Tests**
- Positive: a signed plan, then start and exit receipts from distinct harness threads, then release, then a second ticket is admitted. Handoff freeze is refused while an entry is unsettled (existing guard).
- Negative:
  - An unsigned or wrongly signed receipt.
  - A receipt from the Lead's own thread hash.
  - A `state.json` edit adding eligibility is ignored.
  - Two concurrent `plan` calls give one reservation under the lock.
  - A personal-mode scheduled start is refused with the stated reason.

**Needs outside:** attestor key custody (operator), the trust file, and separate harness threads per seat.

### WP6: Automatic `decisions.tsv` and policy wiring

**Files**
- Stacks: new `runtime/decisions-export.mjs`; modified `runtime/continuity-store.mjs` and the `engine.mjs` hooks.
- Graph: new `migrations/037_continuity_export.sql` (a `graph_cont_export` table); modified `src/plugin/continuity-store.mjs`.
- Tests on both sides.

**Design**
- **Record first.** Material actions (schedule plan, handoff, owner decisions, finding dispositions) write `decision.proposed` through `appendContinuityEvent` or the Graph `appendEvent` before the effect runs (INV-DEC-01).
- **After commit.** After each commit, rebuild the TSV atomically (temp file then rename) and the `.sync.json` sidecar.
- **Verify on read.** `verifyExport` runs on status and recover. An edited file goes to `.quarantine/` and the sidecar is `out_of_sync`. State is never read from the TSV.
- **`authorityStore` adapters:** Portable uses harness confirmation receipts plus attestation. Graph uses `native-decisions` and `decision-handoff` human-owner answers. `modelRef` comes from WP3 facts and is otherwise `unknown`.
- **Graph storage.** The restricted export lives only in a plugin table, served through worker routes that apply `filterRows` for the authenticated viewer. Do not mirror it as an issue document, because other agents could read that.

**Tests**
- Positive: an action leaves a row before the effect. A replayed `executed` receipt is idempotent. A rebuilt export's digest equals the sidecar.
- Negative: an approved row without verifiable authority is rejected. An edited TSV is quarantined and state is unchanged. An export failure appends `export.failed` and the work is not repeated. A test double fails if an effect runs before `proposed`. A blind audience gets `access_required` on both hosts.

### WP7: Durable handoff freeze and thaw

**Files**
- `shared/adlc/continuity/handoff.mjs` and `fold.mjs`.
- `runtime/continuity-store.mjs` and new `runtime/delivery-handoff.mjs`, thaw subset only.
- Graph `continuity-store.mjs` and new `migrations/038_continuity_freeze_thaw.sql`, which extends `advance_cont_projection`.
- Continuity and Graph Postgres tests.

**Design**
- `thawHandoff` returns the event pair `handoff.voided` plus `owner.thaw{epoch+1, revision+1}` after the existing refusal-proof and local-authority checks. `fold` handles `owner.freeze` and `owner.thaw`, and the `voided` set forbids reissue (`reissue_forbidden`).
- **Portable.** Freeze and thaw each append their events and rewrite `owner` in one `withLocks` plus one `writeDocument` of `ledger.json`. That write is already atomic because events and owner live in the same document.
- **Graph.** The freeze and thaw events are inserted as one statement, and the trigger sets owner state, epoch, revision and `"freeze"`. This respects the migration-035 check that `freeze IS NULL` exactly when the state is `active`. Replay is `foldDelivery` over the stored chain.
- Thaw stays never-delegable and needs local authority (`NEVER_DELEGABLE` already lists it).

**Tests**
- Positive: freeze, then a valid refusal proof, then thaw. The old writer's epoch is rejected. The new epoch appends events, and a fresh `foldDelivery` replays to the same state.
- Negative: no proof, wrong-instance proof, and a proof with a takeover entry each leave the delivery frozen with the specific reason. A proof for another handoff is rejected. A crash after the first write step is not observable (single write). Reissue on the voided freeze is refused. A late receipt after thaw is quarantined (the R16 fixtures already name these cases).

**Needs outside:** nothing beyond the receiver's refusal proof, which is a real second instance in pilot.

### WP8: Signed matrix, authoritative enforcement and `design-assurance@0.2.0`

**Files**
- Stacks: `shared/adlc/continuity/matrix.mjs`, `shared/adlc-creative-team/graphs/catalog.mjs` and `contracts/assurance.mjs`.
- New `runtime/matrix-host.mjs`.
- Graph: new `src/plugin/matrix-host.mjs`, modified `creative-host-services.mjs`, and a migration for a `graph_matrix_attempt` journal.
- Tests, including `test/continuity-matrix.test.mjs` extensions.

**Design**
- **Host journal.** The host journals every started attempt before capture, using the existing `chargeMatrixStart`. `verifyMatrixBundle`'s `expected` (rows, `startedAttemptIds`, digests, rules) is built from the approved plan and that journal. The caller no longer supplies it. This is the "authoritative reconciliation" the verifier is missing.
- **Frontend-only trigger.** Use `decideApplicability` with an owner-approved impact map and the diff from host git facts. Non-frontend changes yield `not-applicable` and make zero capture calls. Unknown yields `hold-pe`.
- **Capture providers.** Providers are optional operator modules, following the `loadSmallChangePilotHost` pattern: `polyforge.matrix-runner.mjs` and an optional `polyforge.codex-capture.mjs`. Each exports `probe()` and `capture()`. Nothing in the repo imports a Codex API. `decideProvider` consumes only the probe's results. With no module, the default is `host_runner_missing` or `not_installed`, and the status is `unverified`.
- **Signing.** The executor key must be unavailable to author agents. `verifyMatrixBundle` already rejects author-signed bundles (`author_signed_independent`).
- **Reviewer phases.** Graph serves `matrix_evidence` by phase (clean frames, then diagnostics) through `loadExternalArtifact`, with an access log. Portable adds `design release-phase`. Both enforce `assertObservationFirst`.
- **Catalog.** Re-add `0.2.0` with `creativeRequiredServicesByGraph` listing the matrix services, so `graphStatus` in `pack-host-support.mjs` reports it unavailable on any host lacking them. Keep `0.1.0` published and pinned. This replaces manual catalog removal with a capability gate.

**Tests**
- Positive: a frontend diff produces a plan, a fake runner module captures, rows are signed by a test anchor, and the bundle verifies for the full expected set. A Codex probe pass uses the Codex module. A failed probe with `fallback:'host'` uses the host runner. The 0.1.0 flow is unchanged.
- Negative:
  - A backend-only diff leaves a capture spy at zero calls.
  - An omitted started attempt is `attempt_omitted`.
  - An unknown signer gives `incomplete`.
  - An author signature is rejected.
  - A tampered PNG is `substitution`.
  - A replay of an old build is rejected.
  - A probe lost mid-run gives `capability_lost`.
  - Diagnostics are released before the observation record exists, which fails.
  - A host without the services shows 0.2.0 as unavailable.

**Needs outside**
- A browser runner (PNG, geometry, console events, viewport control) in a real environment.
- Signing-key custody, plus a trust-anchor roster.
- The owner-approved frontend impact map.
- Optionally a Codex Capture module, only if the user supplies one.
- Source tests with a fake runner do not prove the real capture path.

### WP9: Release traces (65 per host, 130 total)

**Files**
- `scripts/scheduling-release-record.mjs`.
- New `scripts/host-trace-portable.mjs` and, in Graph, `scripts/host-trace-graph.mjs`.
- Tests in `test/delivery-release-integrity.test.mjs`.

**Design**
- `aggregateRelease` currently accepts any truthy `rawEvidence`. Require a digest-bound raw trace file and a `producer` per host. Reject identical producers across hosts.
- Add a `liveHost:true` field set only by the recorder when run against a real harness or Paperclip instance.
- Dry-run recorders drive real host adapters in temporary projects or databases, to validate the pipeline. They are marked `liveHost:false` and never count toward the 130.

**Tests:** the aggregator rejects a dry-run record, a missing or mismatched raw digest, the same producer on both hosts, a trace digest mismatch between hosts, and a mixed release.

**Needs outside:** everything. These are real runs on a Paperclip instance and real harnesses, scenario by scenario (F01–F27, R01–R26, E01–E12). The source side is only the recorder and the stricter aggregator.

## 4. Private owner TSV on Portable

**Exposure.** A blind reviewer is an agent process running as the same OS user. File mode `0600` and inherited Windows ACLs restrict other users, not the same user. The "outside worktrees" location does not help, because that user can read any path. The continuity `ledger.json` holds the same rows, so deleting the TSV removes nothing. The `buildExport` check `scope.audience==='blind' → access_required` governs the API only, not file reads. `isolationEvidence` is a self-declared string. Nothing in the repo today confines a reviewer's filesystem access.

**What can keep it out of a blind reviewer.** Only the harness or operator can, with one of these:
- A reviewer execution sandboxed with filesystem deny rules.
- A separate OS account.
- A container that excludes `.polyforge/local/continuity`.

I found no capability probe for this. The integration needed is an operator-declared `reviewerFsIsolation` setting, accepted only after a canary check. The canary check places a sentinel file in the restricted directory, runs a real reviewer session, and records whether it could read it. That record is pilot evidence.

**Supported subset without that capability**
- Automatic owner-only TSV and sidecar, tamper-evident only.
- The sidecar records `privacy:'os-permissions-only'`.
- Packet-level exclusion: the allowlist projection in `reviewPacket` never includes restricted rows.
- When restricted rows exist and isolation is unverified, a blind review is marked `blind_unproven` and cannot count toward blind-review or D3 obligations. It is not silently treated as blind.

This gives integrity and procedural separation, not confidentiality, and the doc should say so. On Graph, restricted rows live only in the plugin table. Reviewers reach them only through worker routes with authenticated viewer filtering, which is a real boundary.

## 5. Source implementation versus release and pilot evidence

| Source implementation (CI-checkable) | Release or pilot evidence (needs a live host or the user) |
|---|---|
| WP1–WP7 code and the tests above, including real PostgreSQL concurrency. | A live Paperclip run confirming `agent.run.*` model fields and `assertCheckoutOwner` behaviour. |
| WP8 gating, journal, verifier, and fake runner modules. | A real browser capture, signing key custody and a trust-anchor roster. |
| WP9 recorder and stricter aggregator. | 130 independent live traces. |
| Baseline-source table, once the owner confirms it. | Owner project settings, pool caps, local budget, legacy isolation declaration, attestor keys, and the reviewer-sandbox canary result. |

## 6. Things I could not verify; check these first

1. The real `agent.run.*` payload fields, and whether `assertCheckoutOwner` works after a run finishes (WP3).
2. That the Paperclip validator accepts `FOR UPDATE OF s` in an INSERT's subselect, and that deadlocks surface as retryable errors (WP2).
3. That `requestWakeup` returns a non-null `runId` for a plugin-created unit issue. When it is null, the fallback is a `heartbeat_runs` lookup by agent and issue.
4. Whether the existing host-check-runner can run browser jobs. I didn't read `docs/host-check-runner.md`.
5. The `implementation-continue` baseline mapping, and whether hook-written confirmation receipts are tamper-resistant in the user's harness. By code they are not (§2).
