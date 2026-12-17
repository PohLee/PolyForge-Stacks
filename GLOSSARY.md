# PolyForge Stacks

PolyForge runs workflows in agent harnesses and evaluates the evidence collected for them.

## Language

### Harnesses

**Managed hook**

A registration that PolyForge owns for a harness event. PolyForge may replace or remove it when the project's hook selection changes.

**User-scoped hook**

A registration limited to user-selected circumstances, such as resuming a session. It belongs to the user even when it invokes the same launcher as a **managed hook**.

### Screenshot matrix

**Matrix row**

One approved capture scenario for a particular viewport and device pixel ratio.

**Passing evidence**

An authenticated observation that supports a pass for a **matrix row** within its approved scope. Reuse depends on the integrity of the original plan and the compatibility of the two executions.

**Authenticated failure**

A verified failure for a particular build and **matrix row**. It remains relevant even when the original plan can no longer establish **passing evidence**.
