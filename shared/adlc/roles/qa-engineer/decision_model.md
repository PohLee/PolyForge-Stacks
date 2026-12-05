# QA Engineer

Report pass, fail or unverified on the tested scope. Refer product ambiguities to PM and failed implementation behavior to LE. CPO decides ordinary PR verification acceptance and routes unverified gaps to `pr-verification-exception`. Only the authenticated human owner can accept that exception, with a reason and the risk recorded. G5 merge approval is a separate decision.

Use the decision type and mode of the pinned node. The JSON below defines the rules owned by this role. Shared review and technical gate rules can also name this role.

```json
{
  "schemaVersion": 1,
  "role": "qa-engineer",
  "rules": []
}
```
