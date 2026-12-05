# Engineering principles

Use this shared reference when designing, implementing, testing, reviewing or revisiting an engineering decision. Scan the trigger column. Apply the matching rows to the current scope and record the decision each changed or confirmed. The Lead Engineer includes the matching rows and acceptance criteria in delegated developer tickets.

## Trigger index

| Principle ID | Trigger | Action and observable evidence |
| --- | --- | --- |
| `principle-experience-first` | A shortcut changes what the user experiences | Trace the accepted BDD scenario through the proposed change. Return a changed product commitment to its owner. |
| `principle-laziness-protocol` | A proposal adds an abstraction, dependency or layer | Try the smallest change that satisfies the accepted behavior. Record which component or dependency the simpler option saves. |
| `principle-foundational-thinking` | New state, access patterns or concurrent writers shape a design | Sketch identity, lifetime and ownership before coding. Walk one read and one write against that model. |
| `principle-redesign-from-first-principles` | A new requirement strains the current design | Sketch how the system would look with this requirement from the start. Compare that design with extending the current model and price the transition. |
| `principle-attack-the-premise` | Two failed fixes relied on the same assumption | State that assumption and run a check capable of disproving it before selecting another fix. |
| `principle-subtract-before-you-add` | An addition overlaps obsolete code or rules | Identify unused paths and their callers. Remove verified dead paths before introducing replacements. |
| `principle-minimize-reader-load` | A maintainer must trace wrappers or remember hidden mutable state | Trace one real call. Consolidate incidental indirection while preserving boundaries that protect policy. |
| `principle-outcome-oriented-execution` | A rewrite or migration spans checkpoints | Describe the observable end state and how each checkpoint reaches it. Give transitional mechanisms an exit condition. |
| `principle-exhaust-the-design-space` | A novel interaction or architecture choice lacks a project precedent | Compare two or three small prototypes against the same decision criteria. Record the material difference and the selected option. |
| `principle-build-the-lever` | A nontrivial change or proof requires manual manipulation | Build a repeatable tool or check with bounded input. Give the reviewer the command and the result it should produce. |
| `principle-model-the-domain` | Several paths duplicate a business rule or interpret a term differently | Establish the term in its bounded context. Give the invariant a single owner and exercise it through that owner's public behavior. |
| `principle-boundary-discipline` | A framework, transport, storage adapter or other context supplies data | Translate incoming representations at the boundary. Enforce business invariants in the domain. Show the mapping and a rejected invalid input. |
| `principle-type-system-discipline` | A signature or state transition permits invalid combinations | Express valid states and transitions in the project language. Show which invalid combination the type checker or boundary test catches. |
| `principle-make-operations-idempotent` | Jobs, callbacks or commands can be retried or redelivered | Choose a stable operation identity and test a duplicate delivery, including retry after a partial success. Compare durable effects. |
| `principle-migrate-callers-then-delete-legacy-apis` | An interface has a replacement | Inventory consumers, migrate them, verify compatibility commitments, then remove the old entry point when the agreed retirement condition holds. |
| `principle-separate-before-serializing-shared-state` | Several workers write the same resource | Try independent ownership or isolated writes. Where an invariant requires a shared writer, name it and exercise concurrent updates. |
| `principle-prove-it-works` | A task claims completion | Observe the accepted behavior on the actual candidate. Attach the candidate revision, action and observed result. |
| `principle-fix-root-causes` | A defect, regression or failing control is confirmed | Trace the first incorrect transition. Fix its owner and cite a regression check on the affected behavior. |
| `principle-sequence-verifiable-units` | A change spans tickets, layers or migration batches | Order independently verifiable increments by dependency. State and check the expected result after each increment. |
| `principle-test-behavior-not-implementation` | A test is added or revised | Assert an observable outcome through a stable interface. Check that a behavioral regression fails and an internal refactor can pass. |
| `principle-explain-the-number` | A metric, threshold or benchmark drives a decision | State what observation would change the decision, the baseline, unit and noise. Check the measured work actually ran. |
| `principle-guard-the-context-window` | Investigation or delegation produces more detail than one task needs | Keep decisions and exact evidence references with the owner. Delegate bounded reads when authorized and make full evidence retrievable. |
| `principle-never-block-on-the-human` | Reversible work can proceed under existing authority | Record the assumption and advance the authorized work. Refer scope changes, reserved approvals and irreversible actions to their designated owner. |
| `principle-encode-lessons-in-structure` | The same correction recurs | Propose an ownership change, type, lint or test at the point of failure. Replay a historical mistake to demonstrate the new control. |

## Clean Architecture and Domain-Driven Design

For each affected use case, trace a source dependency from the delivery or persistence adapter toward the application and domain. Domain policy owns its vocabulary, invariants and required interfaces. Translate framework DTOs, database rows and third-party types in adapters. Cite an import check, dependency test or file at the boundary. When designing ahead of code, cite the proposed interface and the test that will check it.

Use the project's glossary and approved behavior to identify the bounded context and the owner of each affected invariant. Use entities, value objects and aggregate consistency boundaries where the rule requires them. For a cross-context change, show the contract and translation, including how the consumer handles incompatible changes. For a local edit, cite the existing boundary or domain rule that stays intact. Add a layer, aggregate or service only when it solves an identified problem.

## Principal Engineer and Security Engineer evidence

Both roles must consult this skill on every technical task and review. For a Graph task submission, include one `engineering-guardrails` entry in `evidence`. Bind `subjectRefs` to every artifact in the submission. When revising an artifact in self-review, submit a fresh entry covering its new version. Supply a concrete decision and a traceable reference for each applicable principle. When none applies, supply an empty list and a specific `noneReason`. Cite a design passage for a proposed check and an actual result when reporting implementation compliance. Independent reviewers verify those references, record violations in normal review findings and request rework for an unresolved blocking violation.

```json
{
  "kind": "engineering-guardrails",
  "subjectRefs": [{"artifactId": "SPEC-orders", "version": "v1"}],
  "principles": [{"id": "principle-model-the-domain", "decision": "Order owns cancellation before dispatch.", "evidenceRef": "SPEC-01 §Cancellation"}],
  "cleanArchitecture": {"status": "met", "finding": "Order cancellation depends on a clock port owned by the use case.", "evidenceRef": "SPEC-01 §Ports"},
  "ddd": {"status": "met", "finding": "Fulfilment consumes OrderCancelled across the ordering boundary.", "evidenceRef": "SPEC-01 §Context map"}
}
```

Use `met`, `unaffected` or `violation` for each architecture and domain check. Explain the scope of an unaffected check. Rework an affected design before submitting it. Report violations found during independent review and keep acceptance on hold until the revised candidate resolves them.

Security Engineer also includes `securityAudit` as described in the bundled `security-audit` skill. In retro, PE may propose adding, changing, narrowing or retiring a principle using evidence from the frozen run. Route these proposals to the human owner for a future Pack revision.

In `retro-correct@0.1.1` place each proposed change in `retro_report.corrections`. Give it a unique correction `id`, `scope: "engineering-principle"`, `action` (add, modify, narrow or remove), `principleId`, the affected `trigger`, the proposed change in `proposal`, its `expectedEffect`, and `evidenceRefs` such as `[{"source":"review_findings","index":0}]` pointing into the frozen input arrays. Additions use a new ID. Other actions name an existing principle. Record retention rationale in the summary when no change is justified. The human governance decision refers proposals for a future Pack change. Only ordinary project fixes are eligible for the correction PR.

Adapted from the [pstack principle index at 43fc4fd](https://github.com/cursor/plugins/blob/43fc4fd50d73f4f32cca95cf8563a4c7b24b80c9/pstack/docs/guide/08-principles.md). Architecture references are [Robert C. Martin's dependency rule](https://blog.cleancoder.com/uncle-bob/2012/08/13/the-clean-architecture.html) and [Eric Evans's DDD reference](https://www.domainlanguage.com/ddd/reference/).
