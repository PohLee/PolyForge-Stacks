# Core integration

## Organization and cross-graph routing

The organization manifest makes `head-of-design` the standalone executive. A host that activates both `creative-team` and ADLC must call `resolveOrganization(activePacks)` and use its returned roles when assembling the company chart. For ADLC versions `>=1.0.0 <2.0.0`, the returned `head-of-design.reportsToRole` is `adlc:cpo`. This is a manager relationship; UI and brand decisions stay with Creative Team roles.

Start each Graph as its own Core run. Pass exact artifact IDs, versions, digests and decision references between runs. A host may automate the handoff when it has authenticated pack activation and artifact provenance. The Pack does not create nested runs or register an ADLC handoff bridge by itself.

## Load and start

`index.mjs` exports a JSON-serializable `pack`, `loadPack()`, the callable artifact validators, and `createCreativeHostApi()`. Register the pack once with the current Core `GraphEngine`, then route all creative transitions through the host API. Direct `engine.submitNode()` or `engine.decideNode()` calls bypass pack enforcement.

```js
import { GraphEngine } from '../Paperclip-PolyForge-Graph/src/core/index.mjs';
import { pack, createCreativeHostApi } from './shared/adlc-creative-team/index.mjs';

const engine = new GraphEngine({ availableCapabilities: hostVerifiedCapabilities });
await engine.registerPack(pack);
const creative = createCreativeHostApi({
  engine,
  artifactRootForRun: run => hostArtifactRoot(run.id),
  resolveActor: hostAuthenticateActor,
  resolveDecisionEvidence: hostResolveDecisionEvidence,
  loadExternalArtifact: hostLoadImmutableArtifact,
  getArtifactProvenance: hostGetArtifactProvenance,
  hasImageProvider: hostHasAuthorizedImageProvider,
  decodeImage: hostDecodeRasterImage,
  authorizeBrandSelection: hostVerifyDelegatedBrandSelection,
  loadBrandContext: hostLoadCurrentProjectBrandFactsAndDecisions,
});

const run = await creative.startRun({
  packId: pack.id, packVersion: pack.version, graphId: 'creative-intake', mode: 'manual',
  actor: authenticatedActor, input: {},
});
```

Run `node shared/adlc-creative-team/scripts/smoke.mjs` from the Packs repository root, with `Paperclip-PolyForge-Graph` as its sibling directory, to verify pack loading, Core registration, and host-wrapper run start with no production capabilities advertised. The smoke deliberately stops before dispatching an agent.

## Trusted host services

The wrapper fails closed when a required service is absent. `resolveActor({claimedActor, context})` must return the authenticated `{id, kind, roles, executionId}` from host identity; it must not trust model-supplied role or execution fields. `resolveDecisionEvidence({run,node,outcome,requiredKinds})` must return each required evidence kind with an exact versioned local `sourceRef` or a trusted immutable external reference. Actor and evidence claims in task payloads are not trusted.

`loadExternalArtifact({ref,kind,context})` returns the exact `{id,version,kind,digest,payload}` record, and concept sets also include a trusted `artifactRoot`. The digest is lowercase SHA-256 over UTF-8 JSON with recursively sorted object keys and array order preserved. `getArtifactProvenance(ref)` returns trusted author identities for external artifacts. The wrapper checks reference kind, identity, version, digest, and payload schema.

`artifactRootForRun(run)` supplies a private filesystem root. Image and gallery paths must remain inside it after realpath resolution. PNGs are decoded locally; JPEG and WebP require a trusted `decodeImage(bytes,mimeType)` service. For external concept sets, image files must be under the record's trusted artifact root. `hasImageProvider(id)` must verify an installed, authorized provider. A declared Core capability is a promise that the host can actually execute it; do not mark absent services available to make registration pass.

For brand work, the host passes `input.projectId` and implements `loadBrandContext({projectId,graphId,actor})` returning current `{facts,decisionRefs}` from trusted project memory and decision records. The wrapper constructs and pins a same-project snapshot before starting the graph. `buildBrandContextSnapshot()` and `resolveBrandQuestion()` answer only facts backed by current approval. `authorizeBrandSelection({selection,authors,actor,input})` may accept a Head of Design choice only after verifying real delegated authority; without it, the selected-logo record needs authenticated human-owner provenance. External logo candidate sets also need a trusted `artifactRoot`; the wrapper reads the exact SVG bytes, checks their digest and safe structure, and rejects stale or unsafe files. Brand identity production accepts `brandLanguage: 'en'` only.

## Run API and enforced checks

Call `startRun`, then dispatch nodes returned by Core. Submit task outputs with `submitNode({runId,nodeId,actor,artifacts,payloads})`; artifact envelopes must match payload identity, and every graph-declared output is required. Use `decideNode({runId,nodeId,actor,outcome,reason})` for decision nodes. The wrapper checks explicit role decision rules and required evidence before Core records a decision. For G12 `select-final-ui`, a `selected` decision must include exactly one pinned finalist in `artifacts: [{id, version}]` on the initial decision or human resolution. Publication must identify that same finalist and decision. Join and end nodes accept no artifacts. Core remains responsible for graph readiness and transition recording.

The wrapper applies graph-specific checks:

- **G01** preserves facts, preferences, constraints, assumptions, and open questions in a validated creative brief.
- **G02** requires evaluated claim status and source references for supported factual claims before a baseline may be accepted; unsupported claims can route to evidence gaps.
- **G03** defaults to three candidates when count is omitted, rejects brief/top-level count conflicts, and permits only 3, 4, or 5. It requires an authorized image provider, actual raster bytes, exact branch count, a complete review, and a single canonical static gallery rendered by the trusted helper. Partial work can terminate incomplete or blocked; it cannot become gallery-ready.
- **G04** requires exact versioned concept set and human-owner preference references at start. The selected candidate ID, version, and image digest are preserved through interpretation, page map, desktop/mobile designs, review, and final package.
- **G05** pins the accepted baseline and exact version/digest of each supplied BE contract. The state matrix, contract review, feature design, handoff, independent review, and final package must carry those same refs.
- **G06** supports either an existing design baseline or an explicit brand-baseline/concept-selection bootstrap. Inventory and proposed changes must preserve that exact expected ref.
- **G07** requires pinned review subjects and trusted author execution provenance; the reviewer execution must differ from all subject authors.
- **G08** pins campaign and brand versions, asset package, review, and acceptance decision in its final package.
- **G13** separates brand architecture, name generation, sourced conflict checks and independent shortlist review. It does not adopt a new public name.
- **G14** verifies three actual SVG files, their digests, a file audit and independent visual review before a concept set is ready for selection.
- **G15** binds an authenticated selection to an exact reviewed logo set and brand baseline, then records measured identity checks and a separate kit review. Its result awaits owner adoption.
- **G16** pins the exact reviewed kit, checks its real asset bytes, and requires an authenticated human owner decision before publishing a new brand baseline version.
- **G17–G19** produce baseline-bound guidelines, packaging briefs and rollout/measurement plans. They do not silently alter the baseline, produce printer-ready files or publish a launch.
- **C01–C02** require Core `workflow-composition@^1.0.0`. Start either entry with `input.workflowInput` containing `brandName`, `category`, `targetAudience`, `brandPromise`, and `proofPoints` (one to twelve strings). The Host must authorize the top-level initiator as `human-owner`; Core independently checks that the same root identity may start C01 as its child. Only a `ready` human decision reaches the package publication task. The adapter integration must bind the child's dispatch, submit, and decision operations to `createCreativeHostApi()` using the original root authorization context, and preserve all existing evidence resolution, artifact schema, provenance, and identity checks. Do not dispatch children via bare Core transitions. `creativeRequiredServicesByGraph` includes both contracted graph IDs and requires `resolveDecisionEvidence` for C01. Parent mapping projects only the child's validated `foundation` result; references remain untrusted data and cannot satisfy another Gate without the usual trusted evidence resolution.

For final artifacts, the wrapper validates schemas and exact links against the run's actual completed artifacts and decisions. This makes the wrapper the required pack-specific enforcement boundary; JSON schemas alone are descriptive.

### Contracted entries (C01–C02)

The exact child pin is `creative-team@1.0.0 / brand-foundation-contract@1.0.0`. The parent `brand-foundation-composed@1.0.7` calls that child and returns the same `foundation` object. A valid example input is:

```json
{
  "brandName": "Northstar",
  "category": "Team scheduling software",
  "targetAudience": "Operations leads at distributed service teams",
  "brandPromise": "Make shift changes clear and dependable",
  "proofPoints": ["Managers can review coverage before publishing", "Team members receive a change history"]
}
```

Core starts and links the child atomically, but a host must extend the trusted adapter binding to child runs before production use. The adapter must derive company/project/issue scope and initiator from the root run, resolve decision evidence for C01, validate every declared task artifact on child runs, fence child callbacks to the current parent attempt, and call Core reconciliation only as the trusted system actor. The contract validator checks JSON shape and node completion; it is not a receipt, review, approval, or proof of an external operation. Human acceptance remains a normal governed decision with the existing decision model.

## Artifact and gallery helpers

Use `createInterviewArtifact()` and `validateInterviewArtifact()` for sourced intake records. Use `validateConceptSet()` and `validateStaticImage()` for image evidence; use `createSelection()` / `validateSelection()` for human preference records. `assembleGallery()` verifies raster metadata, path containment, and image digests, then stages one static gallery. See [`adapters/artifacts.md`](../adapters/artifacts.md). The loopback-only example preview is `node shared/adlc-creative-team/scripts/preview-examples.mjs [--port N]`.

## ADLC boundary

`creative_design_handoff` is a versioned creative-side artifact only. This Pack does not register a bridge, mutate ADLC, claim successful transfer, or prove destination compatibility. A separately implemented bridge must validate the destination's live contract, permissions, references, and acceptance before dispatching anything to ADLC.

G3 reads project automation settings through the host's optional per-run `getProjectConfig` callback. When it is absent, the automation ceiling is manual. Creative gateway availability is checked independently of this callback.
