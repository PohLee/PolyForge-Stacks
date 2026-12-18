# PolyForge approval and baseline drift review

Design and acceptance targets for Portable and Paperclip Graph. Reviewed the Stacks source at `5489397` and the Graph host at `cda598a`. For the implemented controls and their limits, see [running a verification](running.md#verification-when-main-moves) and the Graph host README. This review describes the original findings. Acceptance targets below are not a report of completed tests.

**Review verdict.** Deliver phases 1 through 4 as one coordinated release with a [single acceptance suite](#one-release-for-phases-1-through-4). The original sequence would have synchronized a branch and created new manual review requests before the system could honor a scoped decision. The release must support the entire path from observing drift to reconciling the final receipt. Examples below describe the proposed experience.

## What the owner should experience

Ask for a decision about an action and its consequences. Put Git object IDs and confirmation codes in the supporting record. A moving target branch should normally cause an automatic check, a scoped repair or a wait for engineering. A human request needs a concrete choice that remains after those steps.

**Example of an automatic update under an existing sync grant**

> Main changed while the order export fix was waiting. I synchronized the branch and reran the export tests, compatibility checks and independent review. The approved CSV format and rollback plan still hold. The merge worker will check the latest candidate again before it writes. No action is needed.

**Example of a decision**

> **Should the order export keep the old date column for one more release?**
>
> A new consumer on main still reads it. Removing it now would break that consumer. Your earlier approval covered an internal cleanup with unchanged output. Only the product owner can change the compatibility commitment.
>
> I recommend keeping both columns for one release. The old reader passed with both columns and failed with only the new one. The extra column requires a documented transition and a later removal review. Accepting authorizes that transition plan. Declining leaves the old export unchanged and pauses the removal. Neither choice authorizes a production deployment.

Use the actual available outcomes. A proposal to remove a column must be revised before asking for approval of a transition. Do not turn consent to one proposal into consent to another.

## Findings and priorities

1. **P0. An identifier can stand in for several different requests.** [Portable confirmation](../runtime/harness-confirmation.mjs) derives a 20-hex lookup code from the project, run and message. The proposal can also contain a Git commit, a contract digest, a QA revision and a checkpoint revision. [Personal claim handling](running.md#observed-claims-and-model-seats) bundles some external claims into a review and sends others as separate owner confirmations, even when an agent makes the decision. [Domain checks](../runtime/domain.mjs) cover starts, external evidence, publications, live PRs, independent reviews and merge receipts. Requiring an owner to attest a fact the system can verify creates unnecessary work.
2. **P0. Freshness failures cascade into new approval subjects.** In Graph, `src/host/implementation-github.mjs#getPullSnapshot` requires the current main commit as merge base and a complete diff. [Compatibility checks](../shared/adlc/runtime/technical-workflow.mjs) also compare the recorded base with the live target on applicable paths. Updating the PR branch can change its head. [G5 evidence](../shared/adlc/runtime/verification-evidence.mjs) binds the exact head and QA manifest, so a refreshed QA revision alone can also require fresh acceptance and merge evidence. An old receipt cannot authorize this new pair. Graph checks again in `src/host/implementation-merge.mjs`. A stale snapshot error alone does not arrange a repair.
3. **P0. Explanation coverage differs by path and release.** [Owner wording](../runtime/owner-language.mjs) already asks for consequences and keeps codes in details. [Risk briefs](../runtime/risk-brief.mjs) are enforced on selected new personal requests, including G5, verification exceptions and technical debt. Graph enables its brief on new issue-backed ADLC runs and checks escalation and document paths in `src/core/risk-brief.mjs`. Ordinary attestations, legacy checkpoints, signed flows, hook listings and recovery messages need the same intelligible summary. A role label alone cannot explain why automation was unavailable. The inspected global Portable 1.0.0 release lacks the two presentation modules in Stacks 1.2.1. The origin of any particular earlier prompt remains unverified.
4. **P1. Existing checks can narrow the work.** [Scoped baseline v2](../runtime/initial-contract-baseline.mjs) verifies the contract, dependency closure and shared inputs. An unrelated commit can pass with the original authorization intact. [Target drift](../runtime/status-drift.mjs) and Graph's `scripts/ticket-ledger.mjs` provide diagnostic path hints. [Continuity evidence](../shared/adlc/continuity/evidence.mjs) already handles dependency invalidation and conservative review selection. Its cross-SHA reuse is limited to eligible internal checks with matching fingerprints including the base. A clean path intersection alone cannot establish independence.
5. **P1. Technical staleness has several causes.** A changed run checkpoint can retire a pending [confirmation](../install/harness-hook.mjs) or a Graph card in `src/plugin/native-decisions.mjs` without any Git changes. A contract revision, a revoked role, an expired check and a changed PR head need different recovery paths. Graph's owner-only Pack recovery operation is a separate integrity control. Keep it separate from source refresh.

## Workflow inventory

Compared [the registry](../shared/workflows.json) with both [ADLC](../shared/adlc/index.mjs) and [Creative](../shared/adlc-creative-team/index.mjs) definitions. All 80 registered versions matched (53 ADLC and 27 Creative). The tables show the highest semantic version per name and the number of versions inspected. A running instance uses its pinned definition.

The three letters for each decision follow **manual, assisted, autonomous** in order. **H** means the decision rule requires a human. **A** means the declared role is eligible for agent handling under that rule. A branch may never run. Host checks, allowed modes, escalation, independence and current evidence can narrow eligibility. These are rule mappings, not predicted prompt counts.

Across 46 names and 68 direct decision nodes in their highest versions, 37, 19 and 12 workflows respectively have at least one direct H in those modes before admission filtering. The manual-only small-change pilot contributes a nominal assisted H. Separate task review rules also matter. In 21 current definitions, ordinary `review-disposition` requires human review in manual mode and permits qualified supervisors in assisted and autonomous modes. Specialized reviews have their own authority. Child runs, external claims, explicit holds, conflicts, takeovers and rework limits can introduce additional interactions.

### ADLC

| Workflow and version | Versions | Direct decision nodes and authority | Proposed response to changed inputs |
|---|---:|---|---|
| `request-triage` 0.2.2 | 1 | triage-disposition, admission-route **HAA**<br>g1 **HHH** | Refresh duplicate and admission evidence. Preserve the owner's backlog choice unless the item or commitment changes. |
| `product-discovery` 0.2.3 | 1 | discovery-gate, g1 **HHH**<br>admission-route **HAA** | Recheck affected research and options. Separate product direction from permission to enter the backlog. |
| `implementation` 0.2.0 | 9 | spike-readiness-route, spike-route, spike-result, ticket-route, amendment, schedule-gate **AAA**<br>implementation-gate **HHA** | Refresh capabilities, spike assumptions, affected tickets and dependents. Rebuild integration and PR review on a new head. Keep the approved scope unless behavior or risk changes. |
| `verification` 0.1.12 | 6 | modernize-route, review-route, acceptance-gate **AAA**<br>verification-exception **HHH**<br>g5 **HAA** | Synchronize the candidate. Recompute compatibility, independent reviews, QA, exceptions and merge eligibility. Reissue exact candidate records under current authority. |
| `small-change` 0.2.1 | 1 | pilot-acceptance **HHA** | Reinspect the admitted base, paths, reproduction, check and single-commit rollback. Route outside the pilot if eligibility fails. Manual only. |
| `release-process` 0.1.0 | 1 | release-start **HHH** | Repeat preflight for the exact release artifact, environment, rollout and recovery plan. A different candidate requires its own release decision. |
| `release-observation` 0.1.0 | 1 | release-outcome **HHH** | Bind to actual deployment, time window and health signals. Preserve the recovery decision boundary. |
| `production-monitoring` 0.1.0 | 1 | monitoring-disposition **HAA** | Refresh stale telemetry and deployed identity. A new commit alone says nothing about production health. |
| `requirements-baseline` 0.1.4 | 4 | scope-route **HAA**<br>requirements-gate **HHH**<br>product-council-route **AAA** | Refresh changed requirements, acceptance criteria, interaction evidence and publication manifest. Preserve other contracts. |
| `product-experiment` 0.1.0 | 1 | experiment-gate **HHH** | Recheck hypothesis, budget, consent and results. Reopen the product choice on material changes. |
| `competitive-watch` 0.1.0 | 1 | watch-route **HAA** | Refresh source snapshots. Escalate changed prioritization through the admission route. |
| `system-architecture` 0.1.1 | 1 | architecture-gate **HHA** | Reassess changed interfaces, dependencies, architecture constraints and accepted trade-offs. |
| `code-delivery` 0.1.1 | 2 | No direct decision | Verify the exact merged head, reviews, checks and receipt. Report a missing receipt as reconciliation work. |
| `technical-design` 0.1.10 | 11 | egm-route, g4 **AAA** | Revalidate product pins, scope, interfaces, rollout and recovery. Rebuild the publication manifest. Route technical approval to engineering. |
| `design-drift` 0.1.0 | 1 | drift-gate **HAA** | Recompare only affected product, visual, technical and code versions, including shared tokens and behavior. |
| `system-architecture-workflow` 1.0.1 | 1 | architecture-gate **HHA** | Use the architecture decision for the bound workflow input and actual result. |
| `code-delivery-workflow` 1.0.0 | 1 | delivery-gate **HHA** | Refresh the PR evidence and distinguish readiness from an observed merge. |
| `architecture-review-composed` 1.0.14 | 2 | No direct decision | Follow the bound child's exact result and authority. Avoid a second question for the same child decision. |
| `external-intel-rerank` 0.1.0 | 1 | rerank-route, admission-route **HAA**<br>g1 **HHH** | Refresh relevant signals and ranking. Reopen commitment only if its subject changed. |
| `bug-fast-lane` 0.1.1 | 2 | bug-triage-route, defect-route **AAA**<br>classify-implementation **HAA**<br>implementation-gate **HHA** | Reproduce on the new base. Keep frozen tests intact, rerun the fix and integration reviews. Return behavior changes to product. |
| `architecture-improvement` 0.1.0 | 1 | authorize-tech-debt **AAA** | Recheck the debt evidence, cost and alternatives. Route prioritization to the CTO and explain any owner escalation. |
| `retro-correct` 0.1.1 | 2 | retro-route **AAA**<br>retro-governance **HHH** | Recheck attribution and the correction diff. Keep governance changes owner-controlled. |
| `implementation-continue` 0.1.0 | 1 | ticket-route, amendment **AAA**<br>implementation-gate **HHA** | Verify the preceding checkpoint, dependencies, outstanding tickets, writer and authority. Resume only eligible work. |

### Creative

| Workflow and version | Versions | Direct decision nodes and authority | Proposed response to changed inputs |
|---|---:|---|---|
| `creative-intake` 0.1.1 | 1 | route-work **HAA** | Recheck changed brief, route and missing inputs. |
| `brand-foundation` 0.1.0 | 1 | brand-evidence-disposition **HAA**<br>brand-disposition **HHH** | Refresh evidence separately from choosing the brand direction. |
| `concept-sprint` 0.1.0 | 1 | choose-count, set-status **HAA** | Recheck scope and completeness of the rendered set. Generation does not select a concept. |
| `concept-to-web-design` 0.1.0 | 1 | web-design-disposition **HAA** | Revalidate the selected concept, brand inputs and affected web designs. |
| `saas-feature-design` 0.1.0 | 1 | saas-disposition **HAA** | Revalidate UX, product constraints and relevant design versions. |
| `design-system-evolution` 0.1.0 | 1 | system-disposition **HAA** | Reassess token and component consumers, compatibility and migrations. |
| `design-assurance` 0.1.0 | 1 | assurance-disposition **HAA** | Renew the independent visual and behavior checks against the actual reviewed subject. |
| `brand-campaign-assets` 0.1.0 | 1 | campaign-disposition **HAA** | Recheck changed claims, brand inputs and target channels. |
| `minor-ui-change` 0.1.0 | 1 | minor-disposition **HAA** | Recheck narrow change eligibility and affected states. Route behavior changes to product. |
| `product-design-discovery` 0.1.0 | 1 | promote-directions **HAA** | Revalidate research and promoted direction before dependent design work. |
| `ui-candidate-sprint` 0.1.0 | 1 | select-candidate-directions, candidate-disposition **HAA** | Recheck selected directions and the resulting candidate set separately. |
| `ui-prototype-experiment` 0.1.0 | 1 | prototype-route, select-final-ui **HAA** | Recheck the experiment and the exact selected finalist. Never retarget an earlier selection. |
| `brand-architecture-naming` 0.1.0 | 1 | naming-disposition **HAA** | Refresh naming evidence, scope and constraints before promoting a shortlist. |
| `logo-concept-design` 0.1.0 | 1 | logo-concept-disposition **HAA** | Review the actual logo candidates and changed brief. |
| `brand-identity-kit` 0.1.0 | 1 | identity-kit-disposition **HAA** | Recheck the exact kit and independent review. Keep adoption separate. |
| `brand-asset-adoption` 0.1.0 | 1 | adopt-brand-assets **HHH** | Require authorization for the exact kit and prior baseline being replaced. |
| `brand-guidelines` 0.1.0 | 1 | No direct decision | Refresh affected guideline inputs and review evidence. |
| `brand-packaging-brief` 0.1.0 | 1 | No direct decision | Refresh affected packaging inputs and review evidence. |
| `brand-rollout-plan` 0.1.0 | 1 | No direct decision | Refresh affected rollout plans and target channels. |
| `brand-foundation-contract` 1.0.0 | 1 | accept-brand-foundation **HHH** | Recheck the specific foundation contract before acceptance. |
| `brand-foundation-composed` 1.0.7 | 1 | No direct decision | Propagate the bound child decision once. |
| `pre-g2-interaction` 0.1.0 | 1 | No direct decision | Refresh interaction evidence consumed by requirements acceptance. |
| `g3-visual-contract` 0.1.4 | 5 | g3 **HAA** | Revalidate the exact visual audit, system scope and behavior. Check the host's automation ceiling before publication. |

### Exceptions and additional entry points

- Verification 0.1.7 has acceptance only. G5 appears in 0.1.8 with a hosted human gate. Hosted automated merge assessment starts at 0.1.9, independent review at 0.1.10 and compatibility assessment at 0.1.11. Code delivery 0.1.0 has a disposition gate that 0.1.1 omits. The workflow wrapper retains its own gate.
- Implementation 0.1.7 includes shape and readiness decisions. Later versions add spike routing, receipts, readiness and scheduling in stages. The scoped local baseline entry is version-limited in [the engine](../runtime/engine.mjs). Do not infer support from version ordering. Requirements 0.1.1 lacks scope routing. Technical design 0.1.0 uses the older acceptance gate and some later versions include clarification. Visual contract 0.1.0 has mandatory human approval.
- [Portable PR Juries](../runtime/code-council.mjs) is a derived PR-only graph outside the registry. An explicit request to start it grants review and publication under its existing rules. A new head needs fresh reviewer selection. It grants no merge rights. Preserve the separate start requirement for opt-in reviews.
- Initial imports, signed contract revisions, model seat evidence, scheduler enablement, writer transfer, permissions and runtime recovery are cross-cutting. Preserve signatures, ownership and exact subject checks. A new commit cannot renew a revoked grant or unfreeze a run.
- The separate `codebase-grooming` proposal is outside these counts. Record the original observation, reassess callers, flags, external use and rollback on the current tree, and cancel a deletion if a new caller appears. An unrelated commit does not reset the observation period.

## Proposed decision and recovery contract

### Separate authority, observations and execution

| Record | Bound to | On change |
|---|---|---|
| Owner or role decision | Project, repository, action, target, user-visible outcome, permitted changes, exclusions, contracts, risk limits, recovery plan, conditions, identity and expiry | Preserve the original decision and evidence. Reopen only the affected choice if its material terms change or authority lapses. |
| Validation | Original and current base, head, integrated tree, input and dependency digests, current policy, test environment, checks and independent reviewers | Invalidate affected evidence transitively. Rebuild mandatory candidate checks. Record differences and reasons. |
| Execution authorization | Exact current candidate, manifest, validation record, operation, authorized actor and applicable policy | Issue a fresh record under current authority. Reject stale subjects and duplicate effects. Keep the prior record in history. |

Preserving a plan decision grants no implicit permission to merge, publish, deploy, waive a check or alter production. Under existing rules an exact-version human decision stays exact. To avoid repeated owner prompts after harmless syncs, introduce an **explicit optional bounded authorization** for eligible new runs. Explain it at the first decision, with a single action, PR, target, expiration, risk ceiling, revocation and exclusions. Permit only proven base synchronization with an unchanged proposed change, unchanged behavior and passing fresh checks. A trusted host may then issue a linked execution record for the current candidate under that policy. Never sign as the owner or rewrite the old subject.

Default to exact authorization for mandatory human gates, risk exceptions, breaking changes, governance, destructive operations and releases. Preserve explicit declines and holds. An actual code repair can remain in the approved implementation scope yet still require new merge authority. Changing a manual-only gate to permit delegation requires a separately approved policy and version. No migration of prior consent.

### Automatic response to main advancing

1. **Observe and coalesce.** Check on relevant target updates, resume, handoff, before asking and immediately before a side effect. Portable checks on the next invocation without requiring a daemon. Graph can also react to repository events. Collapse bursts to the newest target for each repository, PR and action. Record the old and new base separately from the PR head and approved contract version.
2. **Establish impact.** Compare target changes since the last validated base, candidate changes since the last reviewed head and the prospective integrated result. Verify ancestry and complete diffs including renames, deletions and generated sources. Follow callers, schemas, public exports, configuration, feature flags, lockfiles, build tools, shared checks, policy, migration state and recovery dependencies. Use contract and ticket declarations as starting points. Missing ancestry, incomplete diffs or unresolved dynamic consumers require fresh analysis and full applicable checks. Never label an unknown impact harmless.
3. **Synchronize safely.** Use a disposable integration checkout and the authorized PR update path. Preserve uncommitted work and other authors' changes. Never force-push. Only the final authorized merge service can advance main. With the current Graph adapter, a speculative merge alone cannot satisfy its ancestry requirement. Synchronize the actual PR branch if authorized, read back its new head and verify that candidate. If an update cannot be published, keep local results provisional and report the specific missing capability to the operator.
4. **Repair within scope.** Route mechanical integration issues and reproducible regressions to the assigned engineer. Capture the failing case, apply the smallest reversible change and rerun it with affected tests. Preserve frozen tests and acceptance criteria. Never silence checks or broaden permissions. Escalate ambiguous conflicts to PE, product behavior to the product authority and new high-risk trade-offs to the designated owner. Stop obsolete work, such as removal of a now-used method. A broken main unrelated to the request belongs to its owning team.
5. **Refresh evidence.** Rebuild affected prerequisites and downstream results. On a new head rerun required Modernize, independent review, QA, CI and risk assessment as applicable. A new QA manifest requires new evidence for the current acceptance and merge subjects even on the same head. Use fresh, independently sourced attestations for observed facts. A personal harness without a trusted observer must disclose the fact it cannot verify and how to obtain it. Never allow an author to attest their own independence.
6. **Reconcile decisions.** Compare the new result with the approved terms and actual authority. A policy-permitted engineering decision returns to its assigned role. Do not page the owner for missing tests or a normal sync. If a human-only decision remains, show the exact change since the last decision, why it cannot be delegated, and the effect of each choice. For immutable inputs use a linked successor run where allowed. Leave old checkpoints untouched.
7. **Commit once.** Serialize the final integration window per target branch. Re-read live base, head, pins, approvals, checks and permissions under a writer lease and use a conditional write. A lost race discards the stale execution attempt and queues the newest target. Reconcile unknown remote outcomes by receipt before retry. Keep a durable identity for the logical operation across validation generations and a separate key for each attempt. Stop superseded work and retain late results only for audit and remote reconciliation.

Proposed starting limits are two automatic repair attempts per distinct failure and one active refresh per PR. New target commits supersede stale work without consuming the repair budget. After repeated races, queue by age with a short serialized final check and backoff. Escalate starvation to the integration owner with the blocker and a resume condition. Avoid a cycle of identical approval prompts. Unrelated tickets keep running.

### When an owner request is justified

For every prompt, supply a short summary in the owner's language and a separate exact technical record. Include the requested action, affected users or data, why this person is required under the applicable rule, the delta from the last decision, checks completed and missing, residual risk, recovery, recommendation, alternatives, and the effects and limits of both acceptance and refusal. Link the specific diff, evidence and previous decision. Put IDs, full SHAs, run version, confirmation code and exact signed payload in details. Show a short notice for automatic work without response buttons.

Use distinct messages for a required business choice, a mandatory manual review, a policy exception, missing factual evidence and a blocked engineering task. Only the first three normally require a verdict. A missing fact needs a source or a specifically authorized attestation. Do not ask a human to guess whether CI passed. An agent cannot waive missing proof by labelling it low risk.

For example, Graph G5 requires an owner in manual mode. An independent CTO agent may qualify in assisted mode for low risk and in autonomous mode under the configured ceiling, evidence and exclusion checks. Show the actual reason when routing to the owner, such as a manual rule or excluded migration. If an eligible reviewer, fresh check or valid project configuration is missing, attempt to restore it before raising a decision. A G5 approval authorizes a merge request. Only a verified receipt establishes completion.

Refresh a pending card before display and before applying a reply. If its subject changed, retire that card and reject a late answer. Carry forward only an existing, valid authorization with explicit coverage. Group related requests for reading while keeping each choice separate. Honor comments as comments. Apply the same projection to Portable chat, hooks, confirmation lists and signed previews, and Graph documents, native decisions, UI, conflict and recovery views.

## One release for phases 1 through 4

### Findings confirmed during independent review

| Observed behavior | Release requirement |
|---|---|
| [Verification](../shared/adlc/target-technical-graphs.mjs) starts a new run after the head changes. Changing only the base in a compatibility probe caused the current check to reject the saved report. | Coalesce target events before synchronizing. Automatically start a linked verification run, preserving the decision on the plan. Avoid repeating the same owner request at every downstream checkpoint. |
| [Stacks verification predicates](../shared/adlc/runtime/verification-evidence.mjs) and Graph `src/host/verification-policy.mjs` both require independent review and compatibility for 0.1.12. A synthetic 0.1.13 returned false for both in Stacks and true for both in Graph. | Resolve requirements from the pinned, trusted definition and host minimums. Reject an unknown or unsupported combination at admission. Test dispatch, submission, recovery and merge before registering a new version. |
| [Portable risk lists](../runtime/risk-brief.mjs) selected both medium and normal tickets. Graph `src/core/risk-brief.mjs` selected only normal in the same two-ticket example. | Share the tier interpretation and verify the full set of IDs in both hosts. A missing item cannot be covered by a batch reply. |
| Graph `src/plugin/adlc-implementation.mjs` rejects scheduled candidates and continuations on the legacy merge path. [Wave promotion](../shared/adlc/scheduling/waves.mjs) explicitly excludes the default branch. | Require a supported path for scheduled deliveries. Derive [candidate obligations](../shared/adlc/scheduling/candidate-obligations.mjs) from the approved plan and durable ancestry, including three independent blind execution identities, ticket coverage, coupled groups, full regression and receipts. Recheck against the final candidate. Keep the legacy refusal for absent proof. |
| Graph already has a durable merge request table and an internal promotion queue. Its Git adapter serializes per process. The worker groups many failures under `verification-failed`. | Add typed recovery reasons, persistent claims, fencing and a branch update adapter. Keep internal wave promotion separate from final merge admission. A repeated attempt on an obsolete request cannot fix its inputs. |

### Shared behavior and ownership

**One decision function.** The shared pack compares the approved subject, current observations, candidate and authority. It returns one disposition, the next responsible role, affected evidence IDs, reason, and a human-readable difference. Both hosts must produce the same result for identical verified inputs. Check refusal, revocation, stops, ownership and unknown remote effects first. Never infer a grant from a matching hash.

| Disposition | Next action | Owner interaction |
|---|---|---|
| Current | Recheck execution conditions and continue | None if already authorized |
| Refresh evidence | Collect missing facts, rerun affected checks or request independent review | Explain any missing source to its operator |
| Replace candidate | Synchronize or repair under existing write permissions and open a successor | Report progress |
| Reopen decision | Route a changed commitment, exceeded risk limit or required exact approval to its authority | Show one actionable difference and available choices |
| Hold or reconcile | Respect an existing stop or determine the outcome of a prior write | No repeated approval request |

**Phase 1. Explain the real decision.** Render the same structured subject, choice, consequences and proof references in Portable prompts, confirmation lists, hooks, signed previews and Graph cards, documents and recovery views. Include a reason derived from the applied policy and the exact missing permission. Keep the proposal digest and exact action linked to what the person saw. Reject an incomplete explanation before creating the request. Treat a stale reply as historical. A pure status update has no approval buttons.

**Phase 2. Prove facts in the host.** Portable reads committed files, ancestry and locks using its Git adapter. A configured read-only repository adapter verifies live PR, branch, CI and merge facts. Graph uses its authenticated repository and execution services. Bind each observation to its source, subject, capture time, expiry and verifier version. The runtime rechecks these facts on use. A trusted execution registry or independent attestor must establish review independence. A Git read cannot establish it. Signed mode retains authenticated attestations. Personal mode gains a versioned host-observation path for supported facts. Missing credentials, incomplete comparisons including the current 300-file cutoff, or unsupported sources route to evidence collection or a named operator. No agent-supplied boolean replaces a verified fact. A human choice about a contract stays separate from checking its bytes.

**Phase 3. Keep the actual PR head as the verification subject.** The existing merge path requires the current base to be an ancestor of the head. Keep that invariant. A speculative merge is useful for triage only. A trusted branch writer must first verify the expected old head, repository, branch rights and target. For a pure sync, require the observed result to match a deterministic clean integration of the last authorized head and new main, with the expected parents and no additional edits. Verify the ancestry and complete change set back to the original authorized candidate on every refresh. A concurrent head edit, ambiguous merge, changed dependencies or unknown impact loses sync-only eligibility. Repairs require their own change record, tests and review.

Persist one refresh generation per project, repository, PR and operation. Coalesce updates, claim a generation under a leased writer, and read back the actual head. For immutable inputs create one successor keyed by predecessor, new head, target base and scope digest. Preserve parent lineage, approved plan, frozen tests, role constraints and pending effect receipts. Never copy final reviews, QA passes, exceptions or G5 verdicts. Retire old pending cards and stop obsolete generations from executing. A same-head QA revision refreshes the dependent gates without changing the plan. Portable resumes at its next invocation. Graph persists the job and resumes it through the worker. Both must reconcile a lost branch-update response before starting another update.

Serialize final writes by repository and branch across workers. Keep a stable logical merge identity across successors and separate per-generation validation keys. Use the existing Graph receipt reconciliation and non-forced update protections. A local lock or a non-forced write alone cannot prove an exact expected base. Require authoritative conditional execution or a protected integration service that enforces the expected refs. If the provider cannot enforce the required operation, withhold automatic execution and explain the specific capability. Keep the existing main-only GitHub scope until a different target is explicitly supported.

**Phase 4. Make the authorization usable across a verified sync.** Provide a separate, optional one-merge grant for new low-risk runs under a supported policy. Present the owner with the exact-only option and the scoped option before the initial choice. In personal mode the owner explicitly confirms the full grant through its dedicated proposal. In signed mode an authorized human signs the canonical grant. Graph records the authenticated owner and immutable terms. Keep the original checkpoint receipt as evidence of issuance. Persist the grant separately and resolve it by ID, including across successor runs. A legacy approval, an agent verdict or an ordinary reply cannot create this grant.

| Proposed record | Required fields and checks |
|---|---|
| Grant | Issuer, authority proof, project, repository, PR, target, allowed action, original head and base, plan and contract digests, behavior and rollback limits, exclusions, covered gate IDs and allowed roles, risk ceiling, policy version, issuance, expiry, revocation, one-use operation ID |
| Validation | Predecessor, generation, live base, head, integrated tree, clean-sync proof, dependency and environment fingerprints, independent review references, current QA manifest, all mandatory checks, risk result, observation expiry |
| Execution | Grant or current exact decision ID, fresh validation digest, specific head and manifest, trusted executor, writer epoch, idempotency key, attempt state and authoritative receipt |

After a clean sync with unchanged terms, a new policy may admit a fresh execution authorization referencing the grant. Check remaining uses, role, expiry, revocation, exact candidate and all current evidence at reservation and immediately before writing. An uncertain write keeps the reservation pending. Consume it once on a confirmed effect. A failed attempt can release it only after authoritative non-execution. An unrelated replacement QA manifest alone cannot extend a grant. A substantive repair, policy change, new exception, missing proof or changed contract requires fresh eligibility assessment. Route to the authorized agent if permitted, otherwise present the concrete remaining decision. Preserve every mandatory human gate and all `neverAutoMerge` exclusions. An opt-in policy must explicitly cover each eligible repeated manual review. Uncovered reviews retain their original authority.

**Example of the initial choice**

> **May the system merge the order export fix after routine main updates?**
>
> This project requires your permission to merge. The proposed change preserves the CSV format. The independent checks passed. You can authorize this exact version only, or allow one merge of this PR within 24 hours after clean branch updates. Under the second option the assigned independent reviewers and tests must pass again on the updated code. A code repair, changed export format, new risk or lost rollback protection ends that permission. You can revoke it before execution. Neither option authorizes a release. Declining keeps the PR open.

The 24-hour limit is illustrative. Render the actual expiry, approved review delegation and exact exclusions. With a two-button harness, select the scope first without recording consent, then display and confirm one complete proposal. Offer a scoped choice only when every necessary authority and capability can be checked. If a mandatory manual review remains, name it before the choice.

### Packaging and acceptance

Build the shared policy, definitions, Portable runtime and conformance fixtures together. Pin the compatible pack and adapter digest in Graph, migrate durable job and grant storage, then enable the new capability only after both hosts pass the same fixtures. A mixed deployment must keep existing rules or reject an unsupported new run. Keep existing runs on their original definitions. Compare impact classifications against full checks in replay and during initial use. Retain all mandatory checks even when impact classification predicts no effect. Ship the four capabilities together without silently enabling delegation for existing projects. Rollback stops new grants and writes, reconciles outstanding attempts and preserves the audit history.

**Release gate.** On both hosts, replay ten unrelated main updates after one explicit eligible grant. Require zero repeat owner requests for covered reviews, evidence and G5, fresh candidate-bound verification, and one confirmed merge. Count all prompts, including attestations and successor starts. Run an exact-only manual control and require the appropriate fresh owner decision on a changed subject. Run the same scenario for scheduled and ordinary delivery, including cross-worker contention in PostgreSQL. Unsupported observers must produce an actionable evidence blocker without a misleading approval. No release passes on unit tests alone.

**Regression cases for both hosts**

- Main advances ten times during a review. Only the latest eligible candidate reaches execution. No repeated request to approve the plan.
- A new caller, changed schema, indirect dependency or flag alters the original assumption. Relevant work pauses, independent tickets proceed and the responsible role sees the exact delta.
- A mechanical conflict is fixed within scope. Tests and independent review run again. A semantic conflict, changed rollback or increased risk cannot be silently accepted.
- The same head receives a new QA manifest. Old acceptance cannot authorize the new manifest. A new head never inherits previous check results as fresh results.
- A stale reply arrives after a checkpoint change, a reviewer loses authority, or the owner declines. No stale operation executes.
- Two workers refresh at once, main advances during final checks, or the merge response is lost. Exactly one verified effect is recorded.
- A selected design changes, release target changes or observation window expires. Only the corresponding decision or evidence is reopened. An unrelated Git update leaves these subjects alone.

Measure repeated prompts per unchanged decision, time to recover after main advances, false unaffected classifications, failed repairs, queue age, stale replies rejected and duplicate effects. Any unauthorized execution or missed material impact disables automatic carry-forward pending review.

**Review evidence.** The initial review ran 30 Stacks tests for owner wording, risk briefs, scoped contract baselines, verification evidence and small-change admission, plus 31 Graph tests for owner wording, risk briefs and implementation merge. The follow-up ran 23 Stacks tests for harness authority, continuity decisions and evidence, plus 138 Graph tests for scheduling admission, implementation, confirmation gates and merge discovery with an isolated PostgreSQL 18 instance. All passed. Probes separately reproduced the version mismatch, ticket tier discrepancy and stale compatibility report rejection described above. These tests establish current behavior. The proposed recovery loop and authorization policy still require implementation and end-to-end tests.
