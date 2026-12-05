---
name: interface-adaptation-hardening
description: Plan and exercise a scoped environment and edge-case matrix. Use when adapting or hardening an interface for supported conditions.
---

# Adaptation and hardening matrix

Start with the supported audience, device, content and operational constraints, the pinned candidate and the requested change. Choose representative combinations rather than a Cartesian product; explain exclusions and record conditions, result and evidence per row. Prioritize combinations that threaten the user's critical task or recovery.

| Dimension | Representative exercise | Evidence and result |
| --- | --- | --- |
| Width and input | Narrow, intermediate, wide and breakpoint edges; keyboard and touch where supported | Viewport, input method, screenshot or recording, overflow and control reachability |
| Language and content | Long translations, bidirectional text when supported, empty and unusually long content | Locale, direction, sample content, clipping/order and reading result |
| Network and assets | Slow or failed requests, delayed font/image, retry and offline if supported | Throttle/failure conditions, trace, layout stability and recovery |
| Data and permissions | Empty, loading, error, large or malformed values, permission denied | Fixture and account role, state, visible feedback and recovery |
| Preferences | Supported themes, zoom/reflow and reduced motion | Settings, screen state, legibility and task completion |

For each row state pass, fail, unverified or not-applicable and why; record missing environments rather than simulating success. Check that focus, accessible names and actions survive each relevant adaptation. If an extreme input is unsupported, document the intended limit and safe failure rather than changing product behavior without authorization. Rank concrete failures by impact, group shared causes, propose minimal fixes, and re-run the same rows plus affected regression checks on the revised version. Cite durable evidence and preserve unresolved rows.

## Example fixtures and expected safe outcomes

- On a save form, delay the response beyond the configured timeout, then restore the connection. Show a clear pending or timeout state, preserve entered values and offer the supported retry; do not claim that a timed-out request was never processed. Verify the actual server outcome before retrying if needed.
- Double-click Submit and press Enter while a request is pending. Check the approved idempotency and disabled/pending behavior; expect no unintended duplicate action, but if server behavior cannot be observed mark that outcome unverified.
- In a supported RTL locale, use a mixed string such as Arabic text followed by an email address and a date. Check direction isolation, reading order, alignment and usable controls; keep the address legible and unchanged. Unsupported RTL is an explicit exclusion, not a pass.
- At a supported touch viewport, test primary action and adjacent controls with touch; record device and target sizes and verify the intended action fires without an accidental neighbor. At 200% zoom, keyboard through the same form and dialog; check reflow, visible focus and recovery without hidden controls. Apply the project's actual supported criteria.

Example row: candidate v2, 390×844, browser X, 200% zoom, keyboard, populated profile form; Tab from Name to Save then open and close confirmation. Expected: focus remains visible, controls reachable and confirmation returns focus to Save. Observed: close returns focus to Save; screenshot and recording refs identify version 2. Status pass for this row only. If touch hardware was unavailable, its separate row remains unverified with that reason.
