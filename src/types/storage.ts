/**
 * Browser-local IndexedDB demo store types (milestone 06B-02, storage foundation only).
 * All monetary values are integer minor units stored as JavaScript safe integers.
 */

import type { ReconTable, ReconciliationReport } from './reconciliation'

export type BusinessStore =
  'products' | 'suppliers' | 'purchases' | 'purchaseLines' | 'payments' | 'credits'
export type DemoStoreName = 'importRegistry' | 'importRuns' | BusinessStore

/** Exact stored value. Integers (including minor units) are safe integers; decimals stay strings. */
export type StoredValue = string | number | boolean | null

export interface StoredBusinessRecord {
  /** Compound primary key part 1: the import this record belongs to. */
  importIdentity: string
  /** Compound primary key part 2: the record's source identifier (for example PROD_ID). */
  sourceKey: string
  importRunId: string
  sourceTable: ReconTable
  sourceFileSha256: string
  /** 0-based record index in the original DBF file. */
  sourceRecordIndex: number
  /** Supplier reference, for indexed per-supplier reads (absent for suppliers themselves). */
  supplierKey?: string
  /** Purchase reference for payments and credits. */
  purchaseKey?: string
  /** Transformed values keyed by the confirmed modern field name. */
  fields: Record<string, StoredValue>
  /** Modern names of fields holding integer minor units. */
  minorUnitFields: string[]
}

export interface StoredSourceFile {
  table: ReconTable
  fileName: string
  sha256: string
  byteLength: number
  origin: string
  denomination: string
  denominationSource: string
  confirmedAt: string | null
}

export interface StoredFieldDecision {
  legacyName: string
  legacyType: string
  length: number
  decimalCount: number
  modernName: string
  targetType: string
  nullable: boolean
  role: string
  status: string
  provenance: string
  transformationNote: string
  denomination: string | null
  conversion: string | null
}

export interface ImportTotals {
  totalPurchases: number
  totalPayments: number
  totalCredits: number
  outstandingBalance: number
}

export interface ImportRunRecord {
  importRunId: string
  importIdentity: string
  sourceManifestHash: string
  mappingIdentity: string
  transformationRulesVersion: string
  committedAt: string
  outcome: 'success'
  /** Session reconciliation run number the approval was bound to. */
  reconciliationRunId: number
  approvalRecordedAt: string
  sources: StoredSourceFile[]
  mappings: Record<ReconTable, StoredFieldDecision[]>
  recordCounts: Record<BusinessStore, number>
  totals: ImportTotals
  reconciliationReport: ReconciliationReport
}

export interface ImportRegistryRecord {
  /** Unique IndexedDB primary key. */
  importIdentity: string
  sourceManifestHash: string
  mappingIdentity: string
  transformationRulesVersion: string
  importRunId: string
  committedAt: string
  /** Written only by a successful atomic commit. */
  outcome: 'success'
  recordCount: number
}

export interface DatasetIdentity {
  importIdentity: string
  sourceManifestHash: string
  mappingIdentity: string
  transformationRulesVersion: string
  files: { table: ReconTable; sha256: string; byteLength: number }[]
}
