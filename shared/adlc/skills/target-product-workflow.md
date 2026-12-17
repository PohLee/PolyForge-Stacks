# Product workflow

Grill one answerable dependency layer per round. Answer factual questions from cited evidence. Send unsourced questions to humans and leave technical details as open PE questions. Batch suggested answers with at most five human questions per item across all rounds. Track item, question version, sent time and reminder receipts. Paperclip routines deliver one reminder at 24h and 48h while unresolved. At 72h route unresolved product direction to needs-info. Carry other unanswered questions into PRD Assumptions with their suggested answers. Archive late answers against the original item and question version. If they change a commitment, open a revision for G2 and preserve the version under review. Record agreed terms in GLOSSARY.md and decisions in a product ADR.

Route research through autonomous-investigation when evidence is insufficient. Confirmed requests can enter directly. Preserve feedback verbatim and check the approved behavior. A violation is a bug candidate. A usability complaint is a Signal. Apply G1 human confirmation to new high-cost epics from every entry before writing. In manual mode also obtain human confirmation for research and feedback conclusions. In assisted and full-auto modes CPO handles those conclusions when no human escalation is required.

Small-scope spec template applies if at most one module changes, with no new entity, migration or UI component, and the change is reversible. Use sections for problem, users, outcome and metric, scope, non-goals, requirements, state and interaction, Assumptions, and stable BDD scenario IDs. For large scope, pin a rubric of 3-6 strings. Two independent authors submit anonymous draft text. Remove bylines and other identifying marks.

G2 selects the first feasible combination in this order. Each seat uses a different actor and execution.

| Tier | Authors | Judges |
| --- | --- | --- |
| P1 | A, B | C |
| P2 | A, B | A, B in separate blind reviews |
| P3 | A, A | B |
| P4 | A, B | A or B |
| P5 | A, A | A |
| P6 | Insufficient independent seats | Pause for human intervention |

Letters represent model vendors. Every same-vendor pair needs different model IDs and distinct canonical families or known versions. Completed authors remain pinned. Once the first P2 judge submits, the second ballot is required.

Give each judge only the anonymous left and right draft texts and the rubric, in a fresh context. Never share the checkpoint, dispatch log, authors or peer opinions. Submit left and right with integer scores (0-10 per item) and feedback. The host combines scores by draft, preserving both opinions. PM resolves ties, records disagreements and owns the final draft.

## Evidence and council for requirements-baseline 0.1.4

Use pstack how to observe the affected behavior in the current application, tests or source. Use why to trace protected behavior to its introducing PR, commit, ADR or product decision. Mark inference and missing history. For a new feature cite discovery evidence and state the untested assumptions. When a technical choice affects the user experience, ask PE to compare the feasible options before PM settles the observable commitment. For an epic spanning sessions, use Matt wayfinder to track each unresolved decision with its owner, dependencies, evidence and outcome; link resolved decisions to the PRD.

After discovery and Grill, use Matt to-spec to synthesize confirmed material. Write the user problem, outcome, non-goals, observable stories and acceptance scenarios using the domain glossary. Apply technical-writing to both documents. Use the same term for the same behavior, give each BDD scenario a stable ID and describe an observable result. PE owns the technical test seams at G4.

PM submits the usual requirements draft and a versioned `product_spec_basis`. Set `changeType` to `existing` or `new`, cite `sourceRefs`, and record `behaviors`. Each row has `commitment`, `bddIds`, `rationale` and `rationaleStatus` (documented, inferred or unknown). Cite `rationaleRefs` for documented reasons and inferences. For existing behavior also give `currentBehavior` and `observationRefs`. Pin the exact issue document `deliverables` as key, revisionId and SHA-256 digest, including the applicable Creative handoff.

The product council runs on the PM's completed PRD and BDD for every scope. PO reviews user value, the internal analyst reviews observable behavior and the external analyst challenges assumptions and evidence. Each reads the same frozen revisions independently. Each submits its own uniquely identified `product_council_opinion` with `basisRef: {id, version}`, exact `deliverables`, `verdict` (pass or rework), `rationale`, `evidenceRefs` and `findings`. Give each finding an id, severity (blocking or advisory), finding and sourceRef. A blocking finding requires rework. Prefer a complete distinct-vendor assignment across all eligible seats. Only when none exists, maximize vendor diversity and require a different verified model family or version for each same-vendor pair. Record the fallback reason. Aliases, effort settings and role changes do not establish independence. Stop if proof is missing. The host binds vendor, model, agent and execution. Missing seats or execution provenance leave the review incomplete.

CPO routes all three passing opinions to EGM. A blocking opinion sends the complete packet back to PM. On a revised draft all three seats review the new revision. EGM records findings against the unchanged candidate; requested edits return through the G2 rework path. CPO includes all three councilRefs (nodeId, id, version) in the approval manifest. Human G2 approval and the contract publication receipt retain their existing authority.

EGM uses feature scope. PM authors with Project Memory. Goldfish reviews in a fresh context under the same vendor-first policy and reads only PRD, BDD, interactions, glossary, related decisions and backlog report.

| Dimension | Small | Large |
| --- | --- | --- |
| Naive reader checks goals, scope and non-goals | Required | Required |
| BDD observability, automation and criteria coverage | Required | Required |
| Product value, YAGNI, OKR and prior decisions | | Required |
| UX empty, error, loading, permission and undo states | | Required |
| Compliance jurisdiction, effective date and official source | If relevant | If relevant |

Every finding receives CONTEST with evidence in the reading packet, ESCALATE for evidence outside it, PROPOSE FIX, or DECLINE with rationale. No successful reviewer attempt means not-run. Small needs one clean round within two rounds. Large needs two consecutive clean rounds within five. Clean requires all applicable reviewers to have run and zero unresolved Blocker or Major findings. Report the cap or oscillation to the human.

Pin prd, acceptance.feature and applicable interaction-design issue document revisions in the approval manifest after CPO pre-review. Confirm each assumption and unresolved escalation in the human G2 decision. Any change to listed revisions invalidates the manifest. After G2 hand the exact manifest and Decision Record to the contract merge host. Only a merge event authorizes downstream work.

Write G2 contract deliverables, file names and paths in English.

Set `contract.type` to one of `feat`, `fix`, `refactor`, `perf`, `spike`, `proto`, `exp`, `doc` or `rule` in the G2 approval manifest. Set `contract.slug` to an approved slug of at most 32 characters that matches `^[a-z0-9]+(?:-[a-z0-9]+)*$`.
