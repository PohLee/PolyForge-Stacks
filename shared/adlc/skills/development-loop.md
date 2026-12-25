# Development loop

Use for implementation, refactoring, or a bug fix after the requirement and candidate boundary are pinned.

Before writing or changing a test, fixture or CI rule, apply [test-ci-governance](test-ci-governance.md). Include the affected domains, required checks and cost budget in delegated work. Review the resulting test delta with the integrated change.

When the host binds the Core check runner, follow check-execution for setup, bounded worker/check feedback, timeout and logs. Missing checks stay unverified. Pin the final integrated candidate after worker changes, then obtain independent review and verification on that version.

1. Choose the smallest change that delivers the accepted outcome. Name the data shape, affected interfaces, protected behavior, and checks before editing. Record architecture choices where a boundary or contract changes. Complete when the plan exposes dependencies and a reviewer can identify the intended diff.
2. Work in small executable slices. For a bug, start from the red reproduction in systematic debugging. For a new behavior with a useful automated seam, run red, green, refactor; otherwise choose an observable check before implementation. Keep tests independent of the implementation detail they verify. Complete each slice when the observed behavior matches the criterion.
3. Run the project's build, relevant tests, lint or type checks, and direct behavior checks. For UI changes, inspect the rendered state and edge states. Keep literal command results and candidate versions; resolve failures in code or explain a justified test change. Complete when the required checks pass or the blocked checks are explicitly marked unverified.
4. Self review the diff against the spec, neighboring behavior, security, and unnecessary complexity. Submit it for independent review with remaining findings, exact versions, and retest scope. Complete when acceptance cites current evidence and the retrospective records any reusable correction to the environment or method.

When the start input selects ticketAcceptance version 2, apply step 4 once per ordinary implementation ticket. Compare the diff at greenCommit with the planned acceptanceCheck and reuse the passing check in selfReviewRef. Record active author review time in selfReviewMs. For a high-risk ticket, plan a focusedCheck and attach its passing focusedResult. After a fix, recheck the affected behavior on the final ticket commit. See “Ticket self-review pilot” in docs/running.md for the ledger fields.

Choose a delegated execution only when the subtask has a bounded result, independent input/output, and a clear integration check, or when tool/context isolation is needed. Keep tightly shared implementation state in one execution. Record the reason for the split, child execution ID, input contract, returned artifact, and integration result. Graph role authority and independent review identity still apply. The host must provide and authorize any delegated runtime.

Manage a delegated implementer by the promised versioned candidate and its observed check result. A diagnosis-only reply is not an implementation delivery. Give at most one precise correction against the same acceptance criteria; if the next reply still lacks the candidate, close that assignment and report the missing deliverable, spent time, and blocked criterion to the owner. The current Paperclip temporary-agent host disallows implementation write delegation; this rule applies when a host with that capability is connected.

## Scheduled delivery

For a scheduling-enabled run, request execution through the scheduler and preserve the host reservation and execution receipts. Checkpoint and exit when asked to wait; do not launch agents directly.
