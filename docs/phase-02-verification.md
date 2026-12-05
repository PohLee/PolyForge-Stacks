# Phase 02 verification

Verified locally on December 5, 2026 with Node.js 25.2.1 on Windows. Core was based on upstream main `799bae1b8adc82fb74d56df5d342cb082ca8d664` (0.8.12) with the accompanying local Stacks changes. Use both working trees together.

## Definitions

| Pack | Version | Release digest |
| --- | --- | --- |
| adlc | 1.0.0 | `sha256:c32b1b91d8170b23b8ea98508de32b75e1b1776dd73f97eb7b082756b670394c` |
| creative-team | 1.0.0 | `sha256:5289e1599006257f34258de2d20d5f6d6e8ca9d3574a0c69c7abebf049b5ba8f` |

The build verified 70 graph versions and 280 portable files. It excluded the pre-admission intake and discovery graphs, the Creative intake version with an undeclared outcome, and historical composition parents pinned to obsolete Pack releases.

## Checks performed

| Check | Result |
| --- | --- |
| Stacks build, language scan and output comparison | Passed |
| Stacks domain, integration and portable tests | 281 passed |
| Portable comparison and five portable tests with Node filesystem reads restricted to Stacks | Passed without Core access |
| Core build, embedded catalog and worker initialization | Passed |
| Core suite with isolated PostgreSQL 18 | 1,128 passed. The Docker test ran separately. |
| Core Docker test with an authenticated Paperclip host | Passed intake, implementation, verification, manual waiting, human acceptance, QA retry and restart recovery |
| Isolated packaged intake | Rejected a wrong actor, accepted the valid submission and replay, and finished at needs-info with exactly three successful assignment heartbeats |
| Official host workflow composition | Completed brand-foundation-composed, system-architecture-workflow, architecture-review-composed and code-delivery-workflow |

The packaged checks used Paperclip 2026.1117.0 and Core archive SHA-256 `1f5bd241a6095d81ff8e46e5eb8eeadc1f7a18dea7d9ed981562913778f8f77f`. The local fixtures use synthetic projects and process agents. The intake fixture records a checkout comment because the host otherwise schedules extra missing-comment heartbeats. The three-dispatch assertion stays strict.

## Limits

D3 tests use controlled model inventory and execution receipts. No live vendor was contacted. The tests do not certify model quality, local approval authentication, cross-host concurrent writes, production deployment or the future installer. The historical Core 0.8.0 Marketing enhancement scenario is outside this catalog. No release was published.
