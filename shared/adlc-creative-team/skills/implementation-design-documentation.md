---
name: implementation-design-documentation
description: Extract and verify design rules from an existing implementation. Use when documenting or reconciling the current design system with its approved baseline.
---

# Document design from implementation

Pin the implementation revision, routes and components inspected and locate the existing approved design baseline. Work within the requested scope; no second authority is created by an inventory.

1. Inventory actual typography, colors, spacing, tokens and aliases, components, states, interaction patterns, themes and responsive behavior from source and, where available, rendered examples. Record source paths, representative routes and evidence; mark unknowns. Trace a representative primitive token through a semantic alias to a component use, and note raw values or conflicting implementations.
2. Compare each observation with the approved baseline and real consumers. Separate implemented facts, inferred intent and proposed rules. Identify inconsistencies, missing states, drift and exceptions; do not present one accidental occurrence as a standard.
3. Draft concise rules and examples, including anatomy, semantics, state/keyboard behavior, content limits and theme/responsive variants where applicable. Ask the authorized design owner to confirm subjective descriptions and intended rules; if unavailable, label them proposed and unverified.
4. Submit a versioned delta to the existing baseline with evidence, impacted consumers, compatibility, owner and migration guidance. Reconcile concurrent baseline changes before adoption. Only an authorized decision updates the baseline. Recheck representative implementation and consumers after any accepted change.

## Worked baseline delta

At revision abc, source defines primitive `gray-900: #202124`, semantic `text-primary: gray-900`, and `Button.label.color: text-primary`. Cite the three source locations and one rendered button. Observation: the light-theme button follows that chain; a dark-theme button uses raw white. Inference: the raw value may be an intentional exception; ask the owner instead of naming it a standard. Proposed delta: define the dark mapping of `text-primary`, update Button to use it, and list affected consumers and migration checks. Record the owner's confirmation or leave the proposal unverified; adoption changes the existing baseline only after its authorized decision. Reinspect the same button and both themes after adoption.
