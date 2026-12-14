# PolyForge delivery optimization

> **Status: specification, partially implemented.** The scheduling, continuity and efficiency kernels exist as components and are tested on fixtures, but nothing here is activated for production and the full PRD is not delivered. See [implementation status](implementation-status.md) and [host capability gaps](design/host-capability-gaps.md).

2026-12-13 · Draft v0.5 · For product owners, Principal Engineers (PE), Lead Engineers, host maintainers and QA

Reduce time from development approval to a verifiable candidate. Each phase ships to the Portable Agent Harness (Portable) and Paperclip Graph Runner (Graph) together. The three phases build on each other.

| Phase | User outcome | Evidence before activation |
|---|---|---|
| [01 Scheduling, checks and review](01-flow.md) | See what can start, why work waits and which independent branch can deliver first | Same ready set, required checks, signoffs and blocks on both hosts |
| [02 Continuity and recovery](02-continuity.md) | Resume after model changes, restarts or amendments with clear evidence validity | Fault replay, reconciliation, invalidation and authority checks |
| [03 Models, context and efficiency](03-efficiency.md) | Choose models within risk and budget and measure rollout impact | Comparable pilots, actual model provenance, quality safeguards and rollback |

Designs: [Scheduling, checks and review](design/01-flow-design.md), [Continuity and recovery](design/02-continuity-design.md), and [Models, context and efficiency](design/03-efficiency-design.md).

## Compatibility and non-regression

This is an additive optimization proposal. It introduces versioned scheduling and evidence behavior. It does not edit published definitions in place. Existing runs retain their pinned graphs, Packs, approvals and stop decisions. Enabling the feature does not authorize replacing a mandatory ticket review with candidate-only signoff.

Before enabling a new version, compare each affected workflow and plan against the pinned baseline. Map every mandatory trigger, approver, independent seat, review scope, check, evidence requirement, retry limit and stop condition to an equal or stronger requirement. Include human gates G1–G5, D3 diversity, existing per-ticket obligations, full regression, exact-version receipts and exceptions. Reject missing, weaker or unprovable mappings on either host. Preserve old counting rules for old events. New local actions cannot relabel a legacy reset, correction or regression. Time segmentation, recovery and fallback never waive approval or turn unknown into passed. F27 is a release condition on both hosts.

The new screenshot matrix runs **only for confirmed frontend changes**. It adds no browser work for backend-only changes. Existing requirements still apply regardless of the matrix trigger. The optional Codex Capture adapter requires verified capabilities on the executing host. The default is the configured host runner.

## v0.5 delta from v0.4

The three phases retain coordinated release. Review the following additions and their interactions with baseline obligations. Previous reviews remain historical. The release suite adds 20 scenarios for a total of 65 per host.

| Phase | Changes and affected rules | New cases |
|---|---|---|
| 01 | P1-07 through P1-09 prioritize critical behavior, track review outcomes, stop stalled cycles and test scheduling invariants. Also check P1-04 through P1-06 and baseline preservation | F23–F27 |
| 02 | P2-09 through P2-11 add decisions.tsv, the [signed screenshot matrix](screenshot-matrix.md) and [plain-language final messages](voice.md). Check P2-01 through P2-05, P2-08 and Creative design-assurance | R14–R26 |
| 03 | P3-06 measures delivery and review costs from existing events. Retain normal pilots without Bakeoff | E11–E12 |

Pin decision export schema, templates, matrix tool, verification policy and Creative Pack in the release manifest. Phase 02 includes the affected Creative workflow. Never fabricate signatures or approvals on old runs. If either host cannot generate, verify or isolate required evidence, follow rollback rules and preserve originals.

## Owner controls

Set per-Wave and project-wide limits. Development, rework, integration and review share capacity. Start the pilot at three per Wave, three per project and two active reviewers. Even with twenty ready tasks, start only when slots open. Favor finishing work near quota exhaustion. See [P1-01 and P1-02](01-flow.md).

## Authority

- Product owners govern commitments, risk exceptions, delegation and release. PE owns planning, dependency amendments, risk and impact. Lead requests dispatch, integrates and returns proof. Developers own changes, self-checks and reproduction. Reviewers and QA issue decisions within role and independence rules.
- Agents may propose resequencing, causes and repairs. Hosts enforce pinned rules. Scope changes, contract substitution and exceptions require their existing authorized process. This optimization grants no waiver of thresholds, signatures, human decisions, stops or limits.
- One active writing host per delivery. Different teams may use different hosts. Never concurrently dispatch, sign or write one delivery from both.

## Shared definitions and hosts

[Stacks definitions](../../shared/definitions.mjs) own workflows, fields, validators, roles, policy and fixtures. Follow the [architecture and projection rules](../architecture.md). Version changes to shared semantics. Graph consumes a pinned Pack. Declare adapter differences in [targets](../../shared/targets.mjs). Explain decisions with version, rules and inputs.

| Capability | Portable | Graph |
|---|---|---|
| Execution | CLI, checkpoints, isolated worktrees and host agents. Advance on invocation without a daemon | Company and project runs, child issues, dispatch, heartbeat, checks and UI |
| Evidence | Run directory, commits, human confirmation and applicable signature chain. Prove external facts under existing rules | Persistent records, actual execution identity, decisions and trusted receipts |
| Missing capability | Show reason, impact and next action. Explicitly serialize development if needed. Keep distinct developers and independent reviewers | Wait or block for missing seats, runners or authority. Never fabricate success |
| Compatibility | Pinned releases | Pinned Pack and existing records |

Before rollout reconcile [legacy work](01-flow.md), stops and account shares. Projects can tighten the shared pool ceiling. Unreadable quota without a local rolling budget means one active agent per pool.

## Release contract

1. Define common fixtures with pinned inputs, roles, capabilities, event order, expected dispatch, blocks, evidence and next action. Replay in isolated deliveries. Compare semantics across equivalent hosts, ignoring paths, local IDs and timestamps. Require explicit capability branches where different.
2. Each scenario requires two results. Record scenario ID, Stacks commit and definition digest, Graph commit or Portable release digest, capabilities, observed result and raw evidence link. QA compares, PE resolves discrepancies. Keep the pilot disabled on missing proof, mismatch or bypass.
3. Pair compatible repository versions in one manifest. Verify legacy continuity before opening new runs under a common policy. Neither host enables by default until both are ready. Roll back by closing new entry, preserving pinned versions, stopping incompatible writes and draining under original rules.
4. Log dispatch, checks, reviews, rework, integration and waits from Phase 01. Add recovery and evidence links in Phase 02 and reporting and pilots in Phase 03. Never erase failures or exceptions through retries. Freeze proposed caps, batch sizes and targets before pilot.

## Scope and evidence

E01, E02 and GR3 are observations from one project. Reuse repeated preflight, host timing noise, review leakage, missed generated outputs, four-way GR3 development and early client unlock as cases. They do not prove general gains. These PRDs describe proposed capabilities and interfaces for ADLC engineering and related Creative checks. Product review, formal PR verification and release authority remain intact.
