---
name: product-ux
description: Specify task flows, data states, and acceptance checks for operational interfaces. Use for data-heavy dashboards, recurring business tasks, and adoption of a replacement workflow.
---

# Product UX and dashboards

For a new SaaS feature, apply these task and data checks inside saas-feature-design and retain its permission, state and API contracts. Use product-design-discovery to evaluate directions. Use minor-ui-change for bounded changes against an accepted baseline. The business owner authorizes any operational cutover.

1. Identify the role, the recurring task, and the decision or action each view supports. Use representative records and define what successful completion looks like.
2. Make important values easy to scan. Give each figure a consistent unit, precision, sign, time window, and meaning. Make missing, stale, partial, zero, and restricted data distinguishable. Pair color with text or a symbol.
3. Keep filtering, sorting, search, detail views, alerts, and saved configurations predictable. Make the source or trigger of a result inspectable. Give mobile users an interface organized around their priority tasks.
4. Design first-use, loading, empty, error, stale, and permission states alongside the standard state. Validate with realistic data and representative tasks.
5. For legacy adoption, reconcile real records and complete a parallel business cycle before cutting over one workflow. Keep the familiar terminology and efficient actions that users depend on.

Return a task-to-view map, a specification of data and states, and acceptance evidence for real user tasks.

## Read as needed

- [Legacy adoption workflow](product-ux/references/legacy-adoption.md) for reconciliation, parallel runs, and cutover.
- [Product view specification](product-ux/assets/product-view-spec.md) for dashboards, tables, reporting views, and workflow screens.
