# Workflow handoff review

The ADLC 1.0.2 and Creative 1.0.1 catalogs contain 75 graph versions across 45 workflow families. The review followed incoming edges to all 267 terminal nodes (178 ADLC and 89 Creative), including branches for rework, escalation, holds and failed experiments. It also checked both composed workflows' pinned children. These are graph coverage counts. A terminal output alone cannot establish that an external team received work.

## Handoffs by workflow family

| Workflow families | What crosses the boundary and who continues |
| --- | --- |
| Request triage, product discovery, external intel rerank | The coordinator presents the disposition, questions or accepted inputs. A downstream start verifies its own admission evidence. A G1 hold stops automatic progression. |
| Requirements baseline, technical design | The owner resolves a clarification or a revision. Publication requests go to the host, which verifies the decision, manifest and actual merge. A timeout, superseded revision or technical-review escalation needs owner action. |
| Product experiment, competitive watch | The product decision records whether to build, validate, pivot, close or review a prior decision. The coordinator routes any new work from that disposition. |
| Implementation, small change | A passing spike enters ticket planning. Implementation 0.1.12 dispatches a PE or Product Owner receiving task on the corresponding return. A validated receipt identifies the work item and the conditions for another attempt. An implementation acceptance or completed small change is evidence for a subsequent stage. |
| Bug fast lane | The product-return branch already writes a clarification request with evidence, owner, due date and resume condition. The coordinator delivers it to the product workflow. A request for information waits for the reporter. |
| Verification, code delivery, code delivery workflow, release process | QA and engineering record the candidate, findings and disposition. The host owns merge and release execution. A PR rework closes the current head. Verification 0.1.12 assigns a review escalation to the CTO. A hold requires a separate decision. |
| Release observation, production monitoring | Incident handoffs include an investigation owner. A watch records its signal, threshold, owner and next observation time. The host or an authorized operator must actually schedule the observation or deliver the incident brief. |
| System architecture, system architecture workflow, architecture review composed, design drift | Artifact acceptance or reconciliation closes the work. A parent collects the pinned child output only after a permitted terminal. A pending human decision or held drift remains with the responsible owner. |
| Architecture improvement, retro correct | Authorization and correction proposals carry their decision and evidence into separate work. Governance referral belongs to the owner. Held, closed and declined routes stop. |
| Creative intake | Each named design route is a disposition from the Head of Design. The coordinator selects and starts the actual installed target with the required brief. A needs-information or no-design decision has a different stopping condition. |
| Brand foundation, brand foundation contract, brand foundation composed, brand architecture naming, logo concept design, brand identity kit, brand asset adoption | Research, capability gaps and requested changes return to the producer. Adoption and owner decisions remain distinct from candidate readiness. The composed foundation workflow collects only the contracted child result. |
| Brand guidelines, brand packaging brief, brand rollout plan, brand campaign assets | These produce candidates or reviewable assets. External publication or rollout needs its own authorized owner and execution evidence. |
| Concept sprint, concept to web design, SaaS feature design, design system evolution, design assurance, minor UI change | A ready package carries its reviewed references. An incomplete gallery, capability gap, revision or incomplete verification identifies follow-up work for the coordinator. |
| Product design discovery, UI candidate sprint, UI prototype experiment, pre-G2 interaction, G3 visual contract | Versioned direction, candidates, selection and visual audits move through their respective gates. A behavior change at G3 returns to G2. G3 0.1.4 assigns a receiving task to the product manager before closing the visual run. |

## Spike return

1. The recorded `spike-result` decision selects `pe` or `product`. The run stays active at `receive-pe-return` (Principal Engineer) or `receive-product-return` (Product Owner).
2. The receiver claims or creates a durable, authorized follow-up item. Record the observed blocker, its dependency owners and references, next action, evidence and resume condition in `spike_return_receipt`. Use the same dependency reference across affected contracts while preserving their individual tracking items and evidence. A real project-local item suffices when a remote tracker is unavailable.
3. The assigned CTO or CPO independently reviews the receipt. On acceptance, the graph ends with `return_to_pe` or `return_to_product`. The portable dispatcher includes the follow-up details in the resulting response, status and explicit run hook. Missing evidence or a returned receipt leaves the receiving task active.
4. Work continues on the recorded item. Once its prerequisites are verified, route a separately authorized experiment using the applicable contract revision. The receipt covers responsibility for the follow-up, not approval to change scope, implement or retry.

## G2 returns and engineering escalations

| Outcome | First graph version with a receiver | Accountable receiver and follow-up |
| --- | --- | --- |
| `return_to_g2` | G3 visual contract 0.1.4 | The project product manager claims the G2 item, identifies the changed behavior and affected BDD scenarios, and records the condition for another G3 review. Assign the Creative product-manager seat to the project PM. |
| `review_escalation` | Verification 0.1.12 | The CTO claims the unresolved findings on the pinned PR head and records who will address them and what qualifies it for a fresh review. |
| `technical_review_escalation` | Technical design 0.1.9 (product entry) and 0.1.10 (architecture entry) | The CTO claims the failed comprehension review, identifies the spec and missing prerequisites, and records the revision or decision needed for a new review. |

The receiver claims a durable project item before submitting `review_handoff_receipt`. Use `sourceRunId`, `sourceDecisionId`, and `sourceRevision` from the current run, routing decision, and reviewed audit or report. Supply `id`, `version`, `ownerId` (the submitting actor), `trackingRef`, `nextAction`, `resumeWhen` and `evidenceRefs`. The PE independently reviews each CTO receipt. The G2 return completes on the PM's own acknowledgement. Status and explicit run hooks expose the completed receipt. Follow-up work continues on the recorded item. A revised approval, publication, merge or new review uses its own authorized workflow.

## External delivery

A watch record needs an actual scheduler and an incident brief needs delivery to the investigation owner. Those integrations belong to the host.

Existing runs keep their Pack, graph, mode and release pins. Keep the old Pack and its trusted host adapter available until its runs finish. Register the new Pack and matching adapter for new starts. Local projects adopt the new graph on a new start after installing the new release. Implementation 0.1.11 retains its direct terminal behavior.
