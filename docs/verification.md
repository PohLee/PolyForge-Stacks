# Verification and release boundaries

The December 5, 2026 working trees target Stacks 1.0.0 and Core 0.8.12 based on main `799bae1b8adc82fb74d56df5d342cb082ca8d664` with the accompanying integration changes. Use both trees together. The registry package has not been published.

## Evidence by layer

| Layer | Exercise | Limit |
| --- | --- | --- |
| Definition parity | Rebuild and read back both Graph exports and all 70 versioned workflows, compare reviewed hashes, links, mappings, validator copies and method selections | Matching definitions alone cannot establish equivalent host behavior |
| Local journeys | Real request triage through needs-info and signed G1 hold, Creative intake through no-design-work, signed architecture child and output projection, handoff freeze and duplicate receipt | Sampled routes with fixtures |
| Domain and state | Positive and negative gate checks, stale decisions, bounded rework, conditional join, source pins, evidence, publication and merge guards | Some checks use direct adapter fixtures. Full G2 through deployment has not been replayed end to end in a local harness |
| Installation | Project and global selection, retained release routing, modified files, preview, rollback, interrupted transaction recovery, archived package in all three stack combinations | Windows exercised locally. See CI for other operating systems |
| Generic agent | A Terra sub-agent used an installed dual-stack project, the running guide and a disposable test key to take Creative intake through a signed needs-information decision. The hook reported an ended run with dispatch disabled | Synthetic owner and material, no production action |
| Native hook event | `npm run test:harness-events` runs real `SessionStart` events in Claude Code and Codex. Claude Code checks dispatch with Project Memory, independent review routing, and Paperclip routing. Codex verifies the hook context in its outgoing model request and uses real user-prompt events with proposal codes to confirm an independent review and a triage decision without keys. | Disposable projects and real clients with synthetic workflow inputs. The Codex endpoint is loopback-only. |
| Discovery | Codex CLI 0.173.0-alpha.4.1 listed the generic project skill as enabled. Claude Code 2.1.333 listed the Claude project and user skill paths. Its normal command listing missed the generic project path alone | Isolated CLI discovery with the installer entry text. No live model invocation through those clients. Other clients and reload behavior need direct checks |
| Core | Build and worker initialization, PostgreSQL suite, packaged host triage and composition, and Paperclip Docker scenarios | Disposable fixtures and local images. No production credentials, project writes or release deployment |

## Reproduce

1. In a clean checkout with Node.js 24.11 or newer run `npm run build`, `npm run check`, `npm run test:portable` and `npm run test:archive`. The archive test packs locally and runs npm exec offline with a temporary cache. Local research under `shared/adlc/docs` must be absent from both the Git file list and package contents.
2. Place the matching Core checkout beside this repository. Run `node scripts/sync-core.mjs ../Paperclip-PolyForge-Graph --check`. Set `POLYFORGE_CORE_WORKFLOW_CONTRACTS` to its absolute `src/core/workflow-contracts.mjs` path for the optional paired test. Run `npm test` here and the Core build, database tests and opt-in Docker checks there.
3. Inspect changes to the reviewed lock, licenses and host boundaries before distribution. Use a clean npm archive for smoke tests. Keep evidence from actual host runs separate from simulated observations.

## Operational limits

The harness drives the loop. It must independently verify model identity, separation, elapsed time, external documents, media, live repository state and credentials. A trusted observer signs claims for external facts. Treat unsupported checks as blockers. Protect local checkpoints and trust configuration with operating-system controls. Cross-host transfer requires manual ownership coordination and independent receiving-host authorization. There is no automatic ledger synchronization, publication, merge or deployment. See [execution](running.md), [domain checks](domain.md) and [transfer](handoff.md).
