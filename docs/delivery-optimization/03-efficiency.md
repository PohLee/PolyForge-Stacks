# PRD 03 · Model selection, context and delivery efficiency

> **Status: specification, partially implemented.** The scheduling, continuity and efficiency kernels exist as components and are tested on fixtures, but nothing here is activated for production and the full PRD is not delivered. See [implementation status](implementation-status.md) and [host capability gaps](design/host-capability-gaps.md).

Draft v0.5 · P1 · Requires [Phase 01](01-flow.md) and [Phase 02](02-continuity.md) · [Release contract](README.md)

## 1. Decisions to support

Owners need to allocate models and concurrency within quota and distinguish development, review, validation and handoff costs. Review leads need to verify who reviewed which version and whether seats were independent. Developers need accurate context with traceable sources.

GR3 showed discrepancies between requested orchestration models and host-reported execution. Earlier reviews exposed author evaluations through unfiltered state. Configuration labels, summaries and review counts alone are insufficient.

Support fixed assignment, advisory mode and controlled automation. Keep cross-project reporting off by default. No unauthorized model changes, cross-project content access, automatic expansion after one success or budget-driven quality waivers.

## 2. Core experience

### P3-01 · Policy and preview

Default to advice only. Administrators maintain provider and model allowlists, aliases, tools, data scope, risk ceilings, quota pools, pricing versions and substitution rules. User-pinned choices take priority. Explain conflicts or absence and wait for a decision.

Preview task, candidates, available seats, exclusions, context size, quota freshness, earliest possible start and recommended parallelism. Display unknowns explicitly. Pin policy revisions and allow comparison and rollback without weakening current user limits.

### P3-02 · Routing order

1. Exclude unauthorized, genuinely unavailable or incapable candidates and those without adequate context, tools, access or independence. Keep throttled or cooling seats eligible but waiting under P1-02. Preserve pinned requests.
2. Match capability to risk. Prefer proven capacity for cross-Epic design, dependency changes, concurrency and critical review. Allow economical models on local work after comparable benchmarks. Use deterministic checks for summaries of evidence digests, manifests, deduplication and quotas.
3. Compare eligible peers on first-pass acceptance, rework, time, actual cost and remaining quota per project policy. Show sample sizes and factors. Use configured defaults with insufficient evidence. Do not penalize new models by default.
4. Recheck P1-01 and P1-02 before dispatch. Recommendations reserve nothing. Automation stays inside approved lists and limits. If no eligible candidate exists, show reason, owner and options.
5. Record requested and executed model, provider, family, version, execution identity, source and fallback reason separately. Revalidate changes. Unknown identity cannot prove independence. Attribute outcomes only to verified executors and report inseparable orchestration costs separately.

Apply [D3 rules](../../shared/adlc/review-diversity.mjs) including provider diversity and exclusions. Permit family or version fallback only with policy authority and reliable identity. Aliases, roles and reasoning levels cannot create independent identities. Sequential seats remain blind.

### P3-03 · Quota and concurrency advice

Provide project and pool views of active agents, reservations, queues, completions, actual reset, balance, reserve, source and freshness. Keep requests, tokens, time and other incomparable units separate.

| Condition | Guidance |
|---|---|
| 20 ready, project cap 3, Wave cap 2 | At most two per Wave and three combined. Prefer near-complete work |
| Balance nearing reserve | List finishing work and held starts within hard limits |
| Repeated 429 or zero delivery in a known five-hour window | Show times, peaks, rate and incomplete work. Recommend limits for administrator consideration |
| Missing, stale or inconsistent balance | Show unknown and last trusted time. Apply P1-02 single concurrency or configured rolling budget. Never present estimates as official |
| Recovered pool with backlog | Show probe progress and ramp gradually without redispatching completed tasks |

Explain effect on first delivery, queues and reviews. Allow refusal and withdrawal. Without provider boundaries label fixed observation periods accurately. Raising ceilings requires settings authority. Automatic recovery stays within existing limits.

## 3. Role-specific context

### P3-04 · Ticket context pack

Build a manifest on the frozen version. Identify source, revision, digest, locator and reason for each fragment. Allow authorized expansion. Recompare on task, candidate or contract changes. Never use stale context for signoff.

| Role | Required | Additional access and exclusions |
|---|---|---|
| Developer | Scope, criteria, specifications, dependencies, write boundaries, decisions and tests | Relevant callers and complete upstream evidence on demand |
| Integrator | Base, parents, diff, shared files, generators, gaps and validation matrix | Follow evidence IDs to logs within source permissions |
| Independent reviewer | Same candidate, change, contracts, criteria, evidence and verdict template | Exclude self-assessments, other seats, historical verdicts and indirect access. Apply P2-05 for rechecks |
| Successor | Valid plan, state, resources, decisions, last failures and next actions | Expand durable history without needing an entire prior conversation |

Fit mandatory evidence first. Select optional context by risk and relevance. Split batches or read in tracked sections, or use an approved larger model. Block affected work when mandatory input is inaccessible. Never truncate criteria, negations or exceptions silently. Isolate caches by project, role, visibility, version and digest. Never reuse private developer history in review packets.

### P3-05 · Failure escalation

Count refusals, incompatible tools, context overflow, throttling, insufficient evidence, implementation failure and host faults separately. Reconcile under Phase 02. At the approved attempt limit send the owner attempted remedies, remaining quota and options. Escalation and model switches never reset counts or repeat completed effects.

## 4. Reports and metrics

Reuse event IDs from earlier phases. Capture occurrence and receipt times, project, run, Wave, ticket, attempt, action, result, reason and resources. Deduplicate events, assign old usage under P2-03 and version late revisions. Evidence IDs survive cleanup. Omit raw prompts, business content and secrets by default.

Provide four views. Show delivery progress and owners, critical-path time and waits, quality by risk and actual model, and quota and cost by scope. Separate elapsed time from cumulative parallel effort. Include coverage, samples, severe misses, unattributed usage, reset times, first delivery and recommendations. Allow restricted drill-down and JSON and readable exports.

| Metric | Definition |
|---|---|
| First delivery | First ticket integration minus first readiness per delivery. Show elapsed waits when unfinished |
| Ticket latency | First readiness to first integration including waits and repairs. Report unfinished durations separately |
| Delivery cycle | Approval to candidate acceptance in wall time. Separate manual holds and incomplete runs |
| Queue and handoff | Ready to first start and previous return to next action. Attribute primary cause once per dimension |
| Review time | Submission to last valid verdict, separating wait, execution and rework |
| First pass and rework | First-round passes and tickets reworked at least once over tickets with first verdicts. Separate invalid environments, pending and cancelled |
| Repeated checks | Resource minutes for matching input, environment and check digests. Separate planned repetition, fault retry and unchanged reruns |
| Utilization | With ready work, active Wave agent-minutes over effective capacity-minutes. Slice at changes. Take the minimum of project cap, active Wave cap sum and available noncooling pool cap sum after relevant external and non-Wave occupancy. Keep capacity at least active count during reductions. Report zero capacity separately |
| Tokens and fees | Charge direct work and retries to their ticket. Split candidate and Epic shared cost equally across members at event time, once. Report direct median, allocated median and mean for unique completed tickets. Show unfinished, failed and unattributed costs, coverage and price version. With zero completions show usage only |
| Zero-delivery windows | Closed windows with ready work and a start but no integration over closed windows with that activity. Identify spanning tasks |
| Recovery and quality | Human intervention, duplicate starts, invalid evidence, rollback and missed blockers per 100 attempts plus raw counts |

Bucket by occurrence time. Without reliable official boundaries use left-closed, right-open UTC intervals of 18,000 seconds from Unix epoch with windowSource=fixed-observation-5h. Compare identical sources and boundaries. Keep real windows separate. Zero denominator means no sample. Round only after aggregation. Average the middle pair for even medians. P90 uses sorted rank ceil(0.9 × count).

### P3-06 · Review and verification costs

Use normal authorized pilot events and fixed-assignment baselines. No Bakeoff protocol, extra seats or ungoverned control group. Show comparable cohorts by project, phase and risk. Attribute to a model only where supported. Never automatically raise limits, reduce checks or rank models from incomplete samples.

- Tickets per thousand tokens equals unique integrated tickets times 1,000 divided by all actual cohort tokens, including failures, retries and shared work once. Omit ratios on incomplete or incomparable usage. Show output per window and zero-delivery frequency.
- Duplicate share equals confirmed duplicate originals over all original findings excluding transport replays. Team cost per closed blocker divides total comparable review and re-review fees by independently closed unique genuine blockers. Exclude rejected, deferred and duplicate items and reverse reopened closures. Do not split team results across seats. Omit the ratio if fees are incomplete.
- Track candidates returned for missing evidence before review, stalled review stops, remaining blockers at stop and matrix rows with missing proof or failures. Deduplicate by candidate and review scope. For matrix rows use project, delivery, subject version, build digest, approved plan digest and row ID. Repeated reports on one build count once per category. Failures on a different build count again. Read together with misses and latency. Fewer reviews alone do not establish improvement.

## 5. Host delivery and rollout

| Capability | Portable | Graph |
|---|---|---|
| Model and quota | Host authority, policy and real receipts. CLI preview and unknowns | Compare company configuration, project settings, seat binding, dispatch and heartbeat. Explain deviations |
| Context | Restricted manifest, on-demand reads, existing brief and digest checks | Role-filtered issues, snapshots, attachments and direct links |
| Reports | Reproducible on demand with last reconciliation time | Tenant-isolated dashboards, timelines, filters, controlled exports and revision history |
| Exit | Restore fixed authorized routing and hard limits | Disable automatic writes. Preserve policy, history and active checks |

### Required acceptance on both hosts

| ID | Input | Expected |
|---|---|---|
| E01 | Requested A, executed B, another unknown | Attribute to B. Unknown cannot sign independently |
| E02 | Three aliases or missing pinned seat | No fake diversity or silent substitution. Show lawful options |
| E03 | Oversized brief with stale contract | Identify gaps. Refresh and verify before continuation. No truncation |
| E04 | Nested attachment and shared cache expose author assessment | Isolate initial review and process leaks under Phase 02 |
| E05 | Missing usage, changed price, duplicates, cross-window work, zero completion | No fabricated cost, duplicate billing or division by zero. Preserve provenance |
| E06 | Cap 2, recommendation 5, 20 waiting, restart at quota reset | Probe then stay within two. No unauthorized policy change |
| E07 | Same input, character counts only | Comparable results match. Separate characters from actual tokens and identify unknowns |
| E08 | Withdraw automation or receive unauthorized model result | Restore approved policy. Quarantine unauthorized proof and block promotion |
| E09 | Project 3, Wave 2, one available pool slot occupied throughout queue. Four tickets use 100 tokens each plus 80 shared and 40 repair for one ticket. Two active fixed windows, one empty of deliveries | Utilization 100%, direct median 100, allocated median 120, mean 130, zero delivery 50%. Same window source |
| E10 | Third pinned seat cooling, two versions available elsewhere | Wait for pinned identity and recheck all limits on recovery |
| E11 | 4,000 tokens, two integrated tickets, four findings including one duplicate, two verified blocker closures and 12 currency units of review fees | 0.5 tickets per thousand, 25% duplicates, 6 per closed blocker. Replays do not change totals. Reopen one for 12 per closure |
| E12 | Missing usage, zero closures, repeated missing row and same failed row on two builds | Show coverage and counts without invalid ratios. One missing row on one build, two failures across builds. No experiment starts |

### Pilot and success criteria

Collect fixed baseline, then observe recommendations, then enable approved automatic assignments. Match by risk, size and checks on each host. Require 20 comparable completed tickets with full usage per group, disclose incompletion and bias and report facts only when undersampled. Never offset one host's regression with the other's gains.

Proposed targets are a 15% reduction in median comparable allocated tokens per completed ticket, no increase in ticket latency P90 or zero-delivery share, and separate first-delivery results per instance. Freeze quality window, coverage and sampling before rollout. Stop expansion and revert on unauthorized action, overdispatch, invalid approval, cross-project disclosure or new severe misses. Do not claim savings from incomparable data. Targets are hypotheses.
