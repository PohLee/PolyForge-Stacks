# P0-2 Decision contract v1

Status: implemented as pure code with shared test vectors. **Observed in shadow mode only (P0-3). It grants no authority and no host executes its outcome.** Legacy routing keeps exclusive execution authority.

Canonical source: `shared/adlc/decision/`. Graph imports the same module through its trusted Pack import list (`decisionKernel`). There is one implementation, not two ports.

| File | Purpose |
|---|---|
| `contract.mjs` | `decide`, `checkInvariants`, `tallyVotes`, `negotiateContract`, `auditRecord`, constants |
| `classes.mjs` | Decision type to authority class registry |
| `legacy.mjs` | Frozen copies of today's Portable and Graph routing |
| `controls.mjs` | Section 2.4 control map (proposals, all pending) |
| `shadow.mjs`, `replay.mjs` | Difference classification and replay (P0-3) |
| `vectors/decision-vectors.v1.json` | Shared test vectors: 42 decision, 11 tally, 4 negotiation |

`decide` is pure. It reads no clock, does no I/O and never mutates its input. The caller supplies `now`.

## Outcomes

| Outcome | Meaning | Interrupts a person |
|---|---|---|
| `proceed` | The decider named in `decider` may settle it (`team` or `delegated-role`) | no |
| `internal-fix` | Blocking findings go back to the responsible role; only changed content is rechecked | no |
| `wait-evidence` | A fact is missing, unverifiable or the risk is unclassified. Collect evidence, never ask for a click | no |
| `ask-user` | Only the authority holder (`authority-holder` or `owner-personal`) can settle it | yes, once |
| `deny` | Refused: held, denied, prohibited by the organization, mode lock, revoked authority at execution, invalid context | no |
| `stop` | The attempt or budget is terminal. Stop the loop and report once | no |

## Order of evaluation (plan section 2.2)

1. Context and explicit limits: invalid context, denied, held, mode lock, organization prohibition, terminal state.
2. Evidence: incomplete evidence waits for evidence.
3. Risk: unknown risk waits for evidence and widens verification.
4. Unconditional human boundary: non-delegable actions and the `governance` class go to the person holding that authority (`owner-personal`). Unclassified decision types never get automatic authority.
5. Team work: `internal-process` and `routine-engineering` proceed as `team`. Blocking findings give `internal-fix`. High risk needs specialist evidence first.
6. Commitments and deliveries (`g1` to `g5`): high risk needs specialist evidence first. Manual always asks the authority holder. Assisted and Autonomous need one delegation that covers this exact decision. Without one the answer is `ask-user`. At execution time a delegation that stopped being valid gives `deny`.

## Modes (as implemented)

| Decision | Manual | Assisted | Autonomous |
|---|---|---|---|
| Team-internal and routine engineering | team | team | team |
| G1 to G4 commitments | ask the authority holder | needs a task delegation | needs a task or project delegation |
| G5 merge, release, external action | ask, per exact object | needs a delegation naming the action, target, environment and candidate | same |
| Non-delegable actions and governance | personal | personal | personal |

`full-auto` is read as `autonomous`. An unknown mode is `invalid-context`.

## Delegation validity

A delegation covers an action only if all of these hold. The first failing check is reported as `<delegationId>:<reason>` in `reasons`.

`malformed`, `not-human-issued`, `issuer-unverified`, `revoked`, `no-validity-window`, `not-yet-valid`, `expired`, `project-mismatch`, `assisted-requires-task-scope`, `work-item-mismatch`, `action-forbidden`, `class-not-covered`, `action-not-covered` (G5 only), `environment-not-covered`, `non-delegable`, `risk-exceeds-delegation`, `target-mismatch`, `environment-mismatch`, `candidate-changed`, `decision-version-changed`, `high-risk-needs-exact-decision`, `quota-exhausted`.

Rules worth stating plainly:

- No delegation never creates authority. The default risk ceiling is **low**. Medium must be listed. High needs `exact: true`, a matching bound object and specialist evidence.
- A delegation must be issued by a person through a trusted channel (`humanIssued` plus an `authorityRef`). The channel itself is built in P1-1. Until then no real delegation exists, and the vectors use test data.
- Assisted delegations are task-scoped and tied to one work item. Project scope is accepted only in Autonomous.
- A new head SHA, target or environment never reuses an older approval. The old one-merge sync grant therefore cannot be used for a release (vector `V-OLD-MERGE-GRANT-CROSS-ACTION`).
- Revocation is checked by id and by a revocation version. Execution rechecks everything and returns `deny` if authority changed.

Non-delegable actions: `payment`, `grant-permission`, `expand-permission`, `destructive-production`, `unverified-baseline-claim`, `change-governance`, `approve-control-exception`. An organization prohibition outranks every delegation.

## Multi-person decisions

`tallyVotes(policy, votes)` implements: single, any-qualified, and joint with quorum; one vote per eligible voter; order by commit sequence; the first terminal state wins; later votes are ignored with a reason; a reject in the same atomic batch as approvals wins; revoked votes do not count. Replay order does not matter (tested). Policy errors return `pending` with `error: 'invalid-policy'`.

## Versions, legacy and audit

- `negotiateContract(producer, consumer)` returns the highest common supported version or `{ route: 'legacy' }`. A host that does not know the contract keeps today's behavior.
- Legacy behavior is frozen in `legacy.mjs` and checked against the real engines: real Portable runs (harness and signed) and real `GraphEngine` runs for seven rule shapes. The existing sync-authorization adapters (`runtime/sync-authorization.mjs`, `src/plugin/sync-authorization.mjs`) and the one-merge clause are untouched.
- `auditRecord(input, result, { at, supersedes })` returns a deterministic record (`polyforge.decision-audit/1`) holding identifiers, the outcome, reasons and two digests. It never stores evidence text. A superseding decision links the older digest, so history is append-only by construction.
- Graph is pinned to the exact vector file by digest (`decisionContractPin`). A test fails if the vectors change on one side only. `contract-pin.json` holds the Portable side.

## Control map (plan section 2.4)

Four controls are proposed. Every one has `qaVerdict: pending` and `approval: proposed`. `controlMayActivate` is false for all of them and a test enforces it.

| Control | Replaces | Fallback when unproven |
|---|---|---|
| `C-DUAL-DRAFT-EGM` | Two drafts, then independent EGM with consecutive clean rounds | Run both drafts, EGM and the original convergence rule |
| `C-FULL-RE-REVIEW` | Full re-review by every seat after any revision | Full re-review; absent seats are never dropped |
| `C-HUMAN-PROOF` | Human confirmation of proof and every G1 to G5 decision | Missing evidence waits; missing authority follows the original gate |
| `C-BUDGET-RETRY` | Per-node rework limits | The stricter limit, keeping rejected and stopped states |

The author of this change is not the independent QA. Nobody has judged "equal or stronger", "needs rule change" or "cannot prove" yet. That judgment, and the product contract owner's approval, are required before any shadow `expected-removal` can become a real removal.

## Decisions that need ratification

1. The class of each of the 74 decision types (`classes.mjs`). Two were moved after the first replay: `technical-contract-approval` and `architecture-improvement-authorization` are `routine-engineering`, because both are agent-decided in every mode today and a G4 class would have added a person to Manual runs.
2. `small-change-independent-review` stays locked outside Manual (`mode-locked`).
3. The default risk ceiling (low) and the rule that high risk needs `exact` plus specialist evidence.
4. Whether `g3-visual-auto-approval` and `implementation-merge-approval` need a delegation in Assisted. Today an agent role decides them. The shadow report lists them as tightenings.

## Exit criteria

| Criterion | Evidence |
|---|---|
| Positive and negative vectors for three modes, overreach and revocation as shared vectors | 42 + 11 + 4 vectors; both hosts run them (`test/lifecycle-decision-contract.test.mjs`, `tests/plugin/decision-shadow.test.mjs`) |
| Old behavior frozen | `legacy.mjs` verified against real engines |
| Control map and pending changes listed separately | `controls.mjs`, table above |
