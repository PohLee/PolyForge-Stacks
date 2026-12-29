# Run a workflow from a harness

Start in the project root. Read `.agents/polyforge/index.md` and the selected stack guide. Use the **dispatcher** in the locked release, `node <release>/bin/polyforge.mjs`. The examples call this command `polyforge`. It verifies installed files and locates older runs after an update. When the project is not a Git repository, pass `--project .` to every workflow command. Never substitute a different release for a missing pin.

## Execution guardrails

Apply these rules to every engineering and creative task, including delegated work.

1. **Clean up as you go.** Keep scratch files in a task-specific directory and track any temporary paths created elsewhere. Remove disposable frames, raw renders, rebuild copies, duplicate media, temporary browser profiles and build caches as soon as their last consumer finishes. Preserve source files, deliverables, required evidence and recovery data outside the cleanup scope. Delete only files you can verify this task created and no longer needs. Leave shared caches and files of uncertain ownership alone.

2. **Limit host load and close temporary processes.** Start heavy jobs one at a time. Check available CPU, RAM, GPU memory and thermal headroom before increasing concurrency. Keep concurrency low when readings are unavailable and reduce it if the host comes under pressure. Track the processes and sessions you start. Shut down each temporary server, browser, emulator or renderer as soon as its work ends. Verify that the process and its workers have exited. Protect pre-existing and shared sessions. At handoff, identify any service the user asked to keep running.

3. **Verify factual claims.** Check paths and file contents on disk. Support claims about runtime state, test results and metrics with observed output or a trusted record for the same revision and environment. Label assumptions and inferences. Mark missing or stale evidence as unverified. A planned command or a successful launch alone cannot establish a passing result.

4. **Stop optional tests when the decision is clear.** Compare the same metric under comparable conditions and check the constraints that matter. For example, if two renderers deliver 150 and 20 frames per second on the same workload and both meet quality and resource limits, choose the faster one when throughput is the goal. Run another optional check only if you can name a plausible outcome that would change the decision. Preserve all required checks, acceptance criteria, evidence and approvals.

**Before closing any task**, including after failure or cancellation, check the temporary files and processes you tracked. Verify cleanup and report any leftovers or shutdowns you could not confirm, with their paths or process identifiers and the reason.

## Use per-contract locks for a new baseline

Version 2 is opt-in. Existing runs keep their pinned release and original baseline commit. Migrate in a separate worktree while legacy runs are active. Their checkouts still need the original manifest and lock bytes. Keep projects that publish contracts through Paperclip on the legacy format until the host supports v2.

Keep the active entries in `INDEX.json` and put the matching entries in `initial-baseline.json`. Copy each backlog reference from its old lock. Declare direct dependency IDs and shared paths explicitly. Use `sources` for repository paths that apply to every contract. List a shared file only under its consumers when it applies to a subset.

```json
{
  "kind": "initial-project-baseline",
  "version": 2,
  "id": "project-contracts",
  "revisionId": "1",
  "sources": [],
  "contracts": [
    {
      "contractId": "PRC-687256771405",
      "folder": "2026/12/26120811_feat-orders_PRC-687256771405",
      "status": "active",
      "backlogItemRef": "orders",
      "dependencies": [],
      "shared": ["knowledge/conventions.md"]
    }
  ]
}
```

Commit the declaration, index and documents first. Generate all locks for migration. For a later edit, select the changed contract with `--contract ID` or regenerate all consumers of a changed shared file together. The generator reads the exact HEAD tree, protects pending lock edits and writes only changed locks. Review and commit the result before importing it.

```sh
polyforge generate-locks --commit "$(git rev-parse HEAD)"
git diff -- knowledge/contracts
# After committing the generated locks
polyforge import-baseline --commit "$(git rev-parse HEAD)" --contract PRC-687256771405 --for implementation > inputs.json
polyforge start --stack adlc --graph implementation --mode manual --run orders-1 --inputs inputs.json
```

For technical design, omit `--for implementation` and start `technical-design`. A selected import checks the target, transitive dependencies, their shared files and common sources. Missing, duplicated or cyclic dependencies stop admission. A later change outside that scope can proceed independently. Each run retains the original commit. For a scoped amendment, update the affected documents and declarations, regenerate the affected locks and obtain approval on the new commit. The separate signed local revision chain below uses a legacy baseline.

Keep drafts outside the pinned contract folders or in a separate worktree until the design is ready for review. Even adding an untracked file under the selected contract's `technical/` folder changes the verified scope. Run workflow commands from the original, clean checkout.

In a personal harness run, show the owner the contract changes, selected IDs, commit and scope digest in the start proposal. Record the explicit verdict, then retry the same start with the same run ID. Regenerating a lock or writing review text grants no approval. Recovery checks the confirmation receipt again.

In signed assisted mode the project evidence attestor verifies the repository, authorized reviewer, approved PR review and exact reviewed commit. Sign the start with `currentContracts: true`, `initialBaselineReviewed: true` and `approvedPullRequest` containing `repository`, numeric `pullNumber`, numeric `reviewId` and `headSha` equal to the imported commit. The attestor performs the GitHub lookup. The runtime verifies the project-bound signature and the pinned inputs at start and during subsequent validation. Keep `POLYFORGE_AUTHORITY` available and retain the original attestor's public key in that trust file for the life of the run.

Run from a checkout whose HEAD contains the reviewed commit in its Git history. After a squash or rebase merge that replaces that commit, use a separate worktree at the reviewed PR head to run against its approval. To start on the new merge commit, obtain a new personal approval on that commit.

For whole-project CI, run `polyforge import-baseline --commit "$(git rev-parse HEAD)"` without a contract selector. This checks all declarations, active index coverage, locks and file contents without starting a workflow. Pin the reusable workflow in your GitHub pull request checks to a reviewed Stacks commit. It loads the validator from that commit and reads the candidate project in a separate checkout.

```yaml
on: [pull_request]
permissions:
  contents: read
jobs:
  contracts:
    uses: PohLee/PolyForge-Stacks/.github/workflows/contract-baseline.yml@STACKS_COMMIT
```

## Import a legacy initial contract baseline

Commit the project owner's reviewed `initial-baseline.json`, the contract index, each contract lock, its files, and the review sources. The manifest records `kind: "initial-project-baseline"`, `id`, `revisionId`, and a `review` describing the owner's authorization. Its `contracts` list contains active index entries. Its `files` and `sources` lists contain repository-relative `path` and `sha256` pairs. The `files` list can also cover shared contract guidance. Record the manifest ID, revision, and digest in each lock's `approvalManifest`, with `supersedes: null`. Compute all digests over the Git blob bytes in the reviewed commit.

```sh
polyforge import-baseline --commit FULL_COMMIT
polyforge import-baseline --commit FULL_COMMIT --contract PRC-687256771405 > workflow-input.json
polyforge start --stack adlc --graph technical-design --version 0.1.7 --mode manual --inputs workflow-input.json
```

The command verifies the entire baseline before returning product pins. With `--contract`, the output contains the selected product pin, the feature slug, and a versioned requirement identified by the contract ID and commit. Use `--root` if the contract root differs from `knowledge/contracts`.

To start local implementation from an initial baseline that includes reviewed technical files, have the project owner select the reviewed Git commit. A personal harness can start in any mode with `POLYFORGE_AUTHORITY` unset. In assisted or autonomous mode the runtime requests owner confirmation of the reviewed baseline before starting.

```sh
polyforge import-baseline --commit FULL_COMMIT --contract PRC-687256771405 --for implementation > implementation-input.json
polyforge start --stack adlc --graph implementation --version 0.1.13 --mode manual --inputs implementation-input.json --run implementation-example
polyforge next --run implementation-example
```

The runtime checks the selected contract against the current committed index, ancestry, lock and checkout before dispatch and when continuing the run. Follow the local instructions returned by `next` for ticket assignment and independent review. Keep changes to the reviewed contract in a separate revision and start from the applicable formal publication when it supersedes the baseline. Formal publication, hosted implementation, PR verification and delivery retain their authorized receipt and attestation requirements.

For a new signed assisted implementation, the operator must grant the starter the `assisted` mode in the project-bound authority configuration. Use the same verified implementation input. The evidence attestor checks the current pins and the owner's review of the initial baseline and signs the start with claims `{"currentContracts":true,"initialBaselineReviewed":true}`. The signature binds the exact run ID, mode, definition and inputs. The local Git checks still run.

```sh
polyforge sign-start --stack adlc --graph implementation --version 0.1.13 --mode assisted --run implementation-example --inputs implementation-input.json --data baseline-claims.json --key observer.pem --key-id observer > start-attestation.json
polyforge start --stack adlc --graph implementation --version 0.1.13 --mode assisted --run implementation-example --inputs implementation-input.json --attestation start-attestation.json
```

In implementation 0.1.16, the CTO reviews readiness. Submit the plan and result directly to the Principal Engineer's routing decisions. In earlier assisted versions the CTO reviews the spike plan and the Principal Engineer reviews the resulting report. Each reviews the exact candidate in an independent execution. In a harness run, submit the actual reviewer identity and session. In a signed run, use `sign-decision` and `review`. The Principal Engineer then routes the reviewed result to ticket planning, engineering follow-up or product follow-up. Decisions reserved for a human still require the owner's confirmation or signature under the run's approval method. Product spike returns need a CPO agent signer in signed assisted mode. In every mode the assigned supervisor can accept a handoff receipt and close the source run. This acknowledges ownership of the follow-up item. A new experiment or change of scope requires separate authorization. Mode selection happens at start.

## Import a local owner-approved contract revision

Use this route for one existing active contract in a portable project. Keep the initial baseline manifest and the contract's ID, index location and backlog identity. Start from the currently approved contract commit. The first local revision names the initial baseline commit in `supersedes`. Later revisions name the previous approved local revision commit. Leave the prior `approval.json` in the candidate tree until the owner replaces it.

Commit the revised contract files, the independent review evidence, and `<root>/local-revisions/<contract-id>/revision.json`. Use this manifest shape:

```json
{
  "kind": "local-contract-revision",
  "id": "platform-local-revisions",
  "revisionId": "s07-r3",
  "contractId": "PRC-268774637858",
  "baselineCommit": "<exact initial baseline commit>",
  "supersedes": "<exact prior approved contract commit>",
  "summary": "Clarify S07 response and deadline handling",
  "sources": [{ "path": "knowledge/contracts/local-revisions/PRC-268774637858/review.md", "sha256": "<sha256 of the review blob>" }]
}
```

Reuse the local revision series `id` on later revisions and choose a distinct `revisionId` for each. Set the existing `contract.lock.json`'s `supersedes` to the same predecessor. Set `approvalManifest` to the revision manifest's `id`, `revisionId` and SHA-256 `digest`. List every contract document with its section, path and digest. Compute digests from exact committed Git bytes.

The operator sets `POLYFORGE_CONTRACT_AUTHORITY` to an absolute, protected JSON file outside the checkout. Its `project` is the absolute project path. Its `keys` lists authorized Ed25519 public keys with `id`, `kind: "human"`, `roles: ["human-owner"]` and `publicKey` in PEM format. An existing `POLYFORGE_AUTHORITY` file can supply the same keys when the dedicated variable is unset. The dedicated variable allows contract-revision signatures in a harness run. Owners sign in their own trusted session after checking the exact candidate and review evidence.

```sh
polyforge sign-contract-revision --commit CANDIDATE_SHA --contract PRC-268774637858 --key OWNER_KEY --key-id OWNER_KEY_ID > approval.json
```

Commit the returned signature as `<root>/local-revisions/<contract-id>/approval.json` and integrate the reviewed files. Keep the signing key outside project and agent access. In a checkout containing the approved commit, import the revision and start a new run:

```sh
polyforge import-contract-revision --commit APPROVED_SHA --contract PRC-268774637858 > implementation-input.json
polyforge start --stack adlc --graph implementation --version 0.1.13 --mode manual --inputs implementation-input.json
```

In a personal harness, assisted and autonomous starts ask the owner to confirm the reviewed revision. For signed assisted mode, use the same input with a signed start that attests `currentContracts` and `localRevisionReviewed`. Owner approval of the revision and authorization to start implementation are distinct. The runtime verifies the signed Git lineage and current files on start and continuation. An unrelated contract keeps its original baseline pins. A run on the revised contract needs a new start when its pinned revision is superseded. Hosted publication continues to use the Paperclip event and its own approval rules.

## Decide whether a spike is needed

Implementation 0.1.13 through 0.1.16 starts with a short PE readiness assessment and independent CTO review. Use a spike when a material technical uncertainty can change the implementation decision and a bounded experiment can resolve it. State the decision, competing outcomes, falsifiable hypothesis and threshold. Use the current spec and repository evidence to decide. Honor any experiment required by the approved contract. Work with a known design and behavior that ordinary implementation tests can verify goes directly to ticket planning. Missing services, fixtures, a product decision or permissions are prerequisites to resolve.

Read the pinned product and technical contracts and inspect the actual base commit and relevant integration evidence. Submit `spike_readiness` with `id`, `version`, `outcome`, `baseCommit`, `reason`, `evidenceRefs` and `prerequisites`. Each prerequisite records `capabilityId`, `owner`, `trackingRef`, `acceptance` and `status` (`missing` or `verified`). Verified rows require `evidenceRefs`. Keep one durable project work item per capability and cite its same tracking reference in every dependent contract. For a Paperclip work plan, give the capability one work-item ID and reference it with `dependsOn` from each consumer. Record the artifacts and successful terminal required by the capability work item.

- `ready` prepares a spike plan on the same `baseCommit`. For 0.1.16 follow [Rework and feasibility experiments](#rework-and-feasibility-experiments).
- `skip` goes to ticket planning using the evidence already available.
- `blocked` records the dependencies and closes with `spike_prerequisites_blocked` before allocating experiment work. Once the real capability passes its acceptance check, assess the current base again in a newly authorized run.

## Personal harness confirmation

For a personal agent harness, leave `POLYFORGE_AUTHORITY` unset. New local runs in `manual`, `assisted`, and `autonomous` mode use harness approval. The local operator provides human approvals required by the selected mode. Every governed submission includes the rationale and evidence. For a human decision or review, omit `actor` and `authority`. Keep the independent review session where required.

When `next` reports `harnessAgentRole`, perform the decision as the node's assigned role, or the review as its supervisor role. Supply the actual execution's `actor` and `session` and omit `authority`. The runtime records the reported identity, assigned role and checkpoint. Independent reviews require a separate actor, session and evidence. When both calls carry a Codex or T3 thread identity, the runtime also rejects a review from the author's thread. Personal mode trusts the harness to report the execution accurately. All tool calls use the harness's existing file, network and approval settings.

When the response says `awaiting-confirmation`, explain the decision and the impact of each choice in the owner's language. Show the full proposal with its code, run, revision, outcome and evidence in the supporting details. If the harness has a question tool with options, then ask with two options labeled with `shortReplies.confirm` and `shortReplies.decline`, translated into the conversation language. Keep codes out of the question. For clients using literal button labels, set `POLYFORGE_OWNER_LOCALE` to `en` or `zh`. It takes precedence over the input locale. Without either setting the legacy Chinese labels are retained. Any other answer is the owner's comment: record no verdict, address it and ask again. Without such a tool, the user accepts or declines in ordinary chat after seeing the specific proposal and its evidence. Reuse that explicit reply if the same proposal is still pending. If several proposals or revisions could match, clarify which one the user means.

Run `polyforge confirmations` to collect the exact outstanding proposals across local runs, including runs pinned to earlier releases. Each entry includes the proposal code, run, revision, evidence and outcome. Present related proposals together. A single reply can identify several displayed proposals and the choice for each. Record each choice by its own code. A later revision or new report needs its own decision. Declined or stale proposals drop out of the list. A confirmed proposal stays visible until its checkpoint changes.

When `polyforge hook --run ID` shows `wait-human` with confirmation codes, the proposal is ready for the owner. When it shows `retry-submission`, retry the original review or decision matching a confirmed code. Use the saved submission and preserve its reviewer identity and evidence. The list and hook are read-only.

The harness records that choice by executing the matching `terminal.confirm` or `terminal.decline` argument list from `terminal.directory`. These commands work non-interactively. A native prompt hook can also record a reply that includes the proposal code. Repeating the same verdict is idempotent while the proposal is current. After a receipt-only confirmation, retry the original submission. A replay-enabled proposal offers confirm-apply to complete the disposition in the same step. A decline ends that proposal. Changed inputs or checkpoints require a fresh choice.

For an older pending personal proposal, the harness uses the updated dispatcher's `confirm <code> --project .` or `decline <code> --project .` from the original project. The pinned runtime consumes the same receipt on retry.

### Observed claims and model seats

Some starts, submissions and decisions need facts from outside the checkpoint, such as current contracts, a publication receipt or a live pull request. A signed run gets them from an evidence attestor. In a personal run, supply `"attestation": {"method": "harness", "claims": {...}}` with the same claims and omit `keyId` and `signature`. Check each claim before you submit it. The owner confirms the claims:

- A human decision or review carries them inside its own proposal. One confirmation covers both.
- A submission that the owner reviews keeps its claims pending. The runtime adds them to that review proposal as `confirmsClaims`, so the owner confirms the work and its claims once.
- A start, another submission or an agent decision returns a separate `awaiting-confirmation` proposal with purpose `polyforge-harness-attestation-v1`. Show its claims, then record the reply with `terminal.confirm`. Retry the same call. A start must reuse the same `--run` ID.

Changed claims, inputs or checkpoints need a new confirmation. Signed runs reject harness claims.

Personal runs discover review models by default. The coordinator reads `hook --run ID` before dispatch. The runtime resolves the inventory in this order.

1. An explicit `inputs.reviewModels` array wins. Use the signed inventory format below and include eligible seats for all groups. A shared `judge` pool also supplies the second judge unless the inventory explicitly lists `judge-peer`.
2. When the hook reports `modelDiscovery`, the coordinator reads the host's child model list. On T3 it calls `orchestrator_capabilities` and sends the structured providers and inherited provider ID as JSON to `polyforge review-catalog --run ID --data -` on stdin. Other hosts can send `{"models":[{"id":"gpt-6.3-astra"}]}` or set `POLYFORGE_MODEL_CATALOG` to a catalog file before starting. Include vendor and canonical identity for custom IDs. Never include credentials. Refresh the hook after recording the catalog.
3. The standalone Codex runtime reads visible entries in the active Codex home's models_cache.json if fetched within 24 hours. A live host catalog supersedes the cache.
4. Without a readable catalog, declare the actual actor, session, model, vendor and isolation evidence for each submission. Include `identity.family` and, for matching families, `identity.version` for same-vendor pairs. This path uses one judge.

A catalog lists dispatch candidates. Availability, quota and the actual execution still depend on the host. Refresh the catalog with remaining eligible targets if dispatch fails. A known empty or insufficient inventory stops dispatch. Personal runs trust the harness to report the actual actor, session and model. Signed runs only use the operator inventory. Set `strictReviewVendors: true` in the signed project authority file or personal inputs to require a distinct vendor for every seat.

G2 selects the first feasible combination in this order. Each seat uses a different actor and execution.

| Tier | Authors | Judges |
| --- | --- | --- |
| P1 | A, B | C |
| P2 | A, B | A, B in separate blind reviews |
| P3 | A, A | B |
| P4 | A, B | A or B |
| P5 | A, A | A |
| P6 | Insufficient independent seats | Pause for human intervention |

Letters represent model vendors. Every same-vendor pair needs different model IDs and distinct canonical families or known versions. Completed authors remain pinned. Once the first P2 judge submits, the second ballot is required.

For a large requirements baseline, declare `rubric` as an array of 3-6 strings in the scope. Submit anonymous `text` in each draft value. Launch a fresh isolated reader with only the packet returned by `review-brief --run ID --node judge` or `judge-peer`. Keep project files, logs, coordination history and the checkpoint outside the reader's context. Each submits `left` and `right` objects containing integer `scores` from 0 to 10 in rubric order and nonempty `feedback`. The host reverses order for the second reader, aggregates by original draft in `arenaFeedback`, preserves both opinions and flags ties for PM resolution.

Personal mode trusts the harness to relay what the user said. Any process running as that local account can record a choice. New personal runs store confirmation receipts in `confirmations/receipts/` beside the `runs/` directory. Older runs keep using `~/.polyforge/confirmations` so that their pinned runtimes and existing receipts still work. A project-scoped run can also read a matching home-directory receipt recorded by an older hook after an installation rollback. Updating again preserves the home-store check for proposals already pending when the old hook was replaced. Back up the applicable receipts with the checkpoints. For independently authenticated approvals, signed external-fact attestations or a separately verified model roster, use the signed operator setup.

## Signed operator setup

The local operator controls the host, checkout and trust file. Set `POLYFORGE_AUTHORITY` to an absolute path to an operator-protected JSON file outside the checkout. Bind it to the project's absolute path. Grant only the permitted start roles and modes. This grant applies to every process allowed to use this local environment. Example for a human operator on a Unix host (use an escaped absolute Windows path on Windows):

```json
{
  "project": "/work/example",
  "starter": {"id": "operator", "roles": ["human-owner"], "modes": ["manual"]},
  "keys": [
    {"id": "owner", "kind": "human", "roles": ["human-owner"], "publicKey": "<Ed25519 public key in PEM format>"},
    {"id": "observer", "kind": "attestor", "roles": ["evidence-attestor"], "publicKey": "<separate Ed25519 public key in PEM format>"}
  ],
  "models": []
}
```

For example, an owner can generate an Ed25519 key in a private directory with `openssl genpkey -algorithm Ed25519 -out owner.pem` and export its public part with `openssl pkey -in owner.pem -pubout`. Keep private keys and signing sessions away from agents. The owner must inspect the checkpoint, decision, inputs and evidence in a trusted environment before signing. Never let an untrusted checkout supply the signing executable. Agent keys use kind `agent` and the specific permitted roles. The runtime checks signatures against the selected trust file. Anyone able to replace the executable, trust configuration or stored checkpoints can subvert local checks. Use OS isolation and a trusted supervisor where that boundary matters. Local state cannot authenticate a Paperclip action.

## Execution loop

For new implementation runs, follow the receiving task when a spike returns to engineering or product. Present the recorded owner, tracking item and resume condition once the receiver's acknowledgement is reviewed. See the [workflow handoff review](workflow-handoffs.md) for the receiving steps and other workflow boundaries.

For an independent supervisor review the coordinator runs `polyforge review-brief --run ID --node NODE`. It returns the pinned candidate references, attempt, checkpoint revision and supervisor role. Give the first-pass reviewer this brief, the requirements and a separate technical extract containing observed results, failures and skips. Supply the exact version and source for each extract. Inspect the extract before dispatch: capture scripts and raw command logs can embed author self-reviews or earlier `next` output. A filename filter alone cannot isolate the review. With an older pinned release the coordinator can extract these same references from its review packet.

The reviewer saves initial findings and a proposed disposition in a fresh session before opening author guidance, self-review or a complete checkpoint. If the extract is missing, request it. If the reviewer saw the author's assessment too early, record the incident and assign a fresh reviewer to the same pending candidate. A sequencing error alone calls for a fresh review of the evidence. Reserve task rework for a defect in the candidate. Separate an observed prerequisite stop from a successful experiment.

Close the handoff after the reviewer writes the final report. The coordinator checks that the revision, attempt and candidate references still match, and arranges submission of the exact new review via `polyforge review` under the applicable authority. If the harness requests owner confirmation, present the new proposal code, evidence and outcome to the owner. A saved report is advisory until it is submitted. If an earlier proposal for the same checkpoint is still pending, identify which code belongs to each recommendation. The owner can then choose the intended one. Signing, confirming or retrying the old proposal would apply its original outcome.

1. Follow [automatic routing](automatic-routing.md) to identify the source, existing work, graph and mode. Stay in an existing Paperclip assignment or matching active run. Resolve project overrides only when they preserve the pinned rules.
2. Read the selected installed workflow's inputs, stop conditions and required capabilities. Ask for missing information. Never fabricate approvals or evidence.
3. Start once, then use `next` after each transition. Follow the returned graph version, active nodes, method files and virtual role instructions. Read `projectMemory.sources` before dispatching work and pass the applicable sources to the assigned agent within the node's review or isolation rules. Delegate isolated work to generic sub-agents where required. Keep parallel branches separate. Stop when blocked, held, frozen, waiting for a human or missing a capability.
4. Save evidence under versioned project paths. Verify the prior version and ownership before writing. Preserve unrelated work. Record failures and unresolved checks. A terminal name describes the route taken. Check the actual host before reporting publication, merge or deployment.

```sh
polyforge start --stack adlc --graph request-triage --mode manual --inputs request.json --run example
polyforge next --run example
polyforge submit --run example --data assessment.json
polyforge review --run example --data reviewed.json
polyforge decide --run example --data decision.json
polyforge status --run example
```

For this example, `request.json` contains `{"source_request":{"id":"request-42","version":"1"}}`. Provide the actual request and evidence to the worker. The first task requires a triage report, request brief and grill record. See the executable examples in `test/journeys.test.mjs` in the source repository for full payloads. Supply `--version` when choosing among compatible versions. Contracted entry routing can require a specific version.

- A task submission contains `nodeId`, `actor`, `session` and `artifacts` keyed by every declared output. Each record contains `version` and `value`. Include `isolationEvidence` for independent work. For a node with `review.decisionType`, include `selfReviews` with at least one round within the displayed `maxSelfReviews` limit. Each round contains the exact `subjectRefs`, an array of `findings` and at least one reference in `evidence`. Findings contain `severity` (P0Ã¢â‚¬â€œP3), `status` (`open` or `resolved`), `summary` and `evidenceRef`. Use an empty findings list when there are none. A subject uses the artifact ID and version, with `RUN/NODE/OUTPUT` as its ID when the artifact omits one.
- Use `next` to read the pending node's `reviewPacket` and `rules`. The supervisor runs in a separate execution and supplies `actor`, `session`, `isolationEvidence`, `rationale` and outcome `approve` or `rework`. For each required evidence kind, provide one `evidence` item with `kind`, `summary` and the packet's entire `candidateRefs` list as `subjectRefs`. For `self_review_history`, also include the packet's exact `selfReviewRef`. In a signed run, sign the complete review payload before submitting it.
- For a model seat, the operator inventories available verified executions in `models`. Each row has `agentId`, `vendor`, `model`, `identity` with `family` and `version`, and eligible `seats`. Submit the assigned actor and exact model with isolation evidence. A trusted observer must sign the exact submission with the executionVerified claim after checking the actual execution. Prefer distinct vendors. Only when unavailable may a different verified family or version qualify. Historical hard exclusions still apply. Pause if independence cannot be established. A host must check actual execution against the inventory.
- For a decision provide `nodeId`, `actor` (signing key ID in signed runs, omit for chat confirmation), `outcome`, `rationale` and `evidence` (names from the exact rule in `policy.md`). Additional external evidence can be referenced by `supportingEvidence` entries with `ref`. Never substitute a new candidate at a gate. For rework retain earlier history and rerun the invalidated steps. G1 hold ends automatic progression, including reminders and follow-on work.
- For local UI selection, provide the chosen finalist's exact versioned reference in `supportingEvidence.selected_candidate_version.ref` when signing `select-final-ui`. The frozen selection and promoted product direction use the accepted decision ID and its `revision` as a string in `decisionRef`.
- For composition use `child-start --run PARENT --node NODE`, inspect `children` for the child ID, execute it, then use `child-collect` with the same parent arguments. Contracted workflow inputs are wrapped under `workflowInput`. Collection checks the pinned child, successful terminal and projected schema.
- For event integration, read `polyforge hook --run ID`. Its read-only result includes the run action and a `routes` array for active nodes. A route can dispatch a task, request independent review, wait for human approval or input, direct a workflow decision, or point to a child run. A held or frozen run offers no routes. Follow `next` before dispatch and keep the workflow's approval checks in place.

After a request-triage disposition, present the CLI's `triageSummary` to the requester. For ready work, include the problem, proposed route, recorded decision reason, next owner, acceptance boundary and evidence reference. Check the active nodes for the current admission step. When G1 records a hold, `triageSummary.deliveryStatus` is `held`. Present the owner as proposed and the work as held. For needs-info, present the blocking questions. For closed work, present the closure reason. An independent harness can also show signed [defect case reports](domain.md#optional-defect-case-reports).

## Project Memory

Put shared Markdown, JSON, or Gherkin `.feature` files directly under `knowledge/intents/` or `knowledge/contracts/`. Existing `knowledge/contract/` files are also read for compatibility. New contracts belong under `knowledge/contracts/`. Use the feature as a subdirectory name for feature-specific documents, for example `knowledge/intents/orders/decisions.md`. A run with `feature: "orders"` includes matching directory names, file stems, formal contract slugs, and the feature in legacy directories such as `2026/12/261208_orders_13` before shared notes. Runs without a feature receive the shared notes. Keep source decision IDs, revisions, and approval references in the notes.

For an active local run, `next` reads these files from the current checkout and returns `projectMemory` with the feature, source paths, and excerpts. Complete files include a SHA-256 digest. The brief includes up to 12 sources with 4 KiB per source and 16 KiB total. If `incomplete` is true, check the relevant source files before relying on the brief. Use Project Memory as sourced context and verify approvals through the workflow's existing rules.

## Harness lifecycle hooks

In a bound project with hooks enabled, an idle session receives a short routing reminder with the project release prefix. Questions and read-only investigation stay direct. Isolated typos and cosmetic edits can be made and checked directly outside governed work, subject to project rules and user instructions. The reminder neither starts a Run nor intercepts writes. Use [the adoption check](install.md#diagnose-an-agent-that-misses-the-project-workflow) if it is missing.

Enable project hooks with `polyforge init --scope project --stacks adlc --harnesses codex,claude --hooks` or `polyforge update --scope project --hooks` for an installed project. Codex, Claude Code, Gemini CLI and GitHub Copilot use their native session-start event. OpenCode adds the context in its project plugin before the model request. Complete the client's normal project and hook trust steps where applicable.

The native hook reads the run selected by `POLYFORGE_RUN_ID` or the single active top-level run in the checkout. If several top-level runs are active, select one explicitly before dispatch. Automatic discovery lists runs it could not inspect, including unreadable checkpoints and unavailable pinned releases, alongside any available route. Confirm the intended run when this happens. If automatic inspection runs out of time, select the run explicitly. Paperclip assignments return guidance to continue in Paperclip before the hook inspects local state. A native event supplies current routing context to the session, with Project Memory for ready authoring tasks. The harness still drives each workflow command and owns timed reminders and external actions.

For `bug-fast-lane@0.1.1`, local `fix-defect` submission checks the prior red-test commit and paths against the current Git checkout. Record tracked regular files for the tests. `integrate-candidate` checks the same files at the exact submitted PR head. Keep the red-test commit available and fetch the PR head into the repository before submitting integration evidence.

## Signatures and recovery

Run signing commands from the same project against the same release. An authorized observer first adds `attestation.claims` to the proposed data when [domain checks](domain.md) require fresh facts. Run `sign-attestation --run ID --data proposal.json --key observer.pem --key-id observer` and replace `attestation` with the returned object. For a small change include `claims.checkout` with the independently inspected baseline at start and the diff, scope and checks at submission. Out-of-scope work must use the standard route.

For a signed start use `sign-start --stack STACK --mode MODE --run ID --graph GRAPH --version VERSION --inputs inputs.json --data claims.json --key observer.pem --key-id observer`. Supply the returned JSON file to `start --attestation FILE` with the same arguments. For decisions and signed reviews use `sign-decision --run ID --data proposal.json --key owner.pem --key-id owner`. Add the returned object as `authority` and submit the complete payload. A changed checkpoint requires fresh signatures. A signed claim depends on the signer's verification.

`status` includes `submissionAttestations` for signed task attempts, including earlier attempts after rework. Each new entry identifies the node and signed attempt number, records the attestation and retains the exact UTF-8 `signedMessage` for verification with the observer's public key. An attestation retained from an older checkpoint may omit `signedMessage` because that checkpoint format did not save it.

Run checkpoints live in `.polyforge/local/runs` in the project. For a project anywhere inside a linked Git worktree, new checkpoints live in the main checkout under `.polyforge/local/worktrees/<key>/runs`. The key is the SHA-256 of the absolute project path, so packages in the same worktree have separate stores. Removing the worktree keeps these checkpoints. Recreate the project at the same path and restore the pinned release to resume the run.

Back up the run directory and its sibling `confirmations` directory privately. Older checkpoints and confirmations inside a linked worktree remain readable there. Replies to older proposals stay beside those proposals for the pinned runtime. Back up both locations before removing the worktree. An incompatible existing ignore file in the main checkout blocks new shared writes. Check its contents before restoring the installer's two lines, `*` and `!.gitignore`.

`recover --run ID` records recovery against the pinned definition. Recheck current external facts before proceeding. A crash can leave an exclusive lock. Inspect it and confirm the writer has stopped before removing it. Installation recovery is a separate command without `--run`. See [handoff](handoff.md) before switching hosts.

For manual architecture-improvement, an independent human reviewer must be authorized as both `human-owner` and `principal-engineer` to review the CTO-authored prioritization. Recovery checks recorded supervisor signatures and current role authority. For reviews recorded with the portable evidence protocol, it also rechecks the candidate and self-review occurrence. The operator must verify separate architecture-improvement authorization for a backlog item against its source decision and project.

The ADLC 1.0.0 role consolidation is a prelaunch candidate with a changed Pack digest. Use a fresh isolated store for this candidate. Do not replace an existing registered 1.0.0 Pack or reinterpret runs pinned to it. A real upgrade requires a separate Pack version and preservation of existing run pins.

## Manage shared worktree storage

For bare repositories such as `repos/a.git` and separate Git directories, the shared store lives under the Git common directory itself. Older versions used its parent, which could mix sibling repositories. Before upgrading, stop writers and back up the original project, pinned releases, confirmations and shared data. Use the original installed dispatcher at the original project path to finish any pending Runs, settle scheduler reservations and close handoffs. Leave their files in place while working. A pinned runtime still reads its original paths.

The new installer stops if it finds a legacy keyed worktree store. Once work has finished, verify repository ownership and archive that project's complete keyed directory outside the shared store. Preserve the old scheduling, continuity and home host records with the backups. Never move live checkpoints into the new layout or prune sibling data. Start fresh work with the new release. For recovery, restore the original release, data and paths together. Rollback to an incompatible layout is blocked while shared checkpoints or confirmations remain.

Run these commands from the main checkout or another worktree of the same repository. Use `--project DIR` to select a repository explicitly. No project installation is required for inspection.

```sh
polyforge storage list
polyforge storage prune --dry-run
polyforge storage prune --run example --dry-run
polyforge storage prune --run example
```

The list includes the original project path, whether it still exists, the storage key, completion status and checkpoint size. Preview shows the exact files, total bytes or a reason cleanup is blocked. When a run ID occurs more than once, add `--key HASH` from the list to select one project. Stop writers and back up the store before pruning.

Deletion is manual and permanent. Each invocation removes one shared checkpoint and its matching proposals and receipts. It leaves main-checkout runs, legacy files, home receipts and other runs alone. Check external references first. Locked runs, damaged stores, recorded dependencies and unfinished runs in existing projects are protected. For an unfinished run whose project directory is gone, add `--abandoned` to both preview and deletion only after deciding to give up recovery. A missing directory alone never triggers deletion.

## Preregister ticket acceptance for a new implementation

With a release supporting ticket acceptance, opt in before signing or starting
a new `implementation@0.1.13` run by adding `"ticketAcceptance":{"version":1}`
to its input. Runs that omit the field retain the existing acceptance path.
During ticket planning the author sets `technical_tickets.criteria`, choosing
the thresholds, timing boundaries and sample count for the contract and test
environment. A plan without capacity requirements declares an empty array.

```json
{
  "criteria": [
    { "id": "lock-budget", "metric": "budget overrun", "unit": "ms",
      "environment": "dedicated-db-2cpu", "load": "200 waiters",
      "start": "request queued", "stop": "cancellation observed",
      "samples": 200, "percentile": 99, "limit": 5, "maximum": 25 }
  ]
}
```

1. Keep each ticket's functional `acceptanceCheck` and add `capacityCriteria`,
   an array of criterion IDs. Assign each criterion exactly once. Use an empty
   array for tickets with functional checks only. The independent plan reviewer
   checks feasibility, ownership and whether the runner can distinguish a
   missing sample from a zero. Revisions require a new plan version and review.
   After the build has reported against a plan, preserve that run and its
   measurements. Record the reason and prior result when submitting revised
   thresholds for independent review in a new run.
2. At `build-tickets`, add `ticketPlan: {"id":"plan","version":"1"}` to the
   completion ledger using the reviewed plan's actual ID and version. Add
   `functional: {"outcome":"pass","evidenceRef":"tests/result"}` to each row.
   Outcomes are `pass`, `fail` and `unverified`. Only a functional pass can
   enter `done`. Capacity can remain pending while functionally complete tickets
   advance to integration.
3. At `integrate-candidate`, add the same `ticketPlan` reference and
   `capacityResults` to the `implementation_pr` payload. Each result has
   `ticketId`, `criterionId` and a chronological `attempts` array. Each attempt
   carries its tested `headSha`, `environment`, `load`, raw numeric `samples`
   in the criterion's unit, `evidenceRef` and `outcome`. Keep prior failed and
   invalid attempts with their original evidence. Wrong environment, workload
   or sample count yields `invalid`. Set `invalidReason` for collection failures
   even if the count matches. A complete valid sample set yields `pass` when
   both the nearest-rank percentile and observed maximum meet their respective
   upper limits. Otherwise it yields `fail`. The last attempt for each criterion
   must pass on the integrated PR head. Independent review still evaluates the
   underlying evidence and its provenance.

### Ticket self-review pilot

For a new `implementation@0.1.16` run select `"ticketAcceptance":{"version":2}` in the input before signing or starting. This includes the functional and capacity checks above. Keep `criteria` and `capacityCriteria` empty for functional-only work. Leave existing checkpoints and their recorded inputs in place.

* At planning, name a `focusedCheck` on tickets with a specific risk, such as an unauthorized role, a migration from old data, concurrent writes or currency rounding at a boundary. The independent plan reviewer checks the scope. An ordinary ticket needs only its existing `acceptanceCheck`.
* At build, check the ticket diff once against its acceptance conditions. When it passes, the existing `selfReviewRef` may cite the same evidence as `functional.evidenceRef`. Keep the red and green commits and worktree in the done row. Add `selfReviewMs`, the measured active time spent on author review and any targeted rechecks. Exclude implementation and time waiting for another reviewer. A passing ordinary ticket is ready for handoff.
* For a planned risk or a defect fixed during self-review, attach a `focusedResult` to the done row. Include `check` (the planned name when present), `headSha` (the final ticket green commit), `outcome` (`pass`) and `evidenceRef`. One passing result can cover both the acceptance condition and the focused check if its evidence demonstrates both. Keep failed or unverified work in the corresponding incomplete ledger group.
* After independent implementation review and the three Juries opinions on the integrated PR, triage each distinct finding. For a defect reproducible on one ticket, add a regression test there. For a defect that requires multiple tickets, add an integration check. Resolve wording feedback in the PR.

Compare median active self-review time per measured ticket and the number of distinct P0/P1 ticket-local defects first found at PR review per completed ticket. Attribute duplicate seat findings to the same defect, record its ticket and reviewed head, and report the ticket count and risk mix. Measure comparable baseline tickets using the same time definition. Use `selfReviewMs: null` for unavailable timing and report how many tickets lacked measurements. Expand the pilot only if review time falls and the serious escape rate does not rise.

## Shared project readiness and local handoffs

For a new implementation pilot, copy the `projectReadiness` output from the
Graph project's `scripts/project-readiness.mjs` preflight into the start input.
Add `implementationPrerequisites`, an array of catalog IDs required by the
whole run. Use an empty array when dependencies vary by ticket. Both the
catalog and its underlying schema, deferral or capability evidence are bound
to a Git commit. The local runtime verifies those files during admission and
recovery. Hosted assessment requires the Graph repository inspection service
and uses its configured project repository. Approval of the assessment stays
with the assigned independent reviewer.

* Assess against the catalog's `baseCommit`. Preserve the owner and tracking
  reference for each run-wide prerequisite. A missing or deferred run-wide
  prerequisite routes to the blocked outcome.
* In the ticket plan set `baseCommit` and `catalogPath` from the inventory.
  List each ticket's required IDs in `requires` and its unresolved IDs in
  `blockedPrerequisites`. Use empty arrays for independent work. Record held
  tickets and their transitive dependents in the ledger's blocked group.
  A revised baseline belongs to a new run.
* `polyforge status-brief --run ID` displays current routes and the responsible
  role, confirmation codes where applicable, and outstanding shared blockers
  on a blocked exit. Add `--target origin/main` for target-side drift against
  the recorded base and relevant ticket or schema paths. An unavailable base
  is reported explicitly. For ticket-level drift use the Graph ledger's
  `brief --run ID --target REF` against the same reviewed plan.
* For first-pass independent review use `polyforge review-brief --run ID
  --node NODE --extract measurements`. Artifacts may provide a `measurements`
  object containing nonnegative integer `expectedSamples`, `observedSamples`,
  `testsPassed`, `testsFailed`, `testsSkipped` and `durationMs`. Only those
  typed facts are projected from the current attempt. Missing observations
  stay absent. Reviewers still inspect candidate references and corroborate
  the measurements.
* To enable single-step owner confirmation for a **new personal harness run**,
  add `"confirmationReplay":true` at start. Present the exact proposal and
  evidence. After the owner's explicit acceptance, run the offered
  `polyforge confirm-apply --run ID --code CODE`. It revalidates the original
  proposal and checkpoint under the run lock and applies the saved disposition.
  Repeating an applied code returns its receipt. Decline uses the normal
  `polyforge decline CODE` path.

## Experiment with functional evidence across a contract revision

Use the standalone `scripts/revision-evidence-experiment.mjs` from the
Stacks package or checkout, running it in the project Git repository. Start
with two independently admitted runs and their Graph observation ledgers.
The target ledger must be fresh. Set the plan's `baseCommit` to its exact
baseline. Pass the output of Graph's `ticket-ledger show --run ID
--revision-input` for each ledger and the bytes from its `extract` command for the source
green event. Keep exports outside the working tree. The experiment only reads
Git and the supplied exports.

Add a repository-relative `reuseScope` path to the reviewed ticket **before**
collecting source evidence. Commit this JSON file with the measured code:

```json
{
  "kind": "functional", "ticketId": "T1", "contractId": "PRC-000000000001",
  "acceptanceCheck": "Refund rounds to the currency precision",
  "evidenceName": "refund.log",
  "contractFiles": ["knowledge/contracts/2026/12/orders/product/refund.md"],
  "implementationFiles": ["src/refund.mjs"], "testFiles": ["test/refund.test.mjs"],
  "environmentFiles": ["ci/runner-image.lock", "package-lock.json"]
}
```

```sh
node "$STACKS/scripts/revision-evidence-experiment.mjs" \
  --source old-ledger.json --target new-ledger.json --ticket T1 \
  --lock knowledge/contracts/2026/12/orders/contract.lock.json \
  --head FULL_TARGET_COMMIT --evidence refund.log
```

The pilot handles an independent ticket across one direct revision of the
same contract. It checks exact pins, ancestry, both locks and document
digests, the original evidence bytes and the recorded green, independent
review and merge. The green and merge must cite the same tested commit.
The criterion, ticket, declared scope, code, tests and environment files must
match. Changes to out-of-scope documents in that contract and bound local
revision metadata can qualify. Any unclassified repository change or missing
proof yields `rerun`. Evaluate the JSON `status` explicitly.

A `candidate-for-independent-review` report identifies the original evidence
by event, digest and tested head. Give the reviewer the report, original
bytes, new contract diff and measured environment. They must verify the
source ledger's provenance, that the listed scope covers the criterion and
that external conditions still match. Record a fresh disposition in the new
run. The report carries no approval, completion, or capacity certification.

## PolyForge Juries for project PRs

For `implementation@0.1.14` through `0.1.16`, the integration task records the project PR and its commit. Completing the independent implementation review makes three code-review seats ready for that commit.

Paperclip dispatches the three seats automatically. In a standalone agent harness, the hook reports `wait-juries-start`. To start the review from chat, send `PolyForge Juries <run-id>` as its own message, for example `PolyForge Juries implement-platform-r3`. A harness with the installed PolyForge instructions can also act on an explicit request in your own language that names the run. The terminal equivalent is `polyforge juries-start --run ID`. Assisted runs also wait for this request. The harness reads `polyforge hook --run ID` after that command and launches one fresh read-only child per seat. Repeating the start for the same reviewed candidate is idempotent. A signed run takes the three seat identities and models from its trusted authority inventory. A personal run declares each seat's actual model and vendor when it submits the opinion.

Send `PolyForge Juries GitHub PR#12` to review PR 12 in the project origin. Both `jury` and `juries` name this review, including in natural-language requests such as `Please use jury to review PR #12`. The CLI equivalent is `polyforge juries-start --pr 12`. The dispatcher reads the open PR head from GitHub and looks for a local implementation review of that same repository, number and commit. A unique eligible run (or the eligible run selected in the session) receives the request. For an unmatched PR, an older release, or ambiguous runs, it starts a separate PR-only review. The harness uses the returned run ID automatically. Repeating the request resumes that review for the same commit. A new head gets a new selection. A PR-only review ends at publication and grants no implementation approval. Both paths apply the same seat rules: signed runs use the configured model seats and signed execution evidence; personal runs discover candidates and record declared executions.

The three children independently inspect the same PR diff and contract pins. The publication task records their findings and advisory scores in a single GitHub review on the project PR. In a standalone harness it runs `polyforge juries-publish --run ID` with an authenticated GitHub CLI for the project's origin, then submits the returned receipt. Acceptance checks the report against the live PR commit. A changed head needs a newly reviewed candidate. Earlier pinned implementation workflows retain their original acceptance path.

## Verification when main moves

New personal verification runs with a PR, required contract pins and no legacy attestation observe live facts by default. You can also set `"hostObservation": true` in the input. The runtime reads Git and the repository provider. Omit the old start claims. Keep confirmation codes and Git references in supporting details. Explain the action, consequences and remaining risk to the owner in their language.

1. Run `polyforge drift --run ID` to inspect without changing the PR. An unavailable provider, missing commit or missing check is a verification task. Do not ask the owner to certify a commit ID.
2. With explicit permission to update the PR branch, configure `POLYFORGE_BRANCH_WRITER=gh` or the trusted command writer. Run `polyforge refresh --run ID`. A stale submit or decision also attempts refresh when a writer is configured. Exit 2 with `applied: false` means the original action did not execute. Inspect the refresh result and continue with the returned successor. Never resubmit a stale decision on a new head.
3. The successor starts verification again. A manual resolution, code repair or changed contract needs separate evidence. Do not edit frozen acceptance tests to clear a failure.

Personal verification needs an authenticated GitHub CLI with read access to the repository, PR and checks. Missing access blocks verification. An executable selected by an environment variable cannot attest to repository facts. A trusted embedding host may provide its own read-only adapter. The PR must target main. The merge decision and merge request each require a fresh passing check result and a matching verification basis.

If repeated failures stop refresh, pass a file containing `{"resume":{"reason":"Describe the fix"}}` to `refresh --data`. The local owner must confirm this escalation and reason. Retry the same command after confirmation. This restores the retry budget and permits branch synchronization under the existing writer settings. It grants no merge permission.

For host-observed delivery, GitHub establishes the merged head and merge commit. A project evidence attestor must sign the exact `mergeReceipt` claim with the decision ID, QA manifest ID and revision. An unsigned request cannot establish that binding. The runtime also checks that the contract pins are still current on main.

### One optional merge after clean updates

### PR evidence and verification queue

Use `polyforge queue enqueue --pr NUMBER --head-sha SHA --branch BRANCH` to opt a checkout into FIFO verification. Start or refresh verification for the queue head. Advance the queue with `polyforge queue advance --pr NUMBER` after that PR completes. `polyforge adoption-metric --merged-prs N,N` resolves each merged PR's head via the authenticated GitHub CLI for the project's origin.

To require `polyforge/pr-evidence` in GitHub, establish an owner-controlled publishing path to the protected default branch, then set the repository variable `POLYFORGE_PR_EVIDENCE_GATE` to `enabled` and require that status. For PR N, the maintainer publishes an approved record to `.polyforge/evidence/pr-verification/N.json` on that branch. Include `runId`, `graphId`, `commitSha`, `verificationManifest`, the recorded G5 `verificationDecision` and the current `prReviews`. The workflow posts status on the exact live PR head. Dispatch it with the PR number and head SHA after publishing the record.

Use `polyforge quick-start --request TEXT` for intake. Supply `--type` and `--inputs FILE` to start a specialized workflow with its required evidence. An owner-configured hosted project can set `intakeReviewRisk` to `low` to select the intake graphs with one self-review round and the existing independent review.

At a qualifying manual G5 decision offer the owner a choice between the exact version and one low-risk merge after unrelated documentation updates. For the second choice run `polyforge sync-grant --run ID --expires ISO_TIMESTAMP` with an expiry within 24 hours. Include its exact `sync_grant` under `supportingEvidence` in the proposed G5 acceptance. This preview grants nothing. Present the full effect and expiry before confirming. An ordinary acceptance has no grant. Withdraw the additional permission with `polyforge revoke-sync --run ORIGINAL_ID`.

Every eligible step must be a proven clean two-parent merge of main. Automatic delegation is limited to non-overlapping changes to README.md, CHANGELOG.md or Markdown under docs. All checks, QA and independent review run again. The CTO must be independent of the author. A repair, changed policy or scope, exception, release or increased risk is outside this grant. The Portable output is a merge request. Only a verified receipt establishes delivery.

To avoid owner attestations for independent review, the evidence service signs the existing `sign-attestation` message for the exact checkpoint, actor, session, evidence and artifacts. It supplies `reviewIndependence` and, for an agent G5, `currentRisk`, `executionId` and `pullSnapshot.authorAgentId`. Provide its public key as an attestor with role `evidence-attestor` in the protected project authority file. Set `POLYFORGE_AUTHORITY` for verification of those signatures on the existing personal run. Setting it at initial start selects signed mode. The observer still verifies the PR and pins independently. Without the service the delegated path stops for evidence. Automatic successor creation is limited to personal runs. Signed starts require their own authority.

## Codebase grooming

Start with `polyforge grooming capabilities --project <directory>`. This release is off by default and allows [explicit experimental activation](grooming-activation.md) only. To preview a project-specific audit-only document, run `polyforge grooming activation-template --by "Operator name" --project <directory>`. The command prints JSON and makes no changes. Use `--capabilities grooming-audit,architecture-grooming-offer` to include the post-architecture prompt. The operator should review the scope, versions and acknowledgement before saving the UTF-8 JSON outside the repository and setting `POLYFORGE_GROOMING_ACTIVATION` to its absolute path. No environment name enables grooming automatically.

Choose audit-only access unless you need delivery. Read the [admission evidence protocol](grooming-observations.md) before starting downstream work. Experimental activation alone retains strict evidence checks. Follow the [rule lifecycle](grooming-prevention.md) for prevention and [signed delivery and closure](grooming-closure.md) for findings. The [release checklist](grooming-release.md) includes suspension and rollback.

`codebase-grooming@0.1.0` audits a pinned revision. The Lead Engineer submits and an independent Principal Engineer reviews. A run defaults to `audit-only` and ends with a reviewed report. See [Codebase grooming](codebase-grooming.md#implementation-status) for what is enforced.

```json
{ "grooming_request": { "kind": "grooming-request", "version": 1, "projectId": "orders", "repository": "github.com/acme/orders",
  "baselineSha": "<full SHA>", "scope": { "kind": "full", "paths": [], "exclusions": [] } } }
```

```sh
polyforge start --stack adlc --graph codebase-grooming --mode manual --run groom-1 --inputs inputs.json
polyforge grooming inspect --run groom-1        # expected host routes, selectable batches, pending approvals
polyforge grooming offers                       # follow-up offers after architecture-improvement
polyforge grooming offer-answer --offer ID --data answer.json   # answerId and choice: start-full, start-affected, continue, later or skip
polyforge grooming ledger --project-id orders --repository github.com/acme/orders
polyforge grooming due --project-id orders --repository github.com/acme/orders
polyforge grooming record --data events.json    # observations, exemptions, receipts, delivery and closure
polyforge grooming pe-receipt --data receipt.json  # a signed PE review of one exact pull request head
polyforge grooming sync --run groom-1           # re-append ledger events after an interrupted write
polyforge grooming check --kind removal|lint|merge|group|settings --data FILE
polyforge grooming lint-ci --data scan.json
polyforge grooming dispatch-due --project-id orders --repository github.com/acme/orders
```

Host routes such as `entry-route` and `revalidate-approval` accept only the outcome the evidence produces. Put per-batch selections, approvals, owner decisions and revalidations in the decision's `grooming` field. They are part of the confirmed or signed decision. Settings that differ from the defaults need a `settingsChange` record citing an independent PE decision. The local owner confirms the start. To deliver work from a completed report, start a new run with `auditIntent: "audit-and-remediate"` and `linkedReport`.

PE approvals bind the exact subject: the reviewed report, the batch with its grouping and delivery plan, the pinned remedy revision and each member's finding or prevention proposal. `grooming inspect` lists the digest for each batch awaiting approval as `approvalSubjects`. Any revision produces a new digest, so an earlier approval never covers it.

`revalidate-approval` records only facts the host derives. `grooming inspect` shows them as `revalidationFacts`: the run's own decisions with their issue times and an unobserved target. Current target, external evidence and comparisons count only when a project evidence attestor key (kind `attestor`, role `evidence-attestor`) signs them as `groomingObservations` keyed by batch ID in the decision's attestation. Without that signature the batch must be recorded as `hold`. A personal harness run has no such attestor, so its batches hold.

Grooming work merges on Portable only through an exact G5 decision by the human owner. The G5 decision and the merge request each carry their own attestor-signed `groomingRevalidation` observation including `verificationRisk` for the head. The merge request never reuses the observation signed for G5. A Principal Engineer key from the trust file signs one `grooming_pe_review_receipt` per pull request head. The reviewer signs the bytes returned by `peReceiptSigningMessage` in [grooming-host.mjs](../runtime/grooming-host.mjs) and puts the base64 signature in the receipt's `signature` field. A manual grooming origin needs a `human` key. Receipts for other heads, other handoffs or unsigned receipts do not count.

For an ordered multi-PR group, assign each member's `pullNumber` in the handoff. Each observation must also include a signed `group` with the fields listed under [Graph host interface](codebase-grooming.md#graph-host-interface). The head must be the next stage, and every earlier stage needs a merged receipt with verified intermediate state. Each stage needs a compatibility check and a rehearsed rollback. A failure in a signed observation is recorded in the ledger and blocks that group revision permanently. To resume, recover, record the restored state and obtain a new group review through a linked grooming run. `grooming check --kind group` computes the next step from an observed plan, receipts and failures.

At `verify-maintenance`, run `polyforge grooming inspect --run <maintenance-run>`. Start `verification` (`0.1.13` by default, `0.1.12` also accepted) with the maintenance `grooming_handoff`, the displayed `maintenance_admission_receipt`, a signed start attestation and the admitted candidate's `pr_head`. Include all acceptance IDs and regression checks in `verification_scope.expectedScenarios`.

* For contracted maintenance, supply the usual product and technical `contract_pins` and publication evidence.
* For [standalone maintenance](codebase-grooming.md#maintenance-change) on Portable, first obtain independent PE approval of the versioned applicability record and signed evidence of a private, behavior-preserving change. Supply the additional `standalone_maintenance_admission` returned by inspection and `contract_pins: []`. The evidence attestor must check the contract inventory and actual diff again at verification start, G5 and the merge request. Missing contracts alone never qualify. Graph holds standalone work.

The host rebuilds the records from the admitted contract, PE decision and candidate. Each admission feeds one verification run. Record `verify-maintenance` as `verification-requested` with `{ "verificationRunRef": "<verification run ID>" }`. G5 and the merge request wait for that record.

For subsequent runs, copy the current `settings` from `grooming ledger` into both `previousSettings` and `settings` in the request. To change policy, supply the proposed values in `settings` and bind the approval record to those exact values. The host compares the previous values with the project ledger. Only reviewed findings contribute to the recurrence count. Use `grooming record` with the latest `expectedRevision` for external observations.

### Close a standalone maintenance finding

On Portable, `implementation-merge-requested` leaves the finding open. The delivery provider must merge the approved PR and report the actual merge commit. Ordinary `code-delivery` still requires its contract pins.

1. Run `polyforge grooming inspect --run <verification-run>`. Copy `standalone_merge_receipt_subject` unchanged. It binds the finding, handoff, admission, PR head, G5 decision, verification manifest and merge request.
2. Have the project evidence attestor confirm the merge with the provider. Add `keyId`, `merged: true`, `mergeCommitSha`, `mergedAt`, `observedAt` and `evidenceRef` to the subject. Sign the bytes returned by `standaloneMergeSigningMessage(project, receipt)` and set `signature` to the base64 signature. Submit a `delivery` event with the same `findingId` and the signed receipt as `record`.
3. An independent PE verifies the delivered revision. For a manual audit, use a human PE key. The PE signs `standaloneClosureSigningMessage(project, closure)` and adds the base64 `signature`. Submit a `finding-status` event with the same `findingId`, `status: "closed"` and the signed `closure`. Use these [signing helpers](../runtime/grooming-host.mjs) and the [tested event format](../test/grooming-closure.test.mjs).

The closure uses `kind: "standalone-maintenance-closure"`, `version: 1`, the same `projectId`, `repository` and `findingId`, and `mergeReceiptDigest: groomingDigest(receipt)` over the signed receipt. Set `deliveredRevision` to the merge commit and `verificationRef` to the verification run ID. Include `verifiedBy` with the PE key's ID, kind and `roles: ["principal-engineer"]`, a distinct `executionId`, and `reviewedAt`. Record `"pass"` for `originalCheck`, `regressions` and `compatibility`, with supporting `originalCheckRef`, `regressionsRef` and `compatibilityRef`. Require `workaroundStillPrimary: false`, `observationWindowElapsed: true` and an `observationWindow` with `evidenceRef` and either `status: "elapsed"` plus `endedAt`, or `status: "not-required"` with evidence of that decision.

Use `polyforge grooming record --data events.json` with `projectId`, `repository`, the current ledger's `expectedRevision` and an `events` array. Send delivery before closure, together or in separate writes. Refresh the revision between writes. If a rollout fails, reopen the finding. A reopened finding requires new delivery evidence.

### CI checks and scheduled follow-up

Run `polyforge grooming lint-ci --data scan.json` after the approved project linter. Use a trusted runner with the persistent project ledger. Obtain `expectedRevision` from `grooming ledger`. Keep the scanner, rule list, base revision and ledger under host control. Check out the exact head and produce the scan on that runner. Never accept a report or ledger supplied by the PR author.

```json
{
  "projectId": "orders", "repository": "github.com/acme/orders", "expectedRevision": 12,
  "scan": "pr", "ruleIds": ["enum-wire-name"],
  "headSha": "<checked-out SHA>", "baseSha": "<base SHA>",
  "baseViolations": [],
  "violations": [
    {
      "ruleId": "enum-wire-name", "fingerprint": "<occurrence fingerprint>",
      "constructDigest": "sha256:<64 lower-case hex digits>", "renameDisputed": false
    }
  ]
}
```

Scan the same rules at both revisions. Use the [occurrence fingerprint](../shared/adlc/runtime/grooming-ledger.mjs) for stable identity and hash the normalized source construct separately for detecting edits. Ignore changes in line position. A PR scan must cover every occurrence of each listed rule. Use `partial` for narrower coverage. Missing matches then stay pending. Both modes reject new violations, unresolved renames and edits that still violate an expired exemption. A complete PR scan also rejects stale exemptions. An untouched expired occurrence produces a warning. A nonzero exit fails the CI step.

For a scheduled repository scan use `full` and omit the two base fields. Run it against a trusted checkout with write access to the ledger. It queues cleanup for unused or expired exemptions. Both `full` and `pr` require all active ledger rules in `ruleIds`. Never use a partial scan as a complete CI check. No scan installs rules or edits source files.

Have the host scheduler run `polyforge grooming dispatch-due --project-id orders --repository github.com/acme/orders` regularly. Set `POLYFORGE_GROOMING_DISPATCH` in the trusted host environment to an absolute executable path. It receives one JSON request on stdin containing `projectId`, `repository`, `requestId` and `task`. The adapter handles the following kinds.

* `observation-review` requests an authorized scoped audit for the symbol in `recordId`.
* `exemption-notice` notifies the named owner before expiry.
* `exemption-cleanup` opens or updates a cleanup item for the Lead Engineer.

Return JSON on stdout with the same `requestId` and a durable `ref` only after acceptance. Deduplicate deliveries by `requestId` across retries, including a crash before the local receipt is saved. Failed requests stay pending in `grooming due`. The scheduler leaves architecture offers for a human and cannot approve remediation or mark findings fixed.

#### Local scheduled queue

For a file-based handoff, leave `POLYFORGE_GROOMING_DISPATCH` unset. Create an owner-only directory outside the repository on a persistent filesystem that supports hard links. Set `POLYFORGE_GROOMING_OUTBOX` to its absolute path. Run the CLI as the trusted project operator with the same authority and activation settings as the audit. For example, this crontab entry runs every 15 minutes after the operator has configured the host environment.

```cron
*/15 * * * * POLYFORGE_GROOMING_OUTBOX=/var/lib/polyforge/orders-queue /usr/local/bin/polyforge grooming dispatch-due --project /srv/orders --project-id orders --repository github.com/acme/orders
```

On Windows, set the same variable for the scheduled account and use Task Scheduler to run the installed CLI with those arguments and absolute Windows paths on the same interval. Keep the ledger and queue on persistent storage across jobs. Do not schedule from an untrusted PR checkout.

Each `<request digest>.json` contains the same request sent to an executable adapter. The queue receipt acknowledges file publication only. The LE or a trusted consumer must still pick up the request, notify the owner or initiate an authorized scoped review. Deduplicate by `requestId` and retain published files until the ledger shows the dispatch receipt. A retry verifies the original content before acknowledging it. A conflicting file or failed publication leaves work pending. To pause, disable the scheduled job and preserve the queue and ledger. Run `grooming due` to inspect outstanding work before restarting.

## Risk decisions

Before asking for a risk downgrade, verification waiver, exception or deferral of technical debt, explain the failure scenario, who could be affected and how. Show the evidence and remaining uncertainty. State which checks would change and why this reviewer has authority. A scheduled engineering review belongs to the assigned engineer. Escalate to the project owner only under an applicable decision rule.

Use one item per decision. Write the values in the reader's language. For example, a request after work started might contain the following illustrative data.

```json
{
  "id": "T1",
  "risk": "Contact details may appear in events",
  "impact": "Unintended disclosure",
  "affected": "Customers whose contacts are edited",
  "safeguards": "Event field allowlist",
  "evidence": "Privacy test report #42",
  "residualRisk": "Historical events were not checked",
  "approveEffect": "Omit the separate regression check",
  "declineEffect": "Revise the test plan",
  "recommendation": "Keep the check",
  "rationale": "Historical coverage is missing",
  "approver": "Lead engineer",
  "whyAsked": "The plan assigns this review to you",
  "started": true,
  "workDone": "The change is in a pull request",
  "missedApprovalImpact": "Implementation began before agreement on the privacy test",
  "retest": "Run the privacy regression against the proposed commit"
}
```

Set started to false for prospective decisions. The final three fields are required for work already started. Record the actual timing and do not claim prior authorization.

New personal harness runs require the item in supportingEvidence.risk_brief before presenting merge, technical debt or verification exception decisions, including the exception outcome. Use the same field to explicitly identify other risk requests. The confirmation covers the full item. Changing it requires a new confirmation. Existing checkpoints and signed operator flows retain their original rules.

For a normal-risk exclusion list, use the authoritative current ticket plan. Include tickets marked `normal` and the scheduler's equivalent `medium` tier. Run this read-only check before asking for any approvals.

```sh
polyforge check-risk --plan technical_tickets.json --data risk.json --locale en
```

The second file contains a count and an items array covering every ticket in that tier exactly once. The optional choices object maps individual ticket IDs to accept, decline or defer. Omitted choices remain pending. Present every item and route each decision independently. A decline requires revisiting that ticket and the applicable plan before proceeding. The check never records approval. Do not apply a mixed reply to an entire workflow.

These checks verify structure and matching IDs. Reviewers must still verify sources, actual work status, the plan revision and the named reviewer's authority. Free-form conversations outside the dispatcher depend on the agent following these instructions.

## Rework and feasibility experiments

New portable contracted runs default to implementation@0.1.16. The shared host selector stays at 0.1.15 until the Paperclip host supports the new graph. A rejected implementation returns to assess-spike-readiness. Reuse the review findings and check the current base. Skip straight to ticket planning when ordinary tests cover the defect and the contract permits it. Record missing prerequisites as blocked. Existing pinned graphs retain their original routes. If 0.1.14 is stranded at inspect-spike after skip, preserve its evidence and start an authorized successor on 0.1.16 with the current reviewed contract pins.

For 0.1.16, review readiness once. The principal engineer records one hypothesis, one observable threshold and a single minimal experiment in probes, with required=true, the assessed baseCommit and budgetMinutes (normally 15, maximum 60). The readiness rationale is sufficient. Submit the plan and observation directly to their existing routing decisions without self-review packets or additional supervisor reviews. The developer uses a distinct actor and session and records executionRef on the result. Leave acceptance matrices, fault injection suites and full regression to implementation tickets. File counts and lines changed cannot decide feasibility.

### Coordinate portable implementation runs

Use `polyforge delivery --project DIR --data runs.json` to preview one pass. The file lists independent run IDs in the same project and only real dependencies, for example `{"runs":[{"runId":"E04"},{"runId":"E11"},{"runId":"E12","dependsOn":["E11"]}]}`. Each run needs a stable 0.1.16 checkpoint. A held run, an unavailable model, a confirmation or a failed host request leaves other work eligible. A dependent run needs an accepted upstream run: an accepted gate for the supported workflows, or, with `--generic yes`, an ended run whose every terminal output is listed in that upstream row's `successOutputs`, for example `{"runId":"D1","successOutputs":["accepted_intent"]}`. Without that list a generic upstream keeps its dependents waiting. Do not run a project coordinator from inside a run-bound worker.

Set POLYFORGE_DELIVERY_DISPATCH to a trusted absolute executable and add `--apply yes --ticks 60` to start work and refresh every five seconds for up to 60 passes. Without ticks it runs once. Resume after owner input or use the same command on checkpoint and worker events. No background service is installed. Use one coordinator per project. The adapter receives one JSON job on stdin and must atomically claim its id or return its current receipt within 15 seconds. It must recheck runId, project, revision, node and subject before starting any new job and discard obsolete work. Return JSON such as `{"id":"...","status":"running"}`. Supported statuses are accepted, running, waiting, failed, invalid (reuse only) and done. Include headSha on completed development and all head-specific receipts. Report done only for successful work with retained evidence. Terminal development or check failures go to the lead as notDone for review. Retry transient adapter errors under the same id. Windows hosts need a native executable, not a batch script.

* For dispatch, review and decide use the normal authorized route, fresh contexts and pinned CLI. Give reviewers only review-brief and technical evidence. Respect explicit Juries start, owner confirmation and host capacity. The adapter never gains approval authority.
* For develop read the approved plan by ticketId, use a separate worktree and apply the exact dependency heads. Keep changes inside declared paths. Run functional and self-review concurrently on that commit. Reuse one test result for self-review. Only ledger may submit build-tickets through the normal lead, using the listed receipts and blocked tickets. The ci job observes the exact integrated head while independent seats work. It cannot approve a merge.
* On build-tickets review or implementation-gate rework include signed supportingEvidence.reworkScope with ticketIds and a ref to the impact analysis. Keep the approved plan identical. The host must verify each verify-reuse receipt against the immutable commit, file scope, base, dependencies and evidence, returning invalid on doubt. A head-matched invalid or failed reuse receipt forces fresh builds for that ticket, all overlapping writers and their downstream dependents, transitively. Read-only verification can inspect later writers before earlier evidence is accepted. Unrelated tickets proceed independently. Overlapping paths follow a stable dependency order across passes. Missing scope or a changed plan requires full execution. Reassess readiness and always repeat final integration and head checks. After two consecutive returns include repairDecision with rootCause, choice and evidenceRef on the primary artifact.
* The GitHub adapter treats every check as blocking by default. Only a trusted host can supply hostFacts.checkPolicy({ repository, branch, sha }) with required, advisory and protectedChecks arrays from repository policy. Repository names are lowercase, branch names retain case. Every protected check must be required. Missing required checks stay pending and unknown checks remain blocking. Branch protection still applies.
* Delivery metrics partition wall time into work, review, decision, rework and idle awaiting Juries start, in milliseconds. Work includes unobserved host delays. Optional queueMs and executionMs in receipts are summed for jobs observed in the current pass and can overlap. Missing measurements are unknown.

Pinned 0.1.15 plans still require testGap, decisionImpact, stopWhen and one to three probes, with separate reviews for the plan and observation.

Stop at the first decisive observation or the time limit. Report elapsedMinutes, probesRun and observation with the outcome. Return pe for inconclusive or over-budget work. The runtime validates submitted observations. The executing harness owns the timer and cancellation. On Paperclip, reserve time for the developer to stop probes, report a timeout, close the child issue and exit successfully before the hard limit. A cancelled heartbeat cannot certify a conclusion.

## Independent Epics

Give each independent Epic its own coordinator session and explicit run ID. Before asking a blocking owner question, hand off unrelated active runs to their own coordinators. If separate sessions are unavailable, ask asynchronously and drain completed reviews and ready work for other authorized runs. Pause only the affected run and its dependents. Never infer approval.
