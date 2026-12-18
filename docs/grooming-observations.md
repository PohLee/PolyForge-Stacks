# Grooming admission observations

How a downstream or maintenance run is admitted on Portable, what evidence production requires, and how a trusted evidence provider plugs in. Companion to [codebase grooming](codebase-grooming.md#approval-revalidation).

## Why admission observes again

`revalidate-approval` runs inside the grooming run. By the time another run starts from its handoff, a caller, a feature flag or a recovery plan can have changed. Earlier Portable admission only asked whether the recorded revalidation was still inside `externalEvidenceMaxAgeHours`. That reads the past. Production now requires a new observation at the moment of admission.

## Assurance level

| Level | Admission evidence | Chosen by |
| --- | --- | --- |
| `production` (default) | A fresh observation signed by a project evidence attestor, described below | Nothing to configure. This is also the answer for a missing, malformed or throwing source. |
| `experimental` | The older check: the recorded revalidation is still inside the evidence limit. It looks only at the past, binds no run, and counts no independence | The host gate (`installGroomingAssuranceGate({ resolveMode })`) or `"groomingAssurance": "experimental"` in the protected trust file |

Run inputs, payloads, attestation claims, requests and command arguments never choose the level. Only the literal string `experimental` selects it; any other value, including `Experimental` or `true`, is production. The host gate outranks the trust file, so the host can force production. The trust file already holds the keys that decide who may sign, so it is the right place for an operator to opt a project into the older flow explicitly.

Wiring for the host, in [grooming-assurance.mjs](../runtime/grooming-assurance.mjs):

```js
installGroomingAssuranceGate({
  requireCapability: requirePortableGroomingCapability, // (project, capability) => void, throws when inactive
  resolveMode: project => 'production',                 // optional; the host's own mode decision
});
```

`checkAdmissionEvidence` in the Portable host already passes `requirePortableGroomingCapability` to the admission check directly, so installing the gate is only needed for other callers of this module. Without any gate, production still applies every check below; nothing is allowed because a gate is missing.

## The observation

An admission observation travels as the claim `groomingAdmission` of the receiving run's signed start attestation. The engine verifies that signature against the trust file and binds the run ID, graph, inputs (and so the handoff) and claims. [grooming-external-evidence.mjs](../runtime/grooming-external-evidence.mjs) then checks what the signature cannot.

```json
{
  "kind": "grooming-admission-observation", "version": 1,
  "purpose": "downstream-admission",
  "projectId": "shop", "repository": "org/shop", "sourceRunId": "source", "batchId": "B-H-10", "destination": "request-triage",
  "handoffId": "…", "handoffRevision": "1", "handoffDigest": "…",
  "targetRunId": "triage-1", "targetGraphId": "request-triage",
  "protectedInputDigest": "…", "recoveryEvidence": "rehearsal:B-H-10",
  "observedAt": "…", "expiresAt": "…", "nonce": "…", "provider": { "id": "…" },
  "facts": { "currentSha": "…", "currentShaObserved": true, "externalEvidence": {
      "observedAt": "…", "complete": true, "flagChanged": false, "newCallers": [], "protectionRestored": false,
      "sources": { "callers": { "ref": "…", "observedAt": "…", "complete": true }, "flags": { … }, "recovery": { … } } } },
  "blindReview": { "actor": "…", "executionId": "…", "selfReviewAccessed": false, "evidenceRef": "…" }
}
```

| Rule | Hold code |
| --- | --- |
| No attestation, an attestation over other claims, or a personal harness confirmation | `grooming_admission_observation_missing` |
| Wrong `purpose`. Downstream admission and maintenance admission are separate purposes | `grooming_admission_purpose_mismatch` |
| Another project, repository, source run, batch, destination, handoff ID, **revision** or **digest**, another **target run** or graph | `grooming_admission_binding_mismatch` |
| Unknown fields, wrong version, missing nonce or provider | `grooming_admission_observation_malformed` |
| Expired, or older than the window. The window is 15 minutes and never more than `externalEvidenceMaxAgeHours`. A longer self-issued `expiresAt` is refused | `grooming_admission_observation_stale`, `…_window`, `…_future` |
| Not newer than the evidence the grooming run recorded, or any source older than that evidence | `grooming_admission_observation_old` |
| `callers`, `flags` and `recovery` must each be covered completely with a reference. The target must be observed | `grooming_admission_observation_missing`, `grooming_admission_target_unobserved` |
| The protected input inventory or the recovery rehearsal differs from the approved handoff | `grooming_admission_facts_changed` |
| `assessRevalidation` does not retain the batch: a new caller, a flag change on an unchanged SHA, a restored protection, changed claim facts, scope, dependency, risk or recovery plan, failed comparisons, incomplete evidence | `grooming_admission_revalidation_<outcome>` |

The decisions assessed come from the project ledger. The observation cannot supply them. Approval expiry, revocation and supersession are still checked by the handoff verification before this step.

## Identities and independence

Only an identity that is a key in the protected trust file counts. A declared name does not.

* The signer must be a trust-file key of kind `attestor` with role `evidence-attestor`. One key registered under two identities is one party and holds.
* Every submitter and decider recorded in the source run (and in a linked source run) must resolve to a trust-file key. A decision's key must still match the recorded kind and roles. Manual grooming needs human keys behind the PE decisions.
* The signer must differ, by id and by key, from every author, reviewer and owner and from the run starter. Reviewers and owners must differ from authors. A PE and an owner may be the same person.
* If any of that cannot be verified, production **holds** with `grooming_identity_unverifiable`, `grooming_identity_mismatch`, `grooming_observer_untrusted`, `grooming_independence_unverifiable` or `grooming_independence_failed`. It does not guess.

Blind review stays **advisory** on Portable, because the run file is local and the host cannot prove the PE never read the LE self-review. Production counts it only when the observation carries a `blindReview` statement naming the exact first-assessment actor and session the run recorded, with `selfReviewAccessed: false` and an evidence reference. Otherwise it holds with `grooming_blind_review_unverified`. `requireGuaranteedBlindReview` is available for a host that wants the same rule at the first-assessment decision.

## The evidence adapter

`createExternalEvidenceAdapter({ provider, signer, signingMessage })` is the runnable interface. The provider reads the outside world; the signer holds the attestor key; neither holds the other.

```js
const provider = {
  id: 'ci-evidence',
  // request: purpose, projectId, repository, handoffId, handoffRevision, handoffDigest, batchId, subjectIds,
  //          destination, targetRunId, targetGraphId, baselineSha, requestedAt
  async observe(request) { return { observedAt, facts, protectedInputDigest, recoveryEvidence, blindReview }; },
};
const signer = createKeySigner('evidence-attestor', privateKey); // or any { keyId, sign(bytes) -> base64 }
const adapter = createExternalEvidenceAdapter({ provider, signer, signingMessage: engine.startSigningMessage });
const attestation = await adapter.attestStart({ project, mode, stack, runId, graphId, graphVersion, inputs, baselineSha });
engine.start({ project, runId, stack, graphId, graphVersion, mode, inputs, attestation });
```

The adapter sets the purpose, bindings, nonce and expiry itself. It refuses a reply observed before the request or in the future, so a cached answer is not an observation. Any provider or signer error produces no attestation and admission holds; there is no fallback to older evidence. Tests use a simulated provider, see [grooming-external-evidence.test.mjs](../test/grooming-external-evidence.test.mjs). No real flag, repository or deployment service is called.

## Limits

* Portable still cannot observe flags, deployments or pull requests itself. The evidence is as trustworthy as the provider and the attestor key custody. Production does not prove the provider told the truth.
* Run-file submissions record declared actors. Identity checks reject declared actors that are not trust-file keys, but they cannot prove who held a key.
* The observation is checked at start. A resumed downstream run re-verifies the handoff against the ledger, not the observation. Merge keeps its own signed observation at G5 and `request-merge`.
* `experimental` keeps its past-only freshness check. It is for tests and trials and counts no independence.
