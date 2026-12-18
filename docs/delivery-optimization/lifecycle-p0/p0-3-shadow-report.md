# P0-3 Two-host shadow judgment

Status: implemented on both hosts. **Legacy logic keeps exclusive execution authority. The shadow only records differences.** A host that never turns it on behaves exactly as before.

## What was built

| Piece | Where | Behavior |
|---|---|---|
| Difference classifier | `shared/adlc/decision/shadow.mjs` | Compares the frozen legacy route with `decide` and classifies each pair as `equivalent`, `expected-removal`, `expected-tightening`, `defect` or `unknown` |
| Replay | `shared/adlc/decision/replay.mjs`, `scripts/lifecycle-inventory.mjs` | Enumerates every decision node of both packs, for three modes, both Portable approval paths and two input profiles, and replays them offline |
| Graph observer | `GraphEngine({ decisionShadow })` in `src/core/engine.mjs`, adapter `src/plugin/decision-shadow.mjs` | `getWorkItems` hands frozen copies of decision work to `observe`. Return value ignored, errors swallowed. Off unless an observer is passed |
| Portable live hook | not added | See "Not done" |

Zero side effects is enforced, not promised: the replay deep-freezes its inputs, so any write throws and is recorded as a defect. A test proves this with an input-mutating decider, and another proves that a throwing observer or sink leaves the Graph work items identical.

## Classification rules

- `expected-removal` needs a named proposed control (`C-HUMAN-PROOF`) and a vector that exercises that class and decider. Without both the pair is `unknown`. The cited reason must also be the one the decider uses (`team-decision`, `delegated-decision`). The invariant check recomputes the decision class and risk from the input, so a proceed that misreports them is a defect, and the classifier applies the same check to every outcome other than an invalid context. It also requires specialist evidence at high risk, no blocking findings, an in-scope commitment, and, for a delegated removal, a grant that is present in the input and still valid when re-verified independently.
- `expected-tightening` needs the rule that causes it, who is affected and the migration. The rule basis, affected users and migration strings are in the report. Every reason the contract can give for an ask, a gate or a refusal has a predicate that is checked against the input: `on-hold` needs `state.held`, `no-covering-delegation` needs grants that really do not cover the action, `authority-no-longer-valid` needs an accepted grant that no longer covers it, and so on. An outcome that skips a limit that applies (hold, denial, lock, organization prohibition, terminal state) is a defect. A reason without a predicate, including inherited property names such as `constructor`, is a defect. When a replacement decider is injected, any divergence from the reference contract is also a defect. Tests replay deciders that refuse everything, ignore grants, relabel a commitment as team work, misreport risk, or invent a grant, and all are reported as defects.
- `defect` is anything that violates an invariant (proceeding without evidence, with unknown risk, on a non-delegable action, on a governance or unclassified type, in Manual for a commitment, while held, denied or locked) or proceeds where the legacy router has no rule.
- `unknown` is a pair no rule explains.

## Result (offline replay, both packs)

1,311 node-mode rows, replayed through 2 Portable approval paths and 2 input profiles: **5,244 comparisons**.

| Kind | Count |
|---|---:|
| equivalent | 3,972 |
| expected-removal | 1,140 |
| expected-tightening | 132 |
| **defect** | **0** |
| **unknown** | **0** |

Profiles. `no-delegation` is today's reality: no delegation can exist yet. `delegated-low-risk` is hypothetical: it gives a valid task or project delegation, to show where a removal would happen once P1-1 issues real ones. Do not read the second profile as something that is already possible.

**Removals** (a person is replaced by the team or by a delegated role):

| Class | Mode | Comparisons | Needs |
|---|---|---:|---|
| internal-process | Manual | 500 per profile (250 nodes x 2 paths) | `C-HUMAN-PROOF`, vector `V-TEAM-INTERNAL`. No delegation needed |
| routine-engineering | Manual | 18 per profile | `C-HUMAN-PROOF`, `V-TEAM-ROUTINE` |
| g1 to g5 commitments and deliveries | Assisted, Autonomous | 104 total | `C-HUMAN-PROOF`, a valid delegation, `V-DELEGATED-G1` to `V-DELEGATED-G5`. Only in the hypothetical profile |

So the removals that need no new delegation are the 259 Manual nodes that sit on team-internal decisions. They still depend on `C-HUMAN-PROOF`, whose verdict is `pending`, and on product and QA ratifying the class assignment. Everything in Assisted and Autonomous also depends on delegations that do not exist yet.

**What the zero counts prove.** The classes in `classes.mjs` decide which types count as team-internal, and a removal is labeled expected for every type in those classes. "0 defects, 0 unknown" therefore proves that the contract and the labels are consistent and that the invariants hold. It does not prove that each class assignment is right. The committed `portable-shadow-report.json` lists the decision types behind every removal signature, `--check --shadow` (run by a test) fails when it goes stale, and so moving a type between classes shows up as a reviewed diff. In Manual, team classes also proceed at high risk once specialist evidence exists. Today a person decides there, so this is the largest change to the meaning of Manual, and it is on the ratification list.

**Tightenings** (an agent decides today, a delegation would be required):

| Class | Assisted | Autonomous | Decision types |
|---|---:|---:|---|
| g3-visual | 34 | 34 | the design director's dispositions, `g3-visual-auto-approval` |
| g4-architecture | 4 | 8 | `technical-design-acceptance`, `design-drift-disposition`, `architecture-acceptance` (Autonomous) |
| g5-delivery | 10 | 42 | `implementation-merge-approval`, and in Autonomous `code-delivery-disposition`, `implementation-acceptance`, `verification-acceptance` |
| Manual, any class | 0 | | |

Every tightening applies only after the new path is enabled. The legacy path keeps deciding until then. The cost is real: someone has to issue those delegations, or Assisted loses automatic merge approval it has today. Section "Decisions that need ratification" in the P0-2 document lists it.

**Two locked rows** (`small-change-independent-review` in Assisted and Autonomous) are `equivalent`: legacy has no rule, the contract returns `deny` / `mode-locked`.

## Hosts agree

Both hosts call the same `decide()` with the same replay input, so equal conclusions hold by construction; the only host-specific input is the mode lock derived from each host's legacy rule lookup. The evidence that matters is that the legacy permission routes agree (see P0-1) and that `compareHosts` reports no mismatch, missing, extra or duplicate subject. Graph's own replay over the same packs also ends with zero unknown and zero defect (tested). Its counts differ because Graph has one approval path, not two.

## Exit criteria

| Criterion | Status |
|---|---|
| Differences classified as removal (with control and vector), tightening (with rule, users, migration), defect or unknown | done, in the report |
| Unknown is zero | 0 |
| Unfixed defects are zero | 0. One real defect was found and fixed during replay: the contract would have let the team decide `small-change-independent-review` where the pack has no rule outside Manual. The contract now honors a mode lock reported by the host |
| Equal inputs give equal conclusions on both hosts | verified offline |
| Shadow path has zero side effects | enforced by frozen inputs and swallowed observer errors, tested |
| Real two-host substitution proof for each removal | **not done, by design.** The plan places it before each feature is enabled (P0-4b and P1-2). Control verdicts are all `pending` |
| Paperclip real-host acceptance | **not done.** Paperclip live testing is paused by the owner. Fixtures do not count as real-host acceptance |

## Not done

- No live Portable hook. The Portable engine is not modified. Adding one would touch checkpoints and run files, and the replay already covers every node. If a live Portable observation is wanted, write it to a separate append-only file outside the run directory, gated by an environment flag, and prove it leaves checkpoint digests unchanged.
- Live Graph records assume low risk, complete evidence, no delegation and a work item equal to the run id, because stable work items (P0-4a), risk records and delegations (P1-1) do not exist. Each record lists these assumptions. A live record therefore tests authority only, not evidence or risk.
- Fourteen decision types that appear on no graph node are classified but not replayed (gap G-08 in the inventory).
- Interruption counts per run are not measured (gap G-10).

## Run it

```
node scripts/lifecycle-inventory.mjs --matrix docs/delivery-optimization/lifecycle-p0/human-touchpoint-matrix.json \
  --shadow docs/delivery-optimization/lifecycle-p0/portable-shadow-report.json   # Stacks, regenerate
npm run test:lifecycle                                                             # Stacks tests
node --test tests/plugin/decision-shadow.test.mjs tests/core/lifecycle-entry-samples.test.mjs   # Graph tests
```

Enable the Graph observer: `new GraphEngine({ store, decisionShadow: createDecisionShadow({ sink }) })`, with `createDecisionShadow` from `src/plugin/decision-shadow.mjs`. The `sink` should append to a store that no routing code reads.
