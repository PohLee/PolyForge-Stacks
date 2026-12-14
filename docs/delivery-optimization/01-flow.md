# PRD 01 · Start ready work within concurrency limits

> **Status: specification, partially implemented.** The scheduling, continuity and efficiency kernels exist as components and are tested on fixtures, but nothing here is activated for production and the full PRD is not delivered. See [implementation status](implementation-status.md) and [host capability gaps](design/host-capability-gaps.md).

Draft v0.5 · P0 · [Release contract](README.md) · Next [Continuity](02-continuity.md)

## 1. Outcome and scope

Before approval, owners see dependencies, effective parallelism, available quota and the first deliverable. Developers work in isolated worktrees and run focused checks. Integration groups related work into candidates for full regression and three independent reviews. Independent branches can deliver early. Prioritize finishing useful work under constrained quota.

GR3 originally chained I1 through DART. After replanning, I2, 503, PERMS and A202 could proceed separately, but the first three ready tickets triggered nine reviews. Two E01 suites overlapped on one machine and a timing check failed. Control agents, providers and local resources together.

Cover planning through Epic acceptance. Preserve per-ticket TDD, self-review, isolation and evidence. Keep [engineering graph](../../shared/adlc/target-technical-graphs.mjs) amendments, independent implementation review and downstream gates. Wave Council is engineering review, separate from G2 product review. Preserve all pre-existing ticket-level signoffs, including three-seat plans, through migration. Candidate reviews can consolidate only where the approved baseline already permits that scope.

## 2. User actions and objects

- Project owners preview development, review and rework starts, the binding limit and policy revision. Allow lowering, pausing and resuming dispatch. Raising limits requires project settings authority.
- PE supplies ticketId, acceptance IDs, contract version, risk, owner, expected reads and writes, dependencies and reasons, checks and resources. Show early-start opportunities with evidence. Amendments retain old and new edges, authority and effective version.
- Assign waveId and membership before dispatch. Record initial limits and policy, then audit changes under P1-01. Sealing a subset creates candidateId with waveId, members, base and SHA. Each revision links to its predecessor. Never append to a sealed candidate. All subsets, reviews and rework share the original Wave allowance. Drain before authorized moves and carry usage forward.
- Distinguish ready, dependency wait, quota wait, resource wait, waiting for a person, running, awaiting integration, verified and blocked. Every wait has a cause, owner and release condition. Show ready and dispatched counts separately.

## 3. P1-01 · Concurrency and quota

Project owners set pilot defaults. Runs, Waves and agents can only tighten them. Apply stricter organization, account and host limits on both hosts.

| Setting | Initial value | Scope |
|---|---:|---|
| maxAgentsPerWave | 3 | All active work in one Wave including unsealed tickets, development, review, integration, evidence, rework and nested requests |
| maxAgentsPerProject | 3 | All Waves, Epics, coordinators and runs in a project |
| maxAgentsPerProvider | 2 | Project share per provider pool, combining account aliases |
| maxReviewers | 2 | Concurrent project reviewers. Three independent reviews can run in sequence |
| maxDatabaseJobs / maxFullSuites | 2 / 1 | Host or resource pool. A database suite needs both |
| exclusivePerformance | true | Reserve the performance pool exclusively. Unrelated development can continue |
| maxTicketsPerWave | 4 | Planned Wave membership. Replan if an inseparable group cannot fit |

1. Require positive integer limits. Show inheritance for unset values and the effective minimum when a Wave limit exceeds the project limit. Use a separate pause switch. A limit of one never waives review. Preview changes against existing approvals and verification rules before migration.
2. Atomically reserve delivery, project, Wave, role, provider and all required resources including exclusive locks. If any are unavailable reserve none. Count sent, starting, running, cancellation pending and unknown attempts. Unsent queue entries consume no slots. Release once on termination, proof of no start or verified settlement. Reconcile before retries. Batch calls and new Waves cannot evade limits.
3. Only deterministic coordinators without model work are exempt. Planning and integration agents including Lead consume slots. Delivery-level work outside Waves still consumes delivery, project, role and pool capacity. A parent checkpoints and ends before its child starts when capacity is needed. Release after confirmed exit and reacquire on resume. Commands use execution resources only. Return the agent before queuing additional requirements. Independent checks retain resources after agent exit.
4. Never kill running work on a decrease. With four active and a new cap of two, dispatch one only after the count drops to one. Queue increases. Audit actor, values, scope and time. On read failure use the last verifiable stricter policy or stop new starts if validity is uncertain.
5. Prefer blocking repairs and signoff, then tickets unlocking dependencies, then other ready work. Break ties by readiness time and ticketId. Promote eligible work skipped for two scheduling cycles. Allow unrelated work past unavailable resources and avoid starving the final reviewer.
6. Share one project identity and counters across worktrees. If hosts cannot share counters, administrators partition capacity into non-overlapping shares whose sum cannot exceed the limit. Unassigned hosts cannot dispatch. Never claim visibility into unmanaged external usage.

### Shared accounts, migration and lost attempts

- The account administrator assigns one poolId across aliases, projects and hosts. Pilot pool maxAgents and maxStartsPerMinute are both 3. Portable uses shared host state and Graph instance-level pools. Project maxAgentsPerProvider and maxStartsPerPoolPerMinute only tighten them. Partition concurrency, rate and window budgets under rule 6 when necessary. Reconcile transfers or stop. Expose only the project's share and constraints.
- Count old and new work together. Preserve Graph delivery parallelAgents (default 3, max 5) and testDatabases (default 2, max 4). Use equivalent Portable limits in matched replays. Deduplicate old occupancy by execution ID. Drain legacy dispatchers or isolate sufficient capacity for them if ongoing starts cannot be controlled. A snapshot alone is insufficient.
- Keep lost work reserved. When host lookup fails, the project owner can use settle-unknown per operation. Record last heartbeat, process checks, revocation and workspace isolation evidence and residual cost risk. Atomically invalidate write, signoff and merge rights and mark settled-abandoned. Release only proven stopped or never-started agents and resources, accepting independent host administrator termination evidence. Keep uncertain capacity frozen until such proof arrives, then release once. No timeout or verbal assurance suffices. Quarantine late results. Require a newly authorized attempt for redo.

### Preview

Both hosts validate the same settings through Portable project configuration and Graph settings. A lower override expires after all Wave tickets, reviews, rework and occupancy end.

```json
{
  "maxAgentsPerProject": 3,
  "maxAgentsPerWave": 2,
  "maxAgentsPerProvider": 2,
  "maxReviewers": 2,
  "maxTicketsPerWave": 4,
  "maxStartsPerPoolPerMinute": 3,
  "finishReservePercent": 20,
  "waveOverrides": { "wave-07": { "maxAgentsPerWave": 1 } }
}
```

With two healthy pools, start two of four developers in Wave 06 and one of three reviewers in Wave 07. Show four waiting and why. Prefer the next reviewer as that slot opens. Do not allocate the project maximum per role. Rates use rolling 60-second windows. Reserve percentages are integers from 0 to 100, with 100 allowing finishing work only.

### P1-02 · Rate limits and five-hour quota

- Limit starts as well as occupancy. Default to three starts per pool per minute, including retries. Honor request limits separately because one start can issue many requests.
- Record readable balance, source, reset time, unit and freshness. Default to reserving 20% for work already underway, evidence, integration, checks, signoff and blocking repairs. At the reserve stop new development, including missing members of coupled groups. Hold such groups together. Require sufficient estimated balance and capacity even for finishing work. Show project reserve settings and estimation basis.
- On 429 freeze new starts in that pool. Honor the provider retry time or use jittered 1, 2 and 4 minute backoffs with at most three single probes. Further failure waits for manual recovery or confirmed reset. Exhausted quota waits for a real reset. Show unknown reset times without guessing five hours from the error.
- For missing, stale or conflicting balance, show unknown. Without a local window budget keep concurrency at one per pool indefinitely. An account administrator can configure a rolling estimate, e.g. windowMinutes=300, maxStarts=8, finishReserveStarts=2. After six starts allow finishing only. After eight wait for expiry. Require positive integer length and count, with integer reserve from zero to total. Backfill recent starts. Suspend starts until gaps are filled or age out. Persist across projects and restarts, reserve atomically and count at dispatch. Label as local estimate. Only then permit concurrency up to applicable limits. Apply official and local constraints together.
- After cooldown allow one probe pool-wide. Increase concurrency one step per success up to the effective ceiling. Probes consume start and window budgets. Throttling alone consumes no business retries or runResets. Known exhaustion overrides estimates. Independent pools may proceed within authorization. Never silently replace pinned models.
- Disable nested dispatch if the host cannot intercept it. Route uncountable work to a controlled manual queue and identify unmanaged calls. Local controls cannot guarantee provider quota.

### Clocks and reviewer availability

Separate capacity queues, resource waits, cooldown, quota and genuine seat absence. Pause sliceMs and idleMs (120 and 30 minutes by default) only when every unfinished path is in a controlled wait with no running or unknown work. Classify dependency waits by their cause. Count execution, unknown attempts and unexplained stalls normally. Persist intervals, reasons and next check, deduct overlaps once and reconstruct on restart. Pure waits neither create failed runs nor reset progress. Include waits in wall time. Preserve human holds, authorization expiry, stops and execution timeouts.

Progress requires versioned receipts, deduplicated within the delivery and credited to waiting ancestors.

- Count the first successful evidence check per ticketId and first promotion per candidateId.
- Within approved rework count an independently verified repair once per responsible ticket or combined Wave and round. Require reproduction checks to pass with complete revised evidence. Count the same repair only once across levels. It does not replace formal closure, regression or signoff. Do not anticipate unavailable verification.
- Refresh only idle time. Returns, heartbeats, test starts, self-reports, repeated uploads and redispatch do not count. Reaching either time limit stops the delivery. Segmentation cannot undo it.

Evaluate D3 eligibility before availability. A queue or cooling pool preserves the seat without consuming its 15-minute absence allowance or triggering fallback. Only genuine absence permits a policy-approved fallback or starts the absence clock. Escalate at the original deadline.

## 4. From planning to integration

### P1-03 · Preflight and dependency changes

Check pinned contracts against tables, fields, migrations, interfaces, events, permissions, toolchains and external capabilities. Group shared gaps by baseline, naming affected Epics, owner, recovery check and independent tasks. Mark inaccessible dependencies unverified. Permit independent offline rendering during storage outages.

Use [readyWorkTickets](../../shared/adlc/evidence-contracts.mjs) for validity and cycle checks. Resolve legacy blockers and technical blockedBy separately. Send conflicts to PE. Preserve legacy hard edges until amended.

| Constraint | Scheduling rule |
|---|---|
| Implementation prerequisite | Require upstream gate success and accessible version |
| Integration prerequisite | Allow development against a frozen interface and verify actual upstream before integration |
| Write conflict | Serialize shared function or state writes by owner. For shared files identify boundaries and combined checks |
| Resource conflict | Allow development while checks queue for resources |

Recompute on planning, completion, amendment, resource release, failure and recovery. Compare call paths, ownership and acceptance preconditions. Disjoint paths alone never remove an edge. Propose scope and comparison cases, then require an authorized machine-readable amendment.

### P1-04 · Tickets and candidate checks

Version the implementation loop on both hosts. PE pins the plan. Lead requests work through Portable's scheduler or Graph's plugin. No direct child issue dispatch. Graph still verifies non-Lead developer receipts. Select ready subsets from the complete ledger, integrate, verify, obtain independent reviews, promote or return, then recalculate. Only a complete ledger reaches the existing ticket-route for overall integration and Epic gates. Leave old graphs unchanged.

1. Keep a separate worktree and commits per ticket. Record base, scope, red test, implementation commit, self-review and acceptance mapping. Run focused unit, static and direct caller tests. Transactions, permissions, concurrency and database constraints need real integration evidence. Honor stricter contracts.
2. Before review verify coverage, test identity, expected failure cause, real result, candidate and readable evidence. Distinguish missing, skipped, invalid and inapplicable. Return gaps to owners. Automation cannot decide business correctness.
3. Queue independent tickets or whole coupled groups within one Wave. Request sealing on capacity, downstream unlock, no more eligible additions or the project wait limit (suggested ten minutes). Never split a coupled group. Serialize sealing through promotion or return per repository and target branch by request time and ID. The queue head takes the latest base. Retire returned candidates and requeue after repair. Recover stopped or lost work without duplicate promotion. Independent branches can proceed. Integrate in dependency order, record parents, return conflicts to source owners and regenerate outputs centrally.
4. Run full regression, cross-ticket acceptance and applicable registry, interface and client checks on the frozen combined SHA. Queue sensitive timing tests separately. Distinguish bad environment, defects and missing proof. Preserve failures and audit threshold changes with reason, authority and result.
5. Proceed to Council only after checks pass. Promote only with current signoff and unchanged base. Rebuild and reverify on SHA or base change. Update the ticket ledger and release dependencies. Final Epic acceptance requires the full TDD plan, cross-Wave acceptance, current main alignment and independent implementation review.

### P1-05 · Engineering Council and rework

Use three independent blind reviews per ordinary candidate where the baseline permits grouping. If a ticket requires its own review, keep it and its evidence before candidate review. Add early focused review for permissions, concurrent transactions, money and idempotency. Irreversible migrations, ledgers and tenant isolation also require ticket-level three-seat review before batching. PE documents risk and reasons. Resolve unknown risk first. Projects may tighten this. Preserve formal QA and G5.

Give each seat the same frozen change, contract, acceptance list and technical evidence. Isolate author assessments and other opinions before initial verdicts are archived. Require a pass, rework or unverifiable result per ticket plus a combined verdict. All three must pass under existing identity rules. Missing seats, versions or ticket decisions block progress.

Map blockers to ticket or interaction, acceptance ID, reproduction and owner. Repair only the affected scope. Rebuild and verify unrelated subsets when splitting. Phase 01 requires fresh review for new candidates. Phase 02 allows restricted evidence reuse. Internal review binds immutable base, candidateId and SHA without creating a PR or posting comments. Official PR review remains separate.

### P1-06 · Check budgets and rework limits

Before approval show planned usage, retry allowance, remaining counts and the first expected limit. Recalculate on regrouping and before rework. Charge an actual start once, never duplicate notifications. Pause before exceeding planned check budgets and regroup unsealed work or seek an authorized plan amendment. Never skip required checks or restore cumulative budgets by changing runs, candidates or hosts. Actual hard stops cannot become manual overrides.

Estimate active time and longest gap between milestones using ticket count, effective concurrency, checks, sequential reviews and approved rework. Show assumptions and headroom. Pin slice limits (default 120 minutes, max 240) and idle limits (default 30, max 60). Both estimates must be strictly below their limits. Separate permissible rounds from actual reserves. Include the slowest approved combination of serial repairs, repeated returns, candidate rebuilds, retests and review. Count an early repair milestone only with scheduled independent verification and a timely receipt. Amend before unreserved rework. Split independent work before approval if a Wave cannot fit. Reject infeasible paths.

Each development segment starts with at least one unpromoted Wave. Allow preapproved normal completion at Wave boundaries only after all its Waves are promoted, no active, unknown or unsettled effects remain, and no stop applies. Resume from a verified checkpoint under the same deliveryKey, goal, acceptance, verification plan, ledger, remaining quota, counters, idle time and approvals. Only sliceMs restarts. Complete Epic gates in the last segment or a planned acceptance segment.

On a lower limit or unknown quota immediately tighten admission and recalculate with elapsed time, last progress and remaining work. The original authority can add a boundary before an unstarted Wave. Never split in-flight Waves, add empty segments or reset clocks retroactively. If remaining work cannot fit, stop dispatch and request authorized replanning. Existing timers and stops still apply.

| Counter | Rule |
|---|---|
| candidateRegressions | Delivery allowance equals planned candidates plus approved extras. Splits, failed reruns and changed SHAs consume it |
| epicRegressions and fullRegressions | Budget final Epic checks by planned Epics plus retries. Formal verification full_regression keeps fullRegressions (default 3, max 5). Charge each execution once in its own category. No cross-credit or old SHA substitution |
| matrixRuns | From Phase 02, plan matrix job starts plus retries per delivery or standalone Creative review. Charge one per started job, including a new retry job. Resuming collection under the same job ID and individual rows cost no extra starts. A matrix alone never debits a regression counter. A separately launched suite still counts. Preserve allowance across restarts |
| Ticket, Wave and Epic | Pilot maximum one developer return per ticket and two combined returns per Wave. Source changes also debit responsible tickets. Epic follows implementation-gate. Escalate before exceeding local limits and retain human authority |
| Implementation corrections | Ordinary local repairs do not emit implementation_correction. Explicit host or graph corrections debit implementationCorrections per delivery and agentId across tickets and segments (default 1, max 2). Charge both if applicable. An excess request stops the delivery |
| runResets | Normal progression, segmentation and local repairs consume none. Count actual graph resets, manual retries and invalidation resets once each across the linked chain. Enforce the stricter graph or delivery cap (delivery default 6). The last allowed reset can complete. Reject the next, stop the run with run_reset_limit and block continuations. PE notification never permits resuming or relabeling the reset |

### P1-07 · Prioritize the behavior that must not break

PE selects the highest-impact behavior from approved criteria per applicable ticket. State the visible outcome in one sentence. Link acceptance ID, affected user or caller, check and negative control. Require this for high risk and justify exclusions elsewhere. Pin one delivery-level priority from applicable behaviors for the final report. Reassess compatibility through [riskProbe](../../shared/adlc/skills/engineering-delivery.md) on the actual PR diff. Keep all other criteria.

Obtain red and green evidence or an approved negative control first. Before requesting seats check current coverage, expected failure and receipts. Return evidence gaps for completion and product failures for repair. Mark unavailable environments unverified. Only affected work waits. Each actual return to a developer counts under P1-06, including a request for missing evidence. Repeated notices for the same return do not count twice. Reviewers still judge semantics.

### P1-08 · Finding dispositions and convergence

After all independent first verdicts are archived, PE reconciles criteria, scope and reproductions. Preserve immutable originals with seat, round, candidate and finding ID. Automated similarity suggestions cannot delete or downgrade findings. Every disposition needs owner, reason, verifiable evidence and authority.

| Disposition | Requirements |
|---|---|
| Accepted or fixed | Assign a ticket and repair plan. Require fix commit, repeatable check and independent confirmation before closure |
| Rejected | Require counterevidence and independent confirmation outside development and integration. The issuing seat must reconsider and explicitly pass the exact version. A replacement follows full blind review |
| Deferred | Record approval, owner, follow-up ticket and revisit condition. Product commitments and acceptance changes require the designated product owner or CPO. Technical deferrals require authorized PE or CTO within existing scope. Neither authors nor integrators may approve their own disposition |
| Duplicate or unverified | Link to one canonical finding without cycles. Retain all affected scope and highest severity. Specify missing proof and next action for unknowns |

No disposition changes a vote. Deferral cannot close a blocker. Require all current passes and complete mandatory verification. Any formal change of scope requires the original approval path and reassessment. Preserve [formal PR rules](../../shared/adlc/runtime/technical-workflow.mjs), including required fixed dispositions.

Keep duplicate links, merged severity, combined scope and PE dispositions in a separate restricted ledger. Never expose it to active reviewers, including via links or reports. P2-05 rechecks give each original reviewer their own unchanged findings, including duplicates, and objective evidence. After all verdicts are archived the independent review lead confirms closure across every linked reproduction. Keep these records in Phase 01 and export authorized views under P2-09.

The first complete review establishes a baseline. For the same Wave scope, count a completed follow-up with blockers but no independently verified blocker closure or genuinely new confirmed blocking counterexample as no improvement. Renaming, scores and minor suggestions do not count as progress. Carry the count through revisions, redispatch, segments, restarts and relevant splits. Reset only on defined progress. After two consecutive such rounds by default, pause automatic repairs and reviews. Send PE the disagreement, examples and recovery conditions. Confirm new evidence or authorized amendment before resuming. Resume alone does not clear the count. Stricter caps and stops prevail. This rule cannot grant rounds, clock credit or approval.

### P1-09 · Test the scheduler itself

Use shared bounded state tests for both implementations, following [technical design review](../../shared/adlc/skills/technical-design-review.md). Pin INV-ID, initial state, actions, preconditions, expected outcomes, exploration depth, actors, revision and assumptions. Replay critical sequences on real adapters and compare state and receipts step by step. Report the shortest known reproducible counterexample and coverage bounds.

Phase 01 covers competing dispatch, reductions, restart, duplicate release, stale approval, budget inheritance and bounded queue progress given eventual resource availability and continued scheduling. Phase 02 adds single-writer handoff, late receipts and revocation. Each rule family needs an isolated failing control, actual replay and independent QA review. This is a release test for these hosts, not mandatory exhaustive testing of ordinary business tickets.

## 5. Host deliverables

| Action | Portable | Graph |
|---|---|---|
| Configure | Project file and CLI preview, validation, effective values and sources. Shared counters outside worktrees | Settings, API, organization caps and transactional reservations |
| Dispatch | Extend next/status with readiness, candidates, waits and host requests. Reconcile on next invocation without a daemon | Child issues, queue, heartbeat, running work, cooldown and recovery estimates |
| Verify | Approved host checks, proofs, isolated briefs and real reviewer receipts | Trusted checks, background handles and independent issues tied to actual identities |
| Resolve | Explain retries, missing authority, next command and confirmation | Link blockers to work, pools, owners and authorized decisions |
| Review | CLI shows missing checks, examples, dispositions and stops | Admission checks, consolidated ledger, evidence and escalation UI. Share state fixtures |

## 6. Required acceptance on both hosts

| ID | Scenario | Expected |
|---|---|---|
| F01 | 20 ready, Wave cap 2, project 3, Wave 07 lowered to 1 | Concurrent coordinators respect all three caps. Queue the rest |
| F02 | Nine reviews across three tickets. Lower project 2 to 1 | No forced stops. At zero active start one. Preserve three blind verdicts |
| F03 | Evidence, development, retry and nested requests race for one slot with duplicate receipts | Admit one. Never release twice. Explain waits |
| F04 | 429 then exhaustion or unknown reset | Freeze that pool, retain work, show reset or unknown, probe once on recovery. Other pools may proceed |
| F05 | Ten new tickets when reserve is reached | Stop new development and favor ready signoff. Unknown balance uses conservative policy |
| F06 | Approved GR3 split. A202 passes first. I2 lacks two checks | Release DART through A202. Return I2 and hold I3. Preserve old chain without approval |
| F07 | Four ordinary tickets fit one candidate | Focused proof per ticket, one full regression and three complete ticket and combination verdicts. No missing item allowed |
| F08 | Combined failure or base movement during review | Retain failed candidate, block promotion and identify scope. Old signoff cannot approve a new SHA |
| F09 | Shared missing dependency across Epics plus offline work | One blocker, independent work continues. Recheck before release |
| F10 | Host shares 2+1, stricter organization or invalid settings | Enforce minimum, reject invalid changes and preserve policy |
| F11 | Project cap 1, two tickets, three seats. Lead attempts direct issue launch | Sequential completion after parent exit, peak one, bypass rejected |
| F12 | Three old executions at project cap 3. Separately two projects capped at 2 share pool 3 | No new starts until release, refill one. Shared total at most three. No partial suite and database reservation |
| F13 | 20 ready, unknown quota, then enable rolling 8 starts per 300 minutes with 2 reserved and restart | Initially one concurrent. Include prior starts. Finish only after six, stop at eight. Wait for missing history to fill or expire |
| F14 | Serial seats wait over 15 minutes, third pool throttled one minute, pure quota wait two hours across restart | No false escalation or fallback. Resume remaining time. Real stops persist |
| F15 | Wave 07 cap 1, separate A202 and I2 candidates, another Wave on same branch | Review and rework combined at most one. A202 unlocks DART. Next candidate takes base after predecessor |
| F16 | Five batches of four, one combined rerun, Epic and formal checks | Candidate 6 to 0, Epic 1 to 0, formal 3 to 2. Warn before approval if only five candidate starts budgeted |
| F17 | Three lost agents without lookup. External proof for one | Agents cannot settle. Owner releases one. Old result cannot write or merge. Two remain reserved |
| F18 | One at a time, five Waves of four. Each ticket verified after 15 minutes, then 20 for integration, regression, seats and promotion. No rework reserved | Five approved 80-minute segments, 400 total, max gap 20. Separate Epic acceptance. Real idle of 30 stops under defaults, even after restart |
| F19 | One agent repairs seven different tickets across five Waves. Separately test six graph resets and one explicit correction | Local repairs leave six and one respectively. Seventh reset stops run and continuations. Second explicit correction stops delivery |
| F20 | Reserve one repair. Last ticket at minute 60, return at 80, verified repair at 95, promotion at 115 | 120/45 fits gap 35, 120/30 fails. Without early proof gap 55 needs e.g. 120/60. Duplicate proof grants no credit |
| F21 | Two combined repairs on distinct tickets, each verified after 15 minutes then 20 more for review, sufficient reruns | Progress at 60, 95, 130, 150. Budget 180/45 fits. Without early proof gap 90 exceeds hard limit and requires replanning |
| F22 | First Wave promoted at 80, lower cap makes unstarted second Wave need 80 more under 120 limit | Require approval to split. Preserve usage. Reject empty, unauthorized or mid-Wave segments |
| F23 | I2 needs two caller paths, only one has red and green evidence | Identify missing path before any seat reservation. A202 continues. All criteria remain required |
| F24 | Two seats report duplicates, third has a different blocker. Try rejecting or deferring it | Preserve three originals and two primary findings. Unsupported decisions fail. Even authorized deferral cannot promote a rework vote. After independent rejection require a fresh pass. Each seat sees only its originals |
| F25 | Within permitted rounds only wording or scores change twice across SHA and restart. Separately add a new confirmed blocker | Pause automatic review in first case. Retain example and reset convergence counter in second. No new clock credit, rounds or passes |
| F26 | Two coordinators race, duplicate release and restart. Also reduce cap and test queue tail | Model and real adapters agree. Faulty release control fails with replay path. Require bounds and QA record |
| F27 | Replay a baseline requiring per-ticket three-seat signoff, human approval and full regression. Attempt migration with candidate-only review or missing proof | Both hosts reject the weaker plan before activation. Retain every prior requirement and stop decision. An eligible new grouped plan still needs independent candidate review |

Track first integration time, peak occupancy, work unfinished due to quota and full checks and reviews per completion. Require zero overdispatch, unsupported promotion and double counting. Set throughput targets after comparison. Roll back by stopping reservations, reconciling occupancy and versions and draining under the [release contract](README.md).
