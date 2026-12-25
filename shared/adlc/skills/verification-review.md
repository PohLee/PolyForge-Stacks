# Verification and security review

Use after a fixed implementation candidate is pinned.

For test or CI changes, apply [test-ci-governance](test-ci-governance.md). Independently derive the required scope from the diff and approved plan. Reconcile it with executed checks and review the cost of new coverage before accepting the result.

For verification 0.1.11 read PE's riskProbe in modernize_report. Run the named check with the affected caller on the fixed candidate. Attach `compatibilityProof` to the verification manifest with `planRef: {id, version}`, headSha, callerVersion, procedure, observed and result. For a run, add environment, the predeclared checkName and receiptRef (github-check followed by a colon and the numeric check-run ID). G5 verifies the successful check on that SHA with the trusted CI App. If execution is unavailable, record unverified and its reason. A failure routes to rework. An unverified assumption routes to the existing exception process and needs successful re-verification before merge. When PE records non-applicability, QA omits compatibilityProof. A migration discovered in the actual PR still needs a probe.

For a performance claim use benchmark-checklist. Record the operation, dataset and load, expected improvement, completed work, errors, baseline, repeated before/after measurements and noise. When available keep the same environment and alternate candidate order. For a state-model claim independently replay the identified invariant and negative control on the stated implementation revision.

In verification 0.1.7, publish one new report version with the exact candidate refs and observed evidence. For each observation, copy the immutable execution receipt ID and version into `receiptRef`. The display locator in `ref` may point to the saved log, issue document or other evidence location. At acceptance-matrix, cite the exact current QA, security and regression versions and use the recorded same-run report attempt for each criterion proof.

At acceptance-matrix, use `pack.policyDocuments.evidenceContracts` for exact output: current candidate references and one row per input criterion, with pass/fail/unverified, observed proof and gaps. Failed criteria block acceptance. Only an authenticated human owner may accept unverified with reason, risk and matrix-version reference; agents must escalate.

1. Read the exact candidate identity, approved PRD criteria, active product decisions, versioned `verification_plan`, and prior protected behavior. Select independent QA, regression, and security checks from that frozen plan. For user-facing application behavior, use application-verification to maintain a project-local recipe and feature map; supply its proven `project_verification` profile when available.
2. Run the authorized checks. Record environment, command or procedure, expected and observed result, source, candidate version, and severity for each finding. Mark checks that could not run as untested.
3. For security, cover relevant threat surfaces, exploit conditions, controls, and residual risk. An external scanner or security skill is usable only when the host confirms its installation and permission.
4. Complete when reports bind to the fixed candidate and the acceptance gate has current QA, regression, and security evidence. A changed candidate requires fresh affected checks; unresolved P0/P1 findings go to the Graph-designated reviewer and cannot gain approval from the self-review round limit.

The same delivery goal permits at most three full regression reports across verification runs. Use focused checks for a local fix and cite the exact receipt; another full regression needs a changed candidate or a recorded plan decision. When the limit or a 30 minute no-progress stop is reached, report criterion coverage, accepted artifacts, failed checks, and open risks. Test activity alone does not extend the delivery clock.
