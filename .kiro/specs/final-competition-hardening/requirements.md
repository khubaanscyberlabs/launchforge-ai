# Requirements Document: Final Competition Hardening (LAUNCHFORGE-06B-07-40)

## Introduction

A focused hardening increment on top of the verified `legacy-revival-mvp` specification, which is
unchanged. It corrects misleading workflow wording, makes currency presentation truthful for
unverified data, resolves unnamed form-field diagnostics, adds static security headers, adds
invariant tests, and brings the public README up to date. Scope is local source, tests and
documentation only. Baseline commit: `baa31dc4052b390b40a1395d1e92147eeff6b3fa`.

## Glossary

- **Workflow_Stage**: Where the current reconciliation sits: review pending, review acknowledged, approval recorded, commit running, commit successful, duplicate import, commit failed, commit verification failed, commit outcome unknown.
- **Currency_Identity**: Which currency a dataset is in. Separate from Monetary_Denomination (what stored numbers mean relative to the base unit) and from minor-unit scale (minor units per base unit).
- **Verified_Currency**: Currency established by the trusted bundled synthetic dataset: all five tables have origin `bundled-synthetic` and denomination source `synthetic-schema-match`. The schema declares a fictional USD demo ledger.
- **Static_Headers**: `public/_headers`, copied into `dist/` by Vite for Cloudflare Pages.

## Requirements

### Requirement 1: State-aware workflow messages

**User Story:** As a reviewer, I want every status message to match what has actually happened, so that a completed migration is never described as not committed.

#### Acceptance Criteria

1. THE Application SHALL derive the displayed Workflow_Stage only from live state (review flag, current approval, commit state for the current binding key), never from audit event text.
2. WHEN a commit succeeds, THE Migration Approval status line, the approval dialog note and the reconciliation banner and review note SHALL state that the commit succeeded and SHALL NOT state that no migration has been committed, approved or performed.
3. WHEN a commit ends as a duplicate, THE Application SHALL describe it as a duplicate import with no new records written.
4. WHEN a commit fails before or during the transaction, THE Application SHALL state that nothing was written. WHEN verification fails after commit, THE Application SHALL NOT say nothing was written. WHEN the outcome is unknown, THE Application SHALL say so and SHALL NOT claim success.
5. WHILE a commit is running, THE Application SHALL describe it as running.
6. THE Application SHALL leave recorded audit events unchanged.
7. THE Application SHALL NOT change approval phrase validation, approval binding, commit eligibility or the commit lock.
8. THE approval dialog target description SHALL NOT say storage integration is pending.

### Requirement 2: Currency semantics

**User Story:** As an analyst loading my own DBF files, I want amounts not to be labelled with a currency nobody verified.

#### Acceptance Criteria

1. THE Application SHALL present the fictional USD demo ledger (symbol `$`, code `USD`) only when Verified_Currency holds for the whole reconciliation.
2. IF any table is user-uploaded or its denomination was user-confirmed, THEN THE reconciliation display, approval summary and exported report SHALL show no currency symbol, SHALL label the currency unverified, and SHALL use code `UNVERIFIED` in the report.
3. THE integer minor-unit amounts SHALL be identical in both cases. Currency identity SHALL NOT change any calculation.
4. THE Application SHALL use no floating-point arithmetic for money.
5. THE bundled synthetic report content for the verified dataset SHALL remain unchanged.

### Requirement 3: Form-field identity and accessible names

#### Acceptance Criteria

1. EVERY `input`, `select` and `textarea` rendered by the application SHALL have a non-empty `id` and `name`.
2. ids SHALL be unique in the document, including repeated mapping rows (the row id includes the instance id, file name and legacy field).
3. EVERY control SHALL keep an accessible name from `label[for]`, a wrapping label or `aria-label`; every `label[for]` SHALL resolve to a control.
4. Keyboard order, visible focus, layout and behaviour SHALL be unchanged.
5. The 81 Chrome DevTools notices SHALL NOT be reported resolved until an independent browser audit confirms it.

### Requirement 4: Static security headers

#### Acceptance Criteria

1. `public/_headers` SHALL set CSP, HSTS, X-Content-Type-Options, Referrer-Policy, X-Frame-Options and Permissions-Policy for all paths, and SHALL appear in `dist/` after `npm run build`.
2. THE enforced CSP SHALL NOT contain `unsafe-eval`, wildcards or remote script sources, SHALL include `frame-ancestors 'none'`, and SHALL contain every directive of the existing build-time meta CSP unchanged.
3. THE network allow-list SHALL be `'self'` plus the two loopback Ollama origins, so the optional local AI feature keeps working.
4. A stricter policy (no `unsafe-inline` styles) SHALL be delivered report-only without a reporting endpoint.
5. No claim of deployed header verification SHALL be made.

### Requirement 5: Invariant tests

#### Acceptance Criteria

1. Property tests SHALL use fixed seeds and existing dependencies only.
2. THEY SHALL cover exact money formatting and conversion, approval phrase authorization, financial conservation and import-identity stability.

### Requirement 6: Public documentation

#### Acceptance Criteria

1. README SHALL include the live URL, remove stale publication-approval wording, and describe purpose, users, workflow, safeguards, AI and privacy limits, Kiro usage and known limitations without overclaiming.

## Regression Invariants (must hold after this increment)

1. Totals: purchases 316484240, payments 230671833, credits 9831690, outstanding 75980717 (minor units); 24 supplier accounts; unattributed 0.
2. Settlement: 84 fully, 25 partially, 10 unpaid, 1 over-settled; exceptions NEGATIVE_BALANCE SUP00024 and PURCHASE_OVER_SETTLED PUR00021, surplus 36220.
3. Record counts 60/24/120/120/23 = 347.
4. Exact `APPROVE MIGRATION` is the only accepted phrase.
5. Duplicate commit writes nothing and reports `duplicate`.
6. Source maps stay disabled; the five synthetic DBF files are byte-identical.
7. No dependency or lockfile change.

## Security and Privacy Constraints

- No network calls from tests or code added here. No remote CSP reporting. No secrets.
- No raw records go to any AI endpoint (unchanged, see `docs/ai-data-minimization.md`).
- Headers are least-privilege, but a policy that cannot be exercised in a real browser here is limited to what the existing meta CSP already proved in production plus additive restrictions.
