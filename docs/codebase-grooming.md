# Codebase grooming

Design proposal for ADLC `codebase-grooming@0.1.0` · Lead Engineer (LE) owns the audit and remediation. Principal Engineer (PE) independently reviews every finding and approves each proposed change. High risk also requires a human owner.

The audit delivers a versioned report even if nobody chooses to fix anything. Record decisions per finding, proposed remedy and merge candidate. Delivery and verification use separate work with their own admission and merge decisions. This design describes two workflows, `codebase-grooming` and its [maintenance delivery route](#maintenance-change). Both are registered in `adlc@1.1.0` with partial runtime support. See [Implementation status](#implementation-status) for what is enforced, what is blocked and what each host still needs.

## Start and scope

Allow `lead-engineer`, `principal-engineer` or `human-owner` to request an audit. Default to the whole repository on demand. A host can also schedule a full review or request a scoped review before a migration. Label a scoped result with its paths and exclusions. Follow references across scope boundaries and reopen affected consumers when a shared contract changes.

### Choose the audit outcome

Pin `auditIntent` separately from the host's approval mode (`manual`, `assisted` or `autonomous`).

| Intent | Result |
| --- | --- |
| `audit-only` (default) | LE publishes the report and PE reviews it. Include prevention proposals, watchlist entries and next actions. Stop before delivery, external backlog writes, PR creation or rule activation. |
| `audit-and-remediate` | After report review, the operator selects versioned remedies and rules for delivery. Only selected items enter approval and handoff. |

The operator can select work later from a completed report. Start a linked `audit-and-remediate` run with the report digest and selected IDs, load the ledger and revalidate before using prior decisions. Preserve the original run, its intent and its manual review obligations. Selection gives permission to seek the required approvals. Both intents retain incident referral for P0 findings.

### Offer grooming after architecture improvement

After each completed `architecture-improvement` run, the host shows the human operator the project, repository, [terminal outcome](../shared/adlc/target-technical-graphs.mjs) and a link to the decision. Offer grooming on both `architecture-work-authorized` and `architecture-work-held`. A hold on architecture work remains binding. Offer the audit after the decision is recorded, independently of when the proposed architecture changes ship.

> Architecture review finished for {project} ({outcome}). Start a codebase grooming review now?
>
> **Start full review** · **Review affected areas** · **Later** · **Skip this time**

* Show the proposed scope before starting. For affected areas, derive paths from the architecture evidence and include relevant callers. Ask for scope if the evidence cannot identify it. Link the source run, decision and existing debt items to avoid duplicate work. Both start choices use `audit-only`.
* If a matching review is in progress, offer **Continue existing review** with its run, scope and next action. Recheck active runs when the operator answers. Resolve multiple matches explicitly and respect pending gates. Link back to an originating grooming run when it referred the architecture work. Never automatically start a return trip between the two workflows.
* **Later** saves a pending choice for the operator. **Skip this time** dismisses only this occurrence. Silence leaves the offer pending, including in autonomous mode. In unattended sessions, queue it for the next operator interaction. The architecture run remains complete.
* Persist one offer per project and architecture run ID. Replayed completion events and retried answers reuse the offer and any resulting run. Check normal start authority and inputs before launch. An interrupted, failed or cancelled run has no completion offer.

### Evidence and project settings

Freeze the project, repository, full commit SHA, review scope, supported platforms and build variants, entry points, package manifests and lockfiles. Record the versions of applicable contracts, style rules, domain glossary, supported dependency policy and host check configuration. Identify missing inputs per check. Preserve the baseline checkout. Run experiments in a disposable copy under [sandboxed execution](../shared/adlc/skills/sandboxed-execution.md).

The host builds a protected input inventory for the whole repository even on scoped audits. Combine frozen inputs and finding references with files consumed by builds, packaging, installers, runtime loaders, skills, prompts and agent instructions. Include discovery paths for rules, contracts, policies and glossaries. Record paths, content digests, discovery rules and coverage in `audit_scope`. For example, the [ADLC loader](../shared/adlc/index.mjs) reads `docs/temporary-agent-snapshot.md` as skill content.

For removal candidates, capture dated references to relevant open PRs and active branches, integration tickets, remote flag settings and experiment assignments across supported environments, rollout and rollback plans, disaster recovery procedures and migration status. Record source, revision or snapshot digest, time and coverage. Document inapplicable sources. Missing or stale evidence leaves the affected candidates unresolved until refreshed.

During the audit, limit experiments to reproductions, disposable probes and recovery rehearsals using isolated data. Keep all proposed edits out of the delivery branch until approval. Where a rehearsal requires substantial implementation, request a bounded investigation and return its evidence to the same finding before seeking delivery authorization.

Pin the effective project settings in `audit_scope`. Changes require a fresh assessment of affected decisions. The proposed defaults are configurable.

| Setting | Default | Meaning |
| --- | --- | --- |
| `deadCodeGraceDays` | 30 | Minimum elapsed days of documented inactivity before a removal can be considered. Set to 0 to disable only the time requirement. |
| `lintOccurrenceThreshold` | 3 | Distinct PE-confirmed occurrences of one enforceable pattern across full and scoped reviews of this repository. |
| `newSymbolReviewDays` | 30 | Lookback for recently introduced symbols that need explicit integration status, independent of the inactivity clock. |
| `findingApprovalMaxAgeDays` | 30 | Maximum age of the PE decision confirming a finding. |
| `remediationApprovalMaxAgeDays` | 14 | Maximum age of each PE or human approval of a remedy or prevention rule. |
| `externalEvidenceMaxAgeHours` | 24 | Maximum age of an external observation between mandatory live checks. |
| `syncGrantMaxAgeHours` | 24 | Upper bound for a single-use merge grant. The issuer can choose an earlier expiry. |
| `lintExemptionNoticeDays` | 7 | Advance warning to the exemption owner before expiry. |

Use whole numbers. Require at least two occurrences and positive durations except for the optional dead-code grace period. Cap `syncGrantMaxAgeHours` at 24. Missing settings use the defaults. Reject invalid settings before assessment.

An independent PE approves every settings change. Also require a human owner to set zero grace, raise the lint threshold, extend human approval or grant validity, or extend external evidence validity. Apply the same rules to initial overrides relative to defaults. Record old and new values, effective date, justification and decision references. Keep the later eligibility date for candidates already under observation when the grace period changes. Apply shorter observation windows prospectively. Recompute affected rule counts under the approved lint threshold and review resulting changes.

Calculate expiry in UTC from each decision's issue time or the source observation time, using 24-hour days. Record the earliest of the configured deadline, the issuer's expiry and any stricter host limit. At that instant the record expires. Revalidation, retries and policy changes cannot extend existing records. Refresh expired evidence and reassess its effect. Renew expired decisions with the appropriate reviewer before relying on them. External evidence must also be refreshed immediately before removal and merge, even within its maximum age.

## Workflow and decisions

| Node | Owner | Required output and next step |
| --- | --- | --- |
| `inventory` | LE | Publish `audit_scope` with an inventory, exclusions, consumer boundaries and planned checks. Include tests, scripts, generators, plugins and deployment entry points. |
| `inspect` | LE | Publish `check_manifest` and the candidate list. Record each check as run, failed to execute, skipped or inapplicable, with a reason and evidence. A tool finding starts as a lead. |
| `confirm` | LE | Reproduce the behavior or demonstrate the rule violation. Seek counterexamples. Apply removal protections and record observation dates. Separate confirmed findings, protected paths, candidates under observation, unresolved leads and disproved candidates. |
| `publish-report` | LE | Deduplicate, rank and publish a frozen `grooming_report` with coverage gaps, watchlist, evidence and recommended remedies. Submit `le_self_review` separately. |
| `review-report` | PE | Review coverage and independently trace findings in a fresh execution. The host withholds LE self-review until PE records the first assessment. Reconcile both, record finding decisions and confirm delivery groups. Continue to `prevent-recurrence`. |
| `prevent-recurrence` | LE | Recompute counts in the ledger. Generate and validate proposals in isolation. Send proposals to `review-prevention`, or proceed directly to `publish-reviewed-report` if none qualify. |
| `review-prevention` | PE | Check each rule, count, scope, controls, rollout and rollback. Attach the assessment to the report. Continue to `publish-reviewed-report`. |
| `publish-reviewed-report` | LE | Publish findings and prevention assessments, including zero findings or incomplete coverage. Finish report-only audits here. For remediation, send each selected [batch](#priority-risk-and-recovery) to `revise-remedy`. An empty selection ends the audit. |
| `revise-remedy` | LE | Record one initial revision per selected batch, including selections from linked reports. On return, revise affected batches and retain the remaining revisions. The handoff must reference the proposal revision reviewed by PE. |
| `approve-remedy` | PE | Approve each selected batch for `route-remedy`, return it for revision, defer it or decline it. Confirm the complete membership of any delivery group. |
| `route-remedy` | Host | Route each approved batch independently. Return unproven recovery or impact to LE. Send low and medium risk to `revalidate-approval` and high risk to `owner-approval`. |
| `owner-approval` | Human owner | Inspect the exact high-risk proposal, alternatives, impact, migration and recovery rehearsal. Approval leads to `revalidate-approval`. Otherwise return for redesign, defer, decline or hold pending a decision. |
| `revalidate-approval` | Host | Apply [approval revalidation](#approval-revalidation). Only a passing result leads to `handoff`. Return affected items to the relevant reviewer or hold for evidence. Repeat at each downstream checkpoint. |
| `handoff` | LE | For each authorized unit, record its independent work reference, authorized downstream starter and receipt in the ledger. Append the disposition to the reviewed report. |

Use an independent PE actor and execution identity, distinct from the author. In manual mode the reviewer must have the required human and PE authority. In all modes, including autonomous, the high-risk decision requires an authenticated human owner and a separate explicit decision after PE review. Missing authority leaves the decision pending. An agent acting under a role label cannot supply human consent.

The host checks actual identities. Authors submit their self-review separately. They cannot serve as independent reviewer, give owner approval or issue a merge delegation grant for their own work, including source fixes, rules and configuration changes. A human authorized as both PE and owner may act in both capacities through two separate executions and two recorded decisions, provided they are independent of the author.

An audit with no confirmed findings still goes through PE coverage review. Publish **incomplete** when required evidence or scoped checks are missing. Report which conclusions remain valid. Hold any remedy that depends on a gap. Independent findings can proceed while another waits.

Complete the remediation run when each selected batch has a receipt, a recorded decline or deferral, or a durable hold with owner, reason and resume condition. Record pending human decisions with their exact subject. Resume held work through a linked run and repeat the outstanding gates. Report completion, handoff and verified repair are separate ledger events.

Count one return per rejected submission when PE or the human owner identifies an author error, omitted fix or missing required proof. Owner redesign requests count only for these reasons. Host holds, infrastructure failures, changed requirements, target drift, dependency or flag changes and expiry consume no attempts. Record the reason and revision in the ledger. Return to the affected step after the first rejection. After two counted rejections of the same item, defer it with an owner and a revisit condition.

## Inspection and proof

For each confirmed finding, require a precise claim, a pinned primary observation, an independent corroborating check and the result of an attempt to disprove it. The two sources must establish different facts. Two summaries of the same analyzer output count once. A reviewer must be able to repeat the check from the recorded revision, tool version, configuration, inputs, steps, expected and observed results, and immutable evidence references.

| Area | What LE examines | Minimum proof and recommended response |
| --- | --- | --- |
| Quick fixes and workarounds | Temporary branches, fixed waits, forced defaults, silent fallbacks, duplicate compensating logic, suppression comments and flags past their exit condition | Trace origin and current use. Reproduce the failure or demonstrate that a documented expiry condition now holds. Check whether a supported caller still needs the workaround. Fix the cause at the owning boundary and retire the workaround only after proving parity. |
| Maintainability | Repeated business rules, hidden state, coupling, cycles, excessive branching, hard-to-test paths and changes that repeatedly span unrelated modules | Show a real call or change path and a second observation such as divergent behavior, repeated edits or a reproducible dependency cycle. Tie the cost to a specific change or invariant. Propose a smaller interface, single owner or simpler control flow. Size and churn alone only guide investigation. |
| Dead code and unused dependencies | Unreachable branches, files, symbols, exports, assets, dependencies, stale flags and obsolete APIs | Map reachability from every supported entry point. Check dynamic loading, reflection, side effects, string registration, generated consumers, package exports, scripts and optional builds. Corroborate with isolated removal and affected build, test and contract checks. Unknown external use blocks a dead-code claim. Use an explicit retirement plan for public APIs. |
| Legacy patterns and dependencies | Old language idioms, superseded calls, deprecated methods, packages, direct and transitive dependencies | Match resolved versions and actual usages to version-specific vendor or compiler evidence. Document replacement semantics, supported runtimes and removal dates if known. Record transitive ownership. Compare behavior on representative inputs. An available upgrade alone establishes no defect. |
| Defects | Incorrect outputs, error handling, retries, cleanup and concurrency | Match a reproducible failure to accepted behavior. Show a passing control and trace the failing transition. |
| Coding standards | Violations of project rules, including legacy idioms | Prove the versioned rule applies to this language, path and version. Independently show the violating construct through a diagnostic or pinned source trace. Check exceptions and a compliant example. Separate behavior changes from formatting. |
| All enums and naming | Inventory every in-scope enum, member, equivalent string union, constant set and named declaration, including files, types, methods, fields and parameters. Map generated names to their source schema. | Apply the same proof of rule applicability and actual violation to casing, vocabulary, abbreviations, collisions, aliases, numeric ordinals and unknown-value handling. Map names to stored values, JSON, events, clients and reflection. Keep wire and storage values stable. Propose a glossary decision when no standard exists. |
| Additional checks | Obsolete compatibility layers, drift between schemas and generated clients, stale suppressions, missing regression coverage for changed rules | Cite the original owner or contract and reproduce the mismatch or show a representative regression that escapes the current check. Assign an expiry or a specific regression check. |

Report inventory totals, checked counts, justified exclusions and unknowns by language and category. For enums and names, reconcile the complete declaration inventory against checked, excluded and unresolved identities. Unsupported parsers and unexamined generated schemas count as gaps. A clean text search, unused warning, zero traffic sample or a comment such as `FIXME` alone cannot confirm a finding.

Attach a naming map for each proposed standardization. List current qualified name, approved canonical name, rule reference, public aliases, encoded values, consumer locations and migration step. Check collisions after normalization, including case-insensitive filesystems. Preserve numeric enum values explicitly and test round trips with old readers and writers. Group changes by domain and keep mechanical renames separate from logic changes.

Unresolved leads have an owner and a next evidence request. Keep them out of confirmed totals, remediation queues and deletion approvals. A confirmed issue may still lack a safe remedy. Report that distinction explicitly.

## Project grooming ledger

The host persists a ledger per project and repository beyond the audit run. LE owns follow-up and PE verifies closure. Store a stable finding or occurrence ID, symbol identity, evidence revisions, source runs, decisions, owner, status, `eligibleAt`, `nextReviewAt`, linked work items, downstream runs, delivery receipts and closure evidence. Retain the watchlist, prevention rules and architecture offers across full and scoped reviews. Keep previous revisions and rejected findings for audit.

| Trigger | Action and accountable role |
| --- | --- |
| Review starts or resumes | Host loads prior records for the scope, reconciles proven renames and preserves unrelated entries. An item absent from a partial scan retains its last status. |
| Baseline, external evidence or PR changes | Host appends the revalidation result and links any successor verification run to its predecessor, current head and originating grooming decisions. Preserve the original decisions and evidence. |
| Observation or review date arrives | Host requests a scoped review under an authorized identity. LE refreshes integrations, protections and proof. A protected item gets a new review date. An eligible item goes through confirmation and PE review. |
| Downstream delivery or rollback arrives | LE links the exact delivered revision and verification results or reopens the finding. PE checks closure evidence and any outstanding observation period. |
| Rule delivered or exemption due | LE verifies local and CI enforcement and owns exemption cleanup. The host schedules the advance warning and reconciles overdue items on full scans. PE confirms prevention status independently of source closure. |

Use a stable event ID and a revision check for each update. Reconcile a conflicting write against the latest record before retrying. Deduplicate due work by record and due date. If scheduling or authorization is unavailable, retain due work for the next authorized session and show overdue items in the report. A date alone cannot close a finding or approve removal.

## Dead code observation and removal

Apply this gate to every proposed removal justified by disuse, including individual methods, old dependency adapters and fallback branches inside larger refactors. Track each candidate across scans by project, repository and stable symbol identity. Preserve its evidence history through a proven rename. Start a fresh observation when identity is uncertain.

1. **Check for a continuing purpose first.** Inspect the integration and deployment evidence captured at inventory. A method awaiting integration, an A/B variant at zero traffic, a disabled fallback and a compatibility adapter still serving an old version are protected. Record the owner, proof of purpose, review date and release condition. A symbol introduced within `newSymbolReviewDays` without documented integration status is unresolved even with zero grace days. Unknown introduction dates or possible consumers also require investigation. Aging out of the lookback triggers a fresh review.
2. **Start the clock from evidence.** Use the latest of the first reliable observation of non-use, introduction or last material change, last known use and release of the last protection. Accept historical observations only with dated, verifiable records. Otherwise start at the current scan. File age and commit age alone cannot establish inactivity. Store UTC timestamps and calculate `eligibleAt = observedFrom + deadCodeGraceDays × 24 hours`.
3. **Keep watching.** Before eligibility, list the item as `observing` with the next review date. Rescanning an unchanged candidate preserves the start time. New use cancels the candidate. Material changes restart observation. A new protection suspends removal until its owner documents completion, then a fresh observation period begins. Expired review dates trigger reassessment only.
4. **Recheck at the deadline.** Require a fresh reachability and consumer review on the current revision, evidence covering the observation interval, isolated removal checks and a successful recovery rehearsal. Missing evidence holds the candidate. Only then may LE submit a confirmed removal for PE review. Revalidate protections and eligibility at handoff and before merge. New conflicting evidence invalidates approval.

**Prove continuity across the entire window.** For each applicable environment and consumer, record the covered UTC interval, source and gaps in the ledger. Reconstruct changes from Git and integration history, deployment records, flag and experiment audit logs, migration records and applicable usage data. Two snapshots at the endpoints cannot establish continuous inactivity. A fresh query can substantiate older events. The external evidence age limit governs the freshness of that query.

If a flag was enabled on day 10 and disabled on day 18, cancel the original removal candidate. Verify the last use and retirement of any protection before starting a fresh window. Hold eligibility across unexplained gaps. Backfill and verify the missing history or start a new uninterrupted window from the first reliable observation after the gap. Never add disconnected intervals together.

Every `continuity` interval must cite its underlying history in `sourceRef` or `source` to count toward coverage. Store each possible consumer's `id`, `status: "excluded"` and `evidenceRef` when its use has been ruled out. Missing references keep the affected removal on hold or unresolved even with zero grace. Backfill evidence from the original sources on upgrade. Do not synthesize references to satisfy validation.

The grace period is a minimum. Keep protection until integration is cancelled or completed, experiments are retired, rollback obligations expire and all supported consumers finish migrating, as applicable. Even at zero days, require these checks, proof, PE review and any applicable human decision. Never delete on a timer or let an unused-code lint autofix bypass this gate.

## Automatic prevention of recurring mistakes

Apply this step to legacy idioms, deprecated calls, defects, enum and naming violations, recurring workarounds and other coding patterns. Group by the same violated rule or failure mechanism, language and applicable version range. Use the ledger to count PE-confirmed occurrences across full and scoped audits, including verified historical cases since fixed. A pattern with two confirmed sites in one audit and a third in another reaches the default threshold.

Expiry of a finding approval ends its authority for new work. Preserve the verified historical observation for counting unless overturned or excluded. For example, one distinct confirmed occurrence in each of three months can trigger a proposal. Before enabling the rule, PE rechecks applicability to the current code, language, dependency versions and standards. Require current decisions for the rule and for any source repairs.

Fingerprint each occurrence by repository, pattern, enclosing symbol and distinct source construct. Preserve identity through proven moves and ignore line-number shifts. Collapse generated copies to their source. Repeated diagnostics and rescans of the same occurrence count once. Exclude protected paths, unresolved leads, approved exceptions and false positives. Recompute after each PE disposition and before rule handoff. Withdraw a pending proposal if corrections bring it below threshold. Refer an already active rule to PE for review if its supporting evidence changes.

When a pattern meets the threshold, automatically prepare and prove a proposal. Only selected, approved proposals proceed to delivery.

1. **Prepare the rule.** Reuse or configure an existing linter rule first. Otherwise generate a narrow syntax or type-aware rule in an isolated patch. Link the rule ID to the underlying standard and finding IDs. If an equivalent rule already exists, repair missing coverage or enforcement. Reuse the same rule and work item across retries.
2. **Prove the rule.** Replay a real offending example, its correction and legitimate lookalikes such as a compatibility shim or external enum value. Require the expected diagnostic on the original and no diagnostic on the controls. Scan the scoped baseline, inspect all unexpected matches and record execution cost. Keep ambiguous rules out of enforcement.
3. **Handle behavioral defects.** If a defect depends on timing, state or business context that lint cannot distinguish, generate a deterministic regression, contract or type check instead. Record why, include failure and passing controls and identify any remaining gap. A missing safe check leaves prevention open for PE review.
4. **Approve and install.** After `review-prevention`, include the proposal in the report. For a selected rule, complete `approve-remedy`, risk routing, revalidation and downstream admission. LE then automatically creates or reuses a dedicated work item and separate PR containing the rule, fixtures, local configuration and CI integration. Enable it through the approved merge path. Default to diagnostics without automatic rewrites. The rule can ship or roll back independently of source repairs.
5. **Prevent reintroduction.** Baseline only reviewed legacy occurrences by stable fingerprint with an owner and expiry. Expand to full enforcement when the baseline is empty. Verify that the merged rule catches the historical error and accepts the correction. Track false positives and reopen faulty rules.

These are project checks. Changes to shared PolyForge policy or graduation into the Core ledger follow [correction guardrails](../shared/adlc/skills/correction-guardrails.md) and their separate human authority.

### Lint exemptions and CI

Warn the exemption owner `lintExemptionNoticeDays` before expiry, or immediately if granted inside that window. Compare the PR with its base using the rule, symbol and source construct to identify affected occurrences. A line shift or a change elsewhere in the same file alone does not count as touching an occurrence.

If a rename obscures the identity of an exempt occurrence, suspend that exemption for the affected change. LE supplies the old and new fingerprints, diff and source mapping. PE must verify a one-to-one move before transferring the exemption with its original expiry and count. Until resolved, block the affected violation and keep the disputed mapping out of recurrence totals. Treat genuinely new occurrences under the normal rules.

| Observation | CI and follow-up |
| --- | --- |
| New or reintroduced violation | Block the PR even if another occurrence of the same pattern has an exemption. |
| PR changes an expired occurrence and the violation remains | Block until corrected or explicitly reapproved under the rule review process. |
| Unrelated PR encounters an existing expired exemption | Warn and link the existing cleanup item when available. Expiry alone does not block unrelated work. |
| Fix removes an exempt occurrence | Require removal of its exemption in the same PR. Confirm absence with a complete scan of the affected scope before blocking on a stale entry. |
| Scheduled or full grooming scan finds an expired or unused exemption | Create or update one ledger cleanup item per rule and fingerprint, assign it to LE and track removal or explicit renewal. |

A partial scan cannot prove an exemption is unused. Record missing coverage and keep it pending. Preserve the original expiry and review history through retries.

## Priority, risk and recovery

Rank confirmed findings by observed impact, affected users or callers, frequency and deadlines. P0 means active severe harm such as data loss. Immediately refer P0 to the incident owner under the incident process and its authorization rules. Record the receipt and outcome in the ledger. Keep follow-up prevention in grooming. P1 covers a material recurring defect or imminent loss of support. P2 covers demonstrated maintenance cost or a planned retirement. P3 covers isolated consistency work. Within a priority, put prerequisites and higher impact first. Include effort, dependencies and the reason for the rank. Urgency never waives an approval.

Assess the risk of the proposed **change** separately. A batch is one independently deliverable remedy or prevention rule, or one delivery group of interdependent changes. LE declares a stable group ID, members, dependencies and shared migration or compatibility constraints. PE confirms the grouping at report review and approves any revised grouping before delivery. Record the highest applicable risk across the members and their interactions. Splitting tickets cannot lower that risk. Independent H-02 and H-03 in the example below have separate ratings.

At grooming review, take the highest of the policy floor, LE rating and PE rating. At verification and merge, take the higher of that batch risk and Verification's `currentRisk`. Record both ratings and the effective risk. If the risk rises, return to remediation approval and repeat risk routing. Missing required ratings hold the decision. A repository-wide blocking lint rule stays at least medium even when Verification reports low.

Resolve Verification risk from an authenticated assessment for the current candidate. Read `currentRisk.riskLevel` where supplied. An adapter exposing only `riskLevel` must prove the same candidate binding, freshness and evidence completeness. Use the higher rating if both are available. Preserve any `neverAutoMerge` restriction. Missing or unverifiable evidence keeps the action on hold.

| Change risk | Examples and required recovery proof | Decision |
| --- | --- | --- |
| Low | Private, local, behavior-preserving change with known callers. A clean revert and scoped checks restore the baseline. | PE approval |
| Medium | Internal change spanning modules, compatible dependency migration or repository-wide blocking lint rule. Map consumers, compare old and new behavior, rehearse the revert and name the rollback trigger. | PE approval. Repository-wide CI enforcement has a medium risk floor. |
| High | Any breaking change, removal of a supported interface, changed persisted or serialized values, dependency change with incompatible semantics or destructive migration. | PE approval followed by explicit human approval once impact and recovery are proven. |

Apply a blocking check before routing any risk level. Uncertain compatibility, unknown impact or unproven recovery sends the proposal back to LE for evidence or redesign. Keep the high-risk classification while blocked. Only reconsider the risk after resolving the uncertainty.

**A change with no viable rollback stays blocked, including after human review.** LE must redesign it or leave it deferred. A human can authorize a separate investigation. For stateful work, demonstrate recovery of both data and behavior with representative fixtures. A Git revert alone cannot recover transformed records or recall emitted events. Record the rollback owner, trigger, exact steps, expected recovery time, verification query or check and rehearsal evidence. Hold changes with irreversible external effects until a reversible approach exists.

If a necessary migration has no safe rollback, such as retirement of an unsupported dependency, record a blocked grooming item and refer it to a separate high-risk migration process. Require an accountable owner, PE review, an independently rehearsed forward recovery plan, stop conditions and explicit human authorization there. Keep the referral pending until an authorized process accepts it. Link its receipt and eventual outcome. Grooming approval cannot authorize that migration.

Use compatibility stages for risky replacements. Add the new path behind a reversible switch or adapter, compare results without duplicating writes, migrate consumers, and keep the old path usable during a defined observation window. Retire it in a separately reviewed change once agreed exit criteria hold. A breaking retirement still needs a human decision.

## Report and decision record

Publish a readable report and a structured record from the same data. The first page shows baseline, scope, coverage, confirmed counts by priority and risk, blocked items, pending human decisions, and the proposed order of work. Keep unverified leads and exclusions visible in separate sections. Preserve the original LE report alongside the PE disposition and owner decisions.

Each finding records the following fields.

| Group | Required contents |
| --- | --- |
| Identity | Stable finding ID, project, repository, revision, category, owner, affected symbols, file and line references, rule or invariant |
| Proof | Claim, expected and observed behavior, reproduction, independent corroboration, counterexample search, evidence references, remaining uncertainty |
| Impact | Affected consumers, severity and reach, priority with rationale, risk before and after mitigation, effort and prerequisites |
| Remedy | Root cause, recommended change, alternatives including deferral, compatibility impact, rollback plan and rehearsal, acceptance checks and stop conditions |
| Removal watchlist | Stable identity, protection or uncertainty, supporting records, owner, exit condition, effective grace days, observation start, earliest eligibility, next check and current decision |
| Prevention | Pattern, confirmed count, threshold, linked occurrences, existing rule coverage, proposed rule or fallback check, controls, exceptions, rollout, rollback and CI evidence |
| Decisions | Separate finding, remedy and merge decision IDs, subject versions, PE disposition and evidence, required human decision, actor, execution identity, issue and expiry times, reason, follow-up reference and closure evidence |
| Revalidation | Original decision and baseline, observed target and PR head if present, affected inputs, evidence timestamps and expiry, checks, effective risk and its inputs, outcome and reason, successor run and grant references when applicable |

Bind each decision to the project, repository, original baseline SHA, approved subject and evidence digests. Preserve original signatures and receipts. A new commit triggers an impact check for each affected decision. An unrelated report amendment can retain an approval only when the approved subject is identical. Never infer approval from silence or a general acceptance of the report.

For each high-risk decision, present the owner with the affected users, what could break, the safest alternative, cost of deferral, residual risk, recovery rehearsal result and exact scope being authorized. Include direct links to the PE decision and evidence. Record the selected outcome against those revisions.

### Illustrative report excerpt

Fictional examples below show decision behavior. A real report must link to the pinned source, check logs, controls and recovery evidence.

| ID | Evidence and impact | Priority / change risk | Recommendation and review |
| --- | --- | --- | --- |
| H-01 | Upload completion relies on a fixed delay. A controlled slow upload returns success before persistence. A fast control passes. A trace shows the writer has no completion signal. | P1 / medium | Await the writer's completion and surface failures. Preserve response semantics. PE reviews the replay and switch-back rehearsal before handoff. |
| H-02 | A private formatter has 37 documented days of non-use against a 30-day minimum. A fresh entry-point review finds no callers or protections. Isolated removal and recovery checks pass. | P3 / low | Remove in one reversible change. PE can approve it independently of H-03. |
| H-03 | A proposed enum rename also changes a stored string. An old client rejects the new fixture. The rollback rehearsal leaves unreadable rows. | P3 / high, blocked | Preserve the stored string and map the internal name. Return the original proposal to LE. A future breaking migration needs proven recovery, PE review and human approval. |
| H-04 | The locked SDK marks an active call deprecated. The vendor specifies a removal date inside the next supported upgrade window. A replacement changes the default retry behavior. | P1 / high | Pin retry behavior in an adapter and prove equivalence on duplicate delivery. Submit a reversible migration and its remaining compatibility risks to PE and the human owner. |

**Unresolved lead U-01.** A plugin export has no static references. A deployment manifest builds names dynamically and one supported environment is missing. LE obtains the missing registry and repeats the reachability check. Exclude U-01 from the four confirmed findings. Mark plugin coverage incomplete.

**Observation W-01.** A private method has eight documented days of non-use. LE records the remaining 22 days in the ledger. The host schedules a scoped review for that date. A separate fallback has been disabled for 90 days but remains the documented rollback path. Keep it protected until release engineering retires that path, then start observation.

**Prevention linked to H-04.** Three distinct call sites use the same deprecated SDK method. Generate a rule targeting that resolved method in affected SDK versions. An unrelated class with the same method name and an approved migration adapter must pass. If selected, approved and delivered, the rule blocks new calls in CI while the three tracked sites migrate.

## Approval revalidation

Keep the original audit as a historical snapshot. Revalidate each decision against the current target before handoff, at downstream admission or resume, before implementation and immediately before merge. The host checks for changes again if the target or evidence moves between assessment and action.

When an approval expires during delivery, pause the affected action. PE reviews the original scope, refreshed evidence, current diff and outstanding work. Record a new decision linked to the expired one. A high-risk remedy requires a fresh human decision on renewal and the usual confirmation of the final head. If scope, risk or recovery changed, reopen the proposal instead of renewing it unchanged.

| Decision | What it covers | When to return for review |
| --- | --- | --- |
| Finding approval | PE confirms a claim about specific symbols, callers, behavior and applicable rules using the recorded proof. | A material change to the claim, its supporting facts or applicable rule returns the finding to LE for confirmation and PE review. Suspend dependent remedies and recompute affected prevention counts. |
| Remediation approval | PE approves a specific remedy or rule, affected consumers, scope, compatibility, risk, acceptance checks and recovery plan. High risk also needs human approval. | A changed proposal, scope, dependency assumption, risk or recovery plan reopens the remedy. Preserve a still-valid finding. Repeat PE review and any required human decision before proceeding. |
| Merge approval | The downstream workflow binds the reviewed PR head, QA evidence and applicable merge policy. | A changed head requires fresh verification. High risk always requires human confirmation of the new head. The limited low-risk delegation below requires its own explicit grant. |

### Assess the impact

1. Resolve the original decision, its authority and the full change history needed to compare its approved inputs with the current target. Check for revocation, expiry and supersession. For a PR, assess intervening target changes separately from the proposed fix. A successful fix should make the original reproduction pass on the candidate.
2. Compare affected symbols, callers and dependents, shared contracts, schemas, resolved dependencies, build settings and rules. Follow new references outside the original paths. Refresh integration, feature flag, experiment, migration and rollback evidence even when Git has not changed. Apply the [removal protections](#dead-code-observation-and-removal) again before every removal.
3. Repeat the decisive checks for affected assumptions. Retain a decision only if its authority is current and the evidence proves that its approved facts and scope still hold. Path disjointness alone is insufficient. Record which comparisons and check results justify retention.
4. If facts changed, reopen the earliest affected decision in the table. If evidence is missing, contradictory or incomplete, hold the affected work for LE investigation. Require fresh applicable approvals when equivalence cannot be established. Keep independent items moving. Recheck the entire approved group when items must ship together.
5. Append a versioned revalidation record to the ledger for each outcome. Link the original decision, original and current SHAs, evidence snapshots, comparison and check results, actor, time and reason. A retained decision keeps its original scope and expiry. A revoked or expired decision requires a new authorized decision.

For example, an unrelated change to billing can leave a formatter cleanup approved if the dependency and consumer checks still pass. A new caller cancels the removal candidate. An enabled fallback restores protection immediately, even on the same commit. A changed SDK version requires fresh deprecation and compatibility evidence for the affected calls. A low-risk remedy that becomes high risk returns to PE and the human owner.

### When main advances during PR verification

Use the installed host's drift inspection, conditional refresh and approval explanations from [Stacks PR #37](https://github.com/PohLee/PolyForge-Stacks/pull/37) and [Graph PR #35](https://github.com/PohLee/Paperclip-PolyForge-Graph/pull/35) where supported. Grooming owns the finding and remediation checks above. The downstream verification workflow owns synchronization and merge authority.

Inspect drift first. Update the branch only through an authorized writer. Follow the successor verification run on the new head and repeat all required checks, independent review and QA. Record both runs, the observed base and head, and the final delivery receipt. A conflict or manual repair needs engineering evidence and fresh verification.

### G5 and limited merge delegation

[G5](domain.md#gate-checks) is the downstream implementation merge decision for a specific PR head, verification results, reviews, contract pins and CI snapshot. Default to approval of that exact candidate. At the original eligible manual G5 decision, the authenticated human owner acting as G5 approver may explicitly issue a revocable `sync_grant` for one qualifying merge. The issuer must be independent of the author. Record the scope and explicit expiry within `syncGrantMaxAgeHours` of issuance.

For grooming work, the grant may satisfy only the repeat G5 owner confirmation. **Manual grooming requires a fresh independent human PE review of every new PR head**, including a documentation-only sync and any successor verification run. Enforce this separately from downstream review rules that can switch to assisted mode. Require the [PE review receipt](#downstream-authority-and-evidence) on both exact and delegated paths.

Require all of the following for delegated merge.

1. **Single delivery and low risk.** Both grooming batch risk and current Verification risk must be low. Every member of a multi-PR delivery group is ineligible for delegation. Follow [ordered delivery](#ordered-delivery) with exact approvals.
2. **Proven sync.** Every intervening sync must be a proven clean two-parent merge of `main`. Target changes must be disjoint from the PR and limited to `README.md`, `CHANGELOG.md` or Markdown under `docs/`. Repairs, exceptions, contract or policy changes, scope changes, increased risk and releases fall outside the grant.
3. **Protected inputs.** Rebuild the protected inventory at both ends of every sync, including newly discovered files. Compare all additions, edits, deletions and both sides of renames against the union of those inventories. Require proof that each changed Markdown file is outside build, packaging, runtime, policy and evidence inputs. Overlap or incomplete discovery disqualifies the sync. Reassess affected decisions before seeking exact approval.
4. **Live grooming checks.** Resolve `grooming_handoff` and repeat [approval revalidation](#approval-revalidation) immediately before the merge write. Fetch fresh external evidence and repeat all applicable removal checks, including open PRs, new callers, flags, experiments, migrations and rollback obligations. A new use cancels removal. A renewed protection blocks it even when Git is unchanged.
5. **Current authority.** Verify the grant's issuer, scope, expiry, revocation and unused status, all current approvals, the exact head, reviews and QA evidence. If the target or evidence changes before the write, repeat the checks. Hold for reconciliation if a prior merge result is unknown.

On Graph, require migration 041, enabled branch sync and explicit delegation opt-in. Use exact G5 approval if a prerequisite is missing, the host lacks delegation support or the sync is ineligible. A host unable to run the grooming checks on the delegated path must disable delegation for grooming work. Missing mandatory evidence or an unresolved protection blocks **both** paths until resolved.

Explain the action, consequences, residual risk and reason for involving the owner in their language. Keep SHAs, decision IDs and evidence in the supporting record. Ask for a new decision only when a concrete choice remains after collecting available facts.

## Remediation and closure

LE turns each selected, authorized remedy into a bounded work item with the approved inputs. Reuse an existing item by stable source event ID across retries and rescans. Reconcile remote state before retrying a write. A missing authorized tracker leaves a pending handoff with the report intact. Track a received work reference separately from verified completion.

### Maintenance change

Propose `maintenance-change@0.1.0` as the delivery entry for behavior-preserving work such as a proven private deletion, an internal rename, a compatible API replacement or a project lint rule. LE prepares the inputs. PE or a human owner may start the run after approval revalidation. Route a defect, architectural change or product behavior change through the existing [delivery routes](#delivery-and-closure).

| Step | Owner | Decision and output |
| --- | --- | --- |
| `prepare-maintenance` | LE | Submit the authenticated grooming handoff and a versioned `maintenance_contract`. Identify the approved findings or rule, baseline, allowed and excluded paths, observable behavior to preserve, consumers, compatibility obligations, acceptance IDs, regression checks, risk and rollback proof. |
| `admit-maintenance` | PE and host | PE verifies scope and behavior preservation. The host checks decision authority, exact contract digest, group membership and applicable approvals. Return material changes to grooming review. |
| `implement-maintenance` | LE | Start authorized implementation against the admitted contract. Record the admission receipt, exact candidate, actual diff and check evidence. Stop on scope expansion. |
| `verify-maintenance` | Authorized verification starter | Require independent review, QA, compatibility and regression evidence against the same contract and PR head. Carry the handoff through G5 and record the merge receipt for closure. |

Use existing product and technical pins and the required technical merge receipt when applicable. Portable also supports a standalone path through `implement-maintenance` and `verification@0.1.12` or `0.1.13` for private work in a project with no product or technical contracts. It covers a proven private deletion, an internal rename or a project lint rule for one delivery member with no consumers or compatibility obligations.

Use contracted maintenance even when existing contracts appear unrelated to the change. Portable rejects an empty signed inventory if a local run pins a product or technical contract or uses a reviewed contract baseline. It also rejects a committed `knowledge/contracts/INDEX.json` at the baseline or candidate head. Missing local records or unavailable Git objects cannot establish that the inventory is empty. The evidence attestor must check all required sources.

1. In the versioned `maintenance_contract`, set `applicability` to `{ kind: "standalone-maintenance", version: 1, productContracts: "none", technicalContracts: "none", visibility: "private", behaviorChange: "none", rationale }`. Supply the same scope, approved findings, acceptance checks and recovery evidence as contracted maintenance.
2. At `admit-maintenance`, a project evidence attestor signs `standaloneMaintenance.contractInventory`. A version 1 `contract-inventory` identifies `projectId`, `repository`, `commitSha` and `observedAt`. It records the sources searched, both `sections` (`product` and `technical`), `complete: true`, and the product and technical contract lists. Both lists must be empty. The independent PE decision binds `grooming.contractDigest` and `grooming.standalone` containing `{ kind: "standalone-maintenance-admission", version: 1, applicabilityDigest }`, where the latter digest comes from the signed inventory. Manual grooming requires a human PE.
3. At `implement-maintenance`, the evidence attestor signs `standaloneMaintenance.change` as a version 1 `maintenance-change-observation`. It records `repository`, `pullNumber`, `headSha`, `mergeBaseSha`, `targetSha`, `changedPaths`, `observedAt` and `evidenceRefs`. It confirms `visibility: "private"`, `behaviorChange: "none"` and `contractImpact: { product: "none", technical: "none" }`, and includes a complete `inventory` for the candidate head. The observed diff must match the submitted candidate. Both the merge base and current target must equal the admitted baseline.
4. Run `polyforge grooming inspect --run <maintenance-run>` once `verify-maintenance` is active. Carry the displayed `maintenance_admission_receipt` and `standalone_maintenance_admission` into `verification@0.1.12` or `0.1.13`, with the original `grooming_handoff`, exact candidate head, all admitted checks in scope and `contract_pins: []`. Verification start, G5 and `request-merge` each need their own signed `standaloneMaintenance.contractInventory` for the current target and `standaloneMaintenance.change` for that candidate. The maintained project trust file supplies the evidence attestor key. Exact human G5 and the ordinary independent reviews, QA and current-PR checks still apply.

Missing or stale observations hold the standalone path. A governing contract, an observed contract impact, a public change or changed behavior takes the work back to its applicable approvals. A changed scope or target returns to review and admission. The standalone path produces a merge request. Closure requires the actual merge receipt from delivery. Graph hosts must declare and activate standalone admission separately and supply the [trusted observation service](#graph-host-interface).

### Downstream authority and evidence

LE prepares the handoff. The host verifies the actual starter against the target version's [start roles](../shared/adlc/index.mjs) and input contract. Use the following assignments for the current catalog. If the assigned starter is unavailable, another authorized starter may accept the work. Otherwise keep the handoff pending with an owner and next action.

| Destination | Default starter | Other authorized starters |
| --- | --- | --- |
| `request-triage` | Product Owner | CPO, human owner |
| `bug-fast-lane` | PE | Product Owner, human owner |
| `architecture-improvement` | PE | Human owner |
| `technical-design` | PE | CTO, human owner |
| `implementation` | PE | Product Owner, CTO, human owner |
| `verification` | CTO | Product Owner, CPO, human owner |

Carry an authenticated, versioned `grooming_handoff` through every downstream transition, including successor runs. Store the receiving run ID and accepted reference in the ledger. Each host resolves the following fields directly or through authenticated references and repeats [approval revalidation](#approval-revalidation).

| Binding | Required information |
| --- | --- |
| Origin | Project, repository, source run, `auditIntent`, `originalMode`, `humanPeReviewRequired`, finding or rule IDs, report and proposal revisions |
| Delivery | Approved scope, contract references, `deliveryGroupId`, `deliveryGroupMembers` with repositories, stage order and PR identities as assigned, recovery evidence |
| Risk and inputs | `riskComponents` with policy floor, LE and PE ratings, member risks, Verification risk when available and effective risk. Include `protectedInputDigest` and a resolvable inventory. |
| Authority | Original decisions, digests and expiries, latest revalidation record, candidate `reviewedHeadSha` and `peReviewReceipt` once reviewed |

Derive the human review requirement from the original authenticated mode. A successor cannot weaken it. Bind each newly assigned PR to its approved member before review. At merge, resolve a fresh `grooming_pe_review_receipt` for the exact repository, PR, head SHA, grooming run, approved subject and group revision. Verify the reviewer's authenticated identity, PE authority, independence, execution ID, approval outcome, evidence, time and validity. For manual grooming require a human PE. Reject missing, stale, revoked or mismatched records on both merge paths. An assisted downstream review cannot satisfy a required human receipt.

### Ordered delivery

For a group spanning PRs or repositories, LE records one shared versioned plan referenced by each repository's ledger. PE confirms membership, dependencies, supported intermediate states, stop conditions and recovery order. Apply the highest group risk to each member. Changes in membership or ordering require fresh group review.

1. Expand compatibility first, migrate consumers, verify the complete consumer set, then retire the old path. Give every intermediate state a compatibility check and a rehearsed rollback.
2. Before **each** merge, revalidate the entire group against current targets, external evidence and prior delivery receipts. Require exact G5 approval for that PR and all applicable human decisions. Verify the intermediate state before releasing the next step.
3. On failure, stop remaining work, reconcile any uncertain writes and execute the approved recovery plan in dependency-safe order. Record the restored state and obtain fresh review before resuming. Close the group only after all members and end-to-end checks pass.

If no safe intermediate state exists, consolidate into one reviewed unit, use a host-supported atomic operation with exact approvals or keep the group blocked for redesign.

### Delivery and closure

See [Portable delivery receipts and PE closure](grooming-closure.md). Ordinary verification and both maintenance paths can supply verified receipts. A referral to a triage, architecture, technical design, bug or implementation run alone cannot prove delivery. Keep the finding open when the chain to an actual merge cannot be established.

* For a confirmed defect, evaluate `bug-fast-lane` eligibility. Use `request-triage` when the accepted behavior or eligibility is unclear.
* For structural work needing architecture authorization, pass the evidence into `architecture-improvement` for CTO prioritization. Carry its actual authorization into `technical-design`. Other changes use their applicable approved contracts. Retain the normal product decision for changed behavior.
* For each workaround replacement, capture the original failure and supported edge cases, repair the underlying owner, prove the corrected behavior, then remove the bypass when its original purpose is covered. Keep unrelated cleanup separate. Use the approved implementation and verification routes for the resulting candidate.

Before merge, PE compares the actual diff, affected callers and effective risk with the approved plan. Bind final review to the exact PR head. High-risk candidates require human confirmation of that head and recovery evidence before merge. A changed head invalidates that confirmation. Reuse an existing human merge decision only if it explicitly covers the same remedy, head and risk. Apply [limited merge delegation](#g5-and-limited-merge-delegation) only to eligible low-risk candidates. Preserve all other downstream gates.

LE submits closure evidence to the ledger. PE closes a finding when the delivered revision is identified, the original check passes, affected regressions and compatibility checks pass, and any agreed observation window has elapsed. A workaround still serving as the primary path keeps the revamp open. A failed rollout triggers the approved recovery plan, a recorded recovery check and reopening. Never mark a deferred, rejected, unverified or merely approved item fixed.

For [standalone maintenance on Portable](running.md#close-a-standalone-maintenance-finding), the evidence attestor signs an actual merge receipt against the completed verification request. Portable verifies the signed admission and G5 decision, exact PR and manifest, and accepted handoff. The independent PE signs a separate closure for the receipt digest and delivered commit. The PE must supply evidence of the rechecks and the observation window decision. Reopening requires a new delivery before another closure. The host relies on signed external observations and does not perform the merge.

Track prevention independently of individual repairs. A proposed rule in a report-only audit remains a recommendation. Once selected, its prevention work stays open until the delivered CI check is verified or PE records a decline or deferral with a reason, owner and revisit condition. Report deferred prevention separately from active rules.

## Integration requirements

Register both graphs, role permissions, skills and decisions in the [shared definitions](architecture.md). Enforce evidence, risk floors, independent identities and human decisions on both Portable and Paperclip, including resume and retry. Reuse [engineering principles](../shared/adlc/skills/engineering-principles.md), [check execution](../shared/adlc/skills/check-execution.md) and [review handoff](../shared/adlc/skills/review-handoff.md). Host configuration owns the tool commands. Record unavailable tools as coverage gaps.

Pin the tested minimum host and pack versions for each capability in the release compatibility matrix before activation. Check the installed versions and enabled capabilities at admission and resume. Require verified risk evidence and receipt enforcement on every delivery path. Gate standalone maintenance admission and limited delegation separately so unsupported hosts can still produce audit reports.

Before activation, demonstrate that a dynamic plugin survives a false positive, an incomplete scan cannot report full coverage, a reviewer cannot approve their own work, an agent cannot clear high risk in autonomous mode, and an irreversible migration stays blocked. Also demonstrate that independent work can proceed during a hold and retrying a handoff creates no duplicate item.

Cover grace-period boundaries, zero-day configuration, repeated scans, resumed use, active experiments and migration or rollback protections extending beyond the deadline. Show that duplicate diagnostics cannot trigger rule generation, PE dismissals can drop a group below threshold, a confirmed recurring pattern yields one rule, and a reintroduced violation fails CI after its exemption is removed.

Also demonstrate these scenarios on both hosts before activation.

* An unrelated commit preserves proven finding and remedy decisions. A new caller cancels a removal. A flag change on an unchanged SHA restores protection. Missing dependency evidence holds only affected items. A changed recovery plan reopens remedy approval.
* A successor run repeats verification and retains the original audit history. Only a valid single-use grant can cover a qualifying sync. Expired, revoked or consumed grants cannot authorize another merge. A high-risk head change always requires fresh human confirmation.
* Both architecture outcomes offer grooming once per completed run. Duplicate events, concurrent replies and return referrals cannot create duplicate runs. A skipped offer leaves the next completion eligible. Continuing a review preserves pending gates.
* A scoped review restores the observation clock after restart. A caller in an open PR, missing flag evidence or undocumented recent method prevents deletion even with approved zero grace. A shorter grace period cannot accelerate existing candidates.
* The PE's first review excludes the self-review. The author cannot act as owner. Recovery gaps return to LE before human routing. An authorized receiver rejects stale grooming approvals even on resume and at merge.
* Separate scoped reviews can reach the lint threshold together. A blocked source change permits an independently authorized rule PR. CI detects stale and expired exemptions. LE and PE can verify and close the two deliveries independently.
* Every delivery route passes through `revalidate-approval` before handoff, including after owner approval. Two drift events leave the rework count unchanged. Two reviewer rejections of the same deficient proposal trigger deferral.
* At each configured expiry, an old decision needs renewal and expired observations need refreshing. A retry cannot extend either deadline. An external flag change inside the evidence window blocks a delegated deletion at merge.
* A documentation-only sync that edits the approved glossary loses grant eligibility. A multi-PR group requiring joint delivery and a medium-risk lint rule rated low by Verification also fail delegation. The author cannot issue a grant. A manual grooming review requires the human PE on each new head.
* With Graph delegation disabled or its migration missing, a fully verified candidate requires exact approval. If grooming checks cannot run on either path, the candidate stays blocked.
* The host warns the exemption owner seven days before expiry under the default settings. An unrelated PR gets a warning after expiry, a PR editing the still-violating occurrence fails, and a full scan records one cleanup item across retries.
* Default and zero-finding audits finish with a PE-reviewed report and no delivery writes. A run with all remedies deferred can finish. Resume one held batch without duplicating an already accepted handoff.
* A scoped audit detects a sync touching `docs/temporary-agent-snapshot.md` or introducing a dynamically discovered policy. Both lose delegation eligibility. An assisted successor rejects a missing or previous-head human receipt from manual grooming.
* A private cleanup with a valid maintenance contract reaches verification on supported hosts. Missing admission support holds the work. A public behavior change returns to product review.
* H-02 proceeds independently of H-03. A cross-repository group uses its highest member risk. A failure after the first merge stops later steps and exercises the recovery plan. An irreversible upgrade stays blocked even if a separate migration is authorized.
* A flag active only on days 10 through 18 defeats the original 30-day observation. A gap in history holds deletion. Three verified historical occurrences still count after approval expiry. A disputed rename cannot transfer an exemption without PE confirmation.
* Raising the lint threshold or extending external evidence validity needs independent PE and human approval. A high-risk change that outlasts its approval requires renewed review of the actual diff and a new human decision.

## Implementation status

Both workflows are registered and **off by default**. Every capability in the [release compatibility matrix](../shared/adlc/runtime/grooming-capabilities.mjs) remains `tested: false`. Only [explicit experimental activation](grooming-activation.md) is permitted. The host checks versions, scope, activation, prerequisites and expiry at use time. Follow the [release checklist](grooming-release.md) before changing a capability's release level.

### Shared definitions

| Part | Location | State |
| --- | --- | --- |
| `codebase-grooming@0.1.0` and `maintenance-change@0.1.0` graphs, start roles and decision rules | [grooming-graphs.mjs](../shared/adlc/grooming-graphs.mjs), [workflow mapping](../shared/workflows.json) | Registered. Existing workflow versions are unchanged. |
| `codebase-grooming` method for LE and PE | [skill](../shared/adlc/skills/codebase-grooming.md) | Registered. Reuses engineering principles, check execution, review handoff and sandboxed execution. |
| Settings, expiry, risk, return counting and independence | [grooming-policy.mjs](../shared/adlc/runtime/grooming-policy.mjs) | Implemented. |
| Artifact contracts, host routes and revalidation | [grooming-contracts.mjs](../shared/adlc/runtime/grooming-contracts.mjs) | Implemented. |
| Ledger, observation clock, recurrence counts, exemptions and architecture offers | [grooming-ledger.mjs](../shared/adlc/runtime/grooming-ledger.mjs) | Implemented as pure functions. |
| Handoff, PE review receipt, merge path, ordered delivery, maintenance contract and capability matrix | [grooming-delivery.mjs](../shared/adlc/runtime/grooming-delivery.mjs) | Shared checks implemented. Multi-PR delivery requires a trusted host observation of the group at each merge. |
| Host-neutral transition checks and ledger events | [grooming-transitions.mjs](../shared/adlc/runtime/grooming-transitions.mjs) | Called by both hosts. |

The graph models each host step as a decision whose outcome the host recomputes: `entry-route`, `prevention-route`, `intent-route`, `route-remedy`, `revalidate-approval` and `verify-maintenance`. The recording actor cannot choose a different outcome. PE review is split into `first-assessment`, which runs in a fresh execution without the LE self-review, and `review-report`, which reconciles both. Rework edges return to `confirm` or `revise-remedy` and keep the graph rework limits as an outer bound. The ledger counts per-item returns.

### Enforced on Portable

* `start` validates `grooming_request`, the default `audit-only` intent, settings, linked selections against the completed local report and offer starts against the ledger. A settings change needs a recorded independent PE decision. The local owner confirms the start whenever settings deviate from the defaults.
* `submit` and `decide` run the shared checks through [the domain hook](../runtime/grooming-host.mjs). These cover classification of every lead, proof shape, removal eligibility, coverage honesty, report and review digests, author independence, human requirements, recomputed host routes, per-batch approvals, owner briefs, revalidation and handoff completion.
* Each PE and owner approval must cite the digest of the exact approval subject computed by `approvalSubjectDigest`. The digest covers the reviewed report, the batch with its grouping and delivery plan, the pinned remedy revision and every member's finding or prevention proposal. A revised remedy or plan produces a new subject. The owner approves the same subject as the PE.
* The handoff document must also equal the approved delivery members, group ID, policy floor, LE and PE ratings and the audited protected input digest. A linked run uses the source run's inventory.
* After two counted rejections of one batch the PE can only defer or decline it. Drift, holds and expiry consume no attempt.
* `revalidate-approval` accepts only the facts the host derives. Decisions and their issue times come from the run, including the finding decision of a linked source run. The target, external evidence and comparisons come only from observations that a project evidence attestor signs for this checkpoint. A personal harness confirmation or a decider-supplied JSON value is not an observation, and the batch then holds. `grooming inspect` shows the subject digests and the derived facts.
* A linked run must load the source run's reviewed report, original report, PE disposition and reviewed prevention records unchanged.
* Repeated diagnostics of one occurrence produce one ledger record. A later returned or unresolved review never erases a verified confirmed occurrence; only a rejection marks it a false positive. `prevent-recurrence` must cite the ledger's own occurrence records.
* Decision bytes include the `grooming` payload. The owner or signer confirms the exact per-batch decisions.
* Status output withholds `le_self_review` until `pe_first_assessment` exists. `first-assessment` dispatches a fresh read-only execution.
* After each saved transition the runtime appends idempotent ledger events. With `architecture-grooming-offer` active, completing `architecture-improvement` creates one offer per project and run. Pending offers appear in `hook`, `status`, `next` and `decide` output until answered.
* Commands include `polyforge grooming capabilities`, `activation-template`, `offers`, `offer-answer`, `ledger`, `due`, `dispatch-due`, `lint-ci`, `record`, `pe-receipt`, `inspect`, `sync` and `check`. See [running](running.md#codebase-grooming).
* Each handed-off or pending unit carries the exact `grooming_handoff` document. `handoff` accepts it only if its origin, members, destination, effective risk, approval IDs and expiries, and revalidation decision equal the run's own records.
* An ordinary ADLC run that carries `grooming_handoff` is checked against the local source run and ledger at start and on every later mutation, which is the Portable resume path. The handoff must name this graph as destination. Its approvals must be recorded, unexpired, unrevoked and not superseded by a later decision for the batch. Its revalidation must have retained the batch. A stale approval blocks the run.
* The start records a `handoff-receipt` for the receiving run, including a `maintenance-change` run. Every PR the run names (`pr_head` or a submitted artifact with `repository` and `pullNumber`, such as `maintenance_candidate`) gets a `pr-binding` ledger event. A run for a bound PR without the matching handoff fails at start, at submission, at G5 and at `request-merge`. A `maintenance_admission_receipt` without its handoff is refused.
* [Admission evidence](grooming-observations.md) defaults to a fresh signed observation of callers, flags, recovery, independent identities and review isolation, bound to the exact handoff and receiving run. Only experimental activation together with explicit experimental assurance permits using the previous attested revalidation while it is fresh. G5 and merge checks continue to require separate observations.
* G5 `accept` and `request-merge` on grooming work use the exact path only. They require a human-owner G5 decision, an attestor-signed `groomingRevalidation` observation that retains the batch against the ledger's approvals and states `verificationRisk` for the exact head, no rise above the handed-off risk, and a signed `grooming_pe_review_receipt` for that head. Each step needs its own observation, signed for that checkpoint. `request-merge` never falls back to the claims stored on the G5 decision. Earlier revisions did fall back, but the ordinary merge-request attestation requirement hid the gap. `polyforge grooming pe-receipt` records a receipt only when a principal-engineer key from the trust file signed it and it binds the recorded handoff, subject and group revision. G5 verifies the signature again and checks independence from the PR author. A manual grooming origin needs a human key. The decision then passes through `groomingMergePath` with delegation disabled, so missing evidence, a new caller, a restored protection or a flag change blocks it.
* **Maintenance admission into verification@0.1.12.** A verification run that carries a maintenance `grooming_handoff` and `maintenance_admission_receipt` is admitted only when the receipt equals the one Portable rebuilds from the local `maintenance-change` run. The rebuild uses the handoff verified against the source run and ledger, the admitted contract digest, the PE admission decision and the exact candidate head and PR. The verification run's `pr_head` must be that candidate. Its scope must list every admitted acceptance ID and regression check, so QA must pass each one. Ordinary verification inputs still apply: product and technical contract pins with a signed start attestation, independent security and PE reviews, QA acceptance, supervisor reviews and the attested live PR at G5. A held or returned maintenance run admits nothing, and one admission feeds one verification run. `verify-maintenance` may record `verification-requested` only for an open local verification run carrying that exact receipt. G5 and `request-merge` wait for that record and repeat all checks on every transition.
* **Ordered delivery.** A multi-PR group merges only on an attestor-signed `group` observation in the same `groomingRevalidation`. `checkGroupMerge` requires the approved revision, plan, risk and stage order, the merged receipts with verified intermediate state of all earlier stages, and this head as the next stage. `nextGroupStep` requires `compatibilityCheck` and `rollbackRehearsal` for that stage. A missing or incomplete observation, an unknown prior merge result or an unrevalidated group blocks. A failure in a signed observation is appended once to the ledger as a `delivery` event of kind `group-failure` per member. It blocks that group revision even if later observations omit it. The error names the recovery order. Resuming needs a new group review and handoff revision through a linked grooming run. `polyforge grooming check --kind group` reports the next step.
* `grooming sync --run` also repairs the receipt and binding events of a downstream run.

### Host capabilities and limits

* **Maintenance delivery.** Portable supports `maintenance-admission` for verification@0.1.12 and 0.1.13. It separately supports `standalone-maintenance-admission` for signed Portable runs. `implement-maintenance` produces the admitted candidate, and verification accepts the host-rebuilt admission records. `createAdlcHostApi` reconstructs both receipts for a standalone change and checks the inventory and diff at Verification start, G5 and the merge request. A host missing any required observation method cannot admit standalone work.
* **Downstream enforcement on Graph.** Wired in `createAdlcHostApi` as described under [Graph host interface](#graph-host-interface). The receiving graph versions are unchanged. Hosts that offer no grooming services keep their previous behavior.
* **Limited merge delegation.** This stays disabled by default on both hosts. On Graph, `assessGroomingMerge` can return `delegated` only when the host enables `grooming-merge-delegation` with `migration041`, `branchSync`, `delegationOptIn` and `groomingChecksOnDelegatedPath`. The grant must bind the repository, PR, handoff ID and revision, and approved head. The host must observe a non-empty chain of syncs from that head to the current head. Each sync must be a clean two-parent merge of `main` with both protected inventories and at least one change. Every changed path must be canonical documentation that is proven disjoint from the PR and outside every protected input. Grant issue times and evidence times in the future are refused. Portable refuses delegation for grooming work. `polyforge grooming check --kind merge` reports the path without authorizing it.
* **CI and scheduling.** [Prevention evidence](grooming-prevention.md) follows each rule from proposal to an independent PE acceptance. Complete scans must cover every active verified rule. Configure a trusted scanner and use the [local queue or scheduler adapter](running.md#ci-checks-and-scheduled-follow-up) to dispatch due work.
* **Per-batch parallelism.** When any approved batch routes to revalidation, `route-remedy` records `revalidate`. Deliverable batches then proceed without waiting for the owner. The `handoff` step must record each high-risk batch still awaiting the owner as `held` with owner `human-owner`, and the batch resumes through a linked run. `owner-approval` runs in the same run only when every deliverable batch needs the owner. `polyforge grooming inspect` lists these batches as `awaitingOwner`.
* **Ordered delivery.** Multi-PR groups require exact approvals on both hosts. Portable has no observer of its own for merges in other repositories; it relies entirely on the evidence attestor's signed group observation. It cannot itself execute recovery or confirm a restored state. Atomic cross-repository merges are not supported.
* **Portable trust limits.** The operator answers offers locally. Tasks still record declared actors and sessions. Strict admission checks trusted keys and a signed isolation observation. Portable cannot independently observe local file access or query open PRs, flags or deployments. Keep the observer and signing keys separate from the delivery team.
* **Verification@0.1.12 on Portable.** The G5 and `request-merge` checks run in the Portable domain hook on real engine runs (see [Test evidence](#test-evidence)). Contract pins are signed claims in those tests; no published contract repository is checked out.

### Test evidence

[grooming-portable.test.mjs](../test/grooming-portable.test.mjs) drives the real Portable engine with signed decisions and the project ledger. It is part of `npm test` and `npm run test:portable`. It covers these scenarios from [Integration requirements](#integration-requirements).

* A default audit-only run with zero findings finishes with a PE-reviewed report and no delivery writes. An incomplete scan cannot report full coverage, and the PE cannot upgrade it.
* The PE's first review excludes the self-review. The author cannot dispose of the report, and an LE key cannot sign a PE decision. Manual grooming needs a human PE.
* Approvals bind the exact subject. A revised remedy needs a new approval. Every route passes through revalidation before handoff. Unobserved or decider-supplied facts cannot pass.
* A low-risk batch proceeds while a high-risk batch is held for the owner and resumes through a linked run. An agent cannot clear high risk in autonomous mode. Unproven or irreversible recovery returns to LE before owner routing.
* An expired approval reopens the remedy, a flag change on an unchanged SHA reopens the finding and stale evidence holds.
* A receiver records one receipt across retries, rejects another destination, a modified handoff, stale evidence, an expired approval and a superseded approval on resume. A bound PR cannot start without its handoff.
* G5 needs attested observations and a signed PE receipt for the exact head. Manual origins need a human receipt for every new head. Rising risk, a flag change or stale evidence blocks. Ordered groups block.
* Separate scoped reviews reach the lint threshold together. Duplicate diagnostics count once, invented occurrences are refused and a PE dismissal withdraws the proposal.
* Lint CI warns unrelated work about an expired exemption, blocks edited and new violations, requires removal of a stale exemption and records one cleanup item across retries. The owner is warned seven days before expiry.
* Both architecture outcomes offer grooming once. Answers are idempotent, a skipped offer leaves the next completion eligible and offer runs start only through `offer-answer`.
* The removal clock and settings authority cases in the requirements, and the two-rejection deferral.
* A private cleanup with a maintenance contract is admitted and stops on scope expansion. A host without `maintenance-admission` must hold it.

[grooming-verification.test.mjs](../test/grooming-verification.test.mjs) drives real `verification@0.1.12` runs on the Portable engine from start through modernize, security and PE review, QA, acceptance, `prepare-g5`, G5 and `request-merge`. Every decision is signed by its trust-file key, and every observation is signed by the evidence attestor for that checkpoint. It covers the following scenarios.

* Verification without grooming work reaches the merge request with only the ordinary claims and writes nothing to the ledger.
* A maintenance cleanup goes from `maintenance-change` through the rebuilt `maintenance_admission_receipt` to verification, G5 and `request-merge`. The test rejects a widened, forged or other-head receipt, a scope missing a regression check, the maintenance handoff without its receipt, the bound PR without its handoff, and a second verification for the same admission. G5 waits for `verify-maintenance` to name the run. A held maintenance run admits nothing.
* A standalone private cleanup uses both rebuilt admission records and empty contract pins through exact G5 and `request-merge`. The tests cover missing, incomplete and stale observations, discovered contracts, differences in the observed diff, scope expansion, behavior or contractual changes, a forged admission and a changed target.
* Local runs carrying product pins or both product and technical pins override a signed empty inventory. Temporary Git repositories exercise a committed contract index at the baseline and an index introduced at the PR head, even when the working tree no longer contains the file.
* G5 rejects an agent G5, a live head that differs from the run, a missing grooming observation, a flag change and rising risk. The merge request rejects a missing own observation, including when it carries no attestation, an observation for another head and a new caller. Ledger resync appends nothing new.
* Stale external evidence blocks G5. A remedy approval that expires after G5 blocks the merge request on resume.
* A manual grooming origin needs a human PE receipt for the exact head.
* An ordered group merges stage by stage on signed group observations. It blocks without a group observation, without group revalidation, without a rollback rehearsal, with an unknown prior merge, out of order and without verified intermediate state. An attested failure is recorded and keeps blocking after a clean observation.

[grooming-evidence.test.mjs](../test/grooming-evidence.test.mjs) checks the frozen reproduction revision, evidence for clean scans and continuity for named consumers and environments. A rescan cannot reuse an observation from before a new use or release a recorded protection without dated evidence.

[grooming-closure.test.mjs](../test/grooming-closure.test.mjs) exercises Portable standalone delivery and closure with signed test receipts. The merge provider is simulated.

The Graph repository tests the adapter with the real Core engine and isolated GitHub and evidence services. Its PostgreSQL tests exercise competing ledger writes, PR provenance, reminder retries and recovery after the run was written but its ledger link was interrupted. These checks do not exercise a production evidence provider, write a real merge or execute a recovery plan.

### Graph host interface

`createAdlcHostApi` routes both graphs through the shared checks. A Graph host must provide the following before it advertises the `codebase-grooming` capability.

| Interface | Contract |
| --- | --- |
| `services.groomingCapabilities()` | Declare support only, with `{ [capability]: { enabled, version } }`. Standalone admission requires a separate entry. Delegation also needs `migration041`, `branchSync`, `delegationOptIn` and `groomingChecksOnDelegatedPath`. |
| `services.groomingStandalone` | `observeContractInventory` observes the project at a specified commit. `recallContractInventory` retrieves the inventory the PE reviewed by its digest. `observeChange` binds the actual diff and contract impact to the admitted baseline and exact PR head. The host records the PE-approved inventory and implementation observation in the maintenance run. |
| `services.groomingActivation()` | Supply `{ host: { id, version, scopeId }, activation }` per the [activation protocol](grooming-activation.md). Without this service the shared API blocks grooming. Ordinary work remains available. |
| `services.groomingLedger.read({ projectId, repository })` | Returns `{ kind: 'grooming-ledger', version: 1, projectId, repository, revision, events }`. |
| `services.groomingLedger.append({ projectId, repository }, events, expectedRevision?)` | Appends transactionally. Treat an identical `eventId` as a no-op. Reject a reused `eventId` with different content and a stale `expectedRevision`. Before calling append, the adapter drops events already stored with the same body; a replay that differs only in `at` stays a no-op. Event IDs use the decision ID and attempt count from the persisted run, and `at` uses the recorded attempt time. |
| `services.groomingObservations({ run, batchIds, handoff?, purpose?, pr? })` | Returns `[{ batchId, facts }]` with the `assessRevalidation` fact shape. The host observes the facts itself, including fresh external evidence. `purpose` is `downstream-admission` or `merge` when called for a carried handoff, and `run` is then the source grooming run. Report `externalEvidence.flagChanged` when a flag changed. |
| `services.groomingPrBindings({ repository, pullNumber })` | Returns the `pr-binding` records for that PR across ledgers. Required whenever `grooming-remediation` is enabled. Runs whose PR is bound must carry the matching handoff. |
| `services.resolveGroomingPeReviewReceipt({ handoff, repository, pullNumber, headSha, runId })` | Returns the authenticated `grooming_pe_review_receipt` for the exact head, or nothing. The receipt binds `handoffId`, `handoffRevision`, `groomingRunId`, `subjectDigest`, `groupRevision`, reviewer identity, kind and roles, `executionId`, `evidenceRef` and `reviewedAt`. It is required at G5 `accept` and at `request-merge` for grooming work. |
| `services.observeProtectedInputs({ run, repository, pullNumber, headSha, grant })` | Delegated path only. Returns the observed sync chain as `[{ headBefore, headAfter, base, cleanTwoParentMerge, discoveryComplete, protectedBefore, protectedAfter, changes }]`. Each change has `status` (`added`, `modified`, `deleted` or `renamed`), `path` or `from` and `to`, and `overlapsPr`. |
| `services.verifyGroomingSettingsChange({ change, authority })` | Returns authenticated `{ pe: { id, kind, roles }, owner?: { id, kind: 'human' } }` decisions for a settings change. |
| `services.activeGroomingReviews({ projectId, repository })` | Lists open grooming runs as `{ runId, projectId, scope, nextAction }`. |
| Approval subject | `inspectGrooming({ runId, projectId, repository })` returns the reviewed report digest, selectable batches and a digest per selected, revised batch. The Graph company command `grooming-inspect` resolves the repository from the project. Both `approve-remedy` and `owner-approval` require the current `subjectDigest` from [grooming-contracts.mjs](../shared/adlc/runtime/grooming-contracts.mjs). Inspection grants no approval. |
| Revalidation decisions | Each `facts.decisions` row returned by `services.groomingObservations` for a retained batch must carry the `issuedAt` recorded on the PE or owner approval it names. New in this revision. |
| Ledger event types | `pe-review-receipt` is a new, additive event type. A ledger store that validates types must accept it. Existing event types are unchanged. |
| Core decisions | `decideNode` and `resolveHumanGate` persist the `grooming` JSON payload on the decision record. `listDecisions` returns it with `nodeId`, or node attempts carry `decisionId`. |
| Completion event | On a completed `architecture-improvement` run, call `recordArchitectureCompletion({ runId })`. Replays return the same offer. The operator prompt calls `answerGroomingOffer({ projectId, repository, offerId, answer, actor, start })` with an authenticated human actor. A starting answer needs `start`. The adapter first claims the offer as `starting` against the read revision, then starts the run, then records `started` with the real run ID. Retrying the same `answerId` resumes from the claim and reuses a run the ledger already links to the offer. A different answer during the claim gets `starting`. `startRun` accepts an offer source only while the offer is claimed and no run links to it. |
| Downstream runs | `startRun` for `request-triage`, `bug-fast-lane`, `architecture-improvement`, `technical-design`, `implementation` or `verification` with `grooming_handoff` requires `grooming-remediation` and `downstream-grooming-enforcement`. The handoff must equal the source run's unit record and match the ledger, and its approvals must be current. The starter must hold a destination start role, and a fresh observation must retain the batch. The adapter then records a `handoff-receipt` and a `pr-binding`. Each submission and decision repeats the handoff check. `validateRun` reports `grooming-handoff-invalid` for a stale handoff on recovery. G5 `accept` and `request-merge` run `groomingMergePath` with fresh observations and the receipt. A blocked result refuses the step, and effective high risk needs a human-owner G5. |
| Delegated G5 | Call `assessGroomingMerge({ runId, grant })` from the sync-grant path before the merge write. Use the grant only when it returns `delegated`; otherwise require exact G5. |
| Dispatch | Use `groomingVisibleArtifacts(run, nodeId)` to hide `le_self_review` and start `first-assessment` in a fresh context. |
| Capabilities and digest | Advertise `codebase-grooming` and, once the verification path above is wired, `maintenance-admission` for the graphs' `compatibility.requiredCapabilities`. Update the trusted ADLC adapter pin for the new `adlc@1.1.0` release digest. |

For ordered delivery, the merge observation row must include a host-resolved `group` with `groupId`, `groupRevision`, `groupPlanRef`, `groupRisk`, `groupRevalidated`, `priorMergeUnknown`, `failures`, `stages` and `receipts`. Stages must match the approved members and order. Bind the next stage to the repository, PR number, head SHA, compatibility check and rollback rehearsal. Supply receipts in stage order with the member ID, repository, PR number, group revision, merged status, merge SHA, positive intermediate verification and its evidence reference. Stop on missing evidence, an uncertain write or a failed stage.

Use exact approval when delegation prerequisites are missing. Missing mandatory grooming evidence blocks both paths. Concurrent offer answers rely on a revision check. The claim pins the operator, mode, scope, settings and baseline. A host can provide `start.launch(args)` to dispatch through its issue-bound start path. Preserve the supplied Core idempotency key `grooming-offer:<offerId>`. Retrying the same answer reuses the run and repairs its ledger link before recording success.
