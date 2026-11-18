# Design Document

## Overview

LaunchForge AI — Legacy Revival Studio is a secure, browser-based legacy data modernization application built for the Kiroween 2026 Resurrection category. The system enables users to ingest synthetic dBase DBF files (products, suppliers, purchases, payments, and supplier-credit records), inspect legacy schema, receive AI-assisted or deterministic schema mapping proposals, preview transformations side-by-side, reconcile financial data using integer minor units, and explicitly approve migration to isolated local demo storage—all without transmitting source data externally.

### Core Value Proposition
- **Local-First Security**: All processing occurs in-browser; no external APIs for data processing
- **AI-Assisted Modernization**: Optional local AI recommendations with transparent deterministic fallback
- **Financial Integrity**: Integer arithmetic for monetary calculations, avoiding floating-point errors
- **Explicit User Control**: No data persistence without explicit confirmation
- **Judge-Friendly Interface**: WCAG 2.1 AA compliant, responsive design for evaluation

### Key Design Decisions
1. **React/TypeScript/Vite Stack**: Modern frontend with type safety and fast builds
2. **Browser-Only Architecture**: No backend required; deployable as static site
3. **IndexedDB**: Single transactional database for migrated records, import runs and authoritative import registry
4. **Web Workers**: Offload DBF parsing for large files (up to 50MB)
5. **Property-Based Testing**: Formal verification of critical algorithms with fast-check
6. **Strict CSP**: Content Security Policy restricts network access to self + local AI endpoint

## Architecture

### High-Level System Architecture
```
┌─────────────────────────────────────────────────────────────┐
│                    User Interface Layer                      │
│  • Workflow Navigation (8-step linear flow)                 │
│  • Upload/Validation Interface                              │
│  • Schema Inspector with Relationship Diagram               │
│  • Mapping Editor with AI/Deterministic Badges              │
│  • Side-by-Side Preview with Pagination                     │
│  • Reconciliation Dashboard                                 │
│  • Approval Gate with Explicit Confirmation                 │
│  • Verification Bundle Generator                            │
└─────────────────────────────────────────────────────────────┘
                               │
┌─────────────────────────────────────────────────────────────┐
│                    Application Services Layer                │
│  • State Management (Zustand)                               │
│  • File Upload & Validation Service                         │
│  • Navigation Controller                                    │
│  • Accessibility Manager                                    │
│  • Error Handling & Recovery                                │
└─────────────────────────────────────────────────────────────┘
                               │
┌─────────────────────────────────────────────────────────────┐
│                    Business Logic Layer                      │
│  • DBF Parser (dBase III/IV, C/N/D/L/M types)              │
│  • Schema Inspector (field analysis, FK inference)          │
│  • Mapping Engine (AI-assisted + deterministic)             │
│  • AI Recommender (local Ollama, 5s timeout)               │
│  • Preview Generator (split-pane, 100 records/page)        │
│  • Reconciliation Engine (integer minor units)              │
│  • Import Registry (SHA-256, IndexedDB transaction)            │
│  • Replay Manager (idempotent replay)                      │
│  • Audit Logger                                            │
└─────────────────────────────────────────────────────────────┘
                               │
┌─────────────────────────────────────────────────────────────┐
│                    Data Storage Layer                        │
│  • Demo_Store (IndexedDB) - migrated data                  │
│  • Import_Registry (IndexedDB) - transactional import history         │
│  • Synthetic Data Files (bundled assets)                   │
│  • Session State (in-memory)                               │
└─────────────────────────────────────────────────────────────┘
```

### Technology Stack
- **Frontend**: React 19, TypeScript 5.8, Vite 6
- **Styling**: Tailwind CSS 4, React Aria Components
- **State Management**: Zustand, React Query
- **Storage**: IndexedDB (via idb) for records and authoritative import history; localStorage only for optional UI preferences
- **File Processing**: Custom DBF parser, Web Workers
- **Testing**: Vitest, fast-check (property-based), Testing Library
- **Build**: SWC compiler, code splitting, tree shaking
- **Accessibility**: WCAG 2.1 AA, ARIA attributes, keyboard navigation

### Deployment Architecture
- **Static Site**: No backend; deploy to GitHub Pages/Netlify/Vercel
- **Browser Requirements**: Chrome 90+, Firefox 88+, Safari 14+, Edge 90+
- **File Size Limits**: 50MB max per DBF file
- **Storage Limits**: Browser quota (typically 50MB-1GB for IndexedDB)
- **AI Integration**: Optional local Ollama endpoint (localhost:11434)

## Components and Interfaces

### 1. DBF Parser Component
**Purpose**: Parse and validate dBase III/IV DBF files entirely in browser

**Interface**:
```typescript
interface DBFParser {
  // Core parsing
  parseFile(file: File): Promise<ParseResult>;

  // Validation
  validateVersion(versionByte: number): boolean; // 0x03 or 0x04 only
  validateFieldType(fieldType: string): boolean; // C, N, D, L, M only
  validateFileStructure(header: DBFHeader, fileSize: number): boolean;

  // Data extraction
  extractHeader(data: ArrayBuffer): DBFHeader;
  extractFieldDescriptors(data: ArrayBuffer, header: DBFHeader): FieldDescriptor[];
  extractRecords(data: ArrayBuffer, header: DBFHeader, descriptors: FieldDescriptor[]): Record[];

  // Reporting
  generateValidationReport(): ValidationReport;
}

interface DBFHeader {
  version: number;
  lastUpdate: Date;
  recordCount: number;
  headerSize: number;
  recordSize: number;
}

interface FieldDescriptor {
  name: string;
  type: 'C' | 'N' | 'D' | 'L' | 'M';
  length: number;
  decimalCount: number;
  byteOffset: number;
}

interface ParseResult {
  success: boolean;
  header?: DBFHeader;
  descriptors?: FieldDescriptor[];
  records?: Record[];
  validationReport: ValidationReport;
  error?: string;
}
```

**Key Properties**:
- Maximum file size: 50MB
- Supported versions: dBase III (0x03), dBase IV (0x04)
- Supported field types: Character (C), Numeric (N), Date (D), Logical (L), Memo stub (M)
- Validation includes: version check, field type validation, file structure integrity
- Error handling: Inline error messages within 2 seconds, no progression on fatal errors

### 2. Schema Inspector Component
**Purpose**: Analyze DBF schema, infer relationships, identify monetary/floating-point fields

**Interface**:
```typescript
interface SchemaInspector {
  // Schema analysis
  analyzeSchema(files: ParsedFile[]): SchemaAnalysis;
  inferRelationships(files: ParsedFile[]): Relationship[];
  identifyMonetaryFields(fields: FieldDescriptor[]): FieldDescriptor[];
  identifyFloatingPointCandidates(fields: FieldDescriptor[]): FieldDescriptor[];

  // UI rendering
  renderFieldList(fields: FieldDescriptor[]): React.ReactElement;
  renderSchemaDiagram(files: ParsedFile[], relationships: Relationship[]): React.ReactElement;
}

interface SchemaAnalysis {
  fileMetadata: FileMetadata[];
  fieldAnalysis: FieldAnalysis[];
  relationshipAnalysis: RelationshipAnalysis;
  monetaryFields: string[]; // Fields with PRICE, AMOUNT, BALANCE, CREDIT, PAYMENT in name
  floatingPointCandidates: string[]; // Numeric fields with decimalCount > 0
}

interface Relationship {
  sourceFile: string;
  sourceField: string;
  targetFile: string;
  targetField: string;
  pattern: '<TableName>_ID' | '<TableName>NO';
  confidence: 'high' | 'medium' | 'low';
}

interface FileMetadata {
  fileName: string;
  version: string;
  lastUpdate: Date;
  recordCount: number;
  recordSize: number;
  fieldCount: number;
}
```

**Key Properties**:
- Relationship inference: Based on field name patterns (`<TableName>_ID`, `<TableName>NO`)
- Monetary field detection: Case-insensitive substring matching (PRICE, AMOUNT, BALANCE, CREDIT, PAYMENT)
- Floating-point detection: Numeric fields with decimalCount > 0
- Accessibility: `role="grid"` for field list, `role="img"` with `aria-label` for diagram
- Multi-file support: Relationship inference requires ≥2 loaded files

### 3. Mapping Engine Component
**Purpose**: Generate modern schema mappings with AI assistance and deterministic fallback

**Interface**:
```typescript
interface MappingEngine {
  // Mapping generation
  generateMappings(fields: FieldDescriptor[], options?: MappingOptions): FieldMapping[];
  applyDeterministicRules(fields: FieldDescriptor[]): FieldMapping[];
  requestAIRecommendations(fields: FieldDescriptor[]): Promise<AIMapping[]>;

  // Validation
  validateFieldName(name: string, existingNames: string[]): ValidationResult;
  validateMappingConsistency(mappings: FieldMapping[]): ValidationResult[];

  // User interaction
  renderMappingTable(mappings: FieldMapping[]): React.ReactElement;
  provideExplanation(mapping: FieldMapping): string; // ≤100 words
}

interface FieldMapping {
  legacyField: FieldDescriptor;
  modernName: string; // camelCase, letters/digits only, no leading digit
  targetType: 'string' | 'integer' | 'decimal' | 'boolean' | 'date' | 'null' | 'unsupported'; // 'unsupported' is transient: in-memory proposals only, never persisted
  nullable: boolean;
  transformationNote: string; // e.g., "Already integer minor units; preserved unchanged. No x100 multiplier."
  status: 'proposed' | 'unsupported'; // unsupported fields are listed but excluded and never persisted
  monetary?: MonetaryMapping; // only for monetary-amount fields
  provenance: 'ai-assisted' | 'deterministic';
  aiModel?: string;
  aiConfidence?: number;
}

type MonetaryDenomination = 'minor-units' | 'major-units' | 'unconfirmed';

interface MonetaryMapping {
  denomination: MonetaryDenomination;
  // Mapping Engine core does not set this. The Mapping Editor (Task 2.3) records it in memory:
  denominationSource?: 'synthetic-schema-match' | 'user-confirmed' | 'unconfirmed';
  conversion: 'none' | 'multiply-by-100' | 'blocked'; // multiply-by-100 = exact decimal-string shift, never floating-point
  requiresConfirmation: boolean;
}
// Implementation status (Task 2.1): `denomination`, `conversion` and `requiresConfirmation` are implemented.
// `denominationSource` is audit metadata recorded by the Mapping Editor (in memory only; persistence and the
// approval workflow are later tasks). 'synthetic-schema-match' requires BOTH the trusted bundled-synthetic
// loading action AND an exact schema match; a manually uploaded file is always 'unconfirmed' until the user confirms.

interface AIRecommender {
  isAvailable(): Promise<boolean>;
  recommendMappings(fields: FieldDescriptor[]): Promise<AIMapping[]>;
  timeout: number; // 5000ms (5 seconds)
  endpoint: string; // http://localhost:11434
}

interface AIMapping {
  fieldName: string;
  recommendation: Omit<FieldMapping, 'legacyField' | 'provenance'>;
  reasoning: string;
  confidence: number;
}
```

**Key Properties**:
- AI timeout: 5 seconds, falls back to deterministic on timeout/unavailability
- Deterministic rules: C→string, N(decimal=0)→integer, N(decimal>0)→decimal, D→date, L→boolean, M→null
- Monetary denomination: never assumed or inferred from names or values. Established only by exact match to the bundled synthetic schema or by explicit user confirmation; otherwise `unconfirmed`
- Minor units preserved: monetary integers already in minor units (all synthetic data) are preserved exactly; no automatic ×100
- Confirmed major units: may convert to integer minor units by exact decimal-string shift, only when precision validation passes (decimals ≤ currency minor-unit exponent)
- Blocked transformations: unconfirmed denominations, minor-unit fields with decimals, over-precise major-unit fields and unsupported field types are blocked, not converted
- Identifiers (e.g., `CREDIT_ID`) are never treated as money
- Unsupported field types: may appear in an in-memory `FieldMapping` proposal (`status: 'unsupported'`, `targetType: 'unsupported'`, excluded, never trusted as a value). They must never be accepted into a persisted `SchemaMapping` or migration plan unless a transformation for that type has been explicitly implemented and validated. `SchemaMapping.targetType` and `legacyFieldType` therefore intentionally exclude `'unsupported'`
- UI explanation: each monetary mapping shows denomination, denomination source (once the Mapping Editor records it), transformation (preserve / exact ×100 / blocked) and provenance
- Provenance: deterministic transformations are always labelled "Deterministic", never AI-assisted; AI suggestions cannot change a monetary field's denomination, conversion or locked target type
- Validation: Field names must be unique (case-insensitive), valid camelCase
- Provenance labeling: Clear "AI-assisted" or "Deterministic" badges in UI
- Data minimization: Only field metadata (names, types, lengths) sent to AI

### 4. Preview Panel Component
**Purpose**: Display source and transformed records side-by-side for verification

**Interface**:
```typescript
interface PreviewPanel {
  // Data presentation
  renderSplitPane(source: Record[], transformed: Record[]): React.ReactElement;
  applyPagination(records: Record[], pageSize: number): PaginatedRecords;
  formatMonetaryValue(value: number, currency: CurrencyConfig): string;

  // Filtering and highlighting
  highlightNullTransformations(rows: PreviewRow[]): PreviewRow[];
  filterNullTransformations(rows: PreviewRow[]): PreviewRow[];

  // Accessibility
  ensureKeyboardNavigation(): void;
  meetColorContrastRequirements(): void;
}

interface PreviewRow {
  id: number | string;
  sourceValues: Record<string, any>;
  transformedValues: Record<string, any>;
  hasNullTransformation: boolean; // null from non-null source only
  highlightColor?: string; // WCAG 2.1 AA compliant contrast
}

interface PaginatedRecords {
  currentPage: number;
  totalPages: number;
  pageSize: number; // 100 records per page
  records: Record[];
}

interface CurrencyConfig {
  symbol: string; // e.g., "$"
  decimalPlaces: number; // 2
  thousandsSeparator: string; // ","
  minorUnitMultiplier: number; // 100. Used only to FORMAT minor units for display; never applied to source values during mapping
}
```

**Key Properties**:
- Page size: 100 records maximum per page
- Rendering time: <3 seconds for mapping confirmation
- Synchronized scrolling: Both panes scroll together; independent stop at pane boundaries
- Null transformation highlighting: Rows where non-null source → null target
- Monetary display: Shows both minor unit integer and formatted amount (e.g., "1250 → $12.50"). The formatted amount is display-only formatting of the existing minor-unit integer; it is not a conversion or multiplication and never alters the stored value
- Filter: Toggle to show only null-transformation rows
- Accessibility: Tab navigation between panes/controls, arrow key row navigation

### 5. Reconciliation Engine Component
**Purpose**: Compute record counts, inventory totals, and supplier balances using integer arithmetic

**Interface**:
```typescript
interface ReconciliationEngine {
  // Financial calculations
  calculateSupplierBalances(
    purchases: Purchase[],
    payments: Payment[],
    credits: SupplierCredit[]
  ): SupplierBalance[];

  calculateInventoryTotals(products: Product[]): InventorySummary;

  // Integer arithmetic utilities
  sumMinorUnits(values: number[]): number; // Integer-only, no float
  formatMinorUnits(value: number, currency: CurrencyConfig): string;

  // Reporting
  generateReconciliationReport(): ReconciliationReport;
  flagNegativeBalances(balances: SupplierBalance[]): SupplierBalance[];
}

interface SupplierBalance {
  supplierId: string; // Common field across purchase/payment/credit tables
  supplierName: string;
  totalPurchases: number; // in minor units (integer)
  totalPayments: number; // in minor units (integer)
  totalCredits: number; // in minor units (integer)
  outstandingBalance: number; // purchases - payments - credits (integer)
  isNegative: boolean;
  warning?: string; // "Credit surplus" for negative balances
}

interface ReconciliationReport {
  fileSummaries: FileSummary[];
  inventorySummary: InventorySummary;
  supplierBalances: SupplierBalance[];
  warnings: string[];
  timestamp: string;
  checksum: string;
  status: 'Passed' | 'Passed with Warnings' | 'Failed' | 'Blocked'; // 'Blocked': required confirmed mappings, denomination or provenance missing or unverified; no figures are produced
}
```

**Key Properties**:
- Integer arithmetic only: No floating-point for financial calculations
- Supplier identification: Based on common field across purchase/payment/credit tables
- Negative balance detection: Flagged with visual warning and explanation
- JSON report generation: Machine-readable format for download
- Dual display: Shows both minor unit integers and formatted amounts
- User acknowledgment: Required checkbox before approval gate activation

### 6. Approval Gate Component
**Purpose**: Final confirmation step requiring explicit user approval before data commit

**Interface**:
```typescript
interface ApprovalGate {
  // Confirmation workflow
  renderConfirmationDialog(summary: MigrationSummary): React.ReactElement;
  validateConfirmationPhrase(input: string): boolean; // "APPROVE MIGRATION" exact match
  handleCommit(): Promise<CommitResult>;
  handleCancel(): void;

  // Transaction management
  executeAtomicTransaction(
    records: TransformedRecord[],
    report: ReconciliationReport
  ): Promise<TransactionResult>;

  // Audit logging
  logAuditEntry(entry: AuditEntry): void;
  renderAuditTrail(): React.ReactElement;
}

interface MigrationSummary {
  sourceFiles: string[];
  recordCounts: Record<string, number>;
  reconciliationStatus: 'Passed' | 'Passed with Warnings' | 'Failed';
  mappingProvenance: Record<string, 'ai-assisted' | 'deterministic'>;
  demoStoreLocation: string;
}

interface AuditEntry {
  timestamp: string; // ISO 8601
  fileHash: string; // SHA-256 of source file
  fileName: string;
  recordCount: number;
  outcome: 'success' | 'failure' | 'cancelled';
  sessionId: string;
}

interface CommitResult {
  success: boolean;
  recordCounts: Record<string, number>;
  demoStoreId: string;
  error?: string;
}
```

**Key Properties**:
- Confirmation phrase: "APPROVE MIGRATION" exact case-sensitive match
- Atomic transaction: All-or-nothing write to IndexedDB; rollback on failure
- Modal dialog: `role="dialog"`, `aria-modal="true"`, focus trapped
- Cancel handling: Returns to reconciliation view without data write
- Audit trail: Persistent log of all commit attempts (success/failure/cancelled)
- Audit panel: Always visible in main application view

### 7. Import Registry & Replay Manager Component
**Purpose**: Prevent duplicate imports and enable idempotent replay of previous imports

**Interface**:
```typescript
interface ImportRegistryService {
  // Duplicate detection
  computeFileHash(file: File): Promise<string>; // SHA-256
  checkForDuplicate(importIdentity: string): Promise<ImportEntry | null>; // Advisory only; authoritative check occurs inside atomic commit

  // Storage management
  // Successful registry entries are written only by the atomic migration transaction.
  retrieveImportEntry(hash: string): Promise<ImportEntry | null>;
  listImportEntries(): Promise<ImportEntry[]>;

  // Read-only retrieval of durable registry state
  loadFromIndexedDB(): Promise<void>;
}

interface ImportEntry {
  fileHash: string; // SHA-256
  importDate: string; // ISO 8601
  fileName: string;
  recordCount: number;
  outcome: 'success' | 'failed' | 'cancelled';
  mappingDecisions: FieldMapping[];
  parsedRecords: ParsedRecord[]; // Raw parsed data for replay
  reconciliationReport: ReconciliationReport;
}

interface ReplayManager {
  // Replay execution
  executeReplay(entry: ImportEntry): Promise<ReplayResult>;
  // Never clear committed tables outside an atomic replacement transaction.

  // Idempotency
  ensureIdempotentReplay(entry: ImportEntry, demoStore: DemoStore): Promise<void>;

  // Result presentation
  renderReplayResult(result: ReplayResult): React.ReactElement;
}

interface ReplayResult {
  success: boolean;
  recordCounts: Record<string, number>;
  matchesOriginal: boolean;
  error?: string;
}
```

**Key Properties**:
- Hash algorithm: SHA-256 of file binary content
- Duplicate check: Only against entries with outcome "success"
- Duplicate policy: Identical successful import identity is a no-op; changed mappings require a distinct identity and fresh approval
- Storage: Authoritative registry records and migrated data share one IndexedDB commit transaction
- Replay idempotency: Same-identity replay leaves committed records unchanged; any replacement must be atomic
- Replay result: Same reconciliation summary and success confirmation as original

### 8. Verification Bundle Generator Component
**Purpose**: Create self-contained verification bundle for independent audit

**Interface**:
```typescript
interface VerificationBundle {
  // Bundle creation
  createBundle(
    validationReport: ValidationReport,
    mappingDecisions: FieldMapping[],
    reconciliationReport: ReconciliationReport,
    transformationLog: TransformationLog[]
  ): Promise<Blob>; // ZIP archive

  // File generation
  generateChecksumManifest(files: BundleFile[]): ChecksumManifest;
  generateReadme(): string;
  generateTransformationLog(records: TransformedRecord[]): TransformationLog[];

  // Naming and packaging
  generateFilename(importHash: string): string; // launchforge-verification-YYYYMMDD-<hash8>.zip
  packageAsZip(files: BundleFile[]): Promise<Blob>;
}

interface BundleFile {
  name: string;
  content: string | Blob;
  type: 'json' | 'csv' | 'txt' | 'sha256';
}

interface ChecksumManifest {
  algorithm: 'sha256';
  entries: Array<{
    filename: string;
    hash: string; // SHA-256 hex
  }>;
  format: '<sha256hex>  <filename>' // Two spaces, GNU sha256sum compatible
}

interface TransformationLog {
  record_id: string | number;
  source_value: any;
  target_value: any;
  transformation_rule: string;
  status: 'success' | 'null' | 'error';
}
```

**Key Properties**:
- Bundle contents: Validation report, mapping decisions, reconciliation report, transformation log CSV, checksum manifest, README
- Checksum format: GNU sha256sum compatible (`<hash>  <filename>`)
- Filename pattern: `launchforge-verification-YYYYMMDD-<hash8>.zip`
- README content: Explains each file, reconciliation formulas, verification instructions
- Client-side generation: Uses fflate/JSZip; no server transmission
- Button availability: Remains for browser session after successful commit


## Data Models

### Core Entity Types

#### 1. SourceFile and SourceRecord
```typescript
interface SourceFile {
  id: string; // SHA-256 hash of file content
  fileName: string;
  fileSize: number; // bytes, 1-50MB
  version: number; // 0x03 (dBase III) or 0x04 (dBase IV)
  lastUpdate: Date;
  recordCount: number; // 1-10,000
  fieldCount: number; // 1-128
  validationReport: ValidationReport;
  parsedAt: Date;
  checksum: string; // SHA-256 of original file bytes
}

interface SourceRecord {
  id: string; // Composite: fileHash_recordIndex
  fileHash: string; // Foreign key to SourceFile.id
  recordIndex: number; // 0-based position in file
  rawValues: Record<string, any>; // Original DBF values
  parsedValues: Record<string, any>; // Type-converted values
  transformationStatus: 'pending' | 'mapped' | 'transformed' | 'error';
}
```

#### 2. Product and Inventory
```typescript
interface Product {
  id: string; // Generated UUID or derived from source
  sourceFileHash: string; // Foreign key to SourceFile.id
  sourceRecordId: string; // Foreign key to SourceRecord.id
  productCode: string; // From source field (e.g., PROD_NO)
  name: string;
  description?: string;
  category?: string;
  quantity: number; // Integer, non-negative
  unitPrice: number; // Integer minor units (e.g., cents)
  totalValue: number; // quantity * unitPrice (integer minor units)
  createdAt: Date;
  importedFrom: string; // Original file name
  migrationRunId: string; // Foreign key to ImportRun.id
}

interface InventorySummary {
  totalProducts: number;
  totalQuantity: number;
  totalValue: number; // Integer minor units
  averageUnitPrice: number; // Integer minor units
  byCategory: Record<string, { count: number, totalValue: number }>;
}
```

#### 3. Supplier
```typescript
interface Supplier {
  id: string; // Derived from source supplier identifier
  sourceFileHash: string; // Foreign key to SourceFile.id
  sourceRecordId: string; // Foreign key to SourceRecord.id
  supplierCode: string; // From source field (e.g., SUP_NO)
  name: string;
  contact?: string;
  address?: string;
  phone?: string;
  email?: string;
  createdAt: Date;
  importedFrom: string; // Original file name
  migrationRunId: string; // Foreign key to ImportRun.id
}
```

#### 4. Purchase and PurchaseLine
```typescript
interface Purchase {
  id: string; // Generated UUID
  sourceFileHash: string; // Foreign key to SourceFile.id
  sourceRecordId: string; // Foreign key to SourceRecord.id
  purchaseNumber: string; // From source field (e.g., PURCH_NO)
  supplierId: string; // Foreign key to Supplier.id
  purchaseDate: Date;
  totalAmount: number; // Integer minor units (sum of line items)
  status: 'pending' | 'paid' | 'credited';
  createdAt: Date;
  importedFrom: string; // Original file name
  migrationRunId: string; // Foreign key to ImportRun.id
}

interface PurchaseLine {
  id: string; // Generated UUID
  purchaseId: string; // Foreign key to Purchase.id
  productId: string; // Foreign key to Product.id
  quantity: number; // Integer, non-negative
  unitPrice: number; // Integer minor units
  lineAmount: number; // quantity * unitPrice (integer minor units)
}
```

#### 5. Supplier Payment
```typescript
interface SupplierPayment {
  id: string; // Generated UUID
  sourceFileHash: string; // Foreign key to SourceFile.id
  sourceRecordId: string; // Foreign key to SourceRecord.id
  paymentNumber: string; // From source field (e.g., PAYMENT_NO)
  supplierId: string; // Foreign key to Supplier.id
  paymentDate: Date;
  amount: number; // Integer minor units, non-negative
  paymentMethod?: string;
  reference?: string;
  createdAt: Date;
  importedFrom: string; // Original file name
  migrationRunId: string; // Foreign key to ImportRun.id
}
```

#### 6. Supplier Credit, Return and Adjustment
```typescript
interface SupplierCredit {
  id: string; // Generated UUID
  sourceFileHash: string; // Foreign key to SourceFile.id
  sourceRecordId: string; // Foreign key to SourceRecord.id
  creditNumber: string; // From source field (e.g., CREDIT_NO)
  supplierId: string; // Foreign key to Supplier.id
  creditDate: Date;
  amount: number; // Integer minor units, non-negative
  reason?: string; // 'return' | 'adjustment' | 'discount'
  referencePurchaseId?: string; // Foreign key to Purchase.id
  createdAt: Date;
  importedFrom: string; // Original file name
  migrationRunId: string; // Foreign key to ImportRun.id
}
```

#### 7. SchemaMapping
```typescript
interface SchemaMapping {
  id: string; // Generated UUID
  sourceFileHash: string; // Foreign key to SourceFile.id
  legacyFieldName: string;
  legacyFieldType: 'C' | 'N' | 'D' | 'L' | 'M';
  modernFieldName: string; // camelCase, unique within file
  targetType: 'string' | 'integer' | 'decimal' | 'boolean' | 'date' | 'null';
  nullable: boolean;
  transformationRule: string; // e.g., "preserve_minor_units" | "major_to_minor_exact_x100" | "none"
  monetaryDenomination?: 'minor-units' | 'major-units'; // monetary fields only; never 'unconfirmed' once persisted
  denominationSource?: 'synthetic-schema-match' | 'user-confirmed';
  provenance: 'ai-assisted' | 'deterministic';
  aiModel?: string; // Only if provenance = 'ai-assisted'
  aiConfidence?: number; // 0-1, only if provenance = 'ai-assisted'
  createdAt: Date;
  createdBy: 'system' | 'user';
}
```

#### 8. MigrationPlan
```typescript
interface MigrationPlan {
  id: string; // Generated UUID
  name: string; // User-provided or auto-generated
  sourceFileHashes: string[]; // Array of SourceFile.id
  schemaMappings: SchemaMapping[]; // All mappings for this plan
  transformationRules: Record<string, string>; // Field-specific rules
  targetSchema: Record<string, any>; // Target structure definition
  createdAt: Date;
  createdBy: string; // User session ID
  status: 'draft' | 'approved' | 'executed' | 'archived';
}
```

#### 9. ApprovalRecord
```typescript
interface ApprovalRecord {
  id: string; // Generated UUID
  migrationRunId: string; // Foreign key to ImportRun.id
  approvedAt: Date;
  approvedBy: string; // User session ID
  confirmationPhrase: string; // "APPROVE MIGRATION"
  reconciliationStatus: 'Passed' | 'Passed with Warnings' | 'Failed';
  warnings: string[];
  userAcknowledgedWarnings: boolean;
  auditTrail: ApprovalAuditEntry[];
}

interface ApprovalAuditEntry {
  timestamp: Date;
  action: 'viewed' | 'acknowledged' | 'confirmed' | 'committed';
  details?: string;
}
```

#### 10. ImportRun and ImportRegistry
```typescript
interface ImportRun {
  id: string; // Generated UUID
  sourceFileHash: string; // SHA-256 of source file
  fileName: string;
  startedAt: Date;
  completedAt?: Date;
  outcome: 'success' | 'failed' | 'cancelled';
  recordCount: number;
  migrationPlanId?: string; // Foreign key to MigrationPlan.id
  approvalRecordId?: string; // Foreign key to ApprovalRecord.id
  reconciliationResultId?: string; // Foreign key to ReconciliationResult.id
  verificationEvidenceId?: string; // Foreign key to VerificationEvidence.id
  error?: string; // Only if outcome = 'failed'
}

interface ImportRegistryRecord {
  importIdentity: string; // Unique IndexedDB primary key
  sourceManifestHash: string; // Deterministic source identity
  mappingVersion: string; // Includes transformation-rule version
  importRunId: string; // References committed ImportRun
  committedAt: string; // UTC ISO 8601
  outcome: 'success'; // Written only on successful commit
  recordCount: number;
}

// Source files, mapping identity and transformation rules
// determine importIdentity before opening the transaction.
// This record commits atomically with the migrated entities.
// A separate failed-attempt log must never masquerade as a
// successful committed registry record.
```

#### 11. ReconciliationResult
```typescript
interface ReconciliationResult {
  id: string; // Generated UUID
  importRunId: string; // Foreign key to ImportRun.id
  calculatedAt: Date;

  // File summaries
  fileSummaries: Array<{
    fileName: string;
    recordCount: number;
    acceptedCount: number;
    rejectedCount: number;
  }>;

  // Inventory totals
  inventorySummary: {
    totalProducts: number;
    totalQuantity: number;
    totalValue: number; // Integer minor units
  };

  // Supplier balances (deterministic calculation)
  supplierBalances: Array<{
    supplierId: string;
    supplierName: string;
    totalPurchases: number; // Integer minor units
    totalPayments: number; // Integer minor units
    totalCredits: number; // Integer minor units
    outstandingBalance: number; // purchases - payments - credits (integer)
    isNegative: boolean;
    warning?: string; // "Credit surplus" if negative
  }>;

  // Validation
  status: 'Passed' | 'Passed with Warnings' | 'Failed' | 'Blocked'; // 'Blocked': required confirmed mappings, denomination or provenance missing or unverified; no figures are produced
  warnings: string[];
  checksum: string; // SHA-256 of this result
}
```

#### 12. VerificationEvidence
```typescript
interface VerificationEvidence {
  id: string; // Generated UUID
  importRunId: string; // Foreign key to ImportRun.id
  generatedAt: Date;
  bundleFilename: string; // launchforge-verification-YYYYMMDD-<hash8>.zip
  bundleSize: number; // bytes

  // Contents (stored in IndexedDB, not in this interface)
  validationReport: ValidationReport;
  mappingDecisions: SchemaMapping[];
  reconciliationResult: ReconciliationResult;
  transformationLog: Array<{
    recordId: string;
    sourceValue: any;
    targetValue: any;
    transformationRule: string;
    status: 'success' | 'null' | 'error';
  }>;

  checksumManifest: Array<{
    filename: string;
    hash: string; // SHA-256
  }>;

  readmeContent: string;
}
```

### Referential Integrity Constraints

#### 1. Primary and Foreign Keys
- **SourceFile.id** = SHA-256(file content) → used throughout system
- **SourceRecord.fileHash** → SourceFile.id (cascade on delete)
- **Product.sourceFileHash** → SourceFile.id
- **Product.migrationRunId** → ImportRun.id
- **Supplier.migrationRunId** → ImportRun.id
- **Purchase.supplierId** → Supplier.id
- **Purchase.migrationRunId** → ImportRun.id
- **PurchaseLine.purchaseId** → Purchase.id
- **PurchaseLine.productId** → Product.id
- **SupplierPayment.supplierId** → Supplier.id
- **SupplierPayment.migrationRunId** → ImportRun.id
- **SupplierCredit.supplierId** → Supplier.id
- **SupplierCredit.migrationRunId** → ImportRun.id
- **SchemaMapping.sourceFileHash** → SourceFile.id
- **ApprovalRecord.migrationRunId** → ImportRun.id
- **ReconciliationResult.importRunId** → ImportRun.id
- **VerificationEvidence.importRunId** → ImportRun.id

#### 2. Deterministic Calculations
```typescript
// Supplier outstanding balance calculation (integer arithmetic only)
function calculateSupplierBalance(
  supplierId: string,
  purchases: Purchase[],
  payments: SupplierPayment[],
  credits: SupplierCredit[]
): number {
  const totalPurchases = purchases
    .filter(p => p.supplierId === supplierId)
    .reduce((sum, p) => sum + p.totalAmount, 0);

  const totalPayments = payments
    .filter(p => p.supplierId === supplierId)
    .reduce((sum, p) => sum + p.amount, 0);

  const totalCredits = credits
    .filter(c => c.supplierId === supplierId)
    .reduce((sum, c) => sum + c.amount, 0);

  // Integer arithmetic only - no floating point
  return totalPurchases - totalPayments - totalCredits;
}
```

#### 3. Atomic Migration Transactions

**Authoritative P0 storage invariant:** Migrated business records,
successful import runs and authoritative import registry entries MUST
commit in one IndexedDB read-write transaction. No localStorage write
is part of the correctness or duplicate-prevention contract.

Implementation contract:

1. Before opening the transaction, validate all records, reconcile
   balances, obtain explicit approval, and compute source hashes,
   mapping identity and deterministic import identity.
2. Use one IndexedDB database with object stores for importRegistry,
   importRuns, products, suppliers, purchases, purchaseLines,
   payments and credits.
3. Open a single read-write transaction spanning all required stores.
4. Check the authoritative import identity within that transaction.
   A previously successful identical import is an idempotent no-op,
   not another insertion.
5. Enforce a unique import key in importRegistry. Use an insert
   operation that rejects duplicate keys rather than silently
   overwriting an earlier successful import.
6. Write all migrated records, the import-run record and the
   successful registry entry within the same transaction.
7. Await successful transaction completion before reporting a
   committed migration.
8. On any validation failure, storage error or transaction abort,
   do not report success and do not retain a partial committed batch.
9. Do not perform AI inference, network requests, timers, file
   hashing or unrelated asynchronous operations inside an open
   IndexedDB transaction.
10. Test transaction aborts, quota failures, duplicate races,
    interrupted writes and post-restart reconciliation.

Only record an independently logged failed attempt as a failure;
never mark an aborted migration as successfully committed.

Browser storage is not a permanent backup. Verification evidence
must be exportable, and the demo must explain storage-clearing risks.

#### 4. Duplicate Prevention

**Authoritative identity:** Use SHA-256 for source-byte integrity.
For multi-file imports, derive a deterministic dataset identity from
the complete ordered or canonicalized file manifest, schema-mapping
version and applicable transformation rules. Filenames alone are
not sufficient identifiers.

An optional preflight duplicate check may improve UX, but the
decisive lookup and unique-key insertion MUST occur inside the same
IndexedDB read-write transaction as the migrated records.

A successful duplicate replay must not increase record counts or
modify supplier balances. Replay that rebuilds records must use a
separate isolated snapshot or perform all replacement operations
atomically. Never clear committed tables in a separate transaction
before rebuilding them.

Test repeated approval, parallel duplicate attempts, failed imports,
mapping changes, transaction aborts and browser restart behavior.

### Monetary Unit Handling
- **All monetary values**: Stored as integer minor units (e.g., cents for USD)
- **Multiplier**: 100 minor units per base currency unit (configurable). It is used for display formatting and, only after explicit major-unit confirmation, for exact decimal-string conversion. It is never applied automatically to values already in minor units
- **Denomination**: Must be explicitly confirmed for any imported file that is not an exact match to the bundled synthetic schema; unconfirmed monetary fields block conversion and progression
- **Arithmetic**: Integer-only operations, no floating point
- **Display**: Formatted with currency symbol and decimal places for UI
- **Storage**: Preserved exactly as integer through all transformations

### Timestamp Standards
- **Source timestamps**: Preserved from DBF last-update field
- **System timestamps**: UTC, ISO 8601 format
- **Audit timestamps**: High precision (milliseconds)
- **Import timestamps**: Recorded at start and completion

### Data Privacy & AI Safety
- **AI payload**: Only field metadata (names, types, lengths) - no record values
- **Deterministic fallback**: Fully operational without AI endpoint
- **Source isolation**: Raw source records never leave browser
- **Provenance labeling**: Clear "AI-assisted" vs "Deterministic" distinction

## Testing Strategy

### Testing Philosophy
- **Property-Based Testing**: Formal verification of critical algorithms using fast-check
- **Unit Testing**: Component isolation with mock dependencies
- **Integration Testing**: End-to-end workflow validation with synthetic data
- **Accessibility Testing**: WCAG 2.1 AA compliance verification
- **Security Testing**: Data isolation and CSP validation

### Test Categories

#### 1. Property-Based Tests (fast-check)
```typescript
// DBF Parser correctness
test('DBF parser round-trip fidelity', async () => {
  await fc.assert(
    fc.asyncProperty(
      validDBFArbitrary(),
      async (dbfBytes) => {
        const parsed = await parseDBF(dbfBytes);
        const reserialized = serializeDBF(parsed);
        return arraysEqual(dbfBytes, reserialized);
      }
    ),
    { numRuns: 100 }
  );
});

// Reconciliation integer arithmetic
test('Reconciliation integer arithmetic', () => {
  fc.assert(
    fc.property(
      fc.array(fc.integer({ min: 0, max: 1000000 }), { minLength: 1, maxLength: 100 }),
      fc.array(fc.integer({ min: 0, max: 1000000 }), { minLength: 1, maxLength: 100 }),
      fc.array(fc.integer({ min: 0, max: 1000000 }), { minLength: 1, maxLength: 100 }),
      (purchases, payments, credits) => {
        const balance = reconcileBalances(purchases, payments, credits);
        const expected = purchases.reduce((a, b) => a + b, 0)
                        - payments.reduce((a, b) => a + b, 0)
                        - credits.reduce((a, b) => a + b, 0);
        return balance === expected && Number.isInteger(balance);
      }
    ),
    { numRuns: 100 }
  );
});

// Import registry hash stability (async)
test('Import registry hash stability', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.uint8Array({ minLength: 1, maxLength: 10000 }),
      async (fileBytes) => {
        const hash1 = await computeFileHash(new Blob([fileBytes]));
        const hash2 = await computeFileHash(new Blob([fileBytes]));
        return hash1 === hash2;
      }
    ),
    { numRuns: 100 }
  );
});
```

#### 2. Unit Test Coverage
```typescript
// DBF Parser unit tests
describe('DBF Parser', () => {
  test('rejects unsupported version bytes (0x02, 0x05+)');
  test('rejects truncated files');
  test('parses valid dBase III headers (0x03)');
  test('parses valid dBase IV headers (0x04)');
  test('extracts field descriptors for C/N/D/L/M types');
  test('handles unsupported field types as binary blobs');
  test('produces ValidationReport with PASS/FAIL status');
  test('displays errors inline within 2 seconds');
});

// Mapping Engine unit tests
describe('Mapping Engine', () => {
  test('applies deterministic rules for each field type');
  test('validates camelCase field names');
  test('detects duplicate field names (case-insensitive)');
  test('falls back to deterministic when AI times out (5s)');
  test('labels provenance correctly (AI-assisted vs Deterministic)');
  test('preserves minor-unit monetary integers unchanged with no x100 multiplier');
  test('blocks monetary conversion until denomination is explicitly confirmed');
  test('converts confirmed major units by exact decimal-string shift and blocks over-precise values');
  test('blocks minor-unit fields with decimals and unsupported monetary field types');
  test('never treats identifier fields as money');
  test('labels deterministic monetary transformations as Deterministic, never AI-assisted');
  test('provides explanations ≤100 words');
});

// Approval Gate unit tests
describe('Approval Gate', () => {
  test('validates exact "APPROVE MIGRATION" phrase (case-sensitive)');
  test('executes atomic IndexedDB transactions');
  test('rolls back on transaction failure');
  test('logs audit entries for all outcomes');
  test('renders modal with focus trapping');
  test('handles cancel without data write');
});
```

#### 3. Integration Tests
```typescript
describe('End-to-end workflow', () => {
  test('full pipeline with synthetic data', async () => {
    // 1. Upload & validate synthetic DBF
    const file = loadSyntheticFile('products.dbf');
    const parsed = await parseFile(file);
    expect(parsed.validationReport.status).toBe('PASS');

    // 2. Inspect schema
    const schema = analyzeSchema([parsed]);
    expect(schema.fieldAnalysis).toHaveLength(parsed.fieldDescriptors.length);

    // 3. Generate mappings (AI or deterministic)
    const mappings = await generateMappings(parsed.fieldDescriptors);
    expect(mappings).toHaveLength(parsed.fieldDescriptors.length);

    // 4. Preview transformations
    const preview = renderPreview(parsed.records, mappings);
    expect(preview.rows).toHaveLength(Math.min(100, parsed.recordCount));

    // 5. Reconcile data
    const reconciliation = reconcileData([parsed]);
    expect(reconciliation.fileSummaries).toHaveLength(1);

    // 6. Approve and commit
    const commitResult = await commitToDemoStore(parsed.records, mappings, reconciliation);
    expect(commitResult.success).toBe(true);
    expect(commitResult.recordCount).toBe(parsed.recordCount);

    // 7. Generate verification bundle
    const bundle = await createVerificationBundle(parsed, mappings, reconciliation);
    expect(bundle).toBeInstanceOf(Blob);
    expect(bundle.type).toBe('application/zip');
  });

  test('duplicate import prevention', async () => {
    const file = loadSyntheticFile('suppliers.dbf');
    const hash = await computeFileHash(file);

    // First import
    await executeImport(file);

    // Second import attempt
    const result = await checkForDuplicate(file);
    expect(result.isDuplicate).toBe(true);
    expect(result.originalImportDate).toBeDefined();
  });

  test('idempotent replay', async () => {
    const importEntry = getSuccessfulImportEntry();
    const demoStoreBefore = getDemoStoreState();

    // First replay
    await replayImport(importEntry);
    const state1 = getDemoStoreState();

    // Clear and replay again
    await clearDemoStore();
    await replayImport(importEntry);
    const state2 = getDemoStoreState();

    expect(state1).toEqual(state2);
    expect(state1).not.toEqual(demoStoreBefore);
  });
});
```

#### 4. Security & Accessibility Tests
```typescript
describe('Security', () => {
  test('no network transmission of record data', async () => {
    const networkInterceptor = mockNetworkRequests();
    await executeFullWorkflow();
    const recordDataRequests = networkInterceptor.getRequestsWithRecordData();
    expect(recordDataRequests).toHaveLength(0);
  });

  test('AI receives only field metadata', async () => {
    const aiInterceptor = mockAIEndpoint();
    await generateMappings(fields);
    const payload = aiInterceptor.getLastPayload();
    expect(payload).toHaveProperty('fieldNames');
    expect(payload).toHaveProperty('fieldTypes');
    expect(payload).toHaveProperty('fieldLengths');
    expect(payload).not.toHaveProperty('recordValues');
    expect(payload).not.toHaveProperty('sampleData');
  });

  test('CSP headers prevent external requests', () => {
    const csp = getContentSecurityPolicy();
    expect(csp['connect-src']).toContain("'self'");
    expect(csp['connect-src']).toContain('localhost:11434'); // AI only
    expect(csp['default-src']).toBe("'self'");
  });
});

describe('Accessibility', () => {
  test('WCAG 2.1 AA color contrast', () => {
    const colors = getUIColors();
    Object.values(colors).forEach(colorPair => {
      expect(calculateContrastRatio(colorPair.foreground, colorPair.background))
        .toBeGreaterThanOrEqual(4.5); // 4.5:1 for normal text
    });
  });

  test('full keyboard navigation', () => {
    const navigable = checkKeyboardNavigation();
    expect(navigable.byTab).toBe(true);
    expect(navigable.byArrowKeys).toBe(true);
    expect(navigable.byEnterSpace).toBe(true);
  });

  test('screen reader compatibility', () => {
    const aria = checkARIACompliance();
    expect(aria.hasLabels).toBe(true);
    expect(aria.hasRoles).toBe(true);
    expect(aria.hasLiveRegions).toBe(true);
  });
});
```

### Test Execution & CI

#### 1. Test Runner Configuration
```javascript
// vitest.config.js
export default defineConfig({
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./tests/setup.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      thresholds: {
        lines: 90,
        functions: 90,
        branches: 85,
        statements: 90
      }
    }
  }
});
```

#### 2. CI Pipeline
```yaml
# .github/workflows/test.yml
name: Test Suite
on: [push, pull_request]
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v3
      - uses: actions/setup-node@v3
        with:
          node-version: '20'
      - run: npm ci
      - run: npm run lint
      - run: npm run test:coverage
      - run: npm run build
    timeout-minutes: 10  # Must complete within 60 seconds per Requirement 12
```

#### 3. Performance Requirements
- **Test suite runtime**: <60 seconds on Node.js LTS with 2 CPU cores, 4GB RAM
- **Individual test timeouts**: <10 seconds each
- **Memory usage**: <1GB peak during tests
- **Test parallelism**: Yes, where tests are independent

### Test Data Management

#### 1. Synthetic Data Files
- **Location**: `public/synthetic-data/` (5 pre-generated DBF files)
- **Record counts**: 20-500 records per file
- **Monetary values**: Integer minor units only, already stored in minor units (e.g., $12.50 = 1250); mapping preserves them unchanged and applies no ×100 multiplier
- **Validation**: All synthetic files must parse without ERROR findings

#### 2. Test Fixtures
```typescript
// Test utilities
function createValidDBFFixture(options?: {
  version?: 0x03 | 0x04;
  recordCount?: number;
  fieldTypes?: ('C' | 'N' | 'D' | 'L' | 'M')[];
}): ArrayBuffer {
  // Generates valid DBF byte sequences for testing
}

function createInvalidDBFFixture(errorType: 'version' | 'truncated' | 'field'): ArrayBuffer {
  // Generates invalid DBF for error case testing
}
```

#### 3. Mock Services
```typescript
// AI Recommender mock
const mockAIRecommender = {
  available: true,
  responseTime: 3000, // 3 seconds
  recommendations: validMappings,

  async recommendMappings(fields) {
    if (!this.available) throw new Error('AI unavailable');
    await delay(this.responseTime);
    return this.recommendations;
  }
};

// IndexedDB mock for transaction testing
const mockIndexedDB = {
  transactionSucceeds: true,

  async transaction(operations) {
    if (!this.transactionSucceeds) {
      throw new DOMException('Transaction failed', 'TransactionError');
    }
    return operations;
  }
};
```

### Quality Metrics

#### 1. Coverage Targets
- **Line coverage**: ≥90%
- **Function coverage**: ≥90%
- **Branch coverage**: ≥85%
- **Statement coverage**: ≥90%

#### 2. Property Test Coverage
- **DBF parsing**: 100 samples per property
- **Financial arithmetic**: 100 samples per property
- **Hash stability**: 100 samples per property
- **Transaction atomicity**: Verified through error injection

#### 3. Integration Test Coverage
- **Full workflow**: All 8 steps (upload → success)
- **Error paths**: All fatal error conditions
- **Edge cases**: Maximum file sizes, record counts, field counts
- **Accessibility**: All WCAG 2.1 AA requirements
## Correctness Properties

### Property 1: DBF Parser Round-Trip Fidelity
**Property**: For all well-formed synthetic DBF byte sequences conforming to dBASE III+ format (version byte 0x03, header length ≥ 32 bytes, field count 1-128, record count 1-10,000), parsing then re-serializing must produce byte-for-byte identical output.

**Formal Specification**:
```
∀ dbf_bytes ∈ ValidDBFBytes:
  let parsed = parseDBF(dbf_bytes)
  let reserialized = serializeDBF(parsed)
  dbf_bytes == reserialized
```

**Test Implementation**:
```typescript
test('DBF parser round-trip fidelity', () => {
  await fc.assert(
    fc.asyncProperty(
      validDBFArbitrary(), // Generator for valid DBF structures
      (dbfBytes) => {
        const parsed = parseDBF(dbfBytes);
        const reserialized = serializeDBF(parsed);
        return arraysEqual(dbfBytes, reserialized);
      }
    ),
    { numRuns: 100 } // Minimum 100 samples per property
  );
});
```

### Property 2: Reconciliation Integer Arithmetic
**Property**: For all sets of purchase, payment, and credit amounts in minor units, the computed outstanding balance must equal purchases minus payments minus credits using integer arithmetic.

**Formal Specification**:
```
∀ purchases, payments, credits ∈ Array<ℕ>:
  let balance = reconcileBalances(purchases, payments, credits)
  let expected = sum(purchases) - sum(payments) - sum(credits)
  balance == expected ∧ balance ∈ ℤ
```

**Test Implementation**:
```typescript
test('Reconciliation integer arithmetic', () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.integer({ min: 0, max: 1000000 }), { minLength: 1, maxLength: 100 }),
      fc.array(fc.integer({ min: 0, max: 1000000 }), { minLength: 1, maxLength: 100 }),
      fc.array(fc.integer({ min: 0, max: 1000000 }), { minLength: 1, maxLength: 100 }),
      (purchases, payments, credits) => {
        const balance = reconcileBalances(purchases, payments, credits);
        const expected = purchases.reduce((a, b) => a + b, 0)
                        - payments.reduce((a, b) => a + b, 0)
                        - credits.reduce((a, b) => a + b, 0);
        return balance === expected && Number.isInteger(balance);
      }
    ),
    { numRuns: 100 }
  );
});
```

### Property 3: Import Registry Hash Stability
**Property**: For all file contents, the SHA-256 hash must remain identical across repeated computations.

**Formal Specification**:
```
∀ file_content ∈ ByteArray:
  let hash1 = computeSHA256(file_content)
  let hash2 = computeSHA256(file_content)
  hash1 == hash2
```

**Test Implementation**:
```typescript
test('Import registry hash stability', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.uint8Array({ minLength: 1, maxLength: 10000 }),
      async (fileBytes) => {
        const hash1 = await computeFileHash(new Blob([fileBytes]));
        const hash2 = await computeFileHash(new Blob([fileBytes]));
        return hash1 === hash2;
      }
    ),
    { numRuns: 100 }
  );
});
```

### Property 4: Monetary Field Integer Preservation
**Property**: For all monetary field transformations, the integer minor unit value must be preserved exactly through parse-transform-store cycles.

**Formal Specification**:
```
∀ monetary_value ∈ ℕ:  // Minor units (e.g., cents)
  let stored = storeMonetaryValue(monetary_value)
  let retrieved = retrieveMonetaryValue(stored)
  monetary_value == retrieved
```

**Corollary (no automatic scaling)**: For a field whose denomination is `minor-units`, the mapped value equals the source value exactly; no multiplication by the currency multiplier occurs. For `unconfirmed` denominations no conversion is performed. For confirmed `major-units`, conversion is an exact decimal-string shift and is rejected unless every value converts without rounding.

### 5. Atomic Transaction All-or-Nothing
**Property**: Demo_Store commit transactions must be atomic—either all records are written successfully, or no records are written and the Demo_Store remains unchanged.

**Formal Specification**:
```
∀ records ∈ Array<Record>:
  let initial_state = getDemoStoreState()
  try:
    commitTransaction(records)
    let final_state = getDemoStoreState()
    // All records written, state changed
    records ⊆ final_state ∧ initial_state ≠ final_state
  catch error:
    let error_state = getDemoStoreState()
    // No records written, state unchanged
    error_state == initial_state
```

### 6. Idempotent Replay
**Property**: Replaying a successful import must produce identical Demo_Store state regardless of how many times it's replayed.

**Formal Specification**:
```
∀ import_entry ∈ ImportEntry where entry.outcome == 'success':
  let state1 = replayImport(entry)
  clearDemoStore()
  let state2 = replayImport(entry)
  state1 == state2
```

## Error Handling

### Error Classification
1. **Fatal Errors**: Prevent progression to next workflow step
   - Unsupported DBF version
   - Truncated file
   - Parse failure
   - Validation errors

2. **Recoverable Errors**: Allow retry or alternative path
   - AI recommender timeout/unavailable
   - Duplicate import detection
   - Transaction failure (with rollback)
   - Storage quota exceeded

3. **Warnings**: Inform user but allow progression
   - Unsupported field types (treated as binary blobs)
   - Negative supplier balances
   - Null transformations in preview
   - Validation warnings

### Error Recovery Strategies

#### 1. File Parsing Errors
```typescript
interface ParseErrorHandling {
  // Validation errors
  onVersionError(versionByte: number): void {
    // Display: "Unsupported DBF version: 0x{versionByte.toString(16)}"
    // Block progression to schema inspection
  }

  onTruncatedFileError(expected: number, actual: number): void {
    // Display: "File appears truncated. Expected {expected} bytes, got {actual}"
    // Block progression
  }

  onFieldTypeError(fieldType: string): void {
    // Record warning in ValidationReport
    // Skip field during data extraction, preserve raw bytes
    // Allow progression (warning only)
  }

  // Fatal error response time: <2 seconds
  displayErrorInline(message: string): void {
    // Render in upload area
    // Include specific byte/field references
    // Clear any previous validation results
  }
}
```

#### 2. AI Integration Errors
```typescript
interface AIErrorHandling {
  // Timeout handling (5 seconds)
  onAITimeout(): void {
    // Fall back to deterministic mapping rules
    // Label all mappings as "Deterministic"
    // Log warning: "AI recommender timeout, using deterministic fallback"
  }

  // Unavailable endpoint
  onAIConnectionError(error: Error): void {
    // Fall back to deterministic mapping rules
    // Label all mappings as "Deterministic"
    // Log warning: "AI recommender unavailable: {error.message}"
  }

  // Malformed response
  onAIResponseError(response: any): void {
    // For each field with malformed/no suggestion: use deterministic rule
    // Label mixed mappings appropriately
    // Log warning: "AI returned malformed response for {count} fields"
  }
}
```

#### 3. Storage & Transaction Errors
```typescript
interface StorageErrorHandling {
  onTransactionError(error: DOMException): void;
  onQuotaExceeded(error: DOMException): void;
  onStorageUnavailable(error: Error): void;
}

// Storage failures must abort the entire affected transaction.
// Never silently evict authoritative import registry entries.
// Preserve source files and in-memory mapping decisions.
// Offer evidence export and user-authorized cleanup/retry.
// Report success only after transaction completion.
```

#### 4. User Input Validation Errors
```typescript
interface ValidationErrorHandling {
  // Field name validation (real-time, <300ms)
  onInvalidFieldName(name: string, error: FieldNameError): void {
    // Display inline error adjacent to field
    // Prevent progression to next step
    // Preserve user's other edits
    // Provide clear error message:
    // - "Field name cannot be empty"
    // - "Field name must start with a letter"
    // - "Field name can only contain letters and digits"
    // - "Field name '{name}' is already used"
  }

  // Confirmation phrase validation
  onInvalidConfirmationPhrase(input: string): void {
    // Keep "Commit" button disabled
    // No error message (button state indicates issue)
    // Clear validation on correct input
  }
}
```

### Error Presentation & Accessibility

#### 1. Error Display Standards
```typescript
interface ErrorDisplay {
  // Location
  inlineErrors: 'adjacent to input field'
  blockingErrors: 'modal or prominent banner'
  warnings: 'collapsible panel with severity grouping'

  // Timing
  validationErrors: '<300ms after user input'
  parseErrors: '<2 seconds after file read'
  transactionErrors: 'immediate (synchronous)'

  // Persistence
  fatalErrors: 'persist until resolved'
  warnings: 'persist through workflow with banner count'
  informational: 'dismissible'
}
```

#### 2. Accessibility Requirements
```typescript
interface AccessibleErrors {
  // Focus management
  onError(): void {
    // Move focus to first error message
    // Use document order for multiple errors
  }

  // Announcements
  announceError(message: string): void {
    // Use ARIA live region with `aria-live="assertive"`
    // Include error severity and location
  }

  // Color and contrast
  errorColors: {
    error: '#dc2626', // WCAG 2.1 AA compliant
    warning: '#d97706',
    info: '#2563eb'
  }

  // Screen reader support
  ariaAttributes: {
    error: 'role="alert" aria-invalid="true"'
    fieldWithError: 'aria-describedby="error-id"'
  }
}
```

#### 3. Recovery Actions
```typescript
interface RecoveryActions {
  // File errors
  fileErrorRecovery: {
    action: 'Upload different file or fix current file'
    guidance: 'Download ValidationReport JSON for details'
  }

  // AI errors
  aiErrorRecovery: {
    action: 'Continue with deterministic mappings'
    guidance: 'AI suggestions unavailable; using rule-based mappings'
  }

  // Storage errors
  storageErrorRecovery: {
    action: 'Clear Demo_Store or export data'
    guidance: 'Insufficient storage space'
  }

  // Validation errors
  validationErrorRecovery: {
    action: 'Fix indicated field names'
    guidance: 'Field names must be unique camelCase'
  }
}
```

### Error Logging & Audit

#### 1. Error Log Structure
```typescript
interface ErrorLogEntry {
  timestamp: string; // ISO 8601
  sessionId: string;
  workflowStep: string;
  errorType: 'fatal' | 'recoverable' | 'warning';
  errorCode: string;
  message: string;
  context: Record<string, any>;
  userAction?: string;
  resolution?: string;
}
```

#### 2. Audit Trail Integration
```typescript
interface ErrorAuditing {
  // All errors logged to session storage
  logToSessionStorage(entry: ErrorLogEntry): void;

  // Fatal errors included in Verification Bundle
  includeInVerificationBundle(): boolean;

  // User-visible audit trail
  renderErrorHistory(): React.ReactElement;

  // Privacy: No PII in error logs
  sanitizeContext(context: Record<string, any>): Record<string, any>;
}
```

### Testing Error Conditions

#### 1. Error Injection Tests
```typescript
describe('Error handling', () => {
  test('handles unsupported DBF version', async () => {
    const invalidFile = createDBFFile({ version: 0x02 });
    await parseFile(invalidFile);
    expect(getErrors()).toContain('Unsupported DBF version');
    expect(isStepBlocked('schema-inspection')).toBe(true);
  });

  test('falls back on AI timeout', async () => {
    mockAITimeout(6000); // >5 second timeout
    const mappings = await generateMappings(fields);
    expect(mappings.every(m => m.provenance === 'deterministic')).toBe(true);
  });

  test('rolls back failed transaction', async () => {
    const initialState = getDemoStoreState();
    mockTransactionFailure();
    await commitToDemoStore(records);
    const finalState = getDemoStoreState();
    expect(finalState).toEqual(initialState);
  });
});
```

#### 2. Property-Based Error Testing
```typescript
test('no data leakage on parse errors', () => {
  await fc.assert(
    fc.asyncProperty(
      fc.uint8Array(), // Any byte array (including invalid DBF)
      async async (fileBytes) => {
        try {
          await parseFile(new Blob([fileBytes]));
          return true;
        } catch (error) {
          // Verify no record data was extracted before error
          const extracted = getExtractedRecords();
          return extracted.length === 0;
        }
      }
    ),
    { numRuns: 50 }
  );
});
```

This comprehensive error handling strategy ensures robust failure recovery, clear user communication, and maintenance of data integrity across all system components.
