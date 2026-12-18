# Approval explanations

Every request for a personal decision or attestation carries a plain-language explanation. The proposal bytes, the confirmation code and the receipt are unchanged. The explanation sits beside them and names the digest it explains.

## What the owner sees

Use `polyforge preview-decision --run ID --data FILE` or `polyforge preview-attestation --run ID --data FILE` to inspect a signed workflow proposal without supplying a private key. The signing commands print the explanation to standard error and keep the signature on standard output. A preview creates no authority.

`explanation.summary` leads with the decision, the effect of each answer, why the person is asked and what stays unauthorized. It never asks the owner to approve a hash, a code or a bare fact. It contains these parts, in the owner's language (`POLYFORGE_OWNER_LOCALE`, then the run's `locale`).

| Part | Meaning |
|---|---|
| Title and lead | The action being decided and the proposed answer |
| Why this needs you | The applied rule, escalation or project setting, and the exact missing permission |
| If you confirm, if you decline | The effects of each reply. Declining records nothing |
| This does not authorize | Limits, such as no release or deployment |
| Not verified by the system | For an attestation, each fact a personal harness cannot observe and how to check it |
| Risk and safeguards | The risk brief, when the decision needs one |
| Recommendation, checks, alternatives, residual risk, recovery | Optional `supportingEvidence.owner_brief` fields supplied with the proposal |

`explanation.details` holds the proposal code, run, revision, checkpoint, subject digests and full commit IDs. Keep it out of the question.

## Where it appears

- `decide`, `review` and the personal start return `explanation` with the pending proposal.
- `polyforge confirmations` lists `explanation` for each proposal. A proposal created before this release has `explanation: null` and an `explanationMissing` note. Request the current decision to get one.
- A reply to an earlier version of a decision is stale. It is kept as history and applies nothing.
- A pure status update has no choices and no confirm or decline buttons.

## Rejected before it exists

A request is refused, and nothing is written, when the explanation lacks a decision, an effect for each answer, a reason or a limit, or when a plain-language field contains a code, a hash or a field name. The agent corrects the proposal and asks again.

## Optional detail from the agent

Add `supportingEvidence.owner_brief` to a proposal with any of `recommendation`, `alternatives` (list), `changeSinceLastDecision`, `checksDone` (list), `checksMissing` (list), `affected`, `residualRisk` and `recovery`. These are part of the signed proposal, so the owner confirms exactly what they read.
