# Screenshot matrix tool · P2-10

v0.5 · [Phase 02](02-continuity.md) · Proposed contract for runnable web interfaces on Portable and Graph.

Design QA needs to know which version failed, on which screen, in which state and after which action. The tool captures rendered evidence. The design director owns the verdict.

## Trigger only for frontend changes

Run this matrix only for confirmed changes to rendered web UI or browser interaction. Compare the candidate with the approved base, including components, routes, CSS, client behavior, visible assets, generated UI and affected consumers of shared UI packages. Use the actual diff and an approved impact map. A UI label on a ticket alone is insufficient. Record the base, candidate, affected surfaces, evidence and applicability decision. Recompute before dispatch on any change to those inputs.

Backend-only, API-only, documentation-only, test-only and infrastructure-only changes with no frontend change produce a scoped not-applicable record. Do not start a browser, invoke Capture, reserve a slot or charge a matrix run. If impact is uncertain, hold matrix dispatch for PE confirmation. For mixed changes, test the affected frontend scope and required dependents. No runnable target for a confirmed required UI change means unverified. This trigger applies only to the new matrix. Never drop existing UI, integration, regression, manual or contract checks, even when the matrix is inapplicable.

## 1. Freeze the scope

At Creative's [pin-review-subject](../../shared/adlc-creative-team/graphs/catalog.mjs), pin the subject, revision, acceptance IDs, entry point, test data, UI states, steps and expected outcomes. Link the engineering SHA and build digest. Require proof of the build actually served. Record why a backend-only change or a static design without runtime requirements is out of scope. A static mockup cannot satisfy a runtime requirement.

- Start with 390×844, 768×1024 and 1440×900 CSS pixels. Freeze supported viewports, orientation, zoom, device pixel ratio, input, browser version, locale, theme, fonts and data. Add both sides of affected breakpoints. Label emulation explicitly.
- Expand each applicable page, state and environment into stable row IDs. Include before and after the primary action, plus empty, long-content and error states when applicable. Pin steps, readiness, timeout, rules, approved exceptions and capture policy per row. The authorized owner approves the expected set and its digest before execution. Changing scope requires a new plan version.
- Both hosts support preview, run, status, resume, independent verification and export. Preview row count, duration, resources and provider selection. Use the approved host runner on Portable and managed check jobs on Graph. Default to one browser job per resource pool. Reserve all required resources together under P1-01, including database and suite capacity when applicable. No model dispatch per row.

## 2. Select a capture provider

The host runner coordinates the matrix even when the **Codex Capture plugin** supplies the images. This is an optional integration requirement. It assumes no specific plugin API, installation or built-in evidence guarantees.

```json
{
  "capture": {
    "provider": "codex-capture",
    "fallback": "none"
  }
}
```

| Project setting | Behavior |
|---|---|
| provider = host | Default. Use the configured host browser runner. No Codex dependency. |
| provider = codex-capture | Request the authorized Capture plugin in a compatible Codex execution environment. The project owner may select it in Portable configuration or Graph settings. A Graph worker needs its own approved adapter. A plugin installed on the operator's desktop grants no worker capability. |
| fallback = none | Default. A missing or insufficient provider leaves affected checks unverified. Show the missing capability and how to select an available provider. |
| fallback = host | Valid only for codex-capture. Allow the host runner when the selected provider cannot meet prerequisites. Show both providers and the reason. Never switch on an observed product failure, invalid signature or evidence mismatch. |

Both hosts reject unknown settings before saving. A run may choose only among approved providers before the plan is frozen. Changes after approval require a new plan version. Preview installation, permission, provider version, raw PNG access, viewport control, session correlation, instrumentation and signing availability. Recheck before each attempt. Do not install plugins, publish, share or send evidence to unapproved destinations. If private capture cannot be assured, the adapter is unavailable.

Capture may supply the original PNG while the authorized host provides viewport control, geometry, event collection and signing. Prove they belong to the same live browser context, navigation, build, row and attempt. Bind an observation ID and state checkpoint, pause scripted changes during measurement and invalidate the row on navigation or material state drift. An edited image, demo link, independent rerender or uncorrelated screenshot is diagnostic only. Without the required capabilities use the approved fallback **before capture** or mark unverified. If capability disappears mid-run, retain the incomplete attempt. A permitted retry starts a fresh complete row, never a composite of two attempts. Record requested and actual provider, version, fallback reason and attempt identity in the signed data. Any model-backed execution still needs P1-01 and P1-02 admission.

## 3. Capture and measure

Use an isolated browser context per row. Attach listeners before navigation. Load the fixed build and fixtures, exercise the steps, wait for the declared state, fonts and critical assets, then capture a viewport PNG, geometry and sanitized events. Record actual conditions and time. A missing target, blank frame or timeout cannot pass. Use synthetic data. Never collect live credentials. Apply required masking in the trusted pipeline before signing and record it. If masking prevents judgment, mark the check unverified.

| Rule | Default test and retained evidence |
|---|---|
| Overflow and clipping | Compare document scroll and viewport widths. Check required visible content against clipping ancestors with a pilot tolerance of 1 CSS pixel. Record locator, bounds, excess pixels and image region. Approved local scrolling exempts only that axis and container. Still check page overflow. |
| Small targets | Measure the effective clickable region of visible enabled controls. Flag either side below the pilot threshold of 24 CSS pixels. Record locator, accessible name, actual dimensions, threshold and associated label. Projects may tighten the rule. Unreliable measurement is unverified. This is not a full accessibility assessment. |
| Console and page errors | Collect console.error, uncaught exceptions and unhandled promise rejections from before navigation until the final readiness check completes. Deduplicate by row and source, keeping counts, relative times, sanitized messages and locations. Fail on unexempted errors. List warnings separately. Interrupted collection cannot report zero errors. |

Return pass, fail or unverified per applicable check. Exceptions must specify rule, page, match, rationale, approver and expiry in the approved policy. Retain raw hits. Missing rows and invalid proof remain unverified. Show known failures even with incomplete coverage. Automated checks cannot certify keyboard behavior, overall usability or taste.

## 4. Sign and verify independently

1. A trusted host executor or independent observer signs each sanitized PNG digest (SHA-256) and its context. Bind project, delivery, subject version, build digest, matrix digest, row, attempt, provider and session evidence, executor, environment, timestamp, check results and geometry and log digests. Use versioned deterministic encoding and identify algorithm and signing key. Record why a failed attempt lacks an image. The author cannot sign their own independent acceptance.
2. Sign the manifest over the externally approved plan digest, complete expected set, row signature references, every attempt and the selected results. Reconcile against authoritative jobs. Require authorized retries linked to their predecessors. For the same build and row, a valid retry may replace an interrupted or unverified attempt. Any confirmed product failure takes precedence over later passes, even across plan revisions covering the same defect. Require a repaired build for a new product verdict. Independently proven checker faults require an authorized correction, retention of the original evidence and fresh verification. Never select a favorable retry. Signatures attest origin and integrity only.
3. Both hosts check signer trust and authority, encoding, signatures, file digests, subject, expected set and attempts independently. Recompute results from row facts. Quarantine wrong versions, duplicate selected rows, missing files, substitutions and invalid signatures with explicit reasons. Do not trust a bundled public key alone. Without trusted signing, diagnostics remain available but required verification is incomplete.
4. Archive the plan, signed manifest, receipts, images and diagnostics outside worktrees under P2-04. Restrict views and exports. Redacted derivatives reference their originals and cannot reuse original signatures. On resume verify completed rows and collect only missing or authorized retries under identical subject, plan and environment. Changed builds, versions, matrix or required environment invalidate reuse for the new scope.

The host allocates a monotonic attempt sequence across jobs in the protected
journal transaction and includes it in signed row evidence. Random IDs and
per-job attempt numbers must not decide which same-build evidence wins. A trusted
signed failure remains blocking even when its screenshot correlation is only
diagnostic. An unsigned failure remains visible as an unverified diagnostic; it
cannot establish a passing or independently verified product result.

Capture adapters return a nonempty providerVersion for the executing attempt.
It must match that attempt's capability probe, and both values are retained.
The job's initial provider selection is historical metadata, not proof of the
version that executed a later row. Missing or contradictory versions are
unverified, with no fallback after capture.

Resource reconciliation and capture verification are separate. A trusted proof
that an exact old attempt stopped and released its reservation may settle its
execution uncertainty, including after its job lease was cleared. It does not
change an unsigned capture into verified evidence. Retain the old attempt and
diagnostics; a fresh valid capture may replace an unverified attempt after that
settlement. A later pass alone cannot settle an unknown execution or erase a
same-build signed failure.
Do not start another capture while such an execution is still unknown, even
when its job lease is null. Reconcile the exact old attempt before retrying.
The local journal also holds reserving, capturing and settling jobs. Recheck
those holds atomically after asynchronous reservation calls before invoking
capture; independently verify release of any unused grant. A retained pass needs
self-consistent signed execution-version echo and sequence proof when read,
rather than only at creation. This does not require matching a later live probe.
Late unsigned failure payloads remain public unverified diagnostics.

Reconciliation applies only if the observed lease and attempt snapshot still
match inside the journal transaction. A proof requested before an attempt
existed cannot clear a lease after that attempt appears. Reconcile unresolved
late reservations by their original job, lease, attempt and reservation IDs,
including after the job completed. Retain their settlement proofs and reject
stale or contradictory proofs. A granted but unverified reservation is never
used for capture: attempt verified release first, retaining an unsettled hold
when release cannot be proved.

Passing evidence reuse also requires the same approved plan, matrix, subject,
comparison context and capture-provider scope. A shared build and row ID alone
do not establish equivalent viewport or environment. Same-build authenticated
failures remain conservative blockers across plan revisions.

For cross-job passing reuse, every started destination-row attempt must expose
the same known execution version, with its recorded capability version matching
the execution echo. The source pass must match that version. Initial job provider
selection is never a substitute. Missing execution evidence or conflicting
versions prevents cross-job reuse; a fresh verified pass in the destination job
can still establish its own row result. Reconciliation verifier exceptions keep
the journal unchanged and report verification as unavailable or unverified.

Cross-job reuse requires at least one started destination-row attempt; zero
attempts provide no execution scope. Older authenticated journals lacking the
separate execution-version field may use their recorded version and matching
echo. An explicitly present conflicting execution version invalidates a pass,
including its use as source evidence. Authentic failures remain blocking.
The separate execution metadata is protected by journal integrity and custody,
not independently authenticated by the row signature; production custody remains
an enabling prerequisite.

One resume call gathers and verifies every applicable late-reservation and main
attempt proof before any journal mutation. A single transaction revalidates the
affected job, attempts and unresolved late entries, then applies all settlements.
Any failed proof or stale snapshot leaves that call's journal effects unapplied.
This atomicity describes the local journal, not a transaction across the broker's
independent reconciliation service.

Apply the execution-consistency rule to late payloads as well as ordinary
attempt records. Before a late payload can supply a pass, resolve exactly one
original started attempt using its job, lease and attempt IDs; check its row,
build, matrix and sequence binding, and apply the original execution-version
metadata. Missing or contradictory provenance prevents a pass. The historical
absent-field fallback and authenticated failure precedence remain unchanged.

For this provenance check, the original sequence and attempt number must be
positive integers matching the signed record. Lease and matrix identifiers must
be nonempty, with the matrix bound to the unique source job. The original and
payload acquisition bindings must agree, including the approved viewport and
DPR; session evidence must match its signed digest and original context. Missing
provenance is not a historical compatibility exception. The historical fallback
applies only to an absent execution-version field.

Recompute the retained source plan and matrix-row digests before trusting its
viewport, DPR or matrix identity. An internally inconsistent or malformed source
plan cannot establish a pass. Its parsing or canonicalization failure must not
prevent an authenticated failing payload from being reported. The test corpus
provides selected adversarial and positive controls, not exhaustive coverage of
every possible corrupted journal.

The executable journal pins maxAttemptsPerRow (default 3) per job. Every row
reservation attempt consumes this allowance. New authorized jobs also consume
the independent matrixRuns and per-build job budgets; same-job resume does not.
Thus attempts are bounded by the sum of approved row counts multiplied by each
admitted job's pinned row-attempt cap, rather than an unlimited retry loop.

## 5. Feed design-assurance

Follow the [Creative QA procedure](../../shared/adlc-creative-team/skills/design-assurance.md). Associate a restricted attachment with the exact review_subject. Do not embed results in the common subject. Version the Creative workflow to persist a blind observation before the reviewer's final submission. Allow clean frames for visual review. Persist independent visual observations before revealing annotations, diagnostics or automated verdicts. Protect other reviewers' opinions and keep authors out of independent acceptance.

The visual reviewer records overflow and clipping in visual_review_findings. The behavior reviewer records target sizes and console or page errors in behavior_review_findings. Each owner records coverage for every assigned row and rule, including missing checks, and reproduces findings in context. A suspected false positive needs evidence, authorized rule clarification or exception, and a new verified result under the applicable plan. Preserve prior failures. An accepted-exception finding retains its approval reference. Use not-applicable only for a genuinely irrelevant check under an approved scope. An exception alone cannot turn a required failed check into a pass.

The design director preserves both sets of coverage and findings in order under the [assurance contract](../../shared/adlc-creative-team/contracts/assurance.mjs). Confirmed defects require revision-required. Missing required proof requires incomplete. If both apply, show both and resolve defects before reassessment. Only current passing required coverage and independent acceptance permit verified. Retest the same scope on a repaired subject. Engineering review and merge approval remain separate.
