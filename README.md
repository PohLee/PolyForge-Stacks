# PolyForge Stacks

[![Shared Definitions CI](https://github.com/PohLee/PolyForge-Stacks/actions/workflows/definitions.yml/badge.svg)](https://github.com/PohLee/PolyForge-Stacks/actions/workflows/definitions.yml)
[![Node.js >=24.11](https://img.shields.io/badge/node-%3E%3D24.11-339933?logo=node.js&logoColor=white)](package.json)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen)](package.json)
[![Stacks and Workflows](https://img.shields.io/badge/stacks-2%20%7C%2049%20workflows%20(92%20graphs)-0A66C2)](#stack-catalog)
[![Harnesses](https://img.shields.io/badge/harnesses-Codex%20%7C%20Claude%20%7C%20OpenCode%20%7C%20Copilot%20%7C%20Gemini-6E56CF)](#supported-harnesses)
[![License: GPLv3 / LGPL-2.1](https://img.shields.io/badge/license-GPLv3%20%2F%20LGPL--2.1-blue)](#contributing--licensing)

**Turn any coding agent harness or Paperclip deployment into a governed software factory.**

PolyForge Stacks is a zero-dependency **Agentic ADLC Workflow** and creative delivery suite. Define product discovery, architecture, engineering delivery, verification, and design-assurance workflows once—then run them identically across local AI coding harnesses and [Paperclip Core](https://github.com/PohLee/Paperclip-PolyForge-Graph).

- **Write once, run anywhere** — One canonical source projects into both Paperclip Graph Packs and a portable collection of Markdown workflows, methods, virtual roles, policies, templates, and a local Node.js runtime.
- **Software factory discipline, not prompt spaghetti** — Every transition is governed by versioned contracts, explicit gates (`G1`–`G5`), independent reviews, and cryptographic Ed25519 approvals.
- **Works with the agents you already use** — Plugs into Codex, Claude Code, OpenCode, GitHub Copilot, and Gemini CLI with no daemon, no background service, and no external runtime dependencies.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/polyforge-adlc-workflow-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/polyforge-adlc-workflow-light.png">
    <img alt="PolyForge Stacks — Agentic ADLC Workflow" src="docs/assets/polyforge-adlc-workflow-light.png" width="840">
  </picture>
  <br>
  <sub>This picture shows earlier gate labels and counts. The <a href="#agentic-adlc-software-factory-flow">factory flow</a> and <a href="#stack-catalog">stack catalog</a> below are current.</sub>
</p>

---

## How It Works

```mermaid
flowchart LR
    SRC["Canonical Definitions (shared/ + definitions.lock.json)"] --> BUILD["npm run build (Zero-Dependency Compiler)"]

    BUILD --> CORE_OUT["Paperclip Graph Packs (index.mjs + dist/graphs.json)"]
    BUILD --> PORT_OUT["Portable Release Bundle (dist/portable/ + local CLI)"]

    CORE_OUT --> CORE["Paperclip Core Runtime"]
    PORT_OUT --> HARNESS["AI Coding Harnesses (Codex / Claude / OpenCode / Copilot / Gemini)"]
    HARNESS --> CLI["Local Runtime Engine (Ed25519 Authority + Domain Checks)"]

    CLI <-->|"Git-Blob Handoff Packets (export / inspect / accept)"| CORE
```

---

## Key Capabilities

### End-to-End Agentic ADLC & Creative Workflows
Two composable stacks ship **49 workflows (92 versioned graphs)**, **79 domain methods/skills**, and **24 distinct virtual roles**:

- **`adlc` (Engineering & Product Factory):** Request triage (`G1`), product discovery, requirements baselines (`G2`), multi-model product councils, system architecture, technical design (`G4`), design-drift reconciliation, implementation, small-change & bug fast lanes, verification and merge approval (`G5`), code delivery, release management, production monitoring, competitive intelligence, and retro-correct guardrails.
- **`adlc-creative` (Design & Brand Studio):** Creative intake, brand foundation & naming, logo & identity kits, brand guidelines, concept sprints, product design discovery, UI candidate sprints & prototype experiments, SaaS/web design & website delivery, product UX, SEO migration, AI search & conversion optimization, `G3` visual contracts, design-system evolution, minor UI changes, and independent creative assurance (`interface-critique`, `interface-technical-audit`, `interface-adaptation-hardening`, `implementation-design-documentation`).

### Built-In Governance & Verification
- Both stacks follow the [execution guardrails](docs/running.md#execution-guardrails) for temporary files, host resources, evidence and when to stop optional testing.
- **Test and CI governance:** ADLC authors and reviewers apply [test-ci-governance](shared/adlc/skills/test-ci-governance.md) to justify permanent coverage, select affected domains, budget PR checks and preserve full nightly and release verification.
- **Optional code memory:** Engineering agents can trace callers and inspect the impact of a working-tree diff through a connected local MCP adapter. See [ADLC code memory setup](docs/install.md#optional-code-memory-for-adlc).
- **Contracted Workflow Engine:** Deterministic step progression (`start` -> `next` -> `submit` -> `review` -> `decide`), versioned artifacts, child workflow composition (`child-start` / `child-collect`), and schema-validated terminal outputs.
- **Cryptographic Authority & Evidence Attestation:** Ed25519 signatures bind starts, supervisor reviews, gate decisions, and external-fact attestations to exact artifact versions, content digests, and checkpoint revisions.
- **Independent Review & Model Diversity (`D3`):** Enforces author/reviewer execution separation, self-review history and supervisor evidence checks, and multi-vendor model council seating (preferring distinct vendors, with verified family/version fallback).
- **Cross-Run Approval Continuity:** Verifies prior accepted architecture and technical-design approvals from completed runs in the same project for revisions and design-drift workflows.
- **Cross-Host Handoff (`Local` <-> `Paperclip`):** Git-blob-verified handoff packets safe across LF/CRLF checkouts, with recoverable export publication and single-writer discipline.
- **Immutable Releases & Safe Upgrades:** Content-hashed release bundles, atomic transactions, drift protection against modified files, `--rollback`, `doctor`, and crash `recover`.

---

## Stack Catalog

| Selectable Stack | Graph Pack | Version | Workflows | Graph Versions | Skills / Methods | Virtual Roles |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| `adlc` | `adlc` | `1.1.0` | 25 | 57 | 42 | 10 |
| `adlc-creative` | `creative-team` | `1.0.1` | 23 | 27 | 36 | 15 |

<details>
<summary><strong>Explore virtual roles and highlights per stack</strong></summary>

- **`adlc` virtual roles (10):** `cpo`, `internal-product-analyst`, `external-product-analyst`, `product-manager`, `product-owner`, `cto-caio`, `principal-engineer`, `lead-engineer`, `qa-engineer`, `security-engineer`.
- **`adlc-creative` virtual roles (15):** `head-of-design`, `design-director`, `creative-director`, `product-manager`, `design-ops-producer`, `design-researcher`, `product-designer`, `interaction-designer`, `design-systems-designer`, `design-engineer`, `design-qa-accessibility`, `brand-strategist`, `brand-identity-designer`, `art-director`, `brand-voice-content`.
- Stack aliases `creative-team` and `adlc-creative-team` resolve automatically to `adlc-creative`.
- Individual workflows carry their own version numbers to identify contracts and Core entry paths. There is no Marketing Pack or historical Pack catalog.

</details>

---

## Installation

### Prerequisites
- **Node.js 24.11 or newer** (zero external runtime dependencies).
- Git (required for project-scoped initialization and handoff verification).

### Install from GitHub

Run either block from the root of the Git repository you want to initialize. Both download the current `main` source archive from GitHub, build the portable release, and install `adlc` and `adlc-creative` into that project.

**macOS, Linux, or Git Bash with curl**

```bash
(
  set -e
  temp_dir=$(mktemp -d)
  trap 'rm -rf -- "$temp_dir"' EXIT
  curl --fail --silent --show-error --location \
    https://github.com/PohLee/PolyForge-Stacks/archive/refs/heads/main.tar.gz \
    --output "$temp_dir/stacks.tar.gz"
  tar -xzf "$temp_dir/stacks.tar.gz" -C "$temp_dir"
  sh "$temp_dir/PolyForge-Stacks-main/install.sh"
)
```

**Windows PowerShell**

```powershell
$tempDir = Join-Path ([IO.Path]::GetTempPath()) ('polyforge-stacks-' + [guid]::NewGuid())
New-Item -ItemType Directory -Path $tempDir -ErrorAction Stop | Out-Null
try {
    $archive = Join-Path $tempDir 'stacks.zip'
    Invoke-WebRequest -UseBasicParsing -ErrorAction Stop -OutFile $archive `
        -Uri 'https://github.com/PohLee/PolyForge-Stacks/archive/refs/heads/main.zip'
    Expand-Archive -LiteralPath $archive -DestinationPath $tempDir -ErrorAction Stop
    $sourceDir = Join-Path $tempDir 'PolyForge-Stacks-main'
    npm.cmd --prefix $sourceDir run build
    if ($LASTEXITCODE -ne 0) { throw 'PolyForge build failed.' }
    node (Join-Path $sourceDir 'bin/polyforge.mjs') init --scope project --stacks 'adlc,adlc-creative'
    if ($LASTEXITCODE -ne 0) { throw 'PolyForge installation failed.' }
} finally {
    Remove-Item -LiteralPath $tempDir -Recurse -Force
}
```

To customize the shell install, pass `polyforge init` options after `install.sh`. For example, use `--scope project --stacks adlc --harnesses claude` to install only ADLC and add the Claude entry. In PowerShell, edit the options on the `node` command. Use `--project` with a target directory to install into a different Git repository.

### Build and Install an npm Archive

To distribute a self-contained archive, run this from the Stacks checkout. The `prepack` hook builds and checks the release.

```sh
npm pack
```

This produces `polyforge-stacks-1.5.0.tgz` in the repository root.

#### Initialize a Project
Run against your target Git repository (replace placeholder paths with absolute paths):

```sh
npx --package=/path/to/polyforge-stacks-1.5.0.tgz polyforge init \
  --scope project \
  --stacks adlc,adlc-creative \
  --project /path/to/your-project
```

Add `--harnesses` to generate client-specific skill/command entries alongside the default shared `.agents/skills/polyforge/SKILL.md`:

```sh
npx --package=/path/to/polyforge-stacks-1.5.0.tgz polyforge init \
  --scope project \
  --stacks adlc,adlc-creative \
  --harnesses claude,opencode,gemini,copilot \
  --project /path/to/your-project
```

> **What project init creates:**
> - `.agents/skills/polyforge/SKILL.md` and a managed block in `AGENTS.md`
> - `.agents/polyforge/` configuration, stack guides, lockfile, and immutable hashed releases under `.agents/polyforge/releases/`
> - `knowledge/` directories (including `knowledge/contracts`) without overwriting existing content
> - `.polyforge/local/.gitignore` so local run state stays private and out of Git

#### Global Installation & Project Binding
Install once under `~/.polyforge/` and link selected harness entries globally:

```sh
npx --package=/path/to/polyforge-stacks-1.5.0.tgz polyforge init \
  --scope global \
  --stacks adlc,adlc-creative \
  --harnesses codex,claude
```

Then bind any repository to that exact pinned global release:

```sh
node ~/.polyforge/releases/<release-id>/bin/polyforge.mjs init \
  --scope global \
  --bind \
  --project /path/to/your-project
```

> On Windows environments without symlink privileges, pass `--link-mode copy` on global `init` to install hash-verified managed copies instead of symlinks, or use `--scope project`.

See the [npm release steps](docs/install.md#publish-a-registry-release) for registry distribution.

### Supported Harnesses

| Harness | `--harnesses` ID | Invocation | Project Entry | Global Entry |
| --- | --- | --- | --- | --- |
| Codex | `codex` | `$polyforge` | `.agents/skills/polyforge/SKILL.md` (default) | `~/.agents/skills/polyforge` |
| Claude Code | `claude` | `/polyforge` | `.claude/skills/polyforge/SKILL.md` | `~/.claude/skills/polyforge` |
| OpenCode | `opencode` | `/polyforge` | `.opencode/commands/polyforge.md` | `~/.config/opencode/commands/polyforge.md` |
| GitHub Copilot | `copilot` | Skill discovery | `.github/skills/polyforge/SKILL.md` | `~/.copilot/skills/polyforge` |
| Gemini CLI | `gemini` | `/polyforge` | `.gemini/commands/polyforge.toml` | `~/.gemini/commands/polyforge.toml` |

Reload your coding client after installation. In an interactive terminal, running `polyforge init` without flags prompts for scope, stacks, and harnesses (`install` is an alias for `init`).

### Upgrades, Health Checks, and Recovery
Run lifecycle commands offline against a new or installed release package:

```sh
# Preview and apply an upgrade
npx --package=/path/to/new-archive.tgz polyforge update --scope project --check
npx --package=/path/to/new-archive.tgz polyforge update --scope project --dry-run
npx --package=/path/to/new-archive.tgz polyforge update --scope project

# Roll back to the previous release
node .agents/polyforge/releases/<release-id>/bin/polyforge.mjs update --scope project --rollback

# Verify integrity or recover an interrupted installation transaction
node .agents/polyforge/releases/<release-id>/bin/polyforge.mjs doctor --scope project
node .agents/polyforge/releases/<release-id>/bin/polyforge.mjs recover --scope project
```

Use `--scope global` for global installations. See the [installation guide](docs/install.md) for full details.

---

## Usage

### 1. Confirm local work in your harness

For a personal agent harness, leave `POLYFORGE_AUTHORITY` unset in `manual`, `assisted`, or `autonomous` mode. The workflow mode determines which decisions and reviews the harness can assign to agents. For a human decision, it shows the proposed outcome and evidence. Accept or decline once in the same chat. The harness records your choice and resumes the same run after acceptance. This also works in embedded clients without project hooks. If several proposals are pending, identify which one you mean.

Harness approval trusts the local harness to relay your choice. Use signed operator setup when approvals require independent authentication. See [local approvals](docs/running.md#personal-harness-confirmation).

#### Optional signed operator setup

Use an operator-controlled trust file for signed runs, additional roles, verified model seats or independently attested external facts.

Generate Ed25519 keys in a private directory outside the checkout:

```sh
openssl genpkey -algorithm Ed25519 -out owner.pem
openssl pkey -in owner.pem -pubout

openssl genpkey -algorithm Ed25519 -out observer.pem
openssl pkey -in observer.pem -pubout
```

Create an authority JSON file (for example `/secure/authority.json`) bound to your project's absolute path and set `POLYFORGE_AUTHORITY=/secure/authority.json`:

```json
{
  "project": "/path/to/your-project",
  "starter": { "id": "operator", "roles": ["human-owner"], "modes": ["manual"] },
  "keys": [
    { "id": "owner", "kind": "human", "roles": ["human-owner"], "publicKey": "<owner Ed25519 PEM>" },
    { "id": "observer", "kind": "attestor", "roles": ["evidence-attestor"], "publicKey": "<observer Ed25519 PEM>" }
  ],
  "models": []
}
```

Keep private keys away from agents. Inspect checkpoints, inputs, and evidence before signing.

### 2. Run Workflows from Your Coding Harness

After project installation, the project instruction routes software delivery tasks through the PolyForge skill when the harness loads and follows `AGENTS.md`. You can also invoke `$polyforge` (Codex) or `/polyforge` (supported command-oriented harnesses), for example `plan a password reset feature`, `implement PRD 42`, `orchestrate the remaining PRD`, or `fix GitHub issue 123`. The agent checks existing work, chooses an installed workflow and starts it when its inputs and authority are available. See [automatic routing](docs/automatic-routing.md) for routing and blockers. Choose the default for new runs during project initialization, or pass `--default-mode` in a script. The installer recommends assisted mode when the project has the corresponding signing configuration and records the choice in `.agents/polyforge/routing.json`. Older projects without that file use manual routing. An explicit user-selected mode takes precedence. This is agent-driven and depends on harness instruction discovery; use `--hooks` to enable native hooks on an existing project.
1. Open the initialized repository in your harness and invoke `/polyforge` (Claude Code, OpenCode, Gemini CLI) or `$polyforge` (Codex).
2. Read `.agents/polyforge/index.md` and the selected stack guide (`dist/portable/<stack>/README.md` inside the pinned release).
3. Assign a generic agent or sub-agent to each authorized step using the virtual role instruction and method files returned by the dispatcher.
4. Stop whenever a workflow is blocked, held (`G1`), frozen, waiting on human sign-off, or missing a required host capability.

### 3. Drive Runs with the Local Runtime CLI

#### Agentic ADLC Software Factory Flow

```mermaid
flowchart LR
    REQ["Request / Brief"] --> G1["G1: Triage and Admission"]
    G1 -->|"hold"| HOLD["backlog_held (Stop)"]
    G1 -->|"admit"| G2["G2: Discovery, PRD and Product Council"]
    G2 -->|"interaction design required"| G3["G3: Visual Contract"]
    G2 -->|"otherwise"| G4["G4: Architecture and Technical Design"]
    G3 --> G4
    G4 --> IMPL["Implementation and Fast Lanes"]
    IMPL --> VERIFY["Verification and Design Assurance"]
    VERIFY --> G5["G5: Merge Approval"]
    G5 --> DELIVERY["Code Delivery, Release and Monitoring"]
```

#### Governed Node Execution Loop

```mermaid
flowchart TD
    START["polyforge start (Pinned Release + Inputs)"] --> NEXT["polyforge next (Active Node, Role and Method)"]
    NEXT --> WORK["Generic Agent / Sub-Agent (Virtual Role + Self-Review)"]
    WORK --> SUBMIT["polyforge submit (Versioned Artifacts + Evidence)"]
    SUBMIT --> REVIEW["polyforge review (Independent Supervisor)"]
    REVIEW -->|"rework"| NEXT
    REVIEW -->|"approve"| DECIDE["polyforge decide (Authorized Gate Decision)"]
    DECIDE -->|"more nodes / child-start"| NEXT
    DECIDE -->|"terminal"| DONE["Validated Contracted Output"]
```

Invoke the **dispatcher** from your locked release (`node <release>/bin/polyforge.mjs`, abbreviated `polyforge` below) from the project root so pinned runs always execute against their recorded release:

```sh
# 1. Start a workflow run (manual | assisted | autonomous)
polyforge start --stack adlc --graph request-triage --mode manual --inputs request.json --run example

# 2. Inspect active nodes, required inputs, role instructions, and review packets
polyforge next --run example

# 3. Submit task outputs (artifacts, isolation evidence, self-reviews)
polyforge submit --run example --data assessment.json

# 4. Submit an independent supervisor review (approve | rework)
polyforge review --run example --data reviewed.json

# 5. Submit a gate decision
polyforge decide --run example --data decision.json

# 6. Inspect current run status
polyforge status --run example
```

#### Additional Runtime Commands

| Command | Purpose |
| --- | --- |
| `sign-start` | Sign an attestor start payload for `start --attestation FILE` |
| `sign-attestation` | Sign verified external-fact claims (`currentContracts`, `currentPull`, etc.) |
| `sign-decision` | Sign a gate decision or supervisor review payload with an operator key |
| `child-start` / `child-collect` | Launch and collect pinned child workflows for composed graphs |
| `hook --run <id>` | Return a read-only lifecycle instruction (`inspect`, `held`, etc.) without dispatching work |
| `review-brief --run <id> --node <id>` | Return candidate references for a fresh independent review |
| `recover --run <id>` | Re-verify recorded approvals, role authority, and pinned definitions after an interruption |

See [execution and operator setup](docs/running.md), [portable domain checks](docs/domain.md), and executable payload fixtures in [test/journeys.test.mjs](test/journeys.test.mjs).

### 4. Handoff Between Local Harness and Paperclip
Transfer committed work cleanly between execution hosts without losing lineage or duplicating writers:

```sh
# Export and freeze the local run
polyforge handoff export --run example --project-id acme --delivery change42 --target paperclip --file docs/brief.md

# Inspect and accept on the receiving checkout at the same Git commit
polyforge handoff inspect --packet packet.json --digest EXPECTED_SHA256 --project-id acme --delivery change42 --target paperclip
polyforge handoff accept --packet packet.json --digest EXPECTED_SHA256 --project-id acme --delivery change42 --target paperclip
```

Packets verify committed Git blob content (compatible across LF and CRLF checkouts) and recover cleanly if publication fails before completion. See the [handoff procedure](docs/handoff.md).

### 5. Use with Paperclip Core
PolyForge Stacks exports its canonical Graph Packs via [index.mjs](index.mjs) (`@polyforge/stacks`, `@polyforge/stacks/adlc`, `@polyforge/stacks/adlc-creative`).

To verify against Paperclip Core (baseline **Core 0.8.12**):
1. Check out [Paperclip-PolyForge-Graph](https://github.com/PohLee/Paperclip-PolyForge-Graph) next to this repository and install Core's dependencies there.
2. Run `npm test` in `PolyForge-Stacks` for the full domain and Core-integration suite.
3. Run `npm run build` and `npm test` in `Paperclip-PolyForge-Graph`. Core verifies the Stacks lock before embedding its catalog and trusted host adapters; the built worker runs standalone without the sibling checkout.

---

## Development & Verification

Build and verify the standalone portable distribution without Core:

```sh
npm run build          # Generate dist/portable/ and dist/graphs.json
npm run check          # Check English-only source rule and verify lock/outputs
npm run test:portable  # Run standalone portable, runtime, installer, and contract tests
npm run test:archive   # Pack tarball and verify offline npm exec for all stack selections
```

Generated artifacts live under `dist/` (ignored by Git):
- `dist/portable/adlc/README.md` — Portable ADLC workflow, method, and role index
- `dist/portable/adlc-creative/README.md` — Portable Creative workflow, method, and role index
- `dist/graphs.json` — Serialized Graph projection

> `npm run build` verifies the reviewed [definitions.lock.json](shared/definitions.lock.json) and never rewrites it automatically. When intentionally changing shared definitions, run `npm run snapshot` and review the lock diff alongside your source changes.

---

## Documentation

| Guide | Covers |
| --- | --- |
| [docs/install.md](docs/install.md) | Project/global installation, harness entries, offline updates, rollback, and recovery |
| [docs/running.md](docs/running.md) | Operator authority setup, Ed25519 signing, execution loop, child runs, and recovery |
| [docs/domain.md](docs/domain.md) | Portable domain validators, `G1`–`G5` gate rules, attestations, and cross-run approvals |
| [docs/handoff.md](docs/handoff.md) | Exporting, inspecting, and accepting handoff packets across hosts |
| [docs/architecture.md](docs/architecture.md) | Dual-target projections, lock verification, `G1` admission, `D3` review diversity, and Core sync |
| [docs/creative-assurance.md](docs/creative-assurance.md) | Scoped interface critique, technical audits, hardening, and worked assurance records |
| [docs/verification.md](docs/verification.md) | Exercised test coverage, host boundaries, and known operational limits |
| [docs/phase-02-verification.md](docs/phase-02-verification.md) | Initial projection verification baseline |

---

## Contributing & Licensing

- **Language policy:** Write source, comments, prompts, examples, documentation, and tests in English. Preserve external attribution and international input behavior. `npm run check` flags untranslated non-Latin source text.
- **Licenses:**
  - The root repository is licensed under the [GNU GPL v3](LICENSE).
  - The ADLC and Creative material under `shared/` derived from PolyForge Graph Packs retains its [GNU LGPL 2.1](shared/LICENSE).
  - The source baseline was commit `c3d4a0b` plus local ADLC updates, including sandboxed execution.
  - See [shared/adlc-creative-team/third-party-notices.md](shared/adlc-creative-team/third-party-notices.md) and licenses under `shared/adlc-creative-team/sources/` for third-party attributions; retain applicable notices when redistributing derived files.
  - This package is marked `"private": true` in `package.json` pending a distribution review.
