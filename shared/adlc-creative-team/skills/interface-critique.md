---
name: interface-critique
description: Independently critique a pinned interface before consulting automated findings. Use when an interface review needs reproducible expert judgment.
---

# Independent interface critique

Use for an in-scope interface, not an invitation to redesign. Pin subject ID, version or digest, task, audience, acceptance criteria, reviewer identity, environment, viewport and state. Respect the graph's independent-review identity requirements.

1. Before opening checker reports, tool-annotated screenshots or other reviewers' findings, inspect the candidate yourself. Save a dated, version-pinned observation snapshot. If prior results were already seen, disclose possible anchoring; do not claim a blind observation.
2. Walk a representative user task from entry to completion and recovery. Record what attracts attention first, whether the next action and outcome are clear, how much must be remembered, whether content supports decisions, and whether feedback, error recovery and consistency support the task. Distinguish observation, inference, user impact and aesthetic preference. Avoid claiming actual user behavior without user evidence.
3. Inspect the same state at a declared viewport briefly, then at normal reading time; describe first attention and task path. Inspect grouping, alignment and text hierarchy at full size and with details visually de-emphasized. Record exact location and durable evidence. Compare with the pinned criteria, not personal taste alone.
4. Only after preserving the independent snapshot, consult available tool results. Reproduce relevant warnings, retain false positives and disagreements with explanation, and add findings without rewriting the original snapshot. A source scan cannot establish rendered appearance; a static screenshot cannot establish interaction.
5. Group repeated symptoms by probable root cause while retaining locations and evidence. Rank by user impact and task obstruction: P0 prevents critical use or creates serious harm; P1 blocks an important task or excludes users without a practical workaround; P2 causes significant friction with a workaround; P3 is minor or polish. Follow stricter project definitions if supplied. For each finding give ID, exact version, location/state, reproduction, evidence, impact, severity, proposed bounded fix and owner. List preferences separately.
6. After authorized changes, pin the new version and repeat the same task, viewport, states and criteria, plus affected regressions. Compare observations and finding IDs across rounds; report fixed, remaining, new and unverified. An audit-only reviewer does not edit the candidate or approve their own work.

Example: at 1024×768, the primary action falls below a large decorative panel; a screenshot and task walkthrough show a user must scroll before choosing. Record delayed discovery, severity according to task criticality, and suggest reducing the panel or moving the action; repeat at the same size after repair. This does not prove user abandonment.

## Worked observation and reconciliation

Use a stated task and a provisional persona drawn from the brief, e.g. an account owner wants to save a profile while using keyboard; mark unsupported traits as assumptions. For each step ask: what is the user trying to achieve; can they find the action; will its label predict the result; does feedback confirm it; can they recover? Note uncertainty rather than imagining a user's reaction.

Keep two records when capabilities permit: A is the expert's dated, frozen observation and evidence before any detector output; B is the detector's raw output and environment. Then make a third reconciliation that identifies agreement, new leads, rejected warnings and unresolved differences. Never let B rewrite A. If no independent expert or detector is available, identify who or what performed the available check, keep the unavailable record unverified, and disclose that no independent comparison occurred. The graph's separate author/reviewer rule still applies.

Example, v1 A: at 1024×768, screenshot A1 shows Save below a decorative panel; the task path requires scrolling. B: a contrast checker reports an unrelated label warning; measurement confirms it only in the disabled state. Reconciliation: keep A as a P2 discoverability concern and B as a separate state-specific lead; neither proves abandonment. Author moves Save above the panel. In v2, repeat the task at 1024×768, same data and zoom, and capture A2: Save is visible without scrolling. Mark the discoverability finding resolved only after observing A2; repeat the label measurement separately. Prioritize blockers and exclusion before friction and polish, then select the smallest change that addresses the cause.
