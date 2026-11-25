# LaunchForge AI — Legacy Revival Studio

**Resurrect legacy data. Preserve every record.**

LaunchForge AI is a browser-based legacy data migration MVP developed
for Kiroween 2026 in the Resurrection category.

It demonstrates how legacy DBF business records can be inspected,
mapped, reconciled, reviewed and imported into a browser-local
demo store without silently changing financial values.

## Why LaunchForge Exists

Legacy business systems can contain years of important operational
and financial history.

Simply copying records into another database does not establish
that the migration is correct.

A trustworthy migration must account for financial denominations,
relationships between records, inconsistencies, duplicate imports,
human approval and evidence of the final result.

LaunchForge AI focuses on those safeguards.

## The Seven-Stage Workflow

1. **Load** — Import supported legacy DBF files or load synthetic data.
2. **Inspect** — Review source schemas and field definitions.
3. **Map** — Confirm deterministic field mappings, optionally AI-assisted.
4. **Preview** — Compare source values with proposed transformations.
5. **Reconcile** — Examine supplier balances and financial exceptions.
6. **Approve** — Require deliberate human review and authorization.
7. **Commit** — Perform an approved atomic browser-local migration.

The interface includes a How It Works guide and a cinematic
launch animation.

## Demonstration Data

The included synthetic demonstration uses five interconnected
legacy datasets with 347 records in total.

The data exercises inventory, supplier, purchasing, payment
and credit-related migration scenarios.

These are synthetic records, not actual customer financial data.

## Financial Integrity Safeguards

LaunchForge includes:

- Explicit monetary denomination handling.
- Exact integer minor-unit financial calculations.
- Source provenance and mapping confirmation.
- Side-by-side transformation preview.
- Supplier reconciliation and exception reporting.
- Stale-state invalidation when mappings change.
- Explicit human review and approval.
- SHA-256-based migration identity.
- Duplicate-import protection.
- Atomic IndexedDB commit behavior.
- Failure and rollback handling.
- Post-commit verification and audit information.

These safeguards help detect migration inconsistencies.

They do not independently prove that the original business
records were accurate or complete.

## AI Assistance

AI-assisted mapping is optional and opt-in.

The deterministic workflow remains usable without an AI provider.

AI suggestions are distinguished from deterministic proposals
and must not silently bypass mapping confirmation or
monetary preservation rules.

A configured model service may require communication outside
the application's browser execution context.

Review the model endpoint and its data-handling configuration
before processing confidential information.

## Privacy and Storage Boundaries

Core parsing, mapping, reconciliation and migration logic
are implemented as a browser-based workflow.

Approved demonstration imports are stored in browser-local
IndexedDB rather than a hosted migration database.

Optional AI functionality has a separate execution boundary.
The application should not be treated as universally
network-free.

Browser storage is not a substitute for an independent
backup or production-grade disaster recovery.

## Technology

- React
- TypeScript
- Vite
- CSS and Tailwind
- IndexedDB
- Vitest
- React Testing Library
- Additional testing tools, including fast-check

The synthetic demonstration does not require a hosted database.

## Running Locally

Requirements:

- A compatible Node.js installation
- npm
- A modern browser

After obtaining the repository, install locked dependencies:

    npm ci

Start development:

    npm run dev

Open the development URL displayed by Vite.

## Verification

Run the quality gates:

    npm run type-check
    npm run lint
    npm run test
    npm run build

At Git checkpoint `06f7e82`, the complete automated
regression passed 607 tests across 29 test files.

These results apply to that verified checkpoint.

## How Kiro Was Used

LaunchForge AI was developed through Kiro-assisted,
specification-driven implementation and iterative verification.

The repository includes the original project specification:

- [Requirements](.kiro/specs/legacy-revival-mvp/requirements.md)
- [Architecture and design](.kiro/specs/legacy-revival-mvp/design.md)
- [Implementation tasks](.kiro/specs/legacy-revival-mvp/tasks.md)

Kiro-assisted work contributed to the project requirements,
architecture and multiple implementation milestones.

The engineering workflow also involved independent reviews,
guarded local commands, automated tests and manual browser checks.

This repository does not claim unverified use of Kiro hooks,
custom agents, MCP integrations, Powers or Kiro Crew.

## Reproducibility

The bundled synthetic dataset supports demonstration
without requiring actual business information.

Financial results should be independently verified before
using any migration output operationally.

## Current Limitations

This project is a hackathon MVP.

- It is not a complete POS or ERP replacement.
- DBF support depends on implemented parser compatibility.
- Real-world migration compatibility is not universally established.
- Synthetic results are not production validation.
- Optional AI recommendations require human review.
- Browser-local data is not an off-device backup.
- Additional validation is required before operational cutover.

## Competition

Kiroween 2026 — Resurrection.

LaunchForge revives legacy business database records through
modern inspection, financial reconciliation and
human-controlled migration.

## License

The original project source is prepared for release under
the MIT License, subject to final publication approval.

See [LICENSE](LICENSE).

Third-party software remains subject to its own licenses.

Copyright 2026 Khubaans Technologies.
