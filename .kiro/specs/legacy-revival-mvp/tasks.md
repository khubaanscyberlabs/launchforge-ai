# Implementation Tasks

## Overview
This document outlines the implementation tasks for LaunchForge AI — Legacy Revival Studio, organized into dependency-aware work units. Tasks are prioritized to deliver a vertical slice first, then build out remaining functionality while maintaining critical invariants.

## Critical Invariants (Must be maintained throughout implementation)
1. No raw source records sent to external AI providers
2. Financial amounts use integer minor units only
3. Source records remain immutable
4. No migration writes without explicit user approval
5. No authoritative import history in localStorage (only in IndexedDB)
6. No destructive replay outside atomic transactions
7. No claims of unsupported DBF format compatibility
8. All critical operations have observable test outcomes

## Phase 1: Foundation and Core Parsing (MVP Vertical Slice)

### Task 1.1: Project Setup and Tooling
**Dependencies:** None
**Priority:** High
**Acceptance Criteria:**
- [ ] Initialize React + TypeScript + Vite project with TypeScript strict mode enabled
- [ ] Configure Tailwind CSS 4 for styling
- [ ] Set up ESLint and Prettier with TypeScript support
- [ ] Configure Vite for production builds with SWC compiler
- [ ] Set up Vitest with Testing Library and fast-check for property-based testing
- [ ] Configure path aliases (`@/`, `@/components/`, `@/utils/`)
- [ ] Create basic project structure (components, hooks, stores, services, types)
- [ ] Set up import alias resolution in tsconfig.json

**References:** Requirements 13.1-13.7, Design - Technology Stack

### Task 1.2: Core DBF Parser Implementation
**Dependencies:** Task 1.1
**Priority:** High
**Acceptance Criteria:**
- [ ] Implement `DBFParser` interface with TypeScript types from Design doc
- [ ] Create `parseFile()` method that reads File object via FileReader API
- [ ] Implement version validation (accept only 0x03 and 0x04)
- [ ] Implement field type validation (accept only C, N, D, L, M)
- [ ] Create `DBFHeader` extraction with proper endian handling
- [ ] Implement `FieldDescriptor` extraction from 32-byte structures
- [ ] Create record extraction using header recordSize and recordCount
- [ ] Add file structure validation (check for truncation)
- [ ] Generate `ValidationReport` with severity levels (ERROR, WARNING, INFO)
- [ ] Implement Web Worker support for files > 1MB

**References:** Requirements 1.1-1.10, Design - DBF Parser Component

### Task 1.3: File Upload and Validation UI
**Dependencies:** Task 1.1, Task 1.2
**Priority:** High
**Acceptance Criteria:**
- [ ] Create drag-and-drop file upload component with file size limits (1 byte - 50MB)
- [ ] Implement file type restriction to `.dbf` and `.DBF` extensions
- [ ] Create validation feedback display showing version byte, field count, record count
- [ ] Display error messages inline within 2 seconds for fatal errors
- [ ] Show "No data leaves your browser" notice persistently
- [ ] Add "Load Sample Data" button for synthetic files
- [ ] Implement accessibility features (keyboard navigation, ARIA labels)
- [ ] Add file size validation and rejection with clear error messages

**References:** Requirements 1.1-1.10, 13.1-13.7

### Task 1.4: Synthetic Data Generation
**Dependencies:** Task 1.2
**Priority:** High
**Acceptance Criteria:**
- [ ] Generate 5 synthetic DBF files: products, suppliers, purchases, payments, supplier_credits
- [ ] Each file contains 20-500 synthetic records with no real data
- [ ] All monetary fields use integer minor units (e.g., $12.50 = 1250)
- [ ] Files conform to dBase III format (version 0x03)
- [ ] Include proper field descriptors for each table schema
- [ ] Create bundle loading mechanism that simulates file upload
- [ ] Document schema reference with field names/types and monetary unit information

**References:** Requirements 2.1-2.5, Design - Synthetic Data Files

### Task 1.5: Schema Inspector Component
**Dependencies:** Task 1.2, Task 1.3
**Priority:** High
**Acceptance Criteria:**
- [ ] Implement `SchemaInspector` interface from Design doc
- [ ] Create field list display showing name, type code, length, decimal count
- [ ] Add file metadata display (version, last-update, record count, record size)
- [ ] Implement monetary field detection (case-insensitive substring matching for PRICE, AMOUNT, BALANCE, CREDIT, PAYMENT)
- [ ] Implement floating-point candidate detection (numeric fields with decimalCount > 0)
- [ ] Create relationship inference for ≥2 files (pattern matching for `_ID` and `NO` suffixes)
- [ ] Add accessibility features: `role="grid"` for field list, `role="img"` with aria-label for diagram
- [ ] Create schema diagram visualization (simplified version for MVP)

**References:** Requirements 3.1-3.6, Design - Schema Inspector Component

## Phase 2: Mapping and Preview

### Task 2.1: Mapping Engine Core
**Dependencies:** Task 1.5
**Priority:** High
**Acceptance Criteria:**
- [ ] Implement `MappingEngine` interface from Design doc
- [ ] Create deterministic mapping rules: C→string, N(decimal=0)→integer, N(decimal>0)→decimal, D→date, L→boolean, M→null
- [ ] Add monetary field handling per Requirement 4.5: values already in integer minor units are preserved without scaling (no automatic ×100)
- [ ] Block monetary conversion until the denomination (`minor-units` or `major-units`) is explicitly confirmed; unknown imported files default to `unconfirmed`
- [ ] Allow confirmed major-unit values only exact decimal-string conversion to integer minor units with precision validation; block unsupported or ambiguous monetary transformations and never treat identifier fields as money
- [ ] Implement field name validation (camelCase, no leading digits, unique within table)
- [ ] Create mapping explanation system (≤100 words per field)
- [ ] Add provenance labeling system ("AI-assisted" vs "Deterministic")
- [ ] Implement validation with 300ms debouncing for user edits

**References:** Requirements 4.1-4.9, Design - Mapping Engine Component

### Task 2.2: AI Recommender Integration (Optional)
**Dependencies:** Task 2.1
**Priority:** Medium
**Acceptance Criteria:**
- [ ] Implement `AIRecommender` interface with 5-second timeout
- [ ] Create data-minimized payload (field names, types, lengths only - no record values)
- [ ] Add local Ollama endpoint configuration (localhost:11434)
- [ ] Implement fallback to deterministic mapping on timeout/unavailability
- [ ] Add "AI-assisted" badge display in UI for AI-sourced mappings
- [ ] Create help documentation explaining data minimization policy
- [ ] Add Content Security Policy configuration for localhost AI endpoint

**References:** Requirements 4.2-4.3, 11.3-11.4, Design - AI Recommender

### Task 2.3: Mapping UI and Editor
**Dependencies:** Task 2.1
**Priority:** High
**Acceptance Criteria:**
- [ ] Create editable mapping table with columns: legacy field, modern name, target type, nullable, provenance, transformation note
- [ ] Implement inline validation for user-edited field names
- [ ] Add "Explain" tooltip/modal for each mapping decision
- [ ] Create provenance badge display ("AI-assisted" vs "Deterministic")
- [ ] Implement transformation note editing for monetary fields
- [ ] Add monetary denomination confirmation control that records `denominationSource` (`user-confirmed`, or `synthetic-schema-match`) for audit, and displays denomination, transformation and provenance per Requirement 4.5(f)
- [ ] Add accessibility features (keyboard navigation, screen reader support)
- [ ] Create step navigation preventing progression with invalid field names

**References:** Requirements 4.6-4.9, 13.1-13.7

### Task 2.4: Preview Panel Component
**Dependencies:** Task 2.3
**Priority:** High
**Acceptance Criteria:**
- [ ] Implement `PreviewPanel` interface from Design doc
- [ ] Create split-pane layout with synchronized vertical scrolling
- [ ] Add pagination (100 records per page maximum)
- [ ] Implement monetary value formatting (e.g., "1250 → $12.50"); this is display-only formatting of existing minor units, not a conversion or multiplication
- [ ] Create null-transformation highlighting (WCAG 2.1 AA contrast compliant)
- [ ] Add null-filter control to show only rows with null transformations
- [ ] Implement keyboard navigation (Tab between panes, arrow keys between rows)
- [ ] Ensure rendering completes within 3 seconds after mapping confirmation

**References:** Requirements 5.1-5.6, Design - Preview Panel Component

## Phase 3: Reconciliation and Approval

### Task 3.1: Reconciliation Engine
**Dependencies:** Task 2.4
**Priority:** High
**Acceptance Criteria:**
- [ ] Implement `ReconciliationEngine` interface from Design doc
- [ ] Create integer-only arithmetic utilities (no floating-point for financial calculations)
- [ ] Implement supplier balance calculation: purchases - payments - credits (integer minor units)
- [ ] Add negative balance detection with visual warnings
- [ ] Create JSON reconciliation report generation
- [ ] Implement dual display (minor unit integers + formatted currency)
- [ ] Add "I have reviewed the reconciliation" checkbox requirement
- [ ] Create inventory total calculations (sum of quantity fields)

**References:** Requirements 6.1-6.9, Design - Reconciliation Engine Component

### Task 3.2: Approval Gate Component
**Dependencies:** Task 3.1
**Priority:** High
**Acceptance Criteria:**
- [ ] Implement `ApprovalGate` interface from Design doc
- [ ] Create confirmation dialog with migration summary
- [ ] Add exact phrase validation ("APPROVE MIGRATION" case-sensitive)
- [ ] Implement atomic IndexedDB transaction for all-or-nothing commit
- [ ] Create audit logging system with session-local audit trail
- [ ] Add modal dialog with focus trapping (`role="dialog"`, `aria-modal="true"`)
- [ ] Implement cancel handling (return to reconciliation without write)
- [ ] Create success confirmation display after commit

**References:** Requirements 7.1-7.7, Design - Approval Gate Component

### Task 3.3: IndexedDB Storage Layer
**Dependencies:** Task 3.2
**Priority:** High
**Acceptance Criteria:**
- [ ] Set up IndexedDB schema for all entity types from Design doc
- [ ] Implement `Demo_Store` interface for migrated data storage
- [ ] Create atomic transaction wrapper for multi-table writes
- [ ] Implement `Import_Registry` in IndexedDB (not localStorage) for authoritative import history
- [ ] Add schema versioning and migration support
- [ ] Create data access layer with proper TypeScript types
- [ ] Implement error handling and rollback for failed transactions
- [ ] Add browser storage quota monitoring

**References:** Requirements 7.3, 8.3, Design - Data Storage Layer, Import Registry

## Phase 4: Advanced Features

### Task 4.1: Duplicate Import Prevention
**Dependencies:** Task 3.3
**Priority:** Medium
**Acceptance Criteria:**
- [ ] Implement SHA-256 file hash computation client-side
- [ ] Create duplicate check against Import_Registry entries with outcome "success"
- [ ] Add duplicate-import warning with original import date and filename
- [ ] Implement "Override Duplicate" and "Cancel" options
- [ ] Add import registry metadata storage (import date, filename, record count, outcome, mapping decisions)
- [ ] Create registry persistence across browser sessions using IndexedDB

**References:** Requirements 8.1-8.3, Design - Import Registry

### Task 4.2: Replay Manager
**Dependencies:** Task 4.1
**Priority:** Medium
**Acceptance Criteria:**
- [ ] Implement `ReplayManager` interface from Design doc
- [ ] Create replay execution using stored mapping decisions and parsed records
- [ ] Add idempotent replay behavior (clear target tables before replay)
- [ ] Implement replay result display matching original import confirmation
- [ ] Add replay action for each successful Import_Registry entry
- [ ] Create UI for browsing and selecting imports to replay

**References:** Requirements 8.4-8.6, Design - Replay Manager

### Task 4.3: Verification Bundle Generator
**Dependencies:** Task 3.2
**Priority:** Medium
**Acceptance Criteria:**
- [ ] Implement `VerificationBundle` interface from Design doc
- [ ] Create ZIP archive generation client-side (using fflate/JSZip)
- [ ] Implement SHA-256 checksum computation for all bundle files
- [ ] Create GNU sha256sum-compatible manifest file
- [ ] Generate bundle contents: validation report, mapping decisions, reconciliation report, transformation log CSV, README
- [ ] Implement filename pattern: `launchforge-verification-YYYYMMDD-<hash8>.zip`
- [ ] Add "Download Verification Bundle" button available after successful commit
- [ ] Create human-readable README with verification instructions

**References:** Requirements 10.1-10.5, Design - Verification Bundle Generator

### Task 4.4: Validation Failure Reporting
**Dependencies:** Task 1.2
**Priority:** Medium
**Acceptance Criteria:**
- [ ] Enhance ValidationReport with severity levels, messages, byte offsets, field indices
- [ ] Create collapsible panel for validation findings grouped by severity
- [ ] Implement ERROR findings expanded by default
- [ ] Add navigation blocking when ERROR findings exist
- [ ] Create JSON download for ValidationReport
- [ ] Implement persistent warning banner across workflow steps
- [ ] Add validation report display in verification bundle

**References:** Requirements 9.1-9.5

## Phase 5: Security, Testing, and Polish

### Task 5.1: Security Implementation
**Dependencies:** Task 1.1, Task 2.2
**Priority:** High
**Acceptance Criteria:**
- [ ] Implement Content Security Policy header restricting connect-src to 'self' and localhost AI
- [ ] Add "No data leaves your browser" notice in upload screen and help panel
- [ ] Create integration test verifying no record data transmitted externally
- [ ] Implement data minimization for AI payloads (field metadata only)
- [ ] Add security documentation in help panel
- [ ] Create security review checklist for final verification

**References:** Requirements 11.1-11.8, Design - Security and Data Isolation

### Task 5.2: Automated Test Suite
**Dependencies:** All previous tasks
**Priority:** High
**Acceptance Criteria:**
- [ ] Create property-based tests with fast-check (100 samples minimum):
  - DBF parser round-trip fidelity test
  - Reconciliation engine integer arithmetic test
  - Import registry hash stability test
- [ ] Implement unit tests:
  - DBF version byte rejection
  - Truncated file rejection
  - Mapping engine deterministic fallback for all field types
  - Approval gate confirmation phrase validation
- [ ] Create integration test exercising full end-to-end pipeline with synthetic data
- [ ] Add test for bundled synthetic DBF file parsing (no errors, warnings allowed)
- [ ] Ensure test suite completes within 60 seconds on standard hardware

**References:** Requirements 12.1-12.5, Design - Automated Integrity and Security Tests

### Task 5.3: Accessibility and Responsive UI
**Dependencies:** All UI tasks
**Priority:** High
**Acceptance Criteria:**
- [ ] Implement linear step-based workflow navigation with visual indicators
- [ ] Ensure full operability at viewport widths 375px to 1920px
- [ ] Meet WCAG 2.1 AA requirements:
  - 4.5:1 contrast ratio for normal text
  - 3:1 for large text
  - Keyboard navigation (Tab, Shift+Tab, Enter, Space, Arrow keys)
  - Descriptive ARIA labels for all images/icons
- [ ] Add inline contextual help text at each workflow step
- [ ] Implement focus management (move to first error, move to next step heading)
- [ ] Add ARIA live regions for error announcements
- [ ] Create responsive design breakpoints for mobile/tablet/desktop

**References:** Requirements 13.1-13.7, Design - Responsive and Accessible UI

### Task 5.4: Workflow Integration and Polish
**Dependencies:** All previous tasks
**Priority:** High
**Acceptance Criteria:**
- [ ] Integrate all components into 8-step linear workflow:
  1. Upload → 2. Validate → 3. Inspect → 4. Map → 5. Preview → 6. Reconcile → 7. Approve → 8. Success
- [ ] Implement persistent step indicator showing current/completed/future steps
- [ ] Add application title and Kiroween 2026 Resurrection subtitle
- [ ] Create session state management (Zustand store)
- [ ] Implement error handling and recovery throughout workflow
- [ ] Add loading states and progress indicators
- [ ] Create help system with contextual documentation
- [ ] Implement session persistence for in-progress migrations

**References:** Requirements 13.1-13.7, Design - Workflow Navigation

## Phase 6: Kiro Integration and Optimization

### Task 6.1: Kiro-Assisted Development Evidence
**Dependencies:** All previous tasks
**Priority:** Low
**Acceptance Criteria:**
- [ ] Create `.kiro/steering/` configuration for future Kiro guidance
- [ ] Add targeted hooks for test automation and code review
- [ ] Implement meaningful TODO comments for future Kiro-assisted improvements
- [ ] Create documentation of Kiro-assisted decisions in development process
- [ ] Add configuration for economical model usage patterns
- [ ] Implement feature flags for optional AI components to control costs

**References:** Kiro Hackathon Requirements

### Task 6.2: Performance Optimization
**Dependencies:** All previous tasks
**Priority:** Low
**Acceptance Criteria:**
- [ ] Implement code splitting for large components
- [ ] Add lazy loading for non-critical UI elements
- [ ] Optimize DBF parsing for large files (50MB)
- [ ] Implement virtual scrolling for large record sets
- [ ] Add memoization for expensive calculations
- [ ] Optimize bundle size with tree shaking
- [ ] Implement service worker for offline capability (stretch goal)

**References:** Design - Performance Considerations

### Task 6.3: Documentation and Deployment
**Dependencies:** All previous tasks
**Priority:** Low
**Acceptance Criteria:**
- [ ] Create comprehensive README with setup instructions
- [ ] Add deployment guides for GitHub Pages, Netlify, Vercel
- [ ] Document browser compatibility (Chrome 90+, Firefox 88+, Safari 14+, Edge 90+)
- [ ] Create user guide explaining all features
- [ ] Add developer documentation for extending the system
- [ ] Create troubleshooting guide for common issues
- [ ] Implement build scripts for production deployment

**References:** Design - Deployment Architecture

## Task Dependencies Graph

```
1.1 → 1.2 → 1.3 → 1.5 → 2.1 → 2.3 → 2.4 → 3.1 → 3.2 → 3.3 → 5.4
1.2 ↗                   ↗
1.4 ↗                   ↗
      2.2 ↗           ↗
                     ↗
          4.1 ↗     ↗
          4.2 ↗     ↗
          4.3 ↗     ↗
          4.4 ↗     ↗
                     ↗
              5.1 ↗ ↗
              5.2 ↗ ↗
              5.3 ↗ ↗
                     ↗
                6.1 ↗
                6.2 ↗
                6.3 ↗
```

## Priority Groups

**Group 1 (MVP Core - Weeks 1-2):**
- Task 1.1: Project Setup and Tooling
- Task 1.2: Core DBF Parser Implementation
- Task 1.3: File Upload and Validation UI
- Task 1.4: Synthetic Data Generation
- Task 1.5: Schema Inspector Component
- Task 2.1: Mapping Engine Core
- Task 2.3: Mapping UI and Editor
- Task 2.4: Preview Panel Component

**Group 2 (Essential Features - Weeks 3-4):**
- Task 3.1: Reconciliation Engine
- Task 3.2: Approval Gate Component
- Task 3.3: IndexedDB Storage Layer
- Task 5.3: Accessibility and Responsive UI
- Task 5.4: Workflow Integration and Polish

**Group 3 (Advanced Features - Weeks 5-6):**
- Task 4.1: Duplicate Import Prevention
- Task 4.3: Verification Bundle Generator
- Task 4.4: Validation Failure Reporting
- Task 5.1: Security Implementation
- Task 5.2: Automated Test Suite

**Group 4 (Optional/Enhancements - Weeks 7-8):**
- Task 2.2: AI Recommender Integration
- Task 4.2: Replay Manager
- Task 6.1: Kiro-Assisted Development Evidence
- Task 6.2: Performance Optimization
- Task 6.3: Documentation and Deployment

## Acceptance Verification Checklist

For each task group completion, verify:

### Group 1 Completion:
- [ ] DBF file upload with validation works end-to-end
- [ ] Synthetic data loads and parses correctly
- [ ] Schema inspection shows field metadata and relationships
- [ ] Mapping engine generates deterministic mappings
- [ ] Preview shows source vs transformed records side-by-side
- [ ] No critical errors in console
- [ ] Basic responsive design works

### Group 2 Completion:
- [ ] Reconciliation computes supplier balances with integer arithmetic
- [ ] Approval gate requires exact phrase "APPROVE MIGRATION"
- [ ] IndexedDB commit works atomically
- [ ] Full 8-step workflow navigable
- [ ] WCAG 2.1 AA accessibility requirements met
- [ ] All UI components keyboard navigable

### Group 3 Completion:
- [ ] Duplicate import detection works with SHA-256 hashing
- [ ] Verification bundle downloads with all required files
- [ ] Validation reporting shows errors/warnings properly
- [ ] Security invariants verified (no data transmission)
- [ ] Test suite passes with property-based tests

### Final Verification:
- [ ] All requirements from requirements.md implemented
- [ ] All critical invariants maintained
- [ ] Performance acceptable (<3s rendering, <60s test suite)
- [ ] Security review passed
- [ ] Accessibility audit passed
- [ ] Cross-browser compatibility verified
- [ ] Kiro-assisted development evidence documented