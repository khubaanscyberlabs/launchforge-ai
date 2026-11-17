# Requirements Document

## Introduction

LaunchForge AI — Legacy Revival Studio is a secure, AI-assisted legacy business modernization application built for the Kiroween 2026 Resurrection category. The application enables users to ingest synthetic dBase DBF files representing legacy business data (products, suppliers, purchases, payments, and supplier-credit records), inspect and understand the legacy schema, receive explainable AI-powered or deterministic schema mapping proposals, preview transformed records side by side with source records, reconcile financial and inventory figures, and explicitly approve migration into isolated local demo storage. The system is built with React, TypeScript, and Vite and runs entirely on free/local infrastructure with no paid external services. It never touches real customer data, never overwrites source files, and never publishes or deploys without explicit user approval.

## Glossary

- **Application**: The LaunchForge AI — Legacy Revival Studio single-page web application.
- **DBF_Parser**: The subsystem responsible for reading and validating dBase III/IV DBF binary files.
- **Schema_Inspector**: The subsystem that extracts field definitions, types, lengths, and inferred relationships from a parsed DBF file.
- **Mapping_Engine**: The subsystem that generates candidate modern schema mappings from legacy field metadata, using AI recommendations when available and a deterministic rule-based fallback otherwise.
- **AI_Recommender**: The optional local/free AI inference component (e.g., a local LLM via Ollama or a rule-based heuristic labelled clearly as AI-assisted) that proposes field mappings and transformations.
- **Preview_Panel**: The UI component that renders source and transformed records side by side.
- **Reconciliation_Engine**: The subsystem that computes record counts, inventory totals, and supplier outstanding balances using integer minor units for all monetary values.
- **Approval_Gate**: The UI workflow step that presents a reconciliation summary and requires explicit human confirmation before any write to local demo storage.
- **Demo_Store**: The isolated browser-local storage (IndexedDB) used to persist approved migrated data, never shared with or derived from real external systems.
- **Import_Registry**: The record of previously approved imports, keyed by a deterministic hash of the source file content, used to detect and prevent duplicate imports.
- **Replay_Manager**: The subsystem that allows a previously approved import to be replayed into a clean Demo_Store state without re-uploading the original file.
- **Verification_Bundle**: A downloadable ZIP archive containing the reconciliation report, field-mapping decisions, validation log, and a SHA-256 checksum manifest, produced after a successful approved import.
- **Minor_Unit**: The smallest indivisible monetary unit (e.g., cents for USD). All monetary values are stored and computed as integers in minor units to avoid floating-point errors.
- **Monetary_Denomination**: The unit in which a legacy monetary field's stored values are expressed: `minor-units` (values are already integer Minor_Units), `major-units` (values are in base currency units, e.g., dollars), or `unconfirmed` (not yet established). A Monetary_Denomination is never inferred from field names or values; it is established only by an explicit user confirmation or by an exact match to the bundled synthetic schema.
- **Synthetic_Data**: Entirely fabricated, non-real records used exclusively for demonstration; no real customer, supplier, or financial data is ever used.
- **DBF_Header**: The fixed-length binary header of a DBF file containing version byte, last-update date, record count, and field descriptor array.
- **Field_Descriptor**: A 32-byte structure within the DBF_Header describing a field's name, type, length, and decimal count.
- **Supported_Formats**: dBase III and dBase IV DBF files (version bytes 0x03 and 0x04) with the field types C (Character), N (Numeric), D (Date), L (Logical), and M (Memo stub — parsed as null, memo content not read).
- **Validation_Report**: A structured log of all format checks, constraint violations, and warnings produced by the DBF_Parser during ingestion.

---

## Requirements

### Requirement 1: DBF File Ingestion and Format Validation

**User Story:** As a developer evaluating legacy data migration, I want to upload a DBF file and receive immediate format validation feedback, so that I know whether the file is supported before investing time in inspection.

#### Acceptance Criteria

1. THE DBF_Parser SHALL accept file uploads via a drag-and-drop zone and a file-picker input, restricted to files with a `.dbf` or `.DBF` extension and a size of 1 byte to 50 MB inclusive; for any file outside that size range THE DBF_Parser SHALL reject the file with an error message indicating the size constraint.
2. WHEN a file is selected, THE DBF_Parser SHALL read the file completely into memory before any validation step begins, using the FileReader API, without transmitting any bytes to a remote server.
3. WHEN the file is read, THE DBF_Parser SHALL validate the version byte and accept only version bytes 0x03 (dBase III) and 0x04 (dBase IV).
4. IF the version byte is not 0x03 or 0x04, THEN THE DBF_Parser SHALL reject the file with an error message indicating an unsupported version and displaying the detected byte value in hexadecimal.
5. WHEN a supported version byte is detected, THE DBF_Parser SHALL parse the DBF_Header fields: version, last-update date (YYMMDD), record count (little-endian 32-bit unsigned integer), header size, and record size.
6. WHEN the DBF_Header is parsed, THE DBF_Parser SHALL parse each Field_Descriptor and validate that each field type is one of C, N, D, L, or M; IF a field type is not one of C, N, D, L, or M, THEN THE DBF_Parser SHALL record a warning in the Validation_Report for that field, skip it during data extraction, and preserve its raw bytes unmodified.
7. WHEN all Field_Descriptors are parsed, THE DBF_Parser SHALL verify that the declared record count multiplied by the declared record size plus the header size equals or is less than the total file size; IF the computed size exceeds the actual file size THEN THE DBF_Parser SHALL reject the file with a truncated-file error.
8. WHEN parsing completes without a fatal error, THE DBF_Parser SHALL produce a Validation_Report containing: version byte value, total field count, total record count, list of any field-level warnings, and a status of PASS if no fatal errors were encountered or FAIL if any fatal error was encountered during parsing.
9. IF a fatal parse error occurs at any stage, THEN THE DBF_Parser SHALL display an error message inline in the upload area within 2 seconds of the error being detected, and SHALL NOT proceed to schema inspection.
10. THE DBF_Parser SHALL display a notice inline with the upload control stating that only dBase III (0x03) and dBase IV (0x04) files with field types C, N, D, L, and M are supported.

---

### Requirement 2: Synthetic Data Set Generation

**User Story:** As a demo user, I want the application to provide ready-made synthetic DBF files covering products, suppliers, purchases, payments, and supplier-credit records, so that I can explore the full workflow without needing real legacy data.

#### Acceptance Criteria

1. THE Application SHALL include at least five pre-generated synthetic DBF files: `products.dbf`, `suppliers.dbf`, `purchases.dbf`, `payments.dbf`, and `supplier_credits.dbf`, each containing no fewer than 20 and no more than 500 synthetic records.
2. THE Synthetic_Data SHALL contain only fabricated names, identifiers, quantities, and monetary amounts; THE Application SHALL contain no real customer names, real supplier names, real financial figures, or real personally identifiable information.
3. THE Application SHALL provide a "Load Sample Data" control on the data-loading screen that, when activated, submits the bundled synthetic DBF files through the same parsing, validation, and error-handling pipeline as a manually uploaded file, without requiring the user to locate or select files manually.
4. THE Synthetic_Data monetary fields SHALL store values as integers representing the minor unit of the base currency (defined as 1/100 of the base currency unit, e.g., cents for USD), so that a value of $12.50 is stored as 1250; this denomination SHALL apply uniformly to all monetary fields across all five synthetic files.
5. THE Application SHALL make the synthetic schema reference accessible from the data-loading screen via a persistently visible panel or a clearly labeled control, listing each file's purpose, field names, field types, and the monetary minor-unit denomination used.

---

### Requirement 3: Legacy Schema Inspection

**User Story:** As a data analyst, I want to inspect every field and inferred relationship in the uploaded DBF file, so that I fully understand the legacy data structure before proposing a migration.

#### Acceptance Criteria

1. WHEN a DBF file passes validation, THE Schema_Inspector SHALL extract and display: file name, version string, last-update date, record count, record size in bytes, and the complete list of Field_Descriptors with name, type code, length, and decimal count.
2. WHEN two or more DBF files are simultaneously loaded, THE Schema_Inspector SHALL infer candidate foreign-key relationships by detecting fields whose names match the pattern `<TableName>_ID` or `<TableName>NO` (case-insensitive) across those files, and SHALL display each inferred relationship as a directed edge in the schema diagram labelled with the source field name, the target table name, and the matched target field name.
3. WHEN only a single DBF file is loaded, THE Schema_Inspector SHALL display the schema diagram for that file without relationship edges and SHALL display a static notice within the schema diagram area stating that multi-file relationship inference requires loading additional files.
4. IF a loaded DBF file contains one or more numeric Field_Descriptors with a decimal count greater than zero, THEN THE Schema_Inspector SHALL flag each such field in the field list with a "floating-point candidate" indicator and SHALL display a recommendation to convert flagged fields to Minor_Unit integers in the mapping step.
5. IF a loaded DBF file contains one or more fields whose names contain any of the substrings PRICE, AMOUNT, BALANCE, CREDIT, or PAYMENT (case-insensitive), THEN THE Schema_Inspector SHALL annotate each such field in the inspection panel with a "monetary field" indicator.
6. THE Schema_Inspector SHALL render the field list in a panel using `role="grid"` and the schema diagram using `role="img"` with an `aria-label` describing the diagram content, and both panels SHALL be scrollable and keyboard-navigable using standard arrow-key and Tab-key interactions.

---

### Requirement 4: Schema Mapping Proposal

**User Story:** As a migration engineer, I want the system to propose a modern relational schema mapping for each legacy field, with AI-assisted recommendations and a transparent deterministic fallback, so that I can review and adjust the mapping before committing.

#### Acceptance Criteria

1. WHEN schema inspection completes, THE Mapping_Engine SHALL produce a candidate mapping for every Field_Descriptor, proposing a modern field name in camelCase, a target data type (one of: string, integer, decimal, boolean, date, or null for memo stubs), and a nullable flag.
2. WHERE the AI_Recommender is available (the local Ollama endpoint responds within 5 seconds with a parseable mapping recommendation), THE Mapping_Engine SHALL use the AI_Recommender's suggestion as the proposed mapping for each Field_Descriptor and SHALL label each AI-sourced suggestion with an "AI-assisted" badge in the UI.
3. IF the AI_Recommender is unavailable, times out after 5 seconds, returns an unparseable response, or returns no suggestion for a given Field_Descriptor, THEN THE Mapping_Engine SHALL apply a deterministic rule-based mapping for each affected Field_Descriptor (C→string, N with decimal=0→integer, N with decimal>0→decimal, D→date, L→boolean, M→null) and SHALL label each such suggestion with a "Deterministic" badge in the UI.
4. THE Mapping_Engine SHALL never present a deterministic mapping as AI-generated inference; each mapping SHALL carry an explicit provenance label ("AI-assisted" or "Deterministic") that is visible as a distinct, non-empty text element adjacent to the mapped field in the UI.
5. IF a Field_Descriptor is flagged as a monetary amount by the Schema_Inspector (a numeric field whose name matches the Schema_Inspector's monetary rules), THEN THE Mapping_Engine SHALL apply the following rules and SHALL NOT assume any currency multiplier:
   - (a) **Minor units preserved.** WHERE the field's Monetary_Denomination is `minor-units` (including every monetary field of the bundled synthetic files), THE Mapping_Engine SHALL propose target type integer and SHALL preserve each stored value exactly; it SHALL NOT multiply, divide, round, or otherwise rescale the value, and the transformation note SHALL state that the value is already in minor units and is preserved unchanged.
   - (b) **Confirmation required.** WHERE the Monetary_Denomination is `unconfirmed` (the default for every imported file that is not an exact match to the bundled synthetic schema), THE Mapping_Engine SHALL block any monetary conversion for the field, SHALL record a blocking issue, and SHALL NOT allow progression past the mapping step until the user explicitly confirms the denomination as `minor-units` or `major-units`.
   - (c) **Confirmed major units.** WHERE the user has explicitly confirmed `major-units`, THE Mapping_Engine MAY propose conversion to integer Minor_Units using exact decimal-string arithmetic (a decimal-point shift by the currency's decimal places, 2 for the default currency), never floating-point arithmetic. The conversion SHALL be permitted only if precision validation shows every value converts exactly, meaning the field declares no more decimal places than the currency's minor-unit exponent.
   - (d) **Blocked transformations.** THE Mapping_Engine SHALL block, and report as an error, any monetary transformation that is unsupported or ambiguous, including: a field declared `minor-units` that has a nonzero decimal count; a `major-units` field with more decimal places than the currency's minor-unit exponent; and any monetary field of an unsupported Field_Descriptor type. A blocked field SHALL NOT be converted, migrated, or presented as a trusted financial value. An unsupported Field_Descriptor type MAY appear in an in-memory mapping proposal (marked as unsupported and excluded), but THE Application SHALL NOT accept it into a persisted migration schema unless a transformation for that type has been explicitly implemented and validated.
   - (e) **Identifiers are not money.** THE Mapping_Engine SHALL NOT treat character identifier fields (for example `CREDIT_ID`) as monetary amounts, even when their names match a monetary keyword; such fields SHALL be shown at most as a name-based hint.
   - (f) **Visible explanation.** FOR each monetary field, THE UI SHALL display, adjacent to the mapping, the actual Monetary_Denomination, the transformation that will be applied (preserve unchanged, exact x100 decimal-string conversion, or blocked), how the denomination was established (synthetic schema match or explicit user confirmation, or "unconfirmed"), and the mapping's provenance label. The recorded denomination-source metadata (`denominationSource`) is delivered with the Mapping Editor and its audit workflow; it is not yet provided by the Mapping Engine core.
   - (g) **Provenance.** A transformation produced by these rules is deterministic and SHALL carry the "Deterministic" provenance label; THE Mapping_Engine SHALL NOT describe it as AI-assisted. An AI_Recommender suggestion SHALL NOT change a monetary field's denomination, conversion rule, or locked target type.
6. WHEN the Mapping_Engine produces mapping proposals, THE Application SHALL render those proposals in an editable table where the user can override the proposed modern field name, target type, nullable flag, and transformation note for each field before proceeding.
7. WHEN the user modifies a mapping field name, THE Mapping_Engine SHALL validate the edited value within 300 milliseconds and SHALL display an inline error message if the proposed field name is empty, contains characters other than letters (a–z, A–Z) or digits (0–9), starts with a digit, or matches another proposed field name in the same table using a case-insensitive comparison.
8. IF the user submits a modified mapping that contains one or more invalid field names, THEN THE Mapping_Engine SHALL prevent progression to the next step and SHALL keep all user edits in the table without discarding them.
9. THE Mapping_Engine SHALL provide an "Explain" entry point (tooltip or modal) for each mapping decision that displays a human-readable description, no longer than 100 words, identifying the legacy field type and the specific rule or AI model reasoning that produced the suggestion.

---

### Requirement 5: Side-by-Side Record Preview

**User Story:** As a migration reviewer, I want to see source records and their transformed counterparts displayed side by side, so that I can verify correctness before approving the migration.

#### Acceptance Criteria

1. WHEN a mapping is confirmed by the user, THE Preview_Panel SHALL render source records (raw legacy values) and transformed records (values after applying the confirmed mapping) in a split-pane layout with synchronized vertical scrolling within 3 seconds, where both panes scroll together when both contain rows at the current scroll position, and the pane with fewer rows stops scrolling independently once its last row is visible.
2. THE Preview_Panel SHALL display a maximum of 100 records per page, SHALL render only the records belonging to the current page, and SHALL provide pagination controls showing the current page number and total page count to navigate through all records.
3. WHEN a monetary field transformation is applied, THE Preview_Panel SHALL display both the raw integer Minor_Unit value and the currency-symbol-prefixed decimal amount derived from the mapping's configured currency locale (e.g., "1250 → $12.50" for USD) in the transformed column. This is display-only formatting of an existing Minor_Unit integer (the integer is divided by the currency's minor-unit factor for presentation only); it is not a conversion, multiplication, or change to the stored value.
4. IF any transformation in a displayed row produced a null value from a non-null source value, THEN THE Preview_Panel SHALL highlight that row using a colour meeting WCAG 2.1 AA contrast requirements against the default row background and SHALL annotate each affected cell with an ARIA `role="alert"` attribute; rows where the source value was already null SHALL NOT be highlighted.
5. WHEN the user activates the null-filter control, THE Preview_Panel SHALL restrict the displayed records to only rows where at least one transformation produced a null value from a non-null source value, SHALL update the pagination controls to reflect the filtered record count, and SHALL deactivate the filter and restore the full record set when the user deactivates the null-filter control.
6. THE Preview_Panel SHALL be navigable using Tab to move focus between the source pane, transformed pane, pagination controls, and null-filter control; Arrow keys to move between rows within a focused pane; and Enter or Space to activate pagination and filter controls; and SHALL meet WCAG 2.1 AA colour-contrast requirements (minimum 4.5:1 ratio for normal text, 3:1 for large text) for all text, backgrounds, and highlight colours.

---

### Requirement 6: Reconciliation

**User Story:** As an auditor, I want the system to reconcile record counts, inventory quantities, and supplier outstanding balances across the imported tables before I approve any migration, so that I can confirm data integrity.

#### Acceptance Criteria

1. WHEN the user advances to the reconciliation step, THE Reconciliation_Engine SHALL compute and display: total record count per imported file, sum of all quantity fields in `products.dbf`, sum of all purchase amounts in `purchases.dbf`, sum of all payment amounts in `payments.dbf`, sum of all supplier-credit amounts in `supplier_credits.dbf`, and the derived outstanding balance per supplier.
2. THE Reconciliation_Engine SHALL compute all monetary sums exclusively as integer arithmetic on Minor_Unit values.
3. THE Reconciliation_Engine SHALL not use floating-point arithmetic for any financial computation.
4. THE Reconciliation_Engine SHALL compute outstanding supplier balance per supplier as: total purchase amounts minus total payment amounts minus total supplier-credit amounts, where supplier identity is determined by matching the supplier identifier field that is common across `purchases.dbf`, `payments.dbf`, and `supplier_credits.dbf`.
5. IF any derived supplier balance is negative, THEN THE Reconciliation_Engine SHALL flag that supplier's row in the reconciliation table with a distinct visual warning marker (such as a colour change or icon) and SHALL display an inline explanation that a negative balance indicates a credit surplus.
6. WHEN reconciliation computation completes, THE Reconciliation_Engine SHALL produce a JSON reconciliation report containing all computed totals, per-supplier balances, and any warnings, and SHALL make the report available for download by the user.
7. THE Reconciliation_Engine SHALL display all monetary totals in the UI in both Minor_Unit integer form and human-readable formatted form, where human-readable form uses two decimal places, a thousands separator, and the currency symbol defined in the migration configuration.
8. WHILE the user has not checked the "I have reviewed the reconciliation" checkbox, THE Application SHALL keep the Approval_Gate disabled and non-interactive.
9. WHEN the user checks the "I have reviewed the reconciliation" checkbox, THE Application SHALL activate the Approval_Gate.

---

### Requirement 7: Approval Gate and Commit to Demo Store

**User Story:** As a compliance officer, I want to explicitly approve migrated data before it is written to any storage, so that no data is committed without my informed consent.

#### Acceptance Criteria

1. WHEN the user has acknowledged the reconciliation summary, THE Approval_Gate SHALL display a final confirmation dialog summarising: source file name(s), total record counts (accepted and rejected), reconciliation status ("Passed", "Passed with Warnings", or "Failed"), mapping provenance ("AI-assisted" or "Deterministic") per mapped field group, and the target Demo_Store location.
2. IF the text entered in the confirmation input exactly matches the phrase "APPROVE MIGRATION" (case-sensitive), THEN THE Approval_Gate SHALL enable the "Commit" button; IF the entered text does not exactly match "APPROVE MIGRATION", THEN THE Approval_Gate SHALL keep the "Commit" button disabled.
3. WHEN the user clicks "Commit", THE Application SHALL write all transformed records and the reconciliation report to the Demo_Store (IndexedDB) in a single atomic transaction; IF the transaction fails, THEN THE Application SHALL display an error message indicating the failure reason within the confirmation dialog and SHALL NOT leave partial data in the Demo_Store.
4. WHEN a commit succeeds, THE Application SHALL display a success confirmation showing the number of records written per table and the Demo_Store entry identifier.
5. THE Approval_Gate SHALL be rendered in a modal dialog with `role="dialog"`, `aria-modal="true"`, and focus trapped within the dialog until the user either commits or cancels.
6. WHEN the user clicks "Cancel" in the Approval_Gate dialog, THE Application SHALL close the dialog and return the user to the reconciliation summary view without writing any data to the Demo_Store.
7. WHEN the user clicks "Commit", THE Application SHALL append an entry to the session-local audit log containing the timestamp, source file hash, and outcome ("success" or "failure"); THE Application SHALL display all audit log entries in the "Audit Trail" panel, which SHALL be visible at all times on the main application view.

---

### Requirement 8: Duplicate Import Prevention and Replay Support

**User Story:** As a data engineer, I want the system to prevent accidentally importing the same file twice and to allow replaying a previous approved import, so that the Demo_Store remains consistent and experiments are reproducible.

#### Acceptance Criteria

1. WHEN a file is uploaded, THE Import_Registry SHALL compute a SHA-256 hash of the file's binary content and SHALL check that hash against Import_Registry entries whose stored outcome is "success".
2. IF the computed hash matches an existing Import_Registry entry with outcome "success", THEN THE Application SHALL display a duplicate-import warning that identifies the original import date and source file name, and SHALL require the user to click a clearly labeled "Override Duplicate" button or a "Cancel" button before any further processing occurs.
3. THE Import_Registry SHALL persist across browser sessions using localStorage, keyed by the SHA-256 file hash, with the following metadata fields per entry: import date (ISO 8601 timestamp), source file name, record count (integer ≥ 0), outcome (one of: "success", "failed", or "cancelled"), the mapping decisions applied during the import, and the parsed records produced during the import.
4. THE Replay_Manager SHALL provide a "Replay" action for each Import_Registry entry with outcome "success" that re-runs the transform and commit pipeline using the mapping decisions and parsed records stored in that entry, without requiring the user to re-upload the original file.
5. WHEN a replay is initiated, THE Application SHALL clear all Demo_Store entity-type tables that were targeted by the original import's mapping decisions before writing the replayed records, to ensure idempotent replay behaviour.
6. THE Replay_Manager SHALL display the replay result with the same reconciliation summary and success confirmation as a first-time import.

---

### Requirement 9: Validation Failure Reporting

**User Story:** As a data quality engineer, I want all validation failures to be recorded and surfaced clearly, so that I can identify and fix data quality issues in the source files.

#### Acceptance Criteria

1. THE DBF_Parser SHALL record every validation finding (error, warning, or informational note) in the Validation_Report with: a severity level (ERROR, WARNING, INFO), a non-empty text message describing the issue, the byte offset or field index where the issue was detected, and the affected field name if applicable.
2. WHEN parsing completes, THE Application SHALL display the Validation_Report in a collapsible panel with findings grouped by severity, with ERROR findings expanded by default.
3. IF the Validation_Report contains one or more ERROR findings, THEN THE Application SHALL disable the navigation control that advances to schema inspection and SHALL display an instruction to the user to resolve all ERROR findings before proceeding.
4. THE Application SHALL allow the user to download the Validation_Report as a JSON file containing all findings, each with severity level, message text, byte offset or field index, and affected field name where applicable.
5. IF the Validation_Report contains one or more WARNING findings and zero ERROR findings, THEN THE Application SHALL enable progression to schema inspection and SHALL display a persistent banner showing the total WARNING count on every subsequent workflow step until the workflow is complete or restarted.

---

### Requirement 10: Verification Evidence Bundle

**User Story:** As a Kiroween judge, I want to download a complete, self-contained verification bundle after a successful import, so that I can independently verify the migration's correctness and integrity.

#### Acceptance Criteria

1. WHEN an import commit succeeds, THE Application SHALL make a "Download Verification Bundle" button available for the remainder of the browser session and SHALL produce, upon click, a ZIP archive containing: the Validation_Report JSON, the field-mapping decisions JSON, the Reconciliation_Engine JSON report, a per-record transformation log CSV with columns (record_id, source_value, target_value, transformation_rule, status), and a SHA-256 checksum manifest file named `checksums.sha256` covering all other bundle files.
2. WHEN the ZIP archive is created, THE Application SHALL have already computed the SHA-256 checksum of each bundle file client-side and embedded all checksums in the manifest in the format `<sha256hex>  <filename>` (two spaces between hash and filename, one entry per line) prior to adding the manifest to the archive.
3. THE Verification_Bundle ZIP filename SHALL follow the pattern `launchforge-verification-<YYYYMMDD>-<import-hash-prefix8>.zip`, where `<YYYYMMDD>` is the UTC date of the import commit and `<import-hash-prefix8>` is the first 8 hexadecimal characters of the SHA-256 hash of the import commit identifier.
4. THE Verification_Bundle SHALL include a human-readable `README.txt` explaining each included file, the reconciliation formulas used, and instructions for independently verifying the checksums using a standard `sha256sum -c checksums.sha256` command.
5. THE Application SHALL generate the ZIP archive entirely client-side using a browser-compatible ZIP library (e.g., fflate or JSZip) without transmitting any data to a remote server.

---

### Requirement 11: Security and Data Isolation

**User Story:** As a security reviewer, I want assurance that the application never transmits source data externally, never overwrites source files, and never accesses systems outside its declared scope, so that I can trust the application with sensitive demo data.

#### Acceptance Criteria

1. THE Application SHALL perform all file reading, parsing, transformation, and Demo_Store persistence operations entirely within the browser process without issuing any outbound network request that carries uploaded file content, field values, or record data.
2. THE Application SHALL make no outbound network requests to any origin other than `'self'` and the single configured AI_Recommender localhost origin during any parse, inspect, map, preview, reconcile, or commit operation.
3. WHEN the AI_Recommender is queried, THE Application SHALL transmit a payload containing only field names, field types, and field lengths, and SHALL exclude all record values, sample values, row counts, and field cardinality data from that payload.
4. THE Application SHALL document the data minimisation policy described in Criterion 3 in the in-app help panel.
5. THE Application SHALL enforce a Content Security Policy header that disallows inline scripts, disallows `eval`, and restricts `connect-src` to `'self'` and the single explicitly configured AI_Recommender localhost origin.
6. THE Application SHALL never write to the filesystem; all persistence SHALL use the Demo_Store (IndexedDB) and Import_Registry (localStorage) in the user's browser only.
7. THE Application SHALL display a "No data leaves your browser" notice as a persistently visible element on the upload screen and as a dedicated section in the in-app help panel, such that the notice remains present without user interaction throughout the upload workflow.
8. THE Application SHALL include an automated integration test that verifies, across a full parse-inspect-map-preview-reconcile-commit workflow, that no `fetch` or `XMLHttpRequest` call is issued whose URL, query string, or body contains any value originating from a parsed record field.

---

### Requirement 12: Automated Integrity and Security Tests

**User Story:** As a CI engineer, I want a comprehensive automated test suite covering parsing correctness, reconciliation arithmetic, duplicate detection, and security invariants, so that regressions are caught before release.

#### Acceptance Criteria

1. THE Application SHALL include a Vitest test suite (single-run mode via `vitest --run`) with property-based tests using fast-check running a minimum of 100 samples per property, covering: DBF_Parser round-trip fidelity (FOR ALL well-formed synthetic DBF byte sequences conforming to dBASE III+ format — version byte `0x03`, header length ≥ 32 bytes, field count between 1 and 128 inclusive, and record count between 1 and 10,000 inclusive — parsing then re-serialising SHALL produce a byte-for-byte identical result), Reconciliation_Engine integer arithmetic (FOR ALL sets of purchase, payment, and credit amounts in Minor_Units, the computed outstanding balance SHALL equal purchases minus payments minus credits), and Import_Registry hash stability (FOR ALL file contents, the SHA-256 hash SHALL remain identical across repeated computations).
2. THE Application SHALL include unit tests covering: rejection of unsupported DBF version bytes, rejection of truncated files, Mapping_Engine deterministic fallback for each of the Character (`C`), Numeric (`N`), Float (`F`), Date (`D`), Logical (`L`), and Memo (`M`) DBF field type bytes, and Approval_Gate confirmation-phrase validation.
3. THE Application SHALL include an integration test that exercises the full end-to-end pipeline (upload synthetic file → validate → inspect → map → preview → reconcile → approve → commit → download bundle) using the bundled synthetic data files, asserting that the exact record count persisted in the Demo_Store equals the source file record count.
4. THE Application test suite SHALL complete within 60 seconds when executed on a machine running Node.js current LTS version with at least 2 CPU cores and 4 GB RAM.
5. WHEN the automated test suite runs, THE Application SHALL assert that FOR ALL bundled synthetic DBF files, the DBF_Parser returns a result with neither `status: "error"` nor a thrown exception; warnings and informational results SHALL NOT constitute a failure of this assertion.

---

### Requirement 13: Responsive and Accessible UI

**User Story:** As a Kiroween judge using a range of devices, I want a responsive, accessible interface that guides me through the migration workflow step by step, so that I can evaluate the application without needing specialist knowledge.

#### Acceptance Criteria

1. THE Application SHALL implement a linear, step-based workflow navigation (Upload → Validate → Inspect → Map → Preview → Reconcile → Approve → Success) with a persistent step indicator that visually distinguishes three states: the current step (highlighted), completed steps (marked with a checkmark or equivalent completed indicator), and future steps (rendered as non-interactive and non-clickable until the preceding step is complete).
2. THE Application SHALL be fully operable on viewport widths from 375 px to 1920 px without horizontal scrolling or loss of functionality.
3. THE Application SHALL meet WCAG 2.1 Level AA accessibility requirements, including: minimum 4.5:1 contrast ratio for normal text, minimum 3:1 for large text, all interactive controls reachable and operable via Tab, Shift+Tab, Enter, Space, and Arrow keys as appropriate to the control type, and all non-decorative images and icons labelled with descriptive `aria-label` or `alt` attributes.
4. THE Application SHALL provide inline contextual help text at each workflow step containing at minimum: one sentence describing the purpose of the step and one sentence describing the action the user must take to proceed.
5. THE Application SHALL display a persistent top-of-page application title ("LaunchForge AI — Legacy Revival Studio") and a subtitle identifying the Kiroween 2026 Resurrection category.
6. IF a workflow step produces one or more errors, THEN THE Application SHALL move keyboard focus to the first error message element in document order and SHALL announce the error via an ARIA live region with `aria-live="assertive"`.
7. WHEN a workflow step completes successfully and the Application advances to the next step, THE Application SHALL move keyboard focus to the heading or first focusable element of the newly active step.
