---
name: interface-technical-audit
description: Audit a pinned interface using reproducible scoped technical checks. Use for accessibility, performance, theme, responsiveness, integrity, or regression review.
---

# Reproducible interface audit

Pin the exact candidate, route, build, environment, viewport, state, criteria and available capabilities. Choose checks applicable to the request; document exclusions and reasons. Source inspection, a rendered view, behavior and measurements are different evidence types. Use existing available tools; no specific service is required. If a needed capability is unavailable, mark its checks unverified, not passed. Automated findings are leads, not a substitute for independent critique or manual verification.

## Check procedure

- Accessibility: inspect semantic landmarks, heading order, control roles and accessible names against intended structure; navigate in-scope actions with keyboard alone, including entering and leaving dialogs, visible focus, order, traps, errors and recovery. Measure foreground/background contrast in rendered states (normal, focus, disabled where relevant) with recorded colors, method and applicable criterion; check zoom/reflow and reduced motion. State the criterion and version used; do not infer full conformance from a few checks.
- Performance: record environment, network and cache conditions and available timing or trace; inspect slow assets, unnecessary requests and shifts of visible content while fonts/images load. Compare against a declared baseline or budget where available. Describe measured results rather than inventing a threshold; without measurement mark performance unverified.
- Themes: inspect each supported theme and interactive state for legibility, token consistency, missing assets and unintended fallback colors. Compare matching content and viewport, recording theme and state; do not assert unprovided themes exist.
- Responsiveness: inspect narrow, intermediate and wide supported widths, especially just either side of a breakpoint; check overflow, clipping, order and usable controls. Record actual viewport dimensions and zoom. Exercise touch targets when a touch environment is available.
- Integrity: compare implemented route, content, links, form submissions, assets and states with approved requirements and baseline. Look for placeholders, false success, broken destinations, duplicated implementations and unexplained token/component deviations. Trace repeated symptoms to a likely shared source, but distinguish hypotheses from confirmed causes.

For each applicable check record status, conditions, evidence and limitations. Optional review artifact coverage example:

~~~json
{"check":"keyboard dialog exit","required":true,"relevant":true,"status":"pass","evidenceRefs":[{"id":"dialog-keyboard-1024","version":"1","kind":"recording"}]}
~~~

Allowed status values are `pass`, `fail`, `unverified`, and `not-applicable`. A pass needs typed, versioned evidence references identifying a recorded artifact, with a kind resolvable by the host. Explain unavailable or excluded checks, for example `{"check":"touch input","required":true,"relevant":true,"status":"unverified","evidenceRefs":[],"reason":"No touch-capable environment available"}`. Use `not-applicable` only with `relevant: false` and a reason, e.g. no dialog exists in the declared scope. Coverage is optional for existing artifacts; when used, do not contradict findings or claim verification unless every required relevant check passes. A missing tool is not evidence of a pass.

Every failure needs location, exact version, reproduction, evidence, impact, severity and bounded remediation. Preserve the independent critique snapshot and tool results separately. After an authorized fix, repeat the same check with matching conditions on the new pinned version, then check affected regressions and record the comparison. Do not turn findings into a pass merely because source changed.

## Worked checks

- Contrast: for normal text with foreground #767676 on white, convert sRGB channels to linear values (channel / 255, then c/12.92 if c ≤ 0.04045, otherwise ((c+0.055)/1.055)^2.4); luminance is 0.2126R + 0.7152G + 0.0722B. Ratio is (lighter + 0.05)/(darker + 0.05), approximately 4.54:1. If WCAG 2.2 AA normal-text contrast 4.5:1 is the declared criterion, this sample passes that check only. Capture actual rendered colors and state; gradients, transparency and anti-aliasing require appropriate measurement, not invented values.
- Keyboard: starting at the browser address bar, Tab through page controls in visual/task order, activate the dialog, Tab and Shift+Tab through its controls, Escape or use Close, then verify focus returns to the trigger. Record sequence, browser, OS, viewport and screenshot or recording. A keyboard trap or lost focus is a finding; a screenshot alone cannot demonstrate the sequence.
- Performance: record build, device, viewport, cache and network conditions. Capture a browser performance trace of the same route and interaction, including loading fonts and images. Inspect layout shift entries and repeated layout/read-write cycles (for example alternating geometry reads and style writes in one frame). Record trace timestamps and the observed duration or shift value. Compare a repeat trace under the same conditions and a declared baseline or budget; a single noisy trace does not prove a regression. After a fix, repeat and report both values and limitations.
- Theme: capture the same screen and state in each supported theme. Compare a semantic text token and its computed foreground/background values; a hard-coded light-theme color in a dark-theme component is drift if it differs from the approved token. Cite source and both renders, check legibility, then repeat both themes after correction. If the baseline or second theme is unavailable, record the comparison as unverified rather than inventing a defect.
