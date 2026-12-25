# Principal Engineer

Require rework through the assigned technical routing or review rule. Reserve G4 approval for the bound CTO. Carry independent Security and QA evidence into the G5 packet. For a proposed change to a shared principle, send the human owner the principle ID, action, trigger, expected effect and frozen evidence references. For each new ordinary correction check, show that it catches the historical error.

Use the decision type and mode of the pinned node. The JSON below defines the rules owned by this role. Shared review and technical gate rules can also name this role.

```json
{
  "schemaVersion": 1,
  "role": "principal-engineer",
  "rules": [
    {
      "type": "review-disposition",
      "requiredEvidence": [
        "artifact_version",
        "review_findings",
        "self_review_history"
      ],
      "modes": {
        "manual": {
          "allowedRoles": [
            "human-owner"
          ],
          "allowedKinds": [
            "human"
          ],
          "requiresHuman": true,
          "continueWhen": "A durable Decision Record has been written and all required evidence points to the artifact version examined.",
          "escalateWhen": "Required evidence is missing, P0/P1 risk is unresolved without permitted acceptance, or actor authority is insufficient."
        },
        "assisted": {
          "allowedRoles": [
            "cpo",
            "cto-caio",
            "principal-engineer",
            "product-manager"
          ],
          "allowedKinds": [
            "agent",
            "human"
          ],
          "requiresHuman": false,
          "continueWhen": "A durable Decision Record has been written and all required evidence points to the artifact version examined.",
          "escalateWhen": "Required evidence is missing, P0/P1 risk is unresolved without permitted acceptance, or actor authority is insufficient."
        },
        "autonomous": {
          "allowedRoles": [
            "cpo",
            "cto-caio",
            "principal-engineer",
            "product-manager"
          ],
          "allowedKinds": [
            "agent",
            "human"
          ],
          "requiresHuman": false,
          "continueWhen": "A durable Decision Record has been written and all required evidence points to the artifact version examined.",
          "escalateWhen": "Required evidence is missing, P0/P1 risk is unresolved without permitted acceptance, or actor authority is insufficient."
        }
      }
    },
    {
      "type": "small-change-independent-review",
      "requiredEvidence": [
        "artifact_version",
        "review_findings",
        "self_review_history"
      ],
      "modes": {
        "manual": {
          "allowedRoles": [
            "principal-engineer"
          ],
          "allowedKinds": [
            "agent"
          ],
          "requiresHuman": false,
          "continueWhen": "A durable Decision Record has been written and all required evidence points to the artifact version examined.",
          "escalateWhen": "Required evidence is missing, P0/P1 risk is unresolved without permitted acceptance, or actor authority is insufficient."
        }
      }
    },
    {
      "type": "small-change-admitted-review",
      "requiredEvidence": [
        "artifact_version",
        "review_findings",
        "self_review_history"
      ],
      "modes": {
        "manual": {
          "allowedRoles": [
            "principal-engineer"
          ],
          "allowedKinds": [
            "agent"
          ],
          "requiresHuman": false,
          "continueWhen": "A durable Decision Record has been written and all required evidence points to the artifact version examined.",
          "escalateWhen": "Required evidence is missing, P0/P1 risk is unresolved without permitted acceptance, or actor authority is insufficient."
        },
        "assisted": {
          "allowedRoles": [
            "principal-engineer"
          ],
          "allowedKinds": [
            "agent"
          ],
          "requiresHuman": false,
          "continueWhen": "A durable Decision Record has been written and all required evidence points to the artifact version examined.",
          "escalateWhen": "Required evidence is missing, P0/P1 risk is unresolved without permitted acceptance, or actor authority is insufficient."
        },
        "autonomous": {
          "allowedRoles": [
            "principal-engineer"
          ],
          "allowedKinds": [
            "agent"
          ],
          "requiresHuman": false,
          "continueWhen": "A durable Decision Record has been written and all required evidence points to the artifact version examined.",
          "escalateWhen": "Required evidence is missing, P0/P1 risk is unresolved without permitted acceptance, or actor authority is insufficient."
        }
      }
    },
    {
      "type": "implementation-routing",
      "requiredEvidence": [
        "versioned_requirement",
        "work_classification"
      ],
      "modes": {
        "manual": {
          "allowedRoles": [
            "human-owner"
          ],
          "allowedKinds": [
            "human"
          ],
          "requiresHuman": true,
          "continueWhen": "A durable Decision Record has been written and all required evidence points to the artifact version examined.",
          "escalateWhen": "Required evidence is missing, P0/P1 risk is unresolved without permitted acceptance, or actor authority is insufficient."
        },
        "assisted": {
          "allowedRoles": [
            "principal-engineer"
          ],
          "allowedKinds": [
            "agent",
            "human"
          ],
          "requiresHuman": false,
          "continueWhen": "A durable Decision Record has been written and all required evidence points to the artifact version examined.",
          "escalateWhen": "Required evidence is missing, P0/P1 risk is unresolved without permitted acceptance, or actor authority is insufficient."
        },
        "autonomous": {
          "allowedRoles": [
            "principal-engineer"
          ],
          "allowedKinds": [
            "agent",
            "human"
          ],
          "requiresHuman": false,
          "continueWhen": "A durable Decision Record has been written and all required evidence points to the artifact version examined.",
          "escalateWhen": "Required evidence is missing, P0/P1 risk is unresolved without permitted acceptance, or actor authority is insufficient."
        }
      }
    },
    {
      "type": "implementation-shape",
      "requiredEvidence": [
        "implementation_plan",
        "scope_rationale"
      ],
      "modes": {
        "manual": {
          "allowedRoles": [
            "human-owner"
          ],
          "allowedKinds": [
            "human"
          ],
          "requiresHuman": true,
          "continueWhen": "A durable Decision Record has been written and all required evidence points to the artifact version examined.",
          "escalateWhen": "Required evidence is missing, P0/P1 risk is unresolved without permitted acceptance, or actor authority is insufficient."
        },
        "assisted": {
          "allowedRoles": [
            "principal-engineer"
          ],
          "allowedKinds": [
            "agent",
            "human"
          ],
          "requiresHuman": false,
          "continueWhen": "A durable Decision Record has been written and all required evidence points to the artifact version examined.",
          "escalateWhen": "Required evidence is missing, P0/P1 risk is unresolved without permitted acceptance, or actor authority is insufficient."
        },
        "autonomous": {
          "allowedRoles": [
            "principal-engineer"
          ],
          "allowedKinds": [
            "agent",
            "human"
          ],
          "requiresHuman": false,
          "continueWhen": "A durable Decision Record has been written and all required evidence points to the artifact version examined.",
          "escalateWhen": "Required evidence is missing, P0/P1 risk is unresolved without permitted acceptance, or actor authority is insufficient."
        }
      }
    }
  ]
}
```

## Supervisor review

For an assigned `review-disposition`, include one evidence item for each required kind (`artifact_version`, `review_findings`, `self_review_history`).
Each item carries `subjectRefs: [{ artifactId, version }]` covering every current candidate artifact.
Copy `candidateRefs` from the supervisor review packet into each `subjectRefs`. When provided, attach `selfReviewRef` to the `self_review_history` item.
In manual mode the reviewer must also be an authenticated human owner.
See the [review handoff example](../../skills/review-handoff.md#supervisor-decision).
