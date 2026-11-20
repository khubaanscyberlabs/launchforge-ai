/**
 * Types for the human approval gate (Task 3.2, approval UI and gate only).
 *
 * Three distinct steps are modelled and must never be conflated:
 * 1. Reconciliation review: the "I have reviewed the reconciliation" acknowledgment.
 * 2. Explicit migration approval: the exact phrase "APPROVE MIGRATION", recorded in session
 *    memory only and bound to one exact reconciliation snapshot.
 * 3. Migration commit: an atomic IndexedDB write. NOT implemented in this milestone.
 */

import type { ConfirmedMapping } from './mapping'
import type { ReconTable, ReconciliationReport, ReconciliationResult } from './reconciliation'
import type { ParsedFile } from './schema'

export interface RunTableSnapshot {
  file: ParsedFile
  signature: string
  /** The exact confirmed mapping object the run used. */
  mapping: ConfirmedMapping
}

export interface ReconciliationRun {
  /** Monotonic per session. A new run always gets a new id. */
  id: number
  completedAt: string
  result: ReconciliationResult
  snapshot: Partial<Record<ReconTable, RunTableSnapshot>>
  /** Reconciliation review acknowledgment. This is NOT migration approval. */
  reviewed: boolean
}

/** Session-memory record of an explicit approval. Never persisted, never a commit. */
export interface RecordedApproval {
  runId: number
  bindingKey: string
  recordedAt: string
  status: 'approved-not-committed'
}

export type AuditEventType =
  | 'reconciliation-run'
  | 'reconciliation-withdrawn'
  | 'review-acknowledged'
  | 'review-withdrawn'
  | 'approval-dialog-opened'
  | 'approval-cancelled'
  | 'approval-refused'
  | 'approval-recorded'
  | 'approval-invalidated'
  | 'commit-started'
  | 'commit-succeeded'
  | 'commit-duplicate'
  | 'commit-failed'
  | 'commit-verification-failed'
  | 'change-blocked'

export interface AuditEvent {
  id: number
  timestamp: string
  type: AuditEventType
  /** Accurate outcome of this event. Commit outcomes are never recorded in this milestone. */
  outcome: string
  detail: string
  runId?: number
  fileNames?: string[]
  /** Storage identity of the import, when known. */
  importIdentity?: string
  /** SHA-256 of each table's original bytes, as hashed by the storage engine, when known. */
  sourceSha256?: Partial<Record<ReconTable, string>>
}

export interface ApprovalEligibility {
  eligible: boolean
  reasons: string[]
  /** Binding of the current state; null when the run is missing or not current. */
  bindingKey: string | null
}

export interface ProvenanceGroup {
  group: 'identifier' | 'monetary' | 'general'
  fields: string[]
  deterministic: number
  aiAssisted: number
  label: 'Deterministic' | 'AI-assisted' | 'Mixed (AI-assisted and Deterministic)'
}

export interface MigrationSummaryTable {
  table: ReconTable
  fileName: string
  fileOrigin: string
  denomination: string
  denominationSource: string
  confirmedAt: string | null
  parsedRecords: number
  /** Active records with no error-level exception. */
  acceptedRecords: number
  /** Deleted records left out by the parser flag. */
  excludedRecords: number
  /** Active records with an error-level exception. */
  rejectedRecords: number
  provenance: ProvenanceGroup[]
}

export interface MigrationSummary {
  runId: number
  reconciliationCompletedAt: string
  status: ReconciliationResult['status']
  tables: MigrationSummaryTable[]
  totals: {
    totalPurchases: number | null
    totalPayments: number | null
    totalCredits: number | null
    outstandingBalance: number | null
  }
  supplierCount: number
  warnings: string[]
  errors: string[]
  target: {
    kind: 'browser-indexeddb'
    description: string
    available: false
  }
}

// ---------------------------------------------------------------------------------------------
// Integration boundary for the next milestone (atomic IndexedDB storage). Types only.
// ---------------------------------------------------------------------------------------------

export interface MigrationCommitRequest {
  approval: RecordedApproval
  runId: number
  tables: { table: ReconTable; fileName: string; mapping: ConfirmedMapping }[]
  report: ReconciliationReport
}

/** Original source bytes for one table, hashed with SHA-256 before any transaction opens. */
export interface SourceFileBytes {
  fileName: string
  bytes: ArrayBuffer | Uint8Array
}

/**
 * Everything the atomic storage engine needs. Every field is re-validated by the engine before a
 * transaction opens; nothing in it (including the approval) is accepted as an authorization.
 */
export interface AtomicMigrationRequest extends MigrationCommitRequest {
  /** The reconciliation run the approval was recorded for (the reducer's authoritative run). */
  run: ReconciliationRun
  /** Raw loaded-file and confirmed-mapping state. Used only to re-check approval currency. */
  context: { files: ParsedFile[]; confirmations: Map<ParsedFile, ConfirmedMapping> }
  /** Original bytes of every source file. */
  sources: Partial<Record<ReconTable, SourceFileBytes>>
  /** UTC ISO 8601 commit timestamp, generated by the caller before the transaction. */
  committedAt: string
}

export type MigrationFailureCode =
  | 'not-approved'
  | 'invalid-request'
  | 'source-mismatch'
  | 'integrity'
  | 'hash-unavailable'
  | 'indexeddb-unavailable'
  | 'open-failed'
  | 'blocked'
  | 'version'
  | 'quota-exceeded'
  | 'constraint'
  | 'registry-conflict'
  | 'aborted'
  | 'interrupted'
  | 'schema'
  | 'verification-failed'
  | 'unknown'

/**
 * Where a failure happened, so the UI never has to guess whether data was written:
 * - before-transaction: nothing was written (validation, hashing or database open failed)
 * - transaction: the transaction aborted and rolled back; nothing was written
 * - after-commit: the transaction COMMITTED (or the identical import already existed), but
 *   read-back verification failed; stored data was NOT rolled back
 */
export type MigrationFailurePhase = 'before-transaction' | 'transaction' | 'after-commit'

export type MigrationCommitResult =
  | {
      ok: true
      /** 'duplicate': the identical import was already committed; nothing was written. */
      outcome: 'committed' | 'duplicate'
      demoStoreId: string
      recordCounts: Record<ReconTable, number>
      /** SHA-256 of each table's original bytes, as hashed by the storage engine. */
      sourceSha256: Record<ReconTable, string>
    }
  | {
      ok: false
      code: MigrationFailureCode
      error: string
      phase: MigrationFailurePhase
      /**
       * Set only for 'verification-failed': the transaction had completed ('committed') or the
       * identical import already existed ('duplicate'). Data was NOT rolled back in either case.
       */
      transactionOutcome?: 'committed' | 'duplicate'
      /** Known once the sources were hashed, i.e. for every phase after validation succeeded. */
      demoStoreId?: string
      sourceSha256?: Record<ReconTable, string>
    }

/**
 * Atomic IndexedDB adapter. It writes every transformed record, the import run (with the
 * reconciliation report) and the registry entry in ONE transaction, or nothing at all.
 * Not connected to the UI until milestone 06B-03.
 */
export interface MigrationCommitAdapter {
  readonly kind: 'indexeddb-atomic'
  commit(request: AtomicMigrationRequest): Promise<MigrationCommitResult>
}
