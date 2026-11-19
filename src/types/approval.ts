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

export interface AuditEvent {
  id: number
  timestamp: string
  type: AuditEventType
  /** Accurate outcome of this event. Commit outcomes are never recorded in this milestone. */
  outcome: string
  detail: string
  runId?: number
  fileNames?: string[]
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

export type MigrationCommitResult =
  | { ok: true; demoStoreId: string; recordCounts: Record<ReconTable, number> }
  | { ok: false; error: string }

/**
 * Implemented by the next milestone. It must write every transformed record and the
 * reconciliation report in ONE atomic IndexedDB transaction, or nothing at all.
 */
export interface MigrationCommitAdapter {
  readonly kind: 'indexeddb-atomic'
  commit(request: MigrationCommitRequest, signal?: AbortSignal): Promise<MigrationCommitResult>
}
