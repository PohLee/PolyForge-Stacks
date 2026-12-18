# P0-1 Inventory and baseline

Status: delivered as a generated, checked artifact plus the findings below. Nothing here changes runtime behavior.

## Pinned sources

| Repository | Design baseline (full SHA) | Implementation base |
|---|---|---|
| PolyForge-Stacks | `0e0e854a2d6e742e6605660263090ab932d9ae69` | `origin/main` at `c762f85b3c79b0bbaaac4b7785f66bc75379bad3` |
| Paperclip-PolyForge-Graph | `6ef86342ec6e3785d3cbf30c9c7c473c9b51f21a` | `origin/main` at `34336e6ca08495f6d3161a3d0beb98639c491ecc` |

The baseline commits are ancestors of both `origin/main` heads. The only changes between baseline and head are the codebase-grooming feature (Stacks: 12 commits including one merge, 56 files; Graph: 8 commits including one merge, 62 files). Grooming adds the graphs `codebase-grooming@0.1.0` and `maintenance-change@0.1.0` and the decision types `grooming-*` and `maintenance-*`. Those are included in the matrix and marked in the gap report. The local worktrees that existed before this work were behind both baselines (Stacks `5489397`, Graph `48f1692`), so they were not used as a source.

Deployed versions are not inspectable from the repositories. Compare the deployed pack release digest with the digests recorded in `human-touchpoint-matrix.json` (`source.packs[].releaseDigest`) before relying on the matrix for a given installation.

## Method

`scripts/lifecycle-inventory.mjs` imports both shipped packs (`adlc@1.1.0`, `creative-team@1.0.1`) and enumerates every decision node and every review task that carries a decision type, in every graph version, for each run mode and each Portable approval path. For each node it applies two frozen copies of the real routing code:

- Portable: `nextRoute` and `harnessAgentRole` in `runtime/engine.mjs` (harness and signed approval paths).
- Graph: `policyWork` in `src/core/engine.mjs`.

Both copies live in `shared/adlc/decision/legacy.mjs`. The Portable test starts real engine runs (harness and signed) for eight synthetic rule shapes and requires the frozen copy to agree with the engine; the Graph repository tests cover the Graph side. The matrix itself is computed by the frozen routers over the shipped packs, not by running the engines on each node.

`--root` points the script at another checkout. Running it against a worktree at the baseline commit gives the baseline matrix.

Regenerate: `node scripts/lifecycle-inventory.mjs --matrix docs/delivery-optimization/lifecycle-p0/human-touchpoint-matrix.json --shadow docs/delivery-optimization/lifecycle-p0/portable-shadow-report.json`. A test fails when the committed matrix is stale.

## Result

75 graph versions with decisions (53 in `adlc`, 22 in `creative-team`; 82 graph versions in total, 7 have no decision node). 437 decision nodes per mode, 1,311 rows, 60 decision types on graph nodes. All 74 decision types that have rules, including the 14 that no graph node uses, are classified in `shared/adlc/decision/classes.mjs`; a test fails if a rule type is missing.

Human steps by decision class and mode (signed approval path; Graph gives the same counts, see "Hosts agree" below):

| Class | Nodes | Manual | Assisted | Autonomous |
|---|---:|---:|---:|---:|
| internal-process | 346 | 250 | 0 | 0 |
| routine-engineering | 25 | 9 | 0 | 0 |
| g1-commitment | 5 | 5 | 5 | 5 |
| g2-behavior | 4 | 4 | 4 | 4 |
| g3-visual | 21 | 21 | 4 | 4 |
| g4-architecture | 6 | 6 | 4 | 2 |
| g5-delivery | 23 | 23 | 18 | 2 |
| governance | 7 | 7 | 7 | 7 |
| **Total** | **437** | **325** | **42** | **24** |

Reading the table: in Manual, 259 of 325 human steps (80%) sit on decision types that the proposed classification treats as team-internal work (review dispositions, routing, scheduling, evidence receipts). That is the population the lifecycle plan targets. The classification is a proposal until product and QA ratify it. In Assisted and Autonomous the remaining human steps are commitments, deliveries and governance. G2 `requirements-acceptance` needs a person in all three modes today, including Autonomous.

The classification is a proposal. It becomes binding only after product and QA ratify it (P0-2 exit).

## Entry matrix

| Entry | Where it lives | Frozen samples | Result |
|---|---|---|---|
| Mode resolution, `full-auto` and `autonomous` | Portable `automationMode` in `shared/adlc/runtime/technical-workflow.mjs`; Graph `resolveAutomationMode` and `assertAutomationModeCeiling` in `src/host/automation-mode.mjs` | `entry-mode-samples.json`, 13 samples, checked by one test per host | 3 divergences (gaps G-01 to G-03) |
| `allowFullAuto` | `adlcProjectConfigSchema` in `product-method-contracts.mjs`; both mode functions | in the same samples | consistent: opt-in cannot raise the ceiling |
| Small-change independent review | `small-change-independent-review` has a Manual rule only. `scopeIssue` in `shared/adlc/runtime/small-change.mjs` requires `mode === 'manual'`. `small-change` can only be started by `human-owner` | matrix rows (2 locked rows in Assisted and Autonomous), `startRestrictedToHumanOwner` | mode lock confirmed. The contract keeps it (`mode-locked`) |
| Improvement and retrospective start | `graphStartRoles` and `shared/adlc/runtime/grooming-contracts.mjs`: `architecture-improvement` and `retro-correct` start with `principal-engineer` or `human-owner`. `retro-governance-approval` needs a human in every mode | matrix rows | no code path that lifts the lock was found in the files reviewed |
| Sync authorization | Portable `runtime/sync-authorization.mjs` and `shared/adlc/continuity/sync-grant.mjs`; Graph `src/plugin/sync-authorization.mjs` | existing branch-sync and sync-authorization tests | not re-sampled here (gap G-06) |
| Main-branch advance re-verification | Portable `runtime/pr-refresh.mjs`; Graph branch-sync tests | existing refresh tests | not re-sampled here (gap G-06) |
| Approval explanations | Portable `runtime/risk-brief.mjs`, `runtime/owner-language.mjs`; Graph `src/core/approval-brief.mjs` | existing approval-explanation tests on both hosts | not re-sampled here (gap G-06) |
| Portable harness versus signed, `harnessAgentRole`, `wait-human`, `decisionType` reviews | `runtime/engine.mjs` | matrix columns `portable.harness` and `portable.signed`; real-engine parity test | harness and signed produce the same human count today (325, 42 and 24) |

No mode lock is lifted automatically anywhere in this work.

## Hosts agree

For every shipped decision node and mode, "Portable signed needs a person" equals "Graph returns a human work item". There are zero differences (`signedVersusGraphDifferences: 0` in the matrix). This holds only for the pack versions in the matrix.

## Gap report

| ID | Finding | Evidence | Next owner |
|---|---|---|---|
| G-01 | Graph `resolveAutomationMode` does not recognize the spelling `autonomous`. `{automationMode:'autonomous', allowFullAuto:true}` resolves to `manual` on Graph and to `autonomous` on Portable. | sample `autonomous-with-opt-in` | Graph maintainer, before any Graph autonomous pilot |
| G-02 | Graph returns the raw alias `full-auto` where Portable returns `autonomous`. Graph rules are keyed by `autonomous`, so every consumer has to normalize. | sample `full-auto-with-opt-in` | Graph maintainer |
| G-03 | An unknown mode value throws on Portable and silently becomes `manual` on Graph. `autonomous` without opt-in downgrades silently, while `full-auto` without opt-in records a downgrade. | samples `unknown-mode-value`, `autonomous-without-opt-in` | Graph maintainer |
| G-04 | The `grooming-*` and `maintenance-*` decision types exist only after the baseline commits. Their classification is new. | matrix, `classes.mjs` | product and QA ratification |
| G-05 | Portable keeps a second, private copy of the mode function in `shared/adlc-creative-team/runtime/host-api.mjs`. A test compares the two copies as text. | `test/lifecycle-entry-samples.test.mjs` | Stacks maintainer |
| G-06 | Executable allow and refuse samples exist for mode resolution only. Sync authorization, main-branch re-verification and approval explanations are covered by existing tests that were not rewritten as shared samples. | entry matrix | QA, with P0-2 vectors |
| G-07 | Raw logs for SERVEXA-G2-R4-V13 are not in any repository. Only six aggregate numbers are known. Reopen triggers are unknown for all 12 version changes. | `test/fixtures/servexa-g2-r4-v13/manifest.json` | QA, needs access to the original machine |
| G-08 | 74 decision types have rules in the packs. 60 appear on a graph node and are in the matrix. 14 have rules but appear on no graph node: `product-scope-change`, `product-decision-replacement`, `priority-adjustment`, `graph-routing`, `technical-approach`, `scheduling-amendment`, `finding-disposition`, `cross-domain-design-disposition`, `concept-selection`, `product-design-acceptance`, `compatible-design-change`, `brand-direction-acceptance`, `brand-baseline-change`, `design-system-baseline-acceptance`. They are all classified, but the matrix and the shadow replay do not exercise them. They are probably reached through host APIs. That was not traced. | Stacks maintainer to list their entry points |
| G-09 | The deployed installation and its digest are not visible from the repositories, so drift between deployed and baseline versions is unmeasured. | n/a | release owner |
| G-10 | Interruption count, frequency, wait time and person receiving each prompt are not measured. The matrix counts decision nodes, not interruptions a person experienced. `src/core/automation-metrics.mjs` and `intervention-ledger.mjs` hold the Graph-side data. | n/a | P0-4a and metrics work |

## What P0-1 did not do

- It did not interview users or measure time. The matrix is a static, complete list of where a person can be asked. It is not a measure of how often.
- It did not read any real E11 log. See G-07.
- It did not inspect deployed installations. See G-09.
