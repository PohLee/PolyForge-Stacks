# Portable domain checks

## Optional defect case reports

For `bug-fast-lane@0.1.1`, an evidence-attestor may include `defectCaseReports` in the signed submission claims for `integrate-candidate`. Inspect both CI runs before signing. Provide a `red` and a `green` object in the format below. Use the red-test commit and the submitted PR head respectively. Use `failed` on red and `passed` on green. Both must identify the same case, assertion, configured check and acceptance item (the fix proof's BDD ID or DEFECT ID).

```json
{"headSha":"<full commit SHA>","checkName":"defect","acceptanceId":"DEFECT-42","caseId":"export.large","executed":true,"assertion":"all requested rows are exported","result":"failed"}
```

The portable CLI returns `defectCaseReview` on submission and subsequent status reads, labeled `local-attestor`. A missing or mismatched member of a supplied report pair produces an unverified advisory. Omit the claim to opt out. The report records the local observer's observation and does not authorize a merge.

## Gate checks

The runtime calls `validateDomain` at start, submission, decision and recovery. It uses the bundled ADLC and Creative pure validators and the evidence contracts translated from Core. The engine supplies the graph, current inputs, versioned artifacts, completed nodes and decision context. Errors stop the transition. A local checkpoint is not evidence of a Paperclip approval or merge.

The admission plan uses the source G1 routing rules. A ready triage report must meet the source evidence contract, and its disposition must match the decision. Unresolved product direction routes to needs-info. Product and Creative artifact schemas are checked on submission. G2 requires human authority, exact EGM revisions, and for 0.1.4 all three current independent council opinions. G3 checks current manifest identity, behavior change and audit findings. G5 checks the exact PR head, passing verification and reviews, current pins and CI snapshot. G4 and other gates continue to use their graph rules and required evidence.

For decisions involving facts outside the checkpoint, an authorized local attestor signs the engine's `attestationSigningMessage` with an Ed25519 key listed in the operator file selected by `POLYFORGE_AUTHORITY` as `kind: "attestor"` and role `evidence-attestor`. The signature binds project, run, graph and version, node, attempt, checkpoint revision, outcome, actor, evidence names, input digest, all current artifact versions and value digests, and claims. The signer must actually inspect each asserted fact; a signed assertion is not an independently verified event. The gate separately verifies decision authority through the run's signed or personal confirmation method. Claims are scoped as follows:

- Start: `currentContracts` and `publicationVerified` for publication-dependent engineering paths; `crossRunVerified` and `sourceRuns` for triage follow-up or handoff.
- G2: `currentDocuments` and `reviewIndependence`; include `interactionCurrent` when interaction design applies.
- Product council: `reviewIndependence`.
- G3: `candidateProvenance` and `reviewIndependence`.
- G4 and verification acceptance: `currentContracts` and `reviewIndependence`.
- G5: the preceding claims plus `currentPull`, exact `headSha`, and `pullSnapshot` containing head, up-to-date status, passing checks, current contract pins and PR contract pins.

The engine verifies signatures and supplies the verified claims to the domain adapter. Callers cannot gain authority by setting `attestationVerified` in a CLI payload. A new checkpoint revision invalidates the signature. The decision is locally scoped and does not assert Paperclip authority, publication, merge or deployment.

Cross-run triage follow-up and handoff require a signed local attestation with `crossRunVerified: true` and `sourceRuns` containing the complete exact-version, project-matched source run snapshots; the source must satisfy the original input contract. The attestor must verify each source checkpoint and its decision before signing. Starts that depend on published technical contracts require `currentContracts` and `publicationVerified`, plus the exact technical merge receipt where required. Local attestations do not create formal host receipts. Creative image decoding, provider provenance, authenticated model inventory, external document contents and live PR inspection remain host or attestor responsibilities. Recovery warns that external facts must be checked again; an old decision signature or local JSON file cannot establish fresh external state. See the verification record for exercised routes and remaining host dependencies.

For `design-drift@0.1.0` and paths requiring an accepted local architecture or technical design, supply the source `runId` and `decisionId` in the existing context input. Use `architecture_context` with `disposition: "baseline"`, or `previous_architecture` for an architecture revision. Both carry `systemId` and the exact `baseline` reference. Use `technical_design_context` with the exact `design` reference for technical design. References carry `artifactId` and `version`. If omitted, the source run ID is looked up by a unique local decision ID. Keep the source checkpoint, its pinned definition and its approval proof available. Personal runs can reuse a matching local confirmation receipt. Signed runs require the approving public key and a signed source decision. The portable runtime rechecks approval from a completed run in the same project and verifies the referenced artifact and scope. New decision signatures bind the artifact identities, versions and content digests directly.

Local implementation 0.1.11 and 0.1.12 can start in personal manual mode or authorized signed assisted mode from [the owner's reviewed initial Git baseline](running.md#import-an-initial-contract-baseline). The portable runtime binds both sections to that commit and records its own verification in the checkpoint. The `contract_merge_receipt` input in this route carries the local Git binding with source `initial-project-baseline`. Paperclip requires its recorded technical publication event. Subsequent PR verification and delivery still require trusted evidence about the actual PR and merge.

Publication and merge submissions require a fresh signed submission attestation in addition to the earlier decision: product publication requires `currentDocuments` and `publicationReady`; technical publication requires `currentContracts` and `publicationReady`; a merge request requires `currentContracts`, `currentPull`, and the exact `headSha`. A delivery observation requires `mergeReceiptVerified`, `currentContracts`, and the exact `mergeReceipt` claim. The attestor must verify these facts against the external system; the local request does not itself create a publication or merge. G3 approval requires an authenticated human owner or design-director agent. A verification exception requires signed `supportingEvidence.acceptance_exception` with `ref`, `reason`, and `risk`, and cannot excuse a reported failure.
