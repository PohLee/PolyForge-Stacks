# Creative assurance methods

The Creative pack includes scoped methods for interface review and implementation documentation. Design assurance tasks use the independent interface critique, technical audit and adaptation/hardening methods; design-system work can use implementation design documentation. The same local methods are included in role skill assignments for Paperclip and workflow mappings for portable execution. They are available on demand, not extra services or new approval gates.

Pin the subject and review conditions. Preserve the reviewer's own observations before consulting tool reports, then reproduce and reconcile tool findings. Choose checks relevant to the scope, retain evidence and reasons for exclusions, and record missing capabilities as unverified. Inspect keyboard behavior, rendered contrast and layout with suitable capabilities; source or static imagery alone cannot establish those results. For a repair, compare the same checks on the newly pinned version and include affected regression checks.

An optional structured coverage array can record check, required, relevant, status, evidenceRefs and reason alongside findings. A pass needs typed, versioned evidence references; a verified result requires every relevant required check to pass. Existing artifacts need not supply coverage. The design documentation method inventories the implementation and proposes evidenced changes to the existing approved baseline; only the authorized owner can adopt those changes.

The installed portable stack exposes these methods under `dist/portable/adlc-creative/skills/` relative to the pinned release; open the workflow's method links or select the named skills from its skill index. Paperclip receives the same content embedded in its assigned roles. The method IDs are `interface-critique`, `interface-technical-audit`, `interface-adaptation-hardening`, and `implementation-design-documentation`.

## Example: profile save review

The following illustrative records show one review round. The subject is a profile page at 1024×768, keyboard and default theme. The task is to save a profile; the account-owner persona is an assumption from the brief. Evidence artifacts are versioned references to retained observations or recordings. The exact candidate and author provenance are the same across all records; each reviewer is independent of the author. Paperclip reviewer IDs must come from authenticated host execution context, not from an author's claim. In the local harness, record separate reviewer sessions and have the operator verify their independence; recorded identities alone do not authenticate or prove independent execution. The example concerns only these two checks; it does not establish overall accessibility conformance.

The visual reviewer froze observation A before reading detector output B: Save is below the decorative panel and requires scrolling. B had no relevant warning. Their reconciliation retains A as a P2 task-discovery finding. The behavior reviewer exercised Tab and Shift+Tab, opened and closed the confirmation and verified focus returned to Save; the recording is referenced below. The disposition preserves both complete finding and coverage arrays in visual-then-behavior order, keeps the pinned scope, and requests revision. The optional coverage records distinguish checks performed from an empty findings array.

~~~json
{
  "review_subject": {
    "id":"subject-1", "version":"1", "subjectRefs":[{"id":"profile","version":"1"}],
    "subjectAuthorExecutionIds":["author-1"], "scope":"Profile save, 1024x768, default theme, keyboard"
  },
  "visual_review_findings": {
    "id":"visual-1", "version":"1", "subjectRefs":[{"id":"profile","version":"1"}],
    "reviewerExecutionId":"reviewer-visual", "subjectAuthorExecutionIds":["author-1"],
    "findings":[{"id":"F1","check":"save visibility","status":"open","severity":"P2","location":"profile save","impact":"Extra scrolling to find Save","evidenceRefs":[{"id":"visual-snapshot","version":"1","kind":"screenshot"}],"remediation":"Move Save above the decorative panel"}],
    "coverage":[{"check":"save visibility","required":true,"relevant":true,"status":"fail","evidenceRefs":[{"id":"visual-snapshot","version":"1","kind":"screenshot"}]}]
  },
  "behavior_review_findings": {
    "id":"behavior-1", "version":"1", "subjectRefs":[{"id":"profile","version":"1"}],
    "reviewerExecutionId":"reviewer-behavior", "subjectAuthorExecutionIds":["author-1"], "findings":[],
    "coverage":[{"check":"dialog keyboard return","required":true,"relevant":true,"status":"pass","evidenceRefs":[{"id":"keyboard-recording","version":"1","kind":"recording"}]}]
  },
  "design_review": {
    "id":"review-1", "version":"1", "subjectRefs":[{"id":"profile","version":"1"}],
    "reviewerExecutionId":"reviewer-disposition", "subjectAuthorExecutionIds":["author-1"],
    "scope":"Profile save, 1024x768, default theme, keyboard", "disposition":"revision-required",
    "findings":[{"id":"F1","check":"save visibility","status":"open","severity":"P2","location":"profile save","impact":"Extra scrolling to find Save","evidenceRefs":[{"id":"visual-snapshot","version":"1","kind":"screenshot"}],"remediation":"Move Save above the decorative panel"}],
    "coverage":[{"check":"save visibility","required":true,"relevant":true,"status":"fail","evidenceRefs":[{"id":"visual-snapshot","version":"1","kind":"screenshot"}]},{"check":"dialog keyboard return","required":true,"relevant":true,"status":"pass","evidenceRefs":[{"id":"keyboard-recording","version":"1","kind":"recording"}]}]
  }
}
~~~

After an authorized repair, pin profile version 2 and repeat the same task, viewport, theme, data and keyboard sequence. Capture new versioned evidence. If Save is visible and focus still returns correctly, the new visual and behavior reviews may record those checks as pass, with F1 resolved; the new summary must preserve the latest two reviews' findings exactly and cite version 2. If either check cannot be repeated, mark it unverified with a reason and use an incomplete disposition instead of verified. An available detector result remains a separate record from the reviewer's pre-tool snapshot; when a detector is unavailable, disclose that limitation rather than implying comparison.

## Starting a local assurance run

Use an installed release and a project with a configured starter authorized for `human-owner` or `head-of-design` in manual mode. Replace this example reference with the actual frozen candidate ID and version, and add its real digest if available. Save the following as `review-input.json`:

~~~json
{"reviewSubjectRefs":[{"id":"profile","version":"1"}]}
~~~

Run `polyforge start --stack adlc-creative --graph design-assurance --version 0.1.0 --mode manual --inputs review-input.json --run profile-review`, then follow `polyforge next --run profile-review`. The pin task's `review_subject.subjectRefs` and both reviews and the summary must cite the same references, including digest when provided. Submit each task with its actual `session`; the visual, behavior and disposition payloads' `reviewerExecutionId` must match their respective recorded submission sessions. The operator must verify that those sessions are separate from the candidate author's sessions and are genuinely independent. A distinct string alone does not prove identity or independent execution. The manual disposition requires an authorized human decision and the graph's required evidence; see the signing instructions in [running.md](running.md).

Optional coverage validation checks field shape, typed versioned reference syntax and contradictions in supplied records; it does not establish that a test ran or verify completeness of the chosen checks. Paperclip resolves references through its host services and trusted provenance; the local operator must validate referenced content and provenance. Neither structural validation nor resolution alone establishes that the evidence supports the claim. Inspect the referenced evidence and its provenance before accepting a recommendation. Use `revision-required` for unresolved defects and `incomplete` where evidence or checks are missing; neither route claims verification. Repair and recheck the same scope before a fresh decision.
