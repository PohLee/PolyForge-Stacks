# Grooming prevention: the lint rule closed loop

The install step compares the actual handoff's rule ID, pattern, risk, manual-review requirement, approval subject and digest of the entire `prevention_proposals` artifact with the signed proposal and approval. Every approval must cover the merge time. High risk requires the owner approval in the handoff as well as the human PE. Handoffs lacking these bindings need a newly reviewed handoff. Only verified installed rules can receive new exemptions. Existing exemptions remain visible for cleanup.

Complete CI scans check accepted rules against the installed files and trusted signatures. They evaluate approval validity at acceptance so an existing rule keeps enforcing after its original approval expires. Reopening or rolling back a rule requires separate signed evidence.

Phase 3 of [codebase grooming](codebase-grooming.md#automatic-prevention-of-recurring-mistakes). A prevention rule is `active` only after every stage below was verified with signed, bound evidence. Writing `{ status: 'active' }` records nothing: the host rejects it. Nothing here edits a project, installs a rule or opens a PR. The rule ships through the ordinary approved delivery PR; this module only verifies what that delivery produced.

Code: [`runtime/grooming-prevention.mjs`](../runtime/grooming-prevention.mjs) (verification, scanners) and the `prevention-status` fold in [`shared/adlc/runtime/grooming-ledger.mjs`](../shared/adlc/runtime/grooming-ledger.mjs). Tests: `test/grooming-prevention.test.mjs`.

## Lifecycle

```
approve ─► install ─► ci-verify ─► validate ─► accept ─► (active)
   │          │           │           │          │
   └──────────┴───────────┴───────────┴──────────┴─► rollback · reopen · decline · defer
```

| Status | Transition | What the host verifies before it records it |
| --- | --- | --- |
| `approved` | `approve` | The LE-signed proposal (pattern, findings, standard, risk, rule, fixtures, config, CI files, samples, exemption policy, rollback) and a PE approval of the exact proposal digest, batch and approval subject. The PE is a different key and execution from the proposer, a human PE when the risk is high or the origin requires it, and the approval is inside `remediationApprovalMaxAgeDays`. |
| `installed` | `install` | A signature from an evidence attestor on the merged install PR, and the repository itself: the commit exists, is an ancestor of `HEAD`, and every approved file has the approved digest at the commit and still at `HEAD`. The PR must be bound (`pr-binding`) to the `handoff` of the approved batch, so only the authorized delivery can install the rule. |
| `ci-verified` | `ci-verify` | An attested CI observation for the install commit: the check is required on the protected branch for everyone (no admin bypass, no bypass actors); the violating sample fails CI and blocks the merge with the expected diagnostics; the correct samples pass; an exempted occurrence passes under a ledger exemption within the approved maximum; a rollback rehearsal that reverts the install commit passes. Each probe is its own run. |
| `validated` | `validate` | An attested scan report: the rule hits every violating sample with exactly the expected diagnostics and flags no correct sample, and the scoped baseline has no unexpected match. For an adapter the host has (built in `polyforge-pattern-scan`, or one registered in code) the host re-runs the **installed** rule file on the samples and the report must agree, so an attestor cannot vouch for a rule that does not fire. |
| `active` | `accept` | A PE signature over the verified chain, from a key and execution independent of the proposer, the approval and the installing author, confirming the seven controls (`approved`, `installed`, `ciBlocks`, `violationHit`, `correctClean`, `exemptionControl`, `rollbackControl`). The approval must still be current, and the files must still be installed at `HEAD`. |
| `rolled-back` · `reopened` · `declined` · `deferred` | `rollback` · `reopen` · `decline` · `defer` | A PE-signed disposition with reason, owner and evidence; decline and defer name the condition for revisiting; rollback names the revert. Lowering authority never needs more than any PE. None of these states is active. |

Stages are strictly ordered. A transition that does not follow the recorded status is refused, as is any attempt to skip a stage.

## Bypass and replay

- **No self-declared status.** `preparePreventionEvent` accepts only `{ type: 'prevention-status', ruleId, transition, evidence }`. A caller-supplied `status`, `record`, time or revision is refused or ignored; the returned event is rebuilt from verified evidence.
- **Signatures.** Every document carries `keyId` and an Ed25519 `signature` over `preventionSigningMessage(project, kind, doc)`. The key must come from the protected trust file (`POLYFORGE_AUTHORITY`) with the required kind and role: `lead-engineer` for proposals, `principal-engineer` for approval, acceptance and dispositions, an `attestor` key with `evidence-attestor` for install, CI and scan observations. The signed purpose differs per stage, and the message binds the project path.
- **Position binding.** Each document names `ruleId`, `generation` and `prev`, the digest of the previous lifecycle record. Evidence from another rule, generation or position is refused, so an old acceptance cannot approve a new installation.
- **Single use.** Pull request merges, commits, CI run IDs, report references and document digests are recorded; the same item cannot back a second transition or rule.
- **Idempotent replay.** Submitting identical evidence again returns the stored event, so `appendLedgerEvent` treats it as a no-op.
- **Time.** Observation and review times may not be in the future or earlier than the previous stage.
- **Re-verification.** `verifyPreventionRecord(project, ledger, ruleId, now)` repeats every signature check, the chain links, the approval age and the on-disk install. A rule whose files were removed or edited after acceptance is not active.
- **Legacy records.** Events written before this phase fold to `{ legacy: true, verified: false, active: false }` with their old fields intact. They stay readable and never count as active; after a verified lifecycle exists, a later legacy-format event is ignored (`legacyIgnored`).

Consumers use `isPreventionActive(record)` on `foldLedger(ledger).prevention[ruleId]`, and `verifyPreventionRecord` before relying on a rule to block work.

## Interface

```js
import { preparePreventionEvent } from './runtime/grooming-prevention.mjs';

// In recordLedgerEvents, in place of the plain append for a prevention-status event.
// `staged` is the ledger with the events prepared so far; `now` is the ISO time the host chose.
event = preparePreventionEvent(project, staged, event, now);
staged = appendLedgerEvent(staged, event).ledger;
```

`preparePreventionEvent(project, stagedLedger, event, now)` is synchronous and returns the verified event or throws (`Error` or `GroomingBlocked` with `prevention_unverified`). Other exports:

| Export | Use |
| --- | --- |
| `preventionSigningMessage(project, kind, doc)` | Bytes a signer signs; `kind` is one of `preventionDocKinds`. |
| `verifyPreventionRecord(project, ledger, ruleId, now)` | Re-verify before relying on an active rule: `{ active, reasons }`. |
| `checkPreventionExemption(ledger, exemption)` | For `exemption` events: owner, expiry within the rule's approved `maxDays`, verified installed rule. |
| `patternScanAdapter`, `commandScanAdapter(...)`, `registerScannerAdapter(adapter)`, `scannerAdapter(id)` | Scanners, below. |
| `validateRule({ adapter, ruleText, violating, correct })` | Prove a rule on samples. Read-only; used by the host and by CI. |

The ledger module exports `preventionTransitions`, `foldPreventionStatus` and `isPreventionActive`. Its `prevention-status` fold now keeps a verified record per rule (status, generation, sequence, chain digest, history, summary of the approval, install and acceptance).

### Evidence documents

| Transition | `evidence` | Signed by |
| --- | --- | --- |
| `approve` | `{ proposal, approval }` | `lead-engineer`, then `principal-engineer` |
| `install` | `{ install }` | `evidence-attestor` |
| `ci-verify` | `{ ci }` | `evidence-attestor` |
| `validate` | `{ scan }` | `evidence-attestor` |
| `accept` | `{ acceptance }` | `principal-engineer` |
| `rollback`, `reopen`, `decline`, `defer` | `{ disposition }` | `principal-engineer` |

The test file builds every document; start there for exact fields. A proposal's `files` lists the installed rule, fixtures, configuration and CI integration with their digests (`groomingDigest(utf8 text)`), and its `samples` are those fixtures.

## Scanners and rule validation

A scanner adapter turns the rule file and file contents into diagnostics (`{ ruleId, path, line }`).

- **`patternScanAdapter` (`polyforge-pattern-scan`)** is a dependency-free reference scanner. Its rule file is JSON: `{ "kind": "polyforge-pattern-rule", "version": 1, "ruleId": "...", "forbidCall": { "module": "legacy-sdk", "method": "fetchAll" } }`. It reports a call only in a file that imports the module (ESM default, namespace or named import, or `require`), after blanking comments and string contents. An unrelated class with the same method name, a mention in a comment or string and a local shim stay clean.
- **`commandScanAdapter({ id, command, args, parse })`** runs an external linter (ESLint, Semgrep, a project script) on the sample files copied into a temporary directory with a minimal environment. The command is configured in code by the host; a ledger event or proposal cannot choose or add one.

Try the reference scanner on a rule and samples, read-only:

```bash
node runtime/grooming-prevention.mjs validate --rule rule.json --violating bad.mjs:3 --correct good.mjs
```

It prints the report and exits 1 if the rule misses the violation (at the given line), reports anything unexpected, or flags a correct file. The test suite does the same in temporary git projects, including an external script run through `commandScanAdapter`.

## Limits

- The signature authority is the trust file, as for PE receipts and standalone closure. Someone who can rewrite both the ledger file and its checksum is outside the model; `verifyPreventionRecord` re-checks signatures and the repository on reliance.
- The built-in scanner is not a parser. It does not follow aliasing beyond import bindings, regex literals or calls inside template expressions. Use it for narrow, import-qualified call rules; put a real linter behind `commandScanAdapter` for anything type-aware.
- For adapters the host does not have, the attested scan report and the CI observation are the evidence; the host cannot re-run them. Baseline scan results are always attested, never recomputed here.
- `humanPeReviewRequired` in a proposal is the LE's declaration reviewed by the approving PE. The ledger holds no handoff origin to cross-check it.
- `checkPreventionExemption` is a helper the host must call for `exemption` events; recording an exemption does not require it yet.
- Rule installation, CI observations and attestor keys depend on the project providing them. Without an attestor key a rule stays below `active`.
