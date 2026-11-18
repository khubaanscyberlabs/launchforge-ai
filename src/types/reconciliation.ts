/**
 * Types for the supplier financial reconciliation engine (Task 3.1, engine only).
 * All monetary amounts are integer minor units (safe integers). `null` means "not computable":
 * the engine never invents or estimates a figure.
 */

export type ReconTable = 'products' | 'suppliers' | 'purchases' | 'payments' | 'supplier_credits'

export type ReconStatus = 'passed' | 'passed-with-warnings' | 'failed' | 'blocked'

export type ExceptionSeverity = 'error' | 'warning' | 'info'

export interface ReconException {
  code: string
  severity: ExceptionSeverity
  table?: ReconTable
  /** Primary key of the offending record, when it has a usable one. */
  recordId?: string
  /** 1-based row number within the active (non-deleted) records. */
  row?: number
  field?: string
  message: string
}

export interface TableAudit {
  table: ReconTable
  fileName: string
  fileOrigin: string
  denomination: string
  denominationSource: string
  confirmedAt: string | null
  mappingSignature: string
  fieldProvenance: { deterministic: number; aiAssisted: number }
}

export interface FileSummary {
  table: ReconTable
  fileName: string
  declaredRecords: number
  parsedRecords: number
  deletedExcluded: number
  activeRecords: number
}

export interface SupplierReconciliation {
  supplierId: string
  supplierName: string
  purchaseCount: number
  paymentCount: number
  creditCount: number
  /** Sums of valid records only. */
  totalPurchases: number | null
  totalPayments: number | null
  totalCredits: number | null
  /** purchases - payments - credits, or null when the supplier is indeterminate. */
  outstandingBalance: number | null
  isNegative: boolean
  status: 'balanced' | 'outstanding' | 'credit-surplus' | 'indeterminate'
  warning?: string
  /** Human-readable calculation, for audit. */
  explanation: string
  /** Codes of exceptions that involve this supplier. */
  exceptionCodes: string[]
}

export interface InventorySummary {
  productCount: number
  totalQuantityOnHand: number | null
}

export interface PurchaseSettlement {
  fullySettled: number
  partiallySettled: number
  unpaid: number
  overSettled: number
}

export interface AggregateTotals {
  totalPurchases: number | null
  totalPayments: number | null
  totalCredits: number | null
  outstandingBalance: number | null
  /** Amounts of valid records that could not be attributed to a known supplier. */
  unattributedNet: number | null
  /** True when every record's amount was usable. */
  complete: boolean
}

export interface ReconciliationResult {
  status: ReconStatus
  /** Why processing was blocked. Non-empty only when status is 'blocked'. */
  blockers: string[]
  exceptions: ReconException[]
  fileSummaries: FileSummary[]
  tableAudits: TableAudit[]
  suppliers: SupplierReconciliation[]
  inventory: InventorySummary | null
  aggregate: AggregateTotals | null
  settlement: PurchaseSettlement | null
  /** sum(supplier balances) + unattributed net === aggregate outstanding. null if not checkable. */
  invariantHolds: boolean | null
  negativeBalanceSupplierIds: string[]
}

export interface ReconciliationReport {
  reportVersion: 1
  timestamp: string
  currency: { code: string; minorUnitsPerUnit: number; note: string }
  status: ReconStatus
  blockers: string[]
  warnings: string[]
  errors: string[]
  fileSummaries: FileSummary[]
  tableAudits: TableAudit[]
  inventory: InventorySummary | null
  aggregate: (AggregateTotals & { formatted: Record<string, string | null> }) | null
  supplierBalances: (SupplierReconciliation & { formatted: Record<string, string | null> })[]
  exceptions: ReconException[]
  settlement: PurchaseSettlement | null
  invariantHolds: boolean | null
  checksum: { algorithm: 'fnv1a-64'; value: string }
}
