# Host capability gaps

This is an implementation status record, not a reduction of PRD v0.5. A safe refusal prevents unsupported activation; it does not satisfy a positive acceptance case. The published legacy workflows remain available with their existing gates.

## Portable

The signed scheduler controller implements enable, admission, start, exit, never-started proof and cost reconciliation. Nonces, intents, reservations and effects commit through one host custody transaction. Handoff reads the same occupancy source. Isolated tests exercise competing processes, replay, crash-before-commit, rollback detection and settled handoff.

Production activation still requires these host capabilities:

- Protected atomic custody with a rollback-resistant head, plus anchoring for the continuity owner ledger. A checksum or a same-user file permission is insufficient.
- Authenticated, idempotent harness dispatch. The current hook emits routing instructions; it cannot itself create an execution and obtain a durable receipt bound to the reservation, actor, session and model.
- Protected broker discovery and IPC. Command JSON cannot install a caller identity, custody implementation or attestor. Under the owner-accepted local trust level below, the local host constructs these itself.
- An attestor that observes actual executions and provider usage. Locally generated fixture signatures establish the receipt protocol only.

OpenCode 2.5.1 is now the selected live-test harness. Its local API provides
idempotent `session.create` and `session.prompt` operations with caller-assigned
IDs. A real isolated metadata-only probe repeated both operations and received
the original session and message without duplication; the prompt used
`resume:false`, invoked no model and the test session was archived. This removes
the need to discover an entirely new spawn API for OpenCode. Integrating that API
with protected broker custody, reservation-bound dispatch, actual execution
receipts and recovery is still required. The metadata probe does not establish
isolated execution, model identity or successful scheduling.

The private decision exporter and matrix journal are executable host components. They still require actual protected services and engine integration. The matrix resource service must fence stopped leases, including a reservation request that completes after reconciliation. Independent manifest certification remains unavailable. Creative 0.2 is not enabled.

The matrix journal pins a finite `maxAttemptsPerRow` when creating a job (default
three). Every reservation attempt consumes one row attempt, including capture or
signing failures. This is separate from `matrixRuns`, which continues to count
job starts; resuming one job does not create an extra regression or job charge.
Reservation reconciliation cannot turn an unsigned or unverified capture into a
completed result. Requested provider, actual provider and fallback reason remain
in the signed row evidence.

### Owner-accepted local trust level (Portable)

The owner decided that Portable standalone use does not need the protected
custody, broker or independent attestor described above. This is a deliberate
reduction of the PRD's strongest evidence tier, recorded here so it is not read
as an implementation of it. Portable now runs scheduling through a local host
(`runtime/scheduler-local-host.mjs`):

- **Ledger:** `scheduler-local-custody.mjs` keeps an append-only, hash-chained
  ledger outside the workspace (`~/.polyforge/hosts/<project>/custody`). It
  detects edits, truncation and out-of-band appends. It does not resist anyone
  who can rewrite both the log and its head file, including the machine owner,
  and it is not a rollback-resistant anchor. Agents are told by prompt policy
  not to touch it.
- **Signatures:** the host holds the owner and observer keys itself and signs
  when the lead runs a `schedule` command. The controller's binding, nonce,
  replay and state checks still run unchanged, but a signature here does not
  prove that a human approved the action or that an independent observer saw
  the execution. `localProfile` declares `operator-protected` custody for the
  controller without any protection check behind it.
- **Dispatch and receipts:** `opencode-dispatch.mjs` and `scheduler-dispatch.mjs`
  create the session and prompt with deterministic IDs derived from the
  repository common root, run and entry (session and prompt creation idempotency
  checked by hand against a real OpenCode 2.5.1 server with `resume:false`, no
  model call; the repository tests use a fake). Before the first request an attempt record binds
  the reservation to one OpenCode server; a retry against another server is
  refused. Only the call that created that record may release the reservation,
  and only when session creation itself was rejected with a 4xx and the session
  is proved absent (404). Every other failure leaves it reserved for an explicit
  retry. Concurrent dispatches of one entry are not serialized: run one lead per
  run. Only the session ID reaches the ledger. The message ID and the requested
  and reported model are printed in the command result, not stored. There is no
  independent attestor: cost and model data are best-effort records for spot
  checks.
  Whether OpenCode runs the session in the intended project directory is not
  verified; dispatch sends none.
- **Engine gate:** a scheduled run may start and plan tickets without a host.
  After `plan-tickets` completes, `status`, `submit`, `review`, `decide` and the
  other gated engine calls refuse until the steps below are done: `schedule propose` (records the proposal in
  the checkpoint) and `schedule enable` are required. The gate checks that this
  run has its own enable record for the current plan. It is an enable check,
  not proof of admission, and `publishCouncil` has no gate call. Handoff freeze
  refuses while this run has unreleased local reservations, holds the scheduling
  root lock while it freezes, and admission is refused against a frozen checkpoint.
- **Known limitations:**
  - A lock left behind by a killed process (for example
    `custody/lock/.scheduler.lock`) is never cleared automatically and blocks every
    later open with a `Scheduling scope is locked` error that names the file.
    Confirm no process is using it, then delete it; the ledger repairs itself on
    the next commit.
  - Requests have no timeout, so a hung OpenCode server hangs the CLI while the
    entry stays reserved.
  - Reworking the approved plan after `enable` is not supported (start a new run).
  - `schedule checkpoint` and `resume` do not read the local ledger.
  - The path from `start` through real graph progression to `propose`/`enable` has
    not been exercised, only checkpoints with a completed `plan-tickets`.
  - Scheduled runs must use assisted (signed) mode.
  - Key-file permissions on Windows are not verified.
- **Still not delivered:** Graph/Paperclip, real model execution evidence, the
  130 live-host records and independent certification.

## Graph

The capacity service performs complete-group admission with revision guards, retries and persistent commitments. The authenticated worker routes inspect native Lead dispatch, heartbeat, checkout, project and configured-seat facts. PostgreSQL tests exercise the actual store, service and route code with a simulated native SDK.

Production admission remains closed because:

- There is no demonstrated SDK mechanism to exclude unrelated native wakes or external legacy dispatchers throughout admission and execution. Plugin revision guards fence plugin state; they do not claim to lock arbitrary native public-table changes.
- The native reader cannot yet derive all approved-plan, parent-obligation, per-unit completion, pre-review and finishing-reserve facts. It refuses to trust serialized eligibility or self-declared signoff.
- A heartbeat run ID does not prove a separate model session. Authoritative executed-model identity and cross-seat isolation still require native evidence.
- Candidate-bound receipts, independent review and inherited continuation budgets need authoritative readers before a scheduled run can use an apply path. Removing a run's scheduling field cannot route a scheduled graph into legacy merging.

Native observation recording retries transaction deadlocks and serialization
failures at most three times while handling the authenticated event. Exhaustion
is logged as not recorded and never prevents legacy heartbeat recovery.
Verification remains blocked on missing observations. There is no durable retry
queue or backfill from later heartbeat snapshots: those snapshots cannot prove
the checkout and context at the missing start. Operational recovery of an event
lost after retry exhaustion remains an integration requirement.
The same bounded retry applies when the issue lookup or checkout-owner API
exposes those transaction errors as top-level SQLSTATE codes. The installed
SDK represents cross-RPC failures with numeric JSON-RPC error codes; preservation
of the original SQLSTATE through that boundary is not established. Injected-error
tests prove the callback policy, not production RPC retry. Wrapped or unclassified
failures warn and remain unproved. Do not infer SQLSTATE from message text.
Genuine checkout mismatches remain unproved. Retries have no backoff or durable
queue; production contention handling remains an integration requirement.

Native active-ticket snapshots must explicitly include a writes array for each
ticket; read-only work declares an empty array rather than omitting the field.
Optional boundary evidence must be an array of nonempty reference strings, with
a nonempty string combinedCheck for the overlap exception. The shared kernel
validates both the planned and active sides; a truthy length property is not
boundary proof. Sparse arrays are invalid even when native JavaScript producers
provide them without JSON serialization: every index must contain a reference.
This includes write paths and the active-ticket list itself, not only boundary
references. Native readers must provide an explicit dense writes array; an empty
array denotes read-only work. The shared readiness and eligibility reducers reject
malformed snapshots before checking conflicts. Only tickets from the approved
plan may normalize the plan schema's optional omitted writes field to an empty
array when projected as active work; missing native fields cannot use that default.

Stacks CI uses an immutable Graph Core compatibility fixture, refreshed to
`18510bc`; it is not a latest-paired-host claim. Graph CI checks its plugin head
against the explicitly pinned Stacks head and performs the paired build. The
local final build also records both exact clean source heads. Reciprocal Git
commit pins cannot name each other's future commits, so these two validation
purposes remain explicit and full paired claims use the latter evidence only.

Only approved inseparableGroups and explicit coupled requests require atomic
admission. Wave and candidate collections also drive review-strength comparison;
they do not require an entire Wave to start together. Ready subsets retain the
same Wave quota, and sealed candidate membership remains immutable. Requiring
whole-Wave admission would prevent legitimate sequential progress at an agent
cap of one.

Private decision export storage, filtered projection and authenticated-owner recovery are implemented at the component boundary. The production worker must construct their access services and routes from native authority before advertising that capability. Durable freeze/thaw also needs its protected keys, exact receiver refusal service and an epoch-aware capacity bridge after thaw.

## Validation and remaining acceptance

Unit, isolated process, disposable PostgreSQL and fake-SDK results are source validation. They are not browser captures, real model execution receipts or the required 130 live-host records. Live Paperclip testing remains paused at the owner's request. No production or pilot certification is granted.

The owner selected OpenCode for isolated Portable testing with one concurrent
free-model request. A real standalone invocation of
`opencode/deepseek-v4.1-flash-free` returned HTTP 429 `provider.free-limit` before
an assistant response. It supplied a retry delay of 4,054 seconds. No paid
fallback or Paperclip invocation was made. This failed smoke attempt establishes
neither Portable activation nor any of the required live acceptance scenarios.

The next integration must provide the missing host interfaces or extend the host runtime. It must retain F27 compatibility, existing approvals and stop decisions, all mandatory reviews, exact-version evidence and independent authority. These requirements must not be removed to obtain a passing local test or Council verdict.
