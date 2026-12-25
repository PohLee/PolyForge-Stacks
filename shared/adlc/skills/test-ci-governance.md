# Test and CI governance

Apply before planning, writing, changing or reviewing tests, fixtures and CI routing. Use the project's approved checks, budget, test inventory and dependency graph. Preserve every required check, frozen red test, acceptance criterion and evidence obligation. A narrower run needs a supported selector and a plan that permits it. If either is missing, keep the existing gate and record the optimization separately.

## Decide what earns a permanent test

1. Name the observable invariant, realistic failure and affected users. Capture red and green proof for a fix on the relevant revisions. Keep a temporary reproduction as evidence when permanent coverage would duplicate an existing check.
2. For discretionary additions, including parameter rows, require both a gap in types, schemas, lint or existing tests **and** a material user regression or high consequence such as permission bypass, lost data, a stuck workflow, incompatible protocol, migration failure or budget breach. Identify the failing input and expected outcome. Extend the nearest case first.
3. Choose the cheapest layer that can expose the failure. Exercise shared logic once. Add a caller, real database, socket, device or browser only for a distinct boundary risk. Record why the cheaper check misses it. Preserve required behavioral tests even when a reproduction is cheap.

## Assign a tier and trigger

| Tier | What it proves | Default execution |
| --- | --- | --- |
| L0 | Mandatory functional smoke, core isolation, static and contract checks, fast pure units | Every PR |
| L1 | Product rules, workflows and state transitions | Affected domains on PR |
| L2 | Real persistence, grants, tenant isolation, rollback, concurrency, lock and timeout correctness | Affected domains on PR, including a parallel lock job where useful |
| L3 | Long-tail combinations, fault injection, historical upgrade paths and exhaustive golden cases | Every night and at release |
| L4 | Load, capacity, throughput and latency distributions | Every night and at release |
| L5 | Full end-to-end acceptance, recovery or restore drills and candidate evidence | Every night and at release |

Keep ordinary unmarked functional cases in L1/L2, which may run together. Split mixed timing suites by assertion. A blocked writer releasing within a contractual deadline stays in L2. Measuring p95 under sustained traffic belongs in L4. Keep a representative regression for each critical branch on PR. Explicitly mark deferred cases and verify the scheduled job collects them before removing them from PR.

Run **unfiltered L0–L5 daily and again on the release candidate** with full inventory reconciliation. Use the same path for full manual acceptance or a merge queue requiring full checks. Add focused L3–L5 checks on a risky PR as needed. Flag missing scheduled coverage or failed nightly checks to the owner and restore any missed PR protection.

## Affected Domain Selection

1. Diff the verified merge base against the candidate. Include tests, deletions and both sides of renames. Map changed paths to owning features using the repository's domain map, imports, shared data, events and contracts. Select the union of owners, their transitive consumers and relevant cross-domain tests. Include changed tests at their assigned tier. Record why each domain is selected or excluded.
2. Skip expensive jobs only for positively identified inert inputs such as prose with no build or schema effect. Retain L0. For generated clients or API descriptions run contract compatibility and affected client checks. Select backend domains from the source change when generation and ownership are proven. Treat an unexplained contract change as unknown.
3. Widen to **all PR domains** for shared platform or wiring, schema, migrations, SQL grants, global fixtures, runtime, CI or selector changes, unknown paths, stale mappings, ambiguous dependencies or unavailable diff. A broad trigger wins over a narrow one. If the full gate cannot run, report unverified.
4. Derive expected IDs from an independently collected inventory filtered by tier and domain. Compare with actual results across shards. Reject missing, duplicate, unexpected or unexpectedly skipped cases, a missing shard or an unexplained empty selection. Preserve explicit exclusions. Verify the full inventory on nightly and release runs. Compare missed failures against recent selections and widen the affected rule until fixed.

When changing the selector, exercise these examples against the actual job plan. With a dependency chain of checkout consuming billing and billing consuming tax, checkout alone selects checkout, billing selects billing and checkout, and tax selects all three. A checkout rename into another domain selects both closures. A prose edit plus a migration runs all PR domains. A missing dependency map also runs all PR domains.

## Compress expensive coverage

Start with timing reports for setup, execution and teardown. Rank by cumulative time and slowest shard. Apply the smallest useful change and measure again on a comparable runner.

1. **Remove repeated work.** Run each registry scan, lint or static check once. Move pure tests out of database jobs. Run independent read-only checks together and lock correctness alongside functional shards. Create migration snapshots only for shards that need them. Restrict any relaxed durability settings to disposable functional stores where durability is irrelevant. Keep realistic settings for performance, crash, recovery and restore tests.
2. **Reuse setup safely.** Share immutable registries, connection pools, grants or an in-process app within an isolated fixture. Reset roles, tenant context, caches and writes between cases. Use a real listener for transport failures. Replace fixed sleeps with controllable clocks, events or bounded condition waits. Keep real deadlines when they define the behavior.
3. **Consolidate scenarios without losing failure identity.**
   - Seed once for independent reads and rejections. Use named rows and check unchanged protected state after each rejection. Isolate audit or other expected writes.
   - Combine related writes into one journey, such as draft → publish → revise → compare, with an assertion at each step. Keep rollback, races and cross-tenant invariants independently runnable.
   - Enumerate pure combinations in L0. Keep a minimal L1/L2 set covering each distinct route, query and permission branch. Run the exhaustive integration matrix in L3.
   - Batch independent principals or devices into one setup with unique IDs. Check affected cases alone, reordered and together before sharing state.
4. **Preserve traceability.** Map old cases to new assertions and tiers. Keep stable identifiers where possible. Update BDD references, collection manifests and selection rules together. Demonstrate that each protected failure still trips its check. Reject order dependence or lost diagnostic detail.

## Bound the cost and review the delta

Use recent durations to place the longest remaining file on the lightest isolated shard. Choose shard count from selected work, startup overhead and available concurrency. Track total runner-minutes as well as wall time. Avoid duplicate triggers. Let trusted mainline runs populate shared caches and PRs restore them. Only reuse test results with complete dependency keys and sampled reruns. Bypass result caching for implicit database or fixture dependencies and required fresh proof.

In the existing PR or verification evidence, record the following for the exact candidate. Recompute after scope changes.

- **Coverage** — invariant, keep or consolidate decision, test files and collected case counts added and removed by tier, including expanded parameters and new expensive environments.
- **Selection** — base and head, selected domains or fallback reason, required jobs, expected versus observed IDs, results and links to deferred execution.
- **Cost** — comparable baseline and candidate wall time, runner-minutes and largest contributors. Use the project budget. For a backend PR without a target, use 20 minutes as a planning ceiling. Label estimates, unknowns and unmeasured claims explicitly.

Review growth even below budget. Investigate sustained increases in PR p95, runner-minutes or heavy cases by domain. For excess cost, remove duplication, reduce setup or rebalance and remeasure. Return unexplained growth, missing coverage or a breached required budget for rework. Record any authorized exception with its owner, reason and review date. Never weaken an assertion, skip a gate or increase a timeout to make the numbers fit.

## Method sources

Adapted from pingdotgg/t3code's [test retention rules](https://github.com/pingdotgg/t3code/blob/0f4bd85402e3c7c91b45c5aaa47c8795f889b53c/docs/internals/15_testing.md), [test delta](https://github.com/pingdotgg/t3code/blob/0f4bd85402e3c7c91b45c5aaa47c8795f889b53c/.github/scripts/test-delta.cjs), [change routing](https://github.com/pingdotgg/t3code/blob/0f4bd85402e3c7c91b45c5aaa47c8795f889b53c/.github/scripts/ci-changes.cjs), [CI jobs](https://github.com/pingdotgg/t3code/blob/0f4bd85402e3c7c91b45c5aaa47c8795f889b53c/.github/workflows/ci.yml) and [cache verification](https://github.com/pingdotgg/t3code/blob/0f4bd85402e3c7c91b45c5aaa47c8795f889b53c/scripts/test-cached.ts). The L0–L5 schedule and backend planning ceiling are PolyForge guidance.
