# Lifecycle decision refactor, P0 batches

Implements P0-1, P0-2 and P0-3 of the lifecycle refactor plan. Nothing here changes what a run does today. The new contract is observed in shadow mode only.

| Batch | Document | Generated or executable artifacts |
|---|---|---|
| P0-1 Inventory and baseline | [p0-1-inventory.md](p0-1-inventory.md) | `human-touchpoint-matrix.json`, `entry-mode-samples.json`, `test/fixtures/servexa-g2-r4-v13/manifest.json` |
| P0-2 Decision contract | [p0-2-decision-contract.md](p0-2-decision-contract.md) | `shared/adlc/decision/`, `contract-pin.json` |
| P0-3 Two-host shadow | [p0-3-shadow-report.md](p0-3-shadow-report.md) | `portable-shadow-report.json`, Graph `src/plugin/decision-shadow.mjs` |

Tests: `npm run test:lifecycle` here, and `tests/plugin/decision-shadow.test.mjs` plus `tests/core/lifecycle-entry-samples.test.mjs` in Paperclip-PolyForge-Graph.

Open items that block later batches:

1. Product and QA ratification of the class of every decision type, and an independent QA verdict on each control in `controls.mjs`.
2. Raw logs for SERVEXA-G2-R4-V13 (only six aggregates are known).
3. Real two-host acceptance for each removal, which waits for P0-4b and for Paperclip testing to resume.
