# Grooming activation

Codebase grooming is registered but not validated: every capability in the [release compatibility matrix](../shared/adlc/runtime/grooming-capabilities.mjs) is `tested: false`. A host therefore runs it only when an operator opts in explicitly at the `experimental` level. Nothing enables it by default, by an environment name such as `NODE_ENV` or by detecting a test run. Hosts that never opt in keep running ordinary, non-grooming workflows exactly as before. See [codebase grooming](codebase-grooming.md) for the design and [implementation status](codebase-grooming.md#implementation-status) for what each capability enforces.

## How a capability becomes active

A capability is active at the moment of use only when all three parts agree.

| Part | Owner | Says |
| --- | --- | --- |
| Support | The host build | "I implement this capability, at this version, and provide its services." |
| Activation | The operator | "Turn it on at this level for this host, pack and target. I accept the experiment." |
| Policy | The release | "This level is permitted, the versions are compatible and every prerequisite is active." |

The policy lives in [grooming-capabilities.mjs](../shared/adlc/runtime/grooming-capabilities.mjs). Hosts call `resolveGroomingCapabilities` and read the result. They never build the map themselves: `requireGroomingCapability` and the transition checks accept only a map the policy returned, so a hand-written `{ enabled: true }` is refused with `grooming_activation_unresolved`.

### Levels

| Level | Meaning | Needs |
| --- | --- | --- |
| `experimental` | Explicit opt-in to an unvalidated capability. Every output marks it `experimental: true`. | The activation document and its acknowledgement. Available for every capability in this release. |
| `validated` | The activation scenarios passed on both hosts. | The matrix row has `tested: true` and `releaseLevel: "validated"` or higher. |
| `production` | Released for general use. | `tested: true`, `releaseLevel: "production"`, a pinned release of the host in the matrix, and a host and pack that are not prereleases. |

The ceiling of a row is `experimental` while `tested` is not `true`, whatever `releaseLevel` claims. An entry without a `level` counts as a production request, so a bare `{ "enabled": true }` is blocked and its message tells the operator to choose `experimental`. A dependent capability cannot run at a higher level than any of its prerequisites.

### Checks per capability

Each capability, resolved in dependency order, must pass every one of these. The first failure becomes the capability's `code` and `reason`.

1. The host declares it with `enabled: true`.
2. The activation lists it without `enabled: false`, with an explicit valid `level`, and the level does not exceed the release ceiling.
3. The declared capability version is a real version (`0.0.0` is not), at least the matrix `minVersion`, and equal to the version the operator pinned.
4. The host identity is a supported host (`@polyforge/stacks` or `paperclip-polyforge-graph`) with a real version. Where the matrix pins a release, the host is at least that release. A host with no pinned release, today the Graph host, can only run `experimental`.
5. The pack is `adlc` at least `1.1.0` and below `2.0.0`.
6. A Graph host provides every service the capability uses.
7. Every prerequisite is active, at least at its required version, and at the same or a higher level.

| Capability | Prerequisites | Graph services |
| --- | --- | --- |
| `grooming-audit` | none | `groomingLedger`, `groomingObservations` |
| `grooming-remediation` | `grooming-audit` | `groomingLedger`, `groomingObservations` |
| `downstream-grooming-enforcement` | `grooming-remediation` | `groomingLedger`, `groomingObservations`, `groomingPrBindings`, `resolveGroomingPeReviewReceipt` |
| `maintenance-admission` | `downstream-grooming-enforcement` | none |
| `standalone-maintenance-admission` | `maintenance-admission` | `groomingStandalone` with `observeContractInventory`, `recallContractInventory` and `observeChange` |
| `grooming-merge-delegation` | `downstream-grooming-enforcement` | `observeProtectedInputs`, `resolveGroomingPeReviewReceipt`, `groomingObservations`; Portable does not support it |
| `architecture-grooming-offer` | `grooming-audit` | `groomingLedger`, `activeGroomingReviews` |

An offer needs the audit it would start. Turning off a prerequisite turns off everything that depends on it.

## The activation document

```json
{
  "kind": "grooming-activation",
  "version": 1,
  "scope": { "id": "C:/work/shop" },
  "host": { "id": "@polyforge/stacks", "version": "1.2.1" },
  "pack": { "id": "adlc", "version": "1.1.0" },
  "acknowledgement": {
    "statement": "I understand codebase grooming is experimental in this release: its activation scenarios have not passed on both hosts, it may change or be withdrawn without notice, and I accept responsibility for enabling it in this project.",
    "by": "Alex Operator",
    "at": "2026-12-18T10:00:00Z"
  },
  "expiresAt": "2027-01-18T10:00:00Z",
  "capabilities": {
    "grooming-audit": { "level": "experimental", "version": "0.1.0" },
    "grooming-remediation": { "level": "experimental", "version": "0.1.0" }
  }
}
```

* `scope.id` is the target the host reports. On Portable it is the project path. A copied file does not work in another project.
* `host` and `pack` pin the build the operator tried. After an upgrade the document no longer matches (`grooming_activation_host` or `grooming_activation_pack`) and the operator re-confirms it deliberately.
* `acknowledgement.statement` must be the exact text above (`EXPERIMENT_STATEMENT`), `by` names who accepts it and `at` is a UTC time that is not in the future.
* `expiresAt` is optional, must follow the acknowledgement and ends the experiment at that time.
* A capability not listed, or listed with `"enabled": false`, stays off. Each listed capability pins the version the host declares.
* Every field is checked on every use. Revoking the file, letting it expire or upgrading the host or pack stops grooming at the next admission, transition, resume or recovery.

## Host protocol

### Portable

Portable reads the document from the absolute path in `POLYFORGE_GROOMING_ACTIVATION`. Keep the file outside the repository, as with the trust file, so a pull request cannot enable grooming. A relative path, an unreadable file or invalid JSON blocks with `grooming_activation_invalid`.

To opt into the experiment:

1. Run `polyforge grooming capabilities --project DIR`. It lists each capability, whether it is active, the reason when it is not, and the ceiling of the release.
2. Create the document. `portableExperimentalActivation(project, { acknowledgedBy, capabilities?, expiresAt? })` from [grooming-host.mjs](../runtime/grooming-host.mjs) returns a document for this project that pins the running host, pack and capability versions and includes the acknowledgement. Nothing is written for you. Save its JSON, for example as `~/.polyforge/grooming-activation.json`, after reading the statement.
3. Set `POLYFORGE_GROOMING_ACTIVATION` to that absolute path in the environment of the process that runs `polyforge`.
4. Run `polyforge grooming capabilities` again and confirm each capability you need shows `active` with `experimental`.

The host version comes from the package's `package.json` and the pack version from the run, or the shipped `dist/portable/adlc/definition.json` when no run is involved. If either cannot be read the version is unknown and nothing activates.

### Graph host and the shared host API

`createAdlcHostApi` resolves capabilities from two services. Standalone maintenance also needs a complete trusted observation service. Without it the adapter disables the capability even if both support and activation are declared.

| Service | Returns |
| --- | --- |
| `services.groomingCapabilities()` | `{ [capability]: { enabled, version, ... } }`. Support only: what the host implements and the version of each. A delegation entry also carries `migration041`, `branchSync`, `delegationOptIn` and `groomingChecksOnDelegatedPath`. |
| `services.groomingActivation()` | `{ host: { id, version, scopeId }, activation }`. `host` is the trusted identity of the running build: `id` is `paperclip-polyforge-graph`, `version` its real release and `scopeId` the target the document must name (for example a company or deployment ID). `activation` is the operator document, or nothing when none is configured. The identity comes from the host build, never from the document. |

The pack identity and version come from the pack the host API runs. The services the host provides are the function or object entries of `services`. A missing `groomingActivation` service blocks everything with `grooming_activation_missing`. A host with no grooming services at all behaves as before and cannot start grooming.

## Where the gate applies

Every one of these re-resolves the capabilities. None caches an earlier admission.

| Path | Capability required |
| --- | --- |
| Start, submit, decide, review and recovery of `codebase-grooming` and `maintenance-change` runs | Audits require `grooming-audit`. Remediation also requires `grooming-remediation`. Maintenance requires `maintenance-admission` and all its prerequisites, including downstream enforcement. Standalone contracts also require `standalone-maintenance-admission`. |
| Remediation decisions and linked selections | `grooming-remediation` |
| Start, resume, recovery, PR binding, G5 and merge request of a downstream run that carries `grooming_handoff` | `grooming-remediation` and `downstream-grooming-enforcement`. Receipt-carrying verification also needs `maintenance-admission`, and the standalone admission `standalone-maintenance-admission`. |
| Recording a PE review receipt | `downstream-grooming-enforcement` |
| Delegated merge assessment | `downstream-grooming-enforcement`, then `grooming-merge-delegation` for the delegated path |
| Recording an architecture completion offer, listing or answering offers | `architecture-grooming-offer` |

When a capability is inactive:

* A grooming run stops with its code. Nothing is written, so a lapsed activation leaves the ledger and run files as they were.
* An ordinary run without `grooming_handoff` is unaffected. An `architecture-improvement` run still completes and records no offer. Hosts that offer no grooming services run exactly as before.
* Work bound to grooming cannot slip past by disabling grooming. A run for a pull request that grooming work bound still needs its handoff, and a run that carries a handoff stops until enforcement is active again.
* `polyforge grooming check`, `inspect` and `capabilities` are read-only and stay available.

Codes: `grooming_activation_missing`, `_invalid`, `_expired`, `_scope`, `_host`, `_pack`, `_unacknowledged`, `_level_required`, `_version`, `_unresolved`; `grooming_capability_unsupported`, `_not_activated`, `_unvalidated`, `_version`, `_dependency`; `grooming_host_unsupported`, `_version`, `_unpinned`, `_service_missing`; `grooming_pack_incompatible`.

## Tests

Grooming tests opt in the way an operator does. `groomingProject(t)` in [grooming-fixture.mjs](../test/helpers/grooming-fixture.mjs) writes an experimental document for the temporary project with `acknowledgedBy: "grooming-test-fixture"` and sets `POLYFORGE_GROOMING_ACTIVATION`. Pass `activation: ["grooming-audit"]` to enable fewer capabilities or `activation: false` to leave grooming off. No test sets `tested: true`, a flag or an environment shortcut.

[grooming-activation.test.mjs](../test/grooming-activation.test.mjs) covers the policy, the Portable protocol, revocation and recovery, offers and downstream receivers. [grooming-activation-host-api.test.mjs](../test/grooming-activation-host-api.test.mjs) drives the shared host API. Validated and production levels are exercised only on a policy built from a modified copy of the matrix with `createGroomingPolicy`. No host path accepts a matrix argument.

## Graduating a capability

Moving a capability beyond `experimental` is a release decision, not a configuration. After its [activation scenarios](codebase-grooming.md#integration-requirements) pass on both hosts, the release records `tested: true` and `releaseLevel` in the matrix, pins the tested host releases and updates the evidence. Until then operators can only run it as an experiment.
