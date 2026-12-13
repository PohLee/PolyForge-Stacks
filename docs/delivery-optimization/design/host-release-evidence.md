# Host release evidence

This protocol implements the verification boundary for F01–F27, R01–R26 and E01–E12. A complete delivery requires 65 scenarios from each host, or 130 records. Protocol tests, disposable PostgreSQL tests and simulated SDK calls are development validation; they do not supply these records.

Live Paperclip testing is paused by the project owner. No live-host release certification is granted by this change.

## Trust and collection

`scripts/host-release-evidence.mjs` verifies Ed25519 records with the schema `polyforge.host-release-record/1`. The release authority supplies two services independently of submitted record JSON:

- `resolveProducer(host, producerId)` resolves the protected producer registry. Its descriptor pins the host, instance, public key, key ID, Stacks commit, definition digest, host build and capability digest. A record cannot install its own trust anchor.
- `readEvidence({host, producerId, scenario, ref})` retrieves original bytes from the authority's evidence archive. The reference is relative, rejects traversal and is scoped to the authenticated producer. The callback must not treat an arbitrary record path as a local filesystem path.

Neither callback may return a Promise to this synchronous verifier. There is no permissive default. Deployments must arrange protected key custody, registry administration and archive access outside agent-controlled worktrees and command payloads. A local checksum, a `liveHost` flag, or an operator declaration alone does not prove those protections.

Only a host collector with access to the actual native execution context may sign production records. It records the actual build, capabilities, scenario, native context reference and unedited event trace. The original JSON bytes are retained as `polyforge.host-trace/1`; the signed record binds their SHA-256 digest. The verifier checks header bindings and independently normalizes the trace events before comparing the resulting digest. Host collectors and their authenticated runtime integration are a separate requirement; this verifier does not manufacture or attest native execution.

## Pairing and failure

`aggregateDeliveryRelease(records, authority)` requires exactly one passing record from each host for every scenario. Each pair must use different producer IDs, instance IDs and public-key fingerprints. Both records must identify the same Stacks commit and definition digest and have equal independently normalized results. Mixing release versions, omitting a scenario, duplicating a record, changing signed fields, substituting raw bytes or supplying invalid authority blocks readiness.

`aggregateSchedulingRelease` applies the same rules to the 27 scheduling scenarios. Its 54 records cannot establish whole-delivery acceptance.

The standalone scheduling CLI does not load an authority from submitted JSON. It therefore cannot certify live-host readiness without an independently configured host integration. Missing integration remains a blocked result.

## Test boundary

`test/helpers/host-release-fixture.mjs` generates ephemeral keys and synthetic archives solely to exercise this protocol. A positive fixture assertion means signature, binding, pairing and normalization checks succeeded under a test registry. It is not evidence that a host feature ran, that a deployment has protected storage, or that any of the 130 production records exists.
