---
inclusion: always
---

# LaunchForge AI: invariants for any change

These come from `.kiro/specs/legacy-revival-mvp/tasks.md` (Critical Invariants) and the verified production baseline. Read the matching spec before editing the area.

## Money
- Amounts are integer minor units. No `number` arithmetic on fractions, no `parseFloat`, no `toFixed` for money. Use BigInt or exact decimal-string shifts (`previewTransform.ts`).
- Currency identity, denomination and minor-unit scale are three separate facts. Only the bundled synthetic dataset is a verified (fictional) USD ledger; use `resolveCurrencyIdentity` and never attach `$` or `USD` to other data.
- Reference totals for the bundled dataset: purchases 316484240, payments 230671833, credits 9831690, outstanding 75980717, 347 records. A change that moves these is a bug.

## Approval and commit
- Exact `APPROVE MIGRATION` only. Approval binds to the reconciliation run and mapping state (`approvalBindingKey`) and is recomputed, never trusted from props.
- Commit is one user click, one atomic IndexedDB transaction, with read-back verification. Duplicate imports (same `lf-import-v1:` identity) write nothing.
- Status text comes from `deriveWorkflowStage` in `commitWorkflow.ts`. Do not hard-code "not committed" or "not approved" strings in components. Audit events are history and are never rewritten.

## Privacy and AI
- AI is optional, local-loopback only, and receives field names, types, lengths and decimal counts only (`docs/ai-data-minimization.md`). Never add record values, file names or amounts to a payload.
- No new network destinations, analytics, CSP reporting endpoints or paid services without an explicit decision. Keep `public/_headers` and the meta CSP in `vite.config.ts` consistent (`src/securityHeaders.test.ts` enforces it).

## Files and process
- The five DBF files in `public/synthetic-data/` are fixtures. Regenerate only through `scripts/generate-synthetic-data.mjs`, and expect hashes to be checked.
- Source maps stay off. Do not add dependencies without approval; `fast-check` is already available for invariant tests (fixed seeds).
- Every form control needs a unique `id`, a `name` and an accessible name (`FormFieldIdentity.test.tsx`).
- Run `npm run type-check`, `npm run lint`, `npm run test` and `npm run build` before reporting work as done.
