# PRD 02 · Reliable handoff, recovery and incremental verification

> **Status: specification, partially implemented.** The scheduling, continuity and efficiency kernels exist as components and are tested on fixtures, but nothing here is activated for production and the full PRD is not delivered. See [implementation status](implementation-status.md) and [host capability gaps](design/host-capability-gaps.md).

Draft v0.5 · P0 · Requires [Phase 01](01-flow.md) · [Release contract](README.md)

## 1. Problem and success criteria

The GR3-PERMS developer returned control before full checks finished. A coordinator had to take over logs. GR3-I1 produced a delayed receipt. E01 contract revisions exposed omissions across event and permission catalogs and schemas.

A successor should see the version under test, active work, pending decisions and owners, invalidated proof, and the first side effect after recovery. Retain failures and costs. Each result changes the ledger at most once.

Cover local recovery, cross-host materials, plan and contract amendments, incremental checks, generated files and authority. Exclude live process migration, credential sharing and distributed transactions between services.

## 2. Delivery ledger and interface

### P2-01 · Shared record

Use authoritative checkpoints or persistent Graph records. Derive progress and handoff summaries from events. Write intent before side effects and record receipts afterward. Both hosts may store these fields differently.

| Object | Required fields |
|---|---|
| Delivery and plan | Project, delivery, run, definition, contract pins, policy, amendment, writing host, owner, increasing revision |
| Wave and ticket | waveId, candidateId, target branch, queue position, ticket, dependencies, criteria, risk, worktree, base, source commits, candidate SHA, state, owner and next action |
| Attempt | Node, attempt, operation ID, execution ID, agent identity, actual model, reservations, last confirmation, terminal source |
| Check | ID, handle, subject, environment and command digests, resources, result, log location and digest |
| Evidence and decisions | Type, original version, criteria, issuer, scope, validity, invalidation reason, replacement and authority |
| Blocker | Reason, first and latest times, affected tickets, owner, recovery conditions, next check and closure evidence |

Show development complete, awaiting checks, review or decision, integrated and accepted counts separately. Do not recount repairs. Filter by wait, pool, dependency and owner. Distinguish unknown, paused, frozen, blocked and failed.

### P2-02 · Takeover

1. Read pinned definitions, mode, authority and latest complete checkpoint. Acquire write ownership against the expected revision. Only one contender succeeds. Stale writers cannot update, release or promote.
2. Reconcile host tasks, commits, worktrees, check handles, logs and decisions. List resumable work, missing results, evidence gaps, conflicts and human decisions. Read-only preview cannot dispatch, retry or consume approval.
3. Follow known handles. For finished but unreported work verify exit status, version and evidence before recording a receipt. A final log line alone is unverified. Reserve unknown work pending [P1-01 settlement](01-flow.md).
4. Reapply project, Wave, provider and resource limits. Preserve P1-02 time accounting, window history, cooldown, retries, freezes and pending approval across restart. Never release all queued work at once. Recheck authority before external action.
5. Regenerate the handoff summary with confirmed results, disputes, evidence paths, next owner and trigger. Recovery requires confirmed ownership, no duplicate dispatch and a clear next action.

## 3. Failure handling and evidence lifetime

### P2-03 · Idempotency and interruption

| Boundary | State | Next action |
|---|---|---|
| Reserved before dispatch | Intent and reservation retained | Ask host. Retry with original operation ID only if proven never started |
| Accepted but receipt lost | Unknown | Find by operation ID or enter manual P1-01 settlement. No blind resend |
| Agent exited, database running | Agent complete, check running | Release proven agent slot only. Transfer collection responsibility |
| Stale or duplicate completion | Historical only | Never overwrite current attempt, seats, signoff or retry counts. Once per original attempt and usage event, record trusted costs and applicable window consumption, then recalculate future admission |
| One ID, conflicting result or version | Conflict | Quarantine and assign reconciliation. Never use last-write-wins |
| Merge succeeded, ledger write failed | Pending reconciliation | Verify target branch, parents and gate receipts before backfill. Never repeat merge |
| Stop, refusal or revocation | No new affected actions | Collect only permitted results. Recompute after an authorized resume |

Operation identity distinguishes project, run, node, ticket or batch, attempt, action and candidate. Reuse for transport retries. Business rework creates a linked attempt. Release idempotently. Reconcile before retrying systems without idempotency support.

### P2-04 · Durable evidence

Archive outside disposable worktrees. Stage files, verify manifest, digests, readability, run and SHA before publishing a complete receipt. Resume interrupted copies. No automatic cleanup before archive receipt or with uncommitted files. Protect originals separately from redacted review views.

Allowlist initial review fields across nested data, arrays, attachments, old comments, failures and links. Prevent status and logs from revealing author decisions or other votes. Isolate compromised opinions, record why and repeat in a fresh controlled session. Keyword filtering alone is insufficient.

### P2-05 · Incremental verification and review

New versions inherit no pass by default. Analyze files, callers, contracts, public types, generated outputs, test configuration and environment. Explain reuse, rerun, re-review or unknown per item. Honor graph type, provenance, fingerprints and freshness. Use full checks when uncertain.

Cross-SHA reference is limited to internal preflight and unaffected local unit checks within one Wave. Record reusedFromSha, input and dependency fingerprints, environment, tools and expiry. Invalidate on base, lockfile, configuration, migration or seed changes, expiry or missing fingerprints. Without configured lifetime disable cross-version reuse. Promotion, Epic acceptance, formal verification, PR and G5 require new receipts for the exact current subject.

| Change | Retain | Obtain again |
|---|---|---|
| Missing logs, same SHA | Other verifiable receipts | Missing proof check and closure review |
| Regression test added | Failure history and unchanged implementation context | Red and green results, boundary tests, required regression and signoff |
| Local function | Unrelated analysis | Callers, criteria, full candidate regression and three independent decisions |
| Public interface, migration, permissions or generator input | History | All affected consumers, contracts, full regression and full independent blind review |
| Plan, identity, policy, tools or base | Audit chain | Reassess scope and approvals. Reverify fully if uncertain |

Keep stable finding ID, first commit, owner, impact, fix commit, review and closure evidence. Differential review requires local repairs, unchanged Wave, members and base, and all prior independent verdicts archived. All three issue fresh ticket and combined verdicts on the current SHA. Each original seat sees the net diff, objective checks and only its own original findings, including those internally marked duplicate. Hide cross-seat aggregation and author self-assessment. Replacement seats receive the complete current blind packet and verify associated criteria. After all verdicts an independent lead outside development and integration checks every linked closure. Open blockers prevent promotion. Public boundary, membership or base changes and uncertain impact require full blind review.

## 4. Contracts, generated outputs and authority

### P2-06 · Plan and contract amendments

Scheduling changes may only reorder authorized work and resources. Changes to acceptance, scope, semantics or pins require formal amendment. Show before and after, evidence, approver, impacted work and retained items. Link replacement contracts after publication. Start linked runs where required instead of rewriting pins. Revalidate independent evidence before citing it. Resolving a shared blocker never cancels a pause.

### P2-07 · Generated artifacts

Map sources to generators, consumers, checks and owners. Developers change sources and verify locally. Integration regenerates in dependency order on frozen sources, recomputes digests and compares runtime output. Record generator version and inputs. Block nondeterminism, missing consumers and drift. Route conflicts to source owners. Do not merge generated results by hand. Generator changes remain with the accountable ticket.

Exercise permission enums across event schemas, registries, OpenAPI and SDKs that declare them. Unrelated output must stay unchanged.

### P2-08 · Delegation and cross-host handoff

Owners configure permitted technical actions, duration, projects, risk ceilings, revocation and expiry. Group pending actions by decision with recommendation, impact and proposal ID. Personal confirmation, product commitments, risk exceptions and mandatory human decisions stay with the original authority. Separate contract, experiment and implementation approvals. Changes apply immediately to subsequent actions.

Delegation covers only ordering within approved dependencies, tightening limits, lookup, archiving and authorized same-version reruns within budget. Exclude dependency removal, changes to signoff scope, raising limits, settlement, takeover, thawing, exceptions and signing for others. Unlisted actions are excluded.

Follow [handoff constraints](../handoff.md). Reconcile in-flight work and freeze the source. Verify project, hashes, commits, remaining allowances, pending decisions and completeness. Never transfer credentials or execution authority. Idempotent receipts separate received materials from unauthorized actions. Permit verified manual Graph-to-Portable transfer and a linked new run when direct continuation is unsupported. Remain frozen if sole ownership is uncertain.

Bind each source freeze (project, delivery, source instance, write revision) one-to-one to a handoffId and designated receiving instance. Re-export the same record. Include both identities, frozen audit receipt digest and materials digest. Require a uniquely verifiable durable instance ledger. A host type, copied directory or offline packet alone cannot prove identity. Receiver verifies freeze and records read-only staging. Manual transfer requires both administrators to compare original records. Source may issue one transfer decision and cannot redirect or unilaterally revoke. Receiver atomically selects irreversible acceptance or durable refusal for that ID. Only a valid, unvoided decision and local authority can enable the next write revision. Reconcile manually if offline.

Cancellation before or after issuance requires proof of durable refusal and no takeover from that exact receiving ledger. Verify both identities, revision, handoffId and digests even offline. Mismatches or absent proof keep the source frozen. Atomically void the ID and thaw at a higher revision, retaining history and forbidding reissue against the old freeze. After acceptance require reverse handoff. Reject old packets and writes. Where legacy versions cannot thaw, keep their freeze and resume under a permitted linked run inheriting counters and stops.

### P2-09 · Agent decisions and decisions.tsv

Record material choices before action, including alternatives, proposals, refusals and waits affecting scope, risk, sequence, resources, verification, findings or handoff. Keep routine heartbeats and deterministic updates in operational logs. Give a concise, auditable rationale and alternative. Exclude private reasoning, full prompts, credentials and private samples.

Use native decisions, decision traces and P2-01 events. Require authoritative persistence before the corresponding action and independently validate any mandatory approval. Keep provenance across phases, segments and transfers. Mark missing legacy data unknown. The export cannot authorize an action.

[Example decisions.tsv](examples/decisions.tsv) uses fictional data. Version 1 statuses are proposed, approved, executed, rejected, revoked and superseded. Even policy-authorized actions record the proposed choice and policy before execution. A replacement needs a new ID and supersedes link. Replacing an approved decision requires renewed approval unless the original approval explicitly delegated that change within P2-08. Atomically activate the authorized replacement and append superseded for the prior decision. A rejected or interrupted proposal leaves the old decision effective. Preserve actions already performed.

| Fixed columns in order | Values |
|---|---|
| schemaVersion, seq, eventId, decisionId, atUtc | Format, increasing delivery sequence, event key, decision ID and UTC timestamp |
| projectId, deliveryId, runId, scopeRef, subjectVersion | Scope references a Wave, ticket, finding or user request and its exact subject |
| actorRef, role, modelRef, action, status | Actual identity, role, actual model (blank for human, unknown for unidentified model), action and status |
| choice, reason, alternative, evidenceRef, authorityRef, supersedes | Outcome, rationale, alternative, evidence, authorization or pending reference, prior decision ID |

- Append status events under the same decisionId. Link execution receipts to operation IDs. Deduplicate eventId, quarantine conflicts and never overwrite. Transfer the last sequence and event digest, verify before appending on the receiving host and keep the old writer read-only.
- Portable automatically writes an owner-only sanitized decisions.tsv outside worktrees in the delivery directory. Graph maintains a versioned attachment of the same name. Give restricted readers separate filtered exports. Exclude mixed history from blind reviews. Filter rows and links by current access and label withheld fields redacted.
- Regenerate atomically after each committed decision event. Use a header, one event per line in seq order, UTF-8, LF, tab separators and empty fields for absent values. Escape backslashes first, then literal tabs, carriage returns and line feeds as `\t`, `\r`, `\n`. Treat cells as text. Prefix a single quote if the first non-space character is =, +, - or @.
- Bind the snapshot to its visible scope, latest sequence and digest. Mark missing, edited or failed exports out of sync and rebuild from authoritative events. Never repeat work on export failure. Report archived only after reconciliation. Edited files cannot restore write authority or change state.

### P2-10 · Screenshot matrix

Apply the [matrix contract](screenshot-matrix.md) only to relevant frontend changes. Include selected scope, resources and estimated duration under P1-01 and P1-06. Preserve P2-04 isolation and archiving. Missing capabilities never imply success.

### P2-11 · Status and final message

Use the [plain-language guide](voice.md) and a single delivery snapshot across CLI, agent replies and Graph cards. Reconcile evidence, limits and outstanding work per request. While reconciliation is pending report confirmed progress and unknowns only.

## 5. Host delivery and acceptance

| Feature | Portable | Graph |
|---|---|---|
| Recovery | Run locks, checkpoints, handoff, review evidence, preview and authorized recovery on next call | Persistent graph, dispatch, heartbeat, handoffSnapshot and recovery storage on startup or receipt |
| Timeline | Human and machine output. Evidence survives worktree cleanup | Company and project isolation. Link original issues, attempts, checks and decisions |
| Migration | Read pinned releases, unknown missing fields | Repeatable migration, readable old Pack snapshots, read-only reconciliation on mismatch |
| Authority | Confirmation codes, signatures and local proofs | Roles, run decisions and trusted receipts. Show nontransferable permissions on both hosts |
| Decisions | Rebuild decisions.tsv and show synchronization point | Persistent events, scoped downloads and verifiable attachments |
| Design | Host matrix and independent verification with restricted Creative bundle | Trusted check queue, signed manifests and phased reviewer access |
| Closure | Shared CLI and agent summary | Snapshot-backed completion card with authorized drill-down |

Run each scenario on both hosts under the [release contract](README.md).

| ID | Scenario | Required result |
|---|---|---|
| R01 | Interrupt after reservation, host acceptance, completion or merge | At most one effective execution and merge, no duplicate charge, unknowns explicitly blocked |
| R02 | Concurrent takeover and stale result | One writer. Late result cannot overwrite |
| R03 | PG16 still running after agent exit during cooldown | Resource held, successor can retrieve, no cooled starts |
| R04 | Archive interrupted or hash mismatch | Retain originals. Clean only after verified transfer. Signoff still accessible |
| R05 | Nested self-assessment, old verdicts and linked attachments | Exclude from initial view. Audit originals. Repeat leaked review |
| R06 | Supply logs, add tests and change shared interface separately | Three impact lists distinguish reuse and reruns. No old signature on new SHA |
| R07 | Permission change omitted from event schema | Identify missing output, source and owner before promotion. Require consistency |
| R08 | Shared blocker clears during pause or delegation expires | Decision stays pending. No proxy confirmation |
| R09 | Repeat a handoff or alter digest, project or source freeze | One valid receipt. Reject invalid transfers and never import authority |
| R10 | A alone blocks SHA1. Local fix on SHA2. Also replace A | B and C cannot see A's opinions. Replacement gets full blind packet. Reject missing votes and formal SHA1 evidence |
| R11 | Cancel before or after issuance before takeover. Race acceptance and refusal | Require durable refusal proof to thaw. Accepted transfers require reverse handoff. Reject replay. At most one writer |
| R12 | Settle lost work after restart. Duplicate old result and usage. Delegate raises limit | No second release or signoff, one historical charge, current attempt unchanged. Reject escalation |
| R13 | Freeze bound to H1 and Portable A. Try H2, takeover by B and manual thaw with B's proof | Re-export H1 only. Reject H2 and B. Without A's proof retain freeze. After acceptance require reverse handoff |
| R14 | Approve and execute a new check order. Restart, replay receipt and propose a replacement | One row per event, same column order and meaning. Old decision remains effective through interruption until authorized replacement. No unauthorized execution |
| R15 | Tabs, newlines, formula-like text and restricted evidence. Interrupt, edit and rebuild TSV after handoff | Stable fields, protected views, no authority from file. Restore sequence and digest without repeating work |
| R16 | Replay R11, R13 and late receipts under P1-09 with a faulty wrong-instance thaw control | One real writer, negative control exposes counterexample, old host cannot append decisions |
| R17 | Changed UI over three sizes with narrow overflow, small medium-screen target and wide console error | Identify row, element or event, threshold and observation. Clean control passes. Verify signatures independently |
| R18 | Omit failed row, substitute PNG, edit log, replay old version or use unknown signer | No valid pass. Explain rejection and retain originals. A successful subset cannot stand for all rows |
| R19 | Browser or signer missing, crash, static mockup or nested scrolling | Unavailable required checks unverified. Resume missing work only. Check page overflow despite approved local scroll. No runtime claim for static-only scope |
| R20 | Access diagnostics before visual judgment, then review and repair | Isolate initial observations. Preserve prior signatures as history, retest new version and keep design director authority |
| R21 | Three requests, one passed, one missing proof and one deferred. Replay and reopen | Report 1/3 then 0/3 after reopen. Identify owners and gaps, never claim completion |
| R22 | Empty, all complete, partial, unknown quota and pending decision | Match four fields, version and counts. No false empty success, invented balance, leaked opinion or local-to-live claim |
| R23 | Approved Codex Capture adapter and same-session host probes. Repeat on a worker without it | Verify correlated signed results. Without adapter and fallback none report unverified. With approved host fallback record actual provider and reason |
| R24 | Unrelated PNG, edited demo, cross-session log or unverified build | Reject evidence even if image looks correct. No silent fallback or sharing. Preserve diagnostic reason |
| R25 | Real console failure followed by clean capture on same build. Separately resume interrupted work | Failure persists. Only missing proof can be completed by recapture. Repaired build requires fresh evidence. Two started matrix jobs cost two matrix starts and no regression starts |
| R26 | Backend, API, documentation and test changes without UI impact. Also test mixed, shared UI and uncertain changes | Zero matrix jobs or charges for non-UI work. Run affected UI and dependents for confirmed changes. Wait for PE if uncertain. All prior mandatory checks remain |

Require no duplicate effects, orphaned checks or invalid evidence reuse. Compare recovery-to-action time, manual evidence requests and repeated suites. Roll back by freezing new recovery work, retaining events and evidence, reconciling read-only on the original version and restoring sole ownership.
