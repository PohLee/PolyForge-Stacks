# Installing PolyForge

PolyForge installs from an npm archive without a background service or a dependency on Paperclip. Node.js is required. Use the CLI from a locally built or explicitly supplied release archive. The following examples assume you have unpacked that archive and replaced `/path/to/release` with its location.

```sh
node /path/to/release/bin/polyforge.mjs init --scope project --stacks adlc,adlc-creative
node /path/to/release/bin/polyforge.mjs init --scope global --stacks adlc --harnesses codex,claude
```

Run project commands inside the target Git repository, or supply `--project <directory>`. The global command can run outside a repository; add `--bind --project <directory>` to initialize a project against that exact global release. After an existing global installation, run its `bin/polyforge.mjs init --scope global --bind --project <directory>`; this reuses its selected stacks and harnesses. Non-interactive use requires explicit scope, stacks and, for global, harnesses. Without them an interactive terminal prompts for choices. `install` is an alias of `init`. Stack aliases `creative-team` and `adlc-creative-team` resolve to `adlc-creative`.

On first project setup or global binding, choose the default mode for new runs. Use `init --dry-run` with your installation arguments to see the recommendation and why. The installer recommends assisted mode when the project-bound authority grants an assisted start and contains the signing roles for the selected stacks' entry workflows. Each run still verifies its own roles, signatures and evidence. Manual implementation pauses for owner confirmation of both the spike plan and the resulting report.

For unattended setup, pass `--default-mode manual|assisted|autonomous`. If omitted, an installation with an assisted recommendation requests an explicit choice. Other unattended installations retain the manual default and report it in the plan. The selection is saved to the project-owned `.agents/polyforge/routing.json`. Existing settings take precedence during initialization. Updates, rollback and repeat initialization preserve this file and leave older projects without a routing file as they are. The installed dispatcher uses the saved mode for new `start` and `sign-start` commands when `--mode` is omitted. A running workflow uses the mode recorded in its checkpoint.

Project installation creates a generic `.agents/skills/polyforge/SKILL.md`, a marked block in `AGENTS.md`, `.agents/polyforge/` configuration and lock, knowledge directories including `knowledge/contracts`, selected stack guides under .agents/polyforge/stacks/, and immutable releases in `.agents/polyforge/releases/`. Older installations may also contain `knowledge/contract`; updates preserve it and its contents, but the default contract root is `knowledge/contracts`. Use `--harnesses claude,opencode,gemini,copilot` to add only those project-specific command or skill entries; Codex uses the generic entry. Global installation stores releases and a default lock in `~/.polyforge/` and links only the selected harness entries. Available harness IDs are `codex`, `claude`, `opencode`, `copilot`, and `gemini`. Codex uses `$polyforge`; Claude and command-oriented entries use `/polyforge`. For Claude project discovery choose --harnesses claude. See the verification record for tested client paths. Reload the client after installation. A client may also discover another client's compatible skill directory.

A global binding records the release ID in the project lock; changing the global default does not change that binding. Restore the exact release if it is absent. Project installations can be copied with their release directory. The installer never silently falls back to a newer global version. Keep `.agents/polyforge/releases/` if the project installation must work on another machine. Runs and their pinned material remain local under `.polyforge/local/`. Existing runs resolve their recorded release and stop if its manifest or content is missing or changed.

### Optional code memory for ADLC

To enable caller and change-impact lookups, install the [codebase-memory-mcp binary](https://github.com/DeusData/codebase-memory-mcp/releases) separately and register its absolute executable path as a stdio MCP command with no arguments in your agent client. In Paperclip, expose the connection to the engineering agent doing the assigned work. Open the client at the target product worktree. The technical-design-review and engineering-delivery methods use tools available to that session. Without a matching connection they use the repository and its tests.

For automatic indexing on connection, run `codebase-memory-mcp config set auto_index true` once in the environment running the server. Check `index_status` for the matched project and its `watch.watched` value. A session-scoped watcher follows the open worktree. Keep the index in the provider's local cache. This setup needs no PolyForge Git hook, database service or manually started daemon. See the [v0.12.1 indexing guide](https://github.com/DeusData/codebase-memory-mcp/blob/v0.12.1/README.md#auto-index).

Hosts with an existing MCP client can import `lookupCodeMemory` from `@polyforge/stacks/memory`. Pass a request with `operation` (`callers` or `changeImpact`), the canonical `worktree`, and a qualified `symbol` for callers. Supply bindings in preference order. Each contains the adapter ID as `adapter`, the provider's matched `project`, canonical `worktree`, `fresh` after checking this lookup's index and coverage, the advertised tool names as a `tools` array, and the connection's bound `callTool` function. The helper returns the first successful MCP result or `null` for source fallback. Add another provider by registering its ID, scope checks and supported query mappings in `shared/adlc/adapters/memory/`. Both the host helper and the two published engineering methods use this registry.

```sh
node /path/to/release/bin/polyforge.mjs update --scope project --check
node /path/to/release/bin/polyforge.mjs update --scope project --dry-run
node /path/to/release/bin/polyforge.mjs update --scope project
node /path/to/release/bin/polyforge.mjs update --scope project --rollback
node /path/to/release/bin/polyforge.mjs doctor --scope project
node /path/to/release/bin/polyforge.mjs doctor --adoption
```

Use `--scope global` to update the global default. The installed release also contains `bin/polyforge.mjs`, so these commands can run offline with a verified local package. Updates use the package that runs the command, not an online version lookup. `--check` and `--dry-run` inspect that package and make no changes; they do not claim that it is the latest published version. `--to` accepts the available bundle ID. A single-stack update is refused when the bundle changes because this release format versions the selected combination together. Re-run `init` with explicit selections to change stacks or harnesses.

Fresh project installs without a configured operator authority register native events for the selected harnesses, or for Codex by default. Use `--hooks` to enable them explicitly and reload the client. Updates retain the hook selection. Use `--no-hooks` to remove the PolyForge entries while preserving other client hooks. See [Harness lifecycle hooks](running.md#harness-lifecycle-hooks) for event behavior and run selection.

### Diagnose an agent that misses the project workflow

PolyForge manages unconditional command handlers that invoke its launcher. A hook with a matcher such as `resume` belongs to you, even if it uses the same command. Updates, `--no-hooks` and rollback preserve it.

Check `adoption.hookWarnings` in the output of `doctor --adoption`. A `duplicate-execution-risk` means your matcher and a managed hook can both run for the same event. A `stale-registration` means the client still references the launcher after management for that client was disabled. Check the reported launcher status and remove any unwanted entry in the client settings. Warnings alone leave the exit status unchanged.

The Codex registration check covers command handlers. It reports malformed handlers as `invalid` and other handler types as `unsupported`. Either result prevents a successful verification. Doctor leaves client settings unchanged.

Run `doctor --adoption` from the checkout or pass `--project PATH` to the project's release CLI. This read-only check defaults to project scope. It reports the binding, release integrity, managed instructions, project skill and global default comparison. An unbound checkout or disabled hooks are reported without changing them. A different global default leaves the project pin in effect.

For each enabled adapter, `registration` checks the session entry and `idleProbe` tests a synthetic idle session with the matching launcher. The probe ignores real Runs and never executes commands from client settings. A missing or modified installation component, broken registration or failed probe returns a nonzero exit status. If the managed launcher differs from the CLI, the probe reports an untested version. Repeat with the release named in the project index. Fix reported installation issues before reloading the client. A passing probe leaves `discovery` unverified because only the client can show whether it loaded the context. Check client trust settings and start a fresh session after an upgrade.

The installer checks package file hashes and stores a content-derived release ID. It retains prior releases and refuses to overwrite modified managed files or foreign harness entries. The checksum manifest establishes consistency with the supplied package; it is not a signature or independent proof of publisher identity. Knowledge, overrides, existing `AGENTS.md` text, active runs and Paperclip state are preserved. New project directories are created only when absent. The formal contracts directory is not populated with example contracts.

If a transaction is interrupted, `doctor` reports the journal. Verify no installer is still running, remove the stale `.polyforge/install.lock` directory in the affected scope, and run `recover --scope project` or `recover --scope global`. Recovery restores journaled files and links. Releases already copied remain available. If Windows cannot create a symlink, the installer reports the error and restores the previous entries; project installation is an alternative. Use `--link-mode copy` on global init to explicitly install managed thin copies instead of symlinks. The installer checks their hashes and refuses to overwrite edits. Changing an existing installation between copy and symlink modes in place is not supported. Automatic stale-lock detection is not implemented.

In a project, invoke the installed CLI from its release directory or use the current npm package to dispatch `start`, `next`, `submit`, `review`, `decide`, `status`, and `handoff` to the locked release. Workflow support and limitations are documented in the portable stack content and runtime documentation. Existing Paperclip assignments remain authoritative in their host; a local file or role name does not confer approval or prove an external action.

## Publish a Registry Release

From the Stacks checkout, run `npm run build`, `npm run test:archive`, and `npm pack --dry-run`. Review the file list and the distribution licenses and notices. Once distribution review is complete, remove `"private": true` from `package.json` in the release checkout. Log in with an npm account authorized to publish under `@polyforge` and run `npm publish --access public`. See [npm's scoped publishing guide](https://docs.npmjs.com/creating-and-publishing-scoped-public-packages/).

After publication, run this from a target Git repository to initialize both stacks. Pin the version to select the same release on each machine.

```sh
npm exec --yes --package=@polyforge/stacks@1.0.0 -- polyforge init \
  --scope project --stacks adlc,adlc-creative
```
