# Kiro Engineering Evidence

This file records what can be verified. It does not reconstruct activity that left no trace.

## Verifiable from the repository

- `.kiro/specs/legacy-revival-mvp/` (requirements, design, tasks, `.config.kiro`) is the original requirements-first specification. It first appears in commit `f7bcaf0` ("establish legacy revival specification baseline"). Later commits implement its phases (`git log --oneline`).
- `.kiro/specs/final-competition-hardening/` is the specification for the work described below, written before the code it governs.
- `.kiro/steering/architecture-invariants.md` is project steering distilled from the spec's Critical Invariants and the verified production baseline. It is always included in Kiro sessions for this workspace.

## Final hardening sprint (LAUNCHFORGE-06B-07-40), run in Kiro CLI

1. **Specification first.** Kiro read the existing spec and the code under change, then the new spec was written with requirements, design decisions, tasks and a requirements-to-test table before implementation.
2. **Defects found by reading code, not assumed.** The stale "not performed / no migration committed" strings were located in `ApprovalGate.tsx`, `ReconciliationDashboard.tsx` and `approvalGate.ts`. The `$` default in `formatMinorUnits` and the hard-coded `USD` in the report were traced to every call site.
3. **Decisions with trade-offs.** Derived workflow stage instead of reducer state; symbol-free formatting instead of a new currency data model; enforced CSP equal to the proven meta CSP with a stricter report-only policy; property tests only where generated inputs add coverage. Rationale is in the spec design and `docs/security-headers.md`.
4. **Verification.** Type-check, lint, the full test suite, a production build, DBF hash comparison and a dist inspection were run locally; results are in the sprint report. A mutation check (removing a `name` attribute) confirmed the form-identity test fails when it should.
5. **At the end of the Kiro sprint.** No browser audit, deployment or commit had been performed.
6. **Subsequent independent verification.** Milestone 06B-07-41 passed 637 tests across 34 files, type-check, lint and build. Milestone 06B-07-42-R1 independently verified all eight IndexedDB object-store counts, 347 business records, duplicate protection, 35 rendered form controls and corrected workflow messages. The local JSON reconciliation report download also succeeded. Hosted security-header verification remains pending.

## What this project does not claim

No Kiro hooks, custom agents, MCP servers, Powers or Kiro Crew are used. Task 6.1 of the original spec lists hooks and feature flags as acceptance items; they were not built because they would be decorative here. Steering is the only Kiro feature added in this sprint, and only because the invariants it records are real and checked by tests.
