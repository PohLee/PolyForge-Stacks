# Plain language and the final message · P2-11

v0.5 · [Phase 02](02-continuity.md) · Applies to Portable, Graph and agents writing to project owners.

## Progress updates

Lead with what works and what remains. Aim for six lines or fewer. Cover progress, current work, the reason for waiting, who acts next, and any decision the reader needs to make. If capacity affects delivery, show actual usage, limits, source and known recovery time. Say “quota unknown” when necessary. Skip requests for confirmation when there is no decision.

Use the reader's language and product names. Describe one action and its visible outcome at a time. Explain the effect of an error and what will unblock it. Keep evidence links, versions, model identities and internal codes in accessible details. Explain essential technical terms on first use.

| Internal term | Example for a project owner |
|---|---|
| waiting_slot | All three slots are busy. The next task starts when one opens. |
| D3 pending | Two independent reviewers have replied. We are waiting for the third. |
| stale | The page changed after the last check. We need to test the new version. |
| design-assurance incomplete | The phone layout is still untested. We cannot confirm release readiness. |
| G5 hold | Merge approval is pending. Name the specific question and who can answer it. |

## Final message

Use one versioned delivery snapshot. State the outcome accurately, such as verified in staging, partially complete, blocked or live. Localize the four headings while keeping the order and meaning below. Use them even when a session ends with work outstanding.

| Heading | What to write |
|---|---|
| The moment | One sentence on what the reader can now do and where. If unavailable, name the main blocker. |
| Try first | One entry point, action and expected result. If unavailable, name the recovery action and owner. Never invent a link. |
| Must not break | The primary behavior, its observed result and evidence link. Also flag any failed or unverified required checks. |
| Asks N of N closed | Closed count and total. List open requests, reasons, owners and next actions. Expand long lists on demand. Spell out any decision needed. |

Use the delivery-level behavior selected in P1-07. For a Creative-only delivery use its approved primary interaction. If neither applies, say “No critical behavior designated” and summarize actual required checks. Missing high-risk mappings are gaps, never exemptions.

## Counting requests

- Assign each authorized user request a stable askId at scope confirmation. Link the original request, acceptance criteria, owner and current state. Splits, repeated messages and retries do not increase the denominator. Include approved additions and deferred requests. List approved withdrawals separately with their history.
- Count a request as closed only when all required checks, approvals and current evidence are present with no open blocker. Recompute after reopening, evidence invalidation or approval withdrawal. If release was requested, require an actual release receipt. Say “author checks only” when applicable. Self-review cannot replace independent review.
- For a confirmed empty scope say “No requests to reconcile (0/0)” without a percentage. For missing or incomplete mappings say “Request count pending”. Timestamp stale snapshots and never declare current success from one. Filter evidence and summaries by reader permissions, including linked downloads during blind review.

## Example · Partial delivery

> **The moment** You can export a monthly report in staging. The download button still needs work on phones.
>
> **Try first** On desktop, open Monthly reports, choose a month and select Export. The file should contain only that month.
>
> **Must not break** The file total matched the page total in the latest check. The phone layout failed its check.
>
> **Asks 1 of 2 closed** Desktop export is ready. The frontend owner will fix the phone layout and design QA will check it again. No action needed from you.
