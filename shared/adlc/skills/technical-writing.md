# Technical writing for product and engineering contracts

Use when drafting or reviewing a PRD, BDD, SPEC, ADR, verification procedure or PR handoff. Start with the decision or action the reader must take and the reference that identifies the candidate.

- In a PRD, describe the user, problem, scope, protected behavior and observable result using the project glossary. In BDD name the initial state, action and visible consequence. Keep the same scenario ID through QA.
- In a SPEC or ADR, name the real interfaces, the owner of each changed invariant, the alternative considered and the evidence for the choice. Separate the decision from the steps for implementing it.
- In a verification procedure, give the environment, inputs, steps, expected observation and location of actual results. In a PR handoff, lead with the impact and link each check and remaining gap to the tested head.

Use one term per domain concept. Distinguish a recorded fact, a deduction, and an unknown. Quote the exact symbol or configuration key when a reader needs to find it. Ask the receiving role to restate the decision or reproduce the observation using only the document and its citations.

Adapted from [pstack technical-writing](https://github.com/cursor/plugins/blob/43fc4fd50d73f4f32cca95cf8563a4c7b24b80c9/pstack/skills/technical-writing/SKILL.md) and [Matt to-spec](https://github.com/mattpocock/skills/blob/fe3b143d813e0d9f0b22531e4e4c5f239745d643/skills/engineering/to-spec/SKILL.md).
