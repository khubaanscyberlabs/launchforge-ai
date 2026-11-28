# LaunchForge AI — Legacy Revival Studio

**Resurrect legacy data. Preserve every record.**

LaunchForge AI is a browser-based legacy data migration MVP developed
for Kiroween 2026 in the Resurrection category.

It demonstrates how legacy DBF business records can be inspected,
mapped, reconciled, reviewed and imported into a browser-local
demo store without silently changing financial values.

**Live demonstration:** <https://launchforge-ai-atq.pages.dev/>

The live site is a static application. Record processing and migration storage are browser-local. Optional AI assistance sends limited schema metadata to a locally configured Ollama endpoint only when requested.
Use the bundled synthetic data to try it; do not load confidential records.

## Why LaunchForge Exists

Legacy business systems can contain years of important operational
and financial history.

Simply copying records into another database does not establish
that the migration is correct.

A trustworthy migration must account for financial denominations,
relationships between records, inconsistencies, duplicate imports,
human approval and evidence of the final result.

LaunchForge AI focuses on those safeguards.

## Who It Is For

Small and mid-sized businesses, consultants and developers who inherit
dBase/DBF data from an older point-of-sale or inventory system and need
to check what a migration would do to supplier, purchase, payment and
credit figures before trusting it.

LaunchForge is a demonstration of that review process. It is not a
turnkey migration service.

## Legacy DBF Recovery

The parser reads dBase III and dBase IV files (version bytes 0x03 and
0x04) with character, numeric, date, logical and memo-stub fields.
Other versions and field types are rejected or reported, not guessed.
Compatibility beyond the tested files is not claimed; see
[docs/dbf-parser-compatibility.md](docs/dbf-parser-compatibility.md).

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

## Deterministic Reconciliation and Exceptions

Reconciliation uses integer minor units only. For each supplier it
computes purchases minus payments minus supplier credits, checks that
supplier balances add up to the overall outstanding figure, and counts
purchases as fully settled, partially settled, unpaid or over-settled.

It reports exceptions such as negative balances (credit surplus),
over-settled purchases, duplicate or missing keys, malformed amounts
and deleted records. Figures that cannot be computed are shown as
"Not computed" rather than estimated.

In the synthetic dataset this surfaces two expected exceptions:
a negative balance for SUP00024 and an over-settled purchase PUR00021,
both with a credit surplus of 36220 minor units.

## Currency Display

Money is stored and calculated as integer minor units. The bundled
synthetic dataset is a fictional USD demo ledger, so it is shown with a
`$` symbol. Files you upload carry no trusted currency metadata, so
their amounts are shown without a currency symbol and the report marks
the currency `UNVERIFIED`. Per-file currency codes and currencies with
other than two decimal places are not yet supported.

## Human Approval and Commit

Reviewing the reconciliation, approving the migration and committing it
are three separate actions. Approval requires typing `APPROVE MIGRATION`
exactly (case-sensitive) and is bound to the reconciled data, so any
change to the sources or mappings invalidates it. Nothing is written
until you click Commit. Status messages follow the actual stage:
review acknowledged, approval recorded, commit running, committed,
duplicate import, or failed.

## Atomic Local Migration and Duplicate Prevention

Commit writes to a browser-local IndexedDB database in one transaction,
then reads the records back to verify them. Each import has an identity
derived from SHA-256 hashes of the source files and the confirmed
mappings. Importing the same data again is detected as a duplicate and
writes no new records. A failed transaction is rolled back.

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

AI-assisted mapping is optional and opt-in. It talks only to a model on
your own machine (Ollama at `localhost:11434`) and sends field names,
types, lengths and decimal counts, never record values. See
[docs/ai-data-minimization.md](docs/ai-data-minimization.md).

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
- fast-check for seeded invariant tests

The synthetic demonstration does not require a hosted database.

## Security Headers

`public/_headers` defines Cloudflare Pages response headers
(Content-Security-Policy, a stricter report-only policy,
Strict-Transport-Security, Permissions-Policy, X-Frame-Options and
others). They are configured and tested locally; they have not yet been
verified on the deployed site. Details and trade-offs are in
[docs/security-headers.md](docs/security-headers.md).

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

The final hardening candidate passed 637 automated tests across
34 test files in independent milestone 06B-07-41, including
30 additional tests. The enhanced local browser workflow and
database audit also passed at 06B-07-42-R1.
These results apply to the checkpoints named, not to future changes.

## How Kiro Was Used

LaunchForge AI was developed through Kiro-assisted,
specification-driven implementation and iterative verification.

The repository includes the original project specification:

- [Requirements](.kiro/specs/legacy-revival-mvp/requirements.md)
- [Architecture and design](.kiro/specs/legacy-revival-mvp/design.md)
- [Implementation tasks](.kiro/specs/legacy-revival-mvp/tasks.md)

A second, focused specification covers the final hardening work:

- [Final hardening requirements](.kiro/specs/final-competition-hardening/requirements.md)
- [Design and traceability](.kiro/specs/final-competition-hardening/design.md)
- [Tasks](.kiro/specs/final-competition-hardening/tasks.md)

Project steering lives in `.kiro/steering/`. What can be verified about
Kiro's role is recorded in
[docs/kiro-engineering-evidence.md](docs/kiro-engineering-evidence.md).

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

- It is not a complete POS or ERP replacement, and not a production
  financial system.
- Currency is verified only for the bundled synthetic dataset; other
  data has no currency identity, and a two-decimal minor-unit scale is
  assumed.
- Security headers are not yet verified on the live deployment, and no
  claim of absolute security or privacy is made.
- DBF support depends on implemented parser compatibility.
- Real-world migration compatibility is not universally established.
- Synthetic results are not production validation.
- Optional AI recommendations require human review.
- Browser-local data is not an off-device backup or a production-grade
  backup system. Clearing site data removes it.
- Additional validation is required before operational cutover.

## Competition

Kiroween 2026 — Resurrection.

LaunchForge revives legacy business database records through
modern inspection, financial reconciliation and
human-controlled migration.

## License

This project is released under the MIT License.

See [LICENSE](LICENSE).

Third-party software remains subject to its own licenses.

Copyright 2026 Khubaans Technologies.
