# Shared definitions and execution

## Authority and projections

Edit the domain sources under [shared](../shared/). The [definition entry](../shared/definitions.mjs) loads both domains. Their current vocabulary matches the Core graph schema, so the Graph projection can pass it through unchanged. The portable renderer consumes the same objects directly without installing Core, running Paperclip or reading the old repository.

| Concern | Definition | Check |
| --- | --- | --- |
| Identity | Pack ID and version, workflow ID and version, node ID, pinned child references | Resolve each child and start node. Reject duplicate or missing workflow versions. |
| Method selection | [Workflow mapping](../shared/workflows.json), role skill lists and domain skill catalogs | Resolve method IDs within their own stack. Preserve each skill body and fingerprint. |
| Routing | Nodes, edges, outcome arrays, join mode, review limits and rework targets | Preserve the full contract in each workflow. Reject unknown fields at the Pack, graph, node and edge levels. |
| Authority | Start roles, role decision models, decision rules by mode and actual actor kind | Preserve required evidence and human decisions in the portable policy. Resolve virtual roles separately from identity. |
| Validation | [Validator ownership](../shared/validators.mjs), domain runtime modules, contracts and Core evidence checks | Reject unclassified named Core contracts. Fingerprint domain validators and templates. Stop when an equivalent local check is missing. |
| Host differences | [Target rules](../shared/targets.mjs) | Publish the same explicit differences in both portable indexes through their policy links. Review changes to the difference table. |

A workflow reference is scoped to its Pack and version. For example, `adlc@1.0.0/request-triage@0.2.2/assess-request` identifies the assessment step. Evidence also needs its own artifact ID and version, run, attempt and authenticated origin. A changed candidate invalidates dependent evidence. Preserve earlier versions for audit.

## Making one change

1. Change the domain rule, skill, policy, template or validator once. Update the workflow mapping when introducing a version or changing its recommended methods. Give a new host capability an explicit owner.
2. Add an independent behavior case, including a failing input. For routing changes, check the destination, evidence, decision authority and stopping behavior.
3. Run `npm run snapshot` deliberately. Inspect the source diff alongside [definitions.lock.json](../shared/definitions.lock.json). The lock records hashes of the reviewed sources and outputs. Never hand-edit hashes or refresh them in CI.
4. Run `npm run build`, then `npm run check` against the actual outputs. The check reads the JSON contract back from each Markdown file, compares the public Graph export and detects changed, missing or extra files. Remove obsolete generated files from your local output when intentionally retiring a path.
5. Run the portable suite, the full domain suite with sibling Core, then Core build and tests. The repository CI covers the standalone path. Cross-repository verification requires both checkouts. A hash change identifies material to review. It cannot establish semantic equivalence of two different validators.

## Virtual roles and authority

A generic agent can adopt a virtual role for one step. Give it the relevant method, allowed actions, frozen inputs, expected outputs and stopping rules. A role prompt grants no permission and creates no new execution identity. Paperclip may still bind real actors through its organization model. The local projection provisions no bots.

A local human may approve an explicitly scoped local decision. Record actor, time, exact revisions, rationale, evidence and origin. Keep local receipts and checkpoints separate from the Paperclip store. Never import a local approval as a Paperclip decision. Shared project knowledge requires version checks and conflict detection before writes. The operator coordinates exclusive ownership across hosts.

## G1 admission

[Admission checks](../shared/adlc/admission.mjs) are used by the ADLC host and shipped in the portable tools. A planned high-cost epic always requires human review. Manual research conclusions follow the declared entry rules. A hold ends the current route at `backlog_held` for intake, discovery and external intelligence. Record the decision and stop automatic progression. No backlog write, scheduled retry or downstream start is authorized. A person must explicitly reopen the matter. Core also checks the successful intake terminal before accepting a triage handoff.

## D3 independent review

The [shared selection rule](../shared/adlc/review-diversity.mjs) ranks complete eligible assignments after role bindings, availability, pinned executions and retry limits. G2 prefers three vendors, followed by a two-vendor panel with one independent author and one independent judge per vendor. For a single judge, prefer a separate judge vendor before sharing an author vendor. One vendor can fill all three seats with distinct model families or versions. EGM and Juries use the same vendor-first selection and identity checks. Each same-vendor pair needs different model IDs and different canonical families or known versions. Agents and executions must be independent. Missing proof stops progress for human review. Explicit exclusions in historical graphs still apply.

In Core, configure canonical metadata under `adlcProjects[projectId].modelIdentities` using the exact model IDs reported by the host. The following IDs are illustrative. Vendor identity comes from trusted model or adapter configuration. Map all aliases to the same identity.

```json
{
  "modelVendors": { "model-a": "vendor-one", "model-b": "vendor-one", "model-c": "vendor-one" },
  "modelIdentities": {
    "model-a": { "family": "Astra", "version": "6.2" },
    "model-b": { "family": "Astra", "version": "6" },
    "model-c": { "family": "Sol", "version": "6.2" }
  }
}
```

Changing reasoning effort, a role name or an alias provides no new identity. The dispatch record retains the fallback reason. The product council checks the actual heartbeat model against the dispatch, binds the trusted receipt to the opinion and verifies separate reviewers and executions against the same frozen revisions. A reviewer cannot authorize fallback by writing a field in an opinion. Hosts must maintain accurate vendor and family metadata. The planner cannot discover unconfigured providers.

## Codebase grooming

[Codebase grooming](codebase-grooming.md) adds `codebase-grooming@0.1.0` and `maintenance-change@0.1.0`. Their policy, contracts, ledger and delivery checks live in the shared runtime under `shared/adlc/runtime/grooming*.mjs`. The Portable domain hook and `createAdlcHostApi` both call `checkGroomingTransition` before a transition and append `groomingLedgerEvents` after it. The Graph host must supply the services listed in [Graph host interface](codebase-grooming.md#graph-host-interface).

## Maintain both projections

The package includes standalone copies of Core’s pure evidence and workflow contract modules. Core checks their normalized source bytes before embedding a catalog. Use node scripts/sync-core.mjs /path/to/Core --check to diagnose a mismatch. Inspect upstream changes before using --write, extend positive and negative cases, and review the lock. Host adapters still have distinct responsibilities. Cover any new external requirement with a verified observation or stop the affected transition.

The reviewed lock also covers local runtime modules. The release manifest separately hashes the selected installation files. A digest proves which inputs were used. Behavior tests are necessary to catch a rule that is interpreted differently. Keep the independent route assertions and actual host exercises in the release checklist.

For a new stack, add its definition, validator inventory and workflow mapping, declare the supported inputs and host differences, and exercise it alone and in combinations. The installer reads selectable IDs from the package manifest. Preserve protocol filenames such as SKILL.md, AGENTS.md and decision_model.md. Name ordinary authored Markdown files in lowercase with hyphens. Keep private ADLC research outside the public dependency graph.
