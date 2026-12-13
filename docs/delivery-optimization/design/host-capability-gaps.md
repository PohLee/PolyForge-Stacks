# Host capability gaps

This is an implementation status record, not a reduction of PRD v0.5. A safe refusal prevents unsupported activation; it does not satisfy a positive acceptance case. The published legacy workflows remain available with their existing gates.

## Portable

The signed scheduler controller implements enable, admission, start, exit, never-started proof and cost reconciliation. Nonces, intents, reservations and effects commit through one host custody transaction. Handoff reads the same occupancy source. Isolated tests exercise competing processes, replay, crash-before-commit, rollback detection and settled handoff.

Production activation still requires these host capabilities:

- Protected atomic custody with a rollback-resistant head, plus anchoring for the continuity owner ledger. A checksum or a same-user file permission is insufficient.
- Authenticated, idempotent harness dispatch. The current hook emits routing instructions; it cannot itself create an execution and obtain a durable receipt bound to the reservation, actor, session and model.
- Protected broker discovery and IPC. Command JSON cannot install a caller identity, custody implementation or attestor. The CLI reports this capability gap instead of activating scheduling.
- An attestor that observes actual executions and provider usage. Locally generated fixture signatures establish the receipt protocol only.

The private decision exporter and matrix journal are executable host components. They still require actual protected services and engine integration. The matrix resource service must fence stopped leases, including a reservation request that completes after reconciliation. Independent manifest certification remains unavailable. Creative 0.2 is not enabled.

## Graph

The capacity service performs complete-group admission with revision guards, retries and persistent commitments. The authenticated worker routes inspect native Lead dispatch, heartbeat, checkout, project and configured-seat facts. PostgreSQL tests exercise the actual store, service and route code with a simulated native SDK.

Production admission remains closed because:

- There is no demonstrated SDK mechanism to exclude unrelated native wakes or external legacy dispatchers throughout admission and execution. Plugin revision guards fence plugin state; they do not claim to lock arbitrary native public-table changes.
- The native reader cannot yet derive all approved-plan, parent-obligation, per-unit completion, pre-review and finishing-reserve facts. It refuses to trust serialized eligibility or self-declared signoff.
- A heartbeat run ID does not prove a separate model session. Authoritative executed-model identity and cross-seat isolation still require native evidence.
- Candidate-bound receipts, independent review and inherited continuation budgets need authoritative readers before a scheduled run can use an apply path. Removing a run's scheduling field cannot route a scheduled graph into legacy merging.

Private decision export storage, filtered projection and authenticated-owner recovery are implemented at the component boundary. The production worker must construct their access services and routes from native authority before advertising that capability. Durable freeze/thaw also needs its protected keys, exact receiver refusal service and an epoch-aware capacity bridge after thaw.

## Validation and remaining acceptance

Unit, isolated process, disposable PostgreSQL and fake-SDK results are source validation. They are not browser captures, real model execution receipts or the required 130 live-host records. Live Paperclip testing remains paused at the owner's request. No production or pilot certification is granted.

The next integration must provide the missing host interfaces or extend the host runtime. It must retain F27 compatibility, existing approvals and stop decisions, all mandatory reviews, exact-version evidence and independent authority. These requirements must not be removed to obtain a passing local test or Council verdict.
