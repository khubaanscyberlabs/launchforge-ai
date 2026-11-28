# Design Document: Final Competition Hardening

## Decisions

### D1. Workflow stage is a pure derivation (R1)

`deriveWorkflowStage()` and `WORKFLOW_STAGE_TEXT` live in `src/services/commitWorkflow.ts` beside `describeCommitResult()`, whose result kind maps one-to-one to a stage. `App` computes the stage once from `evaluateApprovalEligibility`, `isApprovalCurrent` and the commit state; `ApprovalGate` computes the same stage from its own props; `ReconciliationDashboard` receives it as an optional `stage` prop (wording only). Without the prop the dashboard falls back to the review-only stages, so standalone use and existing tests are unchanged.

Alternatives: (a) parameterize each component's strings inline, rejected because wording would drift between three places; (b) store the stage in the reducer, rejected because it would add state that can disagree with approval binding. A derived stage cannot be stale: if data changes after a commit, approval is no longer current and the stage drops back to review.

The legacy `data-approval-state="approved-not-committed"` is kept for the approval-recorded stage (existing tests and automation rely on it). Later stages use `approved-<stage>`.

### D2. Currency identity is resolved from audits (R2)

`resolveCurrencyIdentity(tableAudits)` in `reconciliation.ts` returns verified USD only when all five tables are `bundled-synthetic` with `synthetic-schema-match`. The trust claim is already re-verified inside `reconcile()`, so the audit fields are trustworthy. Unverified data formats with `SYMBOL_FREE_CURRENCY` (same BigInt arithmetic, empty symbol). The report currency code becomes `UNVERIFIED` and the note says so.

Findings (see report): before this change `formatMinorUnits` defaulted to `$` and the report hard-coded `USD` for every upload. The preview applies the same rule per table (`buildPreview`). Not changed here: the fixed scale of 100 minor units per unit applies to all data, which is wrong for currencies with other exponents (JPY, KWD). Fixing these needs a per-table currency and exponent field in the mapping confirmation, a data-model change that is deferred.

### D3. Form identity (R3)

Static controls get `id=${useId()}-purpose` and a fixed `name`. Per-row mapping controls use `${uid}-${fileKey}-${legacyField}-${purpose}` for id and `${fileKey}.${legacyField}.${property}` for name, where `fileKey` is the file name with non-`[A-Za-z0-9_-]` replaced. `useId` guarantees uniqueness between component instances. Existing `aria-label`s are kept as the accessible name for table cells with no visible label.

### D4. Headers (R4)

`public/_headers` is a plain static file, copied verbatim by Vite. See `docs/security-headers.md` for the directive-by-directive reasoning. Enforced CSP equals the already-production-verified meta CSP plus `font-src 'self'` and `frame-ancestors 'none'` (the latter is ignored in a meta tag). Report-only CSP additionally drops `unsafe-inline` styles, `base-uri` and `form-action` to `'none'`. Two CSP headers apply as an intersection, so the meta tag and header cannot loosen each other.

### D5. Property tests (R5)

Only invariants where generated inputs add value over examples are included. Mapping invalidation, rollback integrity and idempotent commit are already covered by integration tests that need real component and IndexedDB behaviour (`MigrationCommit.test.tsx`, `approvalAuthorization.test.ts`, `migrationCommit.test.ts`), so no duplicates were added.

## Requirements-to-Test Traceability

| Req | Test file | Tests |
| --- | --- | --- |
| R1.1-1.5 | `src/components/WorkflowStateMessages.test.tsx` | stage derivation, stage wording, after commit, after duplicate, after failure, while running |
| R1.6 | same, audit assertion; `ApprovalGate.test.tsx` | approval event text unchanged |
| R1.7 | `ApprovalGate.test.tsx`, `approvalAuthorization.test.ts`, `MigrationCommit.test.tsx` | unchanged and passing |
| R1.8 | `ApprovalGate.test.tsx` (summary), `WorkflowStateMessages.test.tsx` | no "Not active yet" |
| R2.1-2.5 | `src/services/currencySemantics.test.ts` | verified, unverified, mixed, incomplete, symbol-free format |
| R2.4 | `src/services/invariants.property.test.ts` | exact formatting and conversion |
| R3.1-3.4 | `src/components/FormFieldIdentity.test.tsx` | whole-app audit, id stability |
| R4.1-4.4 | `src/securityHeaders.test.ts`; build check `dist/_headers` | header content and consistency |
| R5 | `src/services/invariants.property.test.ts` | nine properties, seed 20260628 |
| Invariants 1-3 | `reconciliation.test.ts`, `syntheticData.test.ts` (existing) | unchanged and passing |
| Invariants 4-5 | `approvalAuthorization.test.ts`, `MigrationCommit.test.tsx` (existing) | unchanged and passing |
