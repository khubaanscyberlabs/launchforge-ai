/**
 * Atomic browser-local migration commit (milestone 06B-02, storage foundation only).
 *
 * Lifecycle:
 * 1. prepareAtomicMigration (async, before any transaction):
 *    re-validates the explicit approval against the run and the raw mapping context, proves the
 *    supplied bytes reproduce the parsed sources, hashes the original bytes with SHA-256, derives
 *    the deterministic import identity, transforms every record with the confirmed mappings, and
 *    checks counts, references and exact integer totals against the approved reconciliation.
 * 2. commitPreparedMigration: ONE read-write transaction over every store. It checks the registry,
 *    returns an idempotent no-op for an identical committed import, and otherwise adds
 *    (never puts) the registry entry, the import run and every record. Success is reported only
 *    from the transaction's complete event; any error aborts the whole batch.
 * 3. verifyCommittedImport: a read-only read-back of counts and integer totals.
 *
 * Nothing here performs network I/O, and no awaits or timers run inside an open transaction.
 * Not connected to the UI until milestone 06B-03.
 */

import type {
  AtomicMigrationRequest,
  MigrationCommitAdapter,
  MigrationCommitResult,
  MigrationFailureCode,
  RecordedApproval,
  SourceFileBytes
} from '@/types/approval'
import type { ConfirmedMapping, FieldMapping } from '@/types/mapping'
import type { ReconTable } from '@/types/reconciliation'
import type { ParsedFile } from '@/types/schema'
import type {
  BusinessStore,
  DatasetIdentity,
  DemoStoreName,
  ImportRegistryRecord,
  ImportRunRecord,
  ImportTotals,
  StoredBusinessRecord,
  StoredSourceFile,
  StoredValue
} from '@/types/storage'
import { buildCommitRequest, evaluateApprovalEligibility, isApprovalCurrent } from '../approvalGate'
import type { ApprovalContext } from '../approvalGate'
import { DBFParser } from '../dbfParser'
import { buildPreview } from '../previewTransform'
import { generateReconciliationReport } from '../reconciliation'
import { ALL_STORES, BUSINESS_STORES, openDemoStore } from './demoStoreSchema'
import type { OpenOptions } from './demoStoreSchema'
import {
  CANONICAL_TABLE_ORDER,
  HashUnavailableError,
  canonicalJson,
  TRANSFORMATION_RULES_VERSION,
  computeDatasetIdentity,
  fieldDecisions,
  sha256Hex
} from './sourceIdentity'
import { classifyStorageError } from './storageErrors'
import type { StorageFailure } from './storageErrors'

export const STORE_FOR_TABLE: Record<ReconTable, BusinessStore> = {
  products: 'products',
  suppliers: 'suppliers',
  purchases: 'purchases',
  payments: 'payments',
  supplier_credits: 'credits'
}

const PRIMARY_KEY: Record<ReconTable, string> = {
  products: 'PROD_ID',
  suppliers: 'SUPP_ID',
  purchases: 'PURCH_ID',
  payments: 'PAY_ID',
  supplier_credits: 'CREDIT_ID'
}

const AMOUNT_FIELD: Partial<Record<ReconTable, string>> = {
  purchases: 'TOTAL_AMT',
  payments: 'PAY_AMT',
  supplier_credits: 'CRED_AMT'
}

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER)

export interface PreparedMigration {
  identity: DatasetIdentity
  registry: ImportRegistryRecord
  run: ImportRunRecord
  records: Record<BusinessStore, StoredBusinessRecord[]>
  expected: {
    counts: Record<BusinessStore, number>
    totals: ImportTotals
    /** Modern names of the amount fields used for read-back totals. */
    amountFields: Partial<Record<BusinessStore, string>>
  }
}

export type PrepareResult =
  | { ok: true; prepared: PreparedMigration }
  | { ok: false; code: MigrationFailureCode; reasons: string[] }

const refuse = (code: MigrationFailureCode, ...reasons: string[]): PrepareResult => ({
  ok: false,
  code,
  reasons
})

// ---------------------------------------------------------------------------------------------
// Request construction (approval gate boundary)
// ---------------------------------------------------------------------------------------------

/**
 * Builds the atomic request from the approval gate's state and the original source bytes.
 * Throws unless the approval is current; the storage engine re-validates everything anyway.
 */
export function buildAtomicMigrationRequest(
  approval: RecordedApproval | null,
  ctx: ApprovalContext,
  sources: Partial<Record<ReconTable, SourceFileBytes>>,
  committedAt: string
): AtomicMigrationRequest {
  const base = buildCommitRequest(approval, ctx, committedAt)
  return {
    ...base,
    run: ctx.run as NonNullable<ApprovalContext['run']>,
    context: { files: ctx.files, confirmations: ctx.confirmations },
    sources,
    committedAt
  }
}

// ---------------------------------------------------------------------------------------------
// Source byte verification
// ---------------------------------------------------------------------------------------------

function toArrayBuffer(bytes: ArrayBuffer | Uint8Array): ArrayBuffer {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  const copy = new Uint8Array(view.byteLength)
  copy.set(view)
  return copy.buffer
}

/** Returns null when the bytes parse to exactly the snapshot's parsed file, otherwise why not. */
export function sourceBytesMismatch(
  bytes: ArrayBuffer | Uint8Array,
  file: ParsedFile
): string | null {
  try {
    const data = toArrayBuffer(bytes)
    const parser = new DBFParser()
    const header = parser.extractHeader(data)
    const h = file.header
    if (
      header.version !== h.version ||
      header.recordCount !== h.recordCount ||
      header.headerSize !== h.headerSize ||
      header.recordSize !== h.recordSize ||
      header.lastUpdate.getTime() !== h.lastUpdate.getTime()
    ) {
      return 'header differs from the reconciled file'
    }
    if (!parser.validateFileStructure(header, data.byteLength)) return 'file structure is invalid'
    const descriptors = parser.extractFieldDescriptors(data, header)
    if (
      descriptors.length !== file.descriptors.length ||
      descriptors.some((d, i) => {
        const o = file.descriptors[i]
        return (
          d.name !== o.name ||
          d.type !== o.type ||
          d.length !== o.length ||
          d.decimalCount !== o.decimalCount ||
          d.byteOffset !== o.byteOffset
        )
      })
    ) {
      return 'field descriptors differ from the reconciled file'
    }
    const records = parser.extractRecords(data, header, descriptors)
    if (records.length !== file.records.length)
      return 'record count differs from the reconciled file'
    for (let i = 0; i < records.length; i++) {
      const a = records[i]
      const b = file.records[i]
      if (a.isDeleted !== b.isDeleted) return `record ${i} deletion flag differs`
      const keys = Object.keys(b.rawValues)
      if (Object.keys(a.rawValues).length !== keys.length) return `record ${i} differs`
      for (const key of keys) {
        if (a.rawValues[key] !== b.rawValues[key]) return `record ${i} differs`
      }
    }
    return null
  } catch {
    return 'bytes could not be parsed'
  }
}

// ---------------------------------------------------------------------------------------------
// Preparation
// ---------------------------------------------------------------------------------------------

const isIsoTimestamp = (value: unknown): value is string =>
  typeof value === 'string' &&
  !Number.isNaN(Date.parse(value)) &&
  new Date(value).toISOString() === value

function storedValue(mapping: FieldMapping, value: string | boolean | null): StoredValue | Error {
  if (value === null) return null
  if (mapping.targetType === 'integer') {
    if (typeof value !== 'string' || !/^-?\d+$/.test(value)) return new Error('not an integer')
    const n = Number(value)
    // Exact: the canonical decimal string must round-trip through a safe integer.
    if (!Number.isSafeInteger(n) || String(n) !== value)
      return new Error('outside the safe integer range')
    return n
  }
  return value
}

export async function prepareAtomicMigration(
  request: AtomicMigrationRequest
): Promise<PrepareResult> {
  // --- Shape ---------------------------------------------------------------------------------
  if (!request || typeof request !== 'object')
    return refuse('invalid-request', 'The request is missing.')
  const { run, approval, context, sources, committedAt } = request
  if (!run || !run.result || !run.snapshot)
    return refuse('invalid-request', 'The reconciliation run is missing.')
  if (!context || !Array.isArray(context.files) || !(context.confirmations instanceof Map)) {
    return refuse('invalid-request', 'The source and mapping context is missing or malformed.')
  }
  if (!isIsoTimestamp(committedAt))
    return refuse('invalid-request', 'committedAt must be a UTC ISO 8601 timestamp.')
  if (!sources || typeof sources !== 'object')
    return refuse('invalid-request', 'Source bytes are missing.')

  // --- Approval: recomputed, never accepted from the request --------------------------------
  if (!approval || approval.status !== 'approved-not-committed') {
    return refuse('not-approved', 'There is no recorded explicit approval.')
  }
  if (approval.runId !== run.id || request.runId !== run.id) {
    return refuse('not-approved', 'The approval is for a different reconciliation run.')
  }
  const eligibility = evaluateApprovalEligibility({
    files: context.files,
    confirmations: context.confirmations,
    run
  })
  if (!isApprovalCurrent(approval, eligibility)) {
    return refuse(
      'not-approved',
      'The approval is not current for this exact snapshot.',
      ...eligibility.reasons
    )
  }

  // --- Request tables must be exactly the approved snapshot ----------------------------------
  const mappings = {} as Record<ReconTable, ConfirmedMapping>
  for (const table of CANONICAL_TABLE_ORDER) {
    const snap = run.snapshot[table]
    const listed = request.tables?.filter(t => t.table === table) ?? []
    if (!snap || listed.length !== 1 || listed[0].mapping !== snap.mapping) {
      return refuse('invalid-request', `${table}.dbf is not the approved confirmed mapping.`)
    }
    mappings[table] = snap.mapping
  }
  if (request.tables.length !== CANONICAL_TABLE_ORDER.length) {
    return refuse('invalid-request', 'The request must list exactly the five approved tables.')
  }
  if (!request.report || request.report.status !== run.result.status) {
    return refuse('invalid-request', 'The reconciliation report does not match the approved run.')
  }

  // --- Source bytes: present, matching names, and reproducing the reconciled files -----------
  const bytesFor = {} as Record<ReconTable, ArrayBuffer | Uint8Array>
  for (const table of CANONICAL_TABLE_ORDER) {
    const source = sources[table]
    const file = mappings[table].file
    if (!source || !(source.bytes instanceof ArrayBuffer || source.bytes instanceof Uint8Array)) {
      return refuse('source-mismatch', `Original bytes for ${table}.dbf are missing.`)
    }
    if (source.bytes.byteLength === 0)
      return refuse('source-mismatch', `${table}.dbf bytes are empty.`)
    if (source.fileName !== file.fileName) {
      return refuse('source-mismatch', `${table}.dbf bytes are labelled ${source.fileName}.`)
    }
    const why = sourceBytesMismatch(source.bytes, file)
    if (why)
      return refuse(
        'source-mismatch',
        `${table}.dbf bytes do not match the approved source: ${why}.`
      )
    bytesFor[table] = source.bytes
  }

  // --- SHA-256 of the original bytes and the deterministic identity -------------------------
  let identity: DatasetIdentity
  try {
    const hashed = await Promise.all(
      CANONICAL_TABLE_ORDER.map(async table => ({
        table,
        sha256: await sha256Hex(bytesFor[table]),
        byteLength: bytesFor[table].byteLength
      }))
    )
    identity = await computeDatasetIdentity(hashed, mappings, TRANSFORMATION_RULES_VERSION)
  } catch (error) {
    if (error instanceof HashUnavailableError) return refuse('hash-unavailable', error.message)
    return refuse('integrity', 'The dataset identity could not be computed.')
  }
  const shaOf = Object.fromEntries(identity.files.map(f => [f.table, f.sha256])) as Record<
    ReconTable,
    string
  >
  const importRunId = `${identity.importIdentity}/run`

  // --- Transform every record with the confirmed mappings -----------------------------------
  const records = Object.fromEntries(
    BUSINESS_STORES.map(s => [s, [] as StoredBusinessRecord[]])
  ) as Record<BusinessStore, StoredBusinessRecord[]>
  const modernOf = {} as Record<ReconTable, Map<string, string>>
  for (const table of CANONICAL_TABLE_ORDER) {
    const confirmed = mappings[table]
    let preview
    try {
      preview = buildPreview(confirmed)
    } catch (error) {
      return refuse(
        'integrity',
        `${table}.dbf cannot be transformed: ${error instanceof Error ? error.message : 'error'}.`
      )
    }
    const summary = run.result.fileSummaries.find(f => f.table === table)
    if (
      !summary ||
      summary.activeRecords !== preview.rows.length ||
      summary.deletedExcluded !== preview.deletedExcluded
    ) {
      return refuse(
        'integrity',
        `${table}.dbf record counts differ from the approved reconciliation.`
      )
    }
    const fields = confirmed.table.fields.map(f => f.mapping)
    const modern = new Map(fields.map(m => [m.legacyField.name, m.modernName]))
    modernOf[table] = modern
    const minorUnitFields = fields.filter(m => m.role === 'monetary').map(m => m.modernName)
    const pk = modern.get(PRIMARY_KEY[table])
    if (!pk) return refuse('integrity', `${table}.dbf has no primary key mapping.`)
    const seen = new Set<string>()
    for (const row of preview.rows) {
      const stored: Record<string, StoredValue> = {}
      for (const m of fields) {
        const cell = row.transformedValues[m.modernName]
        if (!cell)
          return refuse('integrity', `${table}.dbf row ${row.id + 1} is missing ${m.modernName}.`)
        if (cell.nullFromValue) {
          return refuse(
            'integrity',
            `${table}.dbf row ${row.id + 1}: a non-null ${m.legacyField.name} would be stored as null.`
          )
        }
        const value = storedValue(m, cell.value)
        if (value instanceof Error) {
          return refuse(
            'integrity',
            `${table}.dbf row ${row.id + 1}: ${m.legacyField.name} is ${value.message}.`
          )
        }
        stored[m.modernName] = value
      }
      const sourceKey = stored[pk]
      if (typeof sourceKey !== 'string' || sourceKey === '') {
        return refuse('integrity', `${table}.dbf row ${row.id + 1} has no ${PRIMARY_KEY[table]}.`)
      }
      if (seen.has(sourceKey))
        return refuse('integrity', `${table}.dbf has duplicate ${PRIMARY_KEY[table]} ${sourceKey}.`)
      seen.add(sourceKey)
      const supplier = table === 'suppliers' ? undefined : stored[modern.get('SUPP_ID') ?? '']
      const purchase =
        table === 'payments' || table === 'supplier_credits'
          ? stored[modern.get('PURCH_ID') ?? '']
          : undefined
      records[STORE_FOR_TABLE[table]].push({
        importIdentity: identity.importIdentity,
        sourceKey,
        importRunId,
        sourceTable: table,
        sourceFileSha256: shaOf[table],
        sourceRecordIndex: row.id,
        ...(typeof supplier === 'string' ? { supplierKey: supplier } : {}),
        ...(typeof purchase === 'string' ? { purchaseKey: purchase } : {}),
        fields: stored,
        minorUnitFields
      })
    }
  }

  // --- Relationships ------------------------------------------------------------------------
  const keys = (store: BusinessStore) => new Set(records[store].map(r => r.sourceKey))
  const supplierKeys = keys('suppliers')
  const purchaseKeys = keys('purchases')
  const productKeys = keys('products')
  for (const store of ['products', 'purchases', 'payments', 'credits'] as const) {
    const orphan = records[store].find(r => !r.supplierKey || !supplierKeys.has(r.supplierKey))
    if (orphan)
      return refuse('integrity', `${store} ${orphan.sourceKey} references an unknown supplier.`)
  }
  for (const store of ['payments', 'credits'] as const) {
    const orphan = records[store].find(r => !r.purchaseKey || !purchaseKeys.has(r.purchaseKey))
    if (orphan)
      return refuse('integrity', `${store} ${orphan.sourceKey} references an unknown purchase.`)
  }
  const productField = modernOf.purchases.get('PROD_ID') ?? ''
  const orphanProduct = records.purchases.find(
    r => !productKeys.has(String(r.fields[productField]))
  )
  if (orphanProduct)
    return refuse('integrity', `purchase ${orphanProduct.sourceKey} references an unknown product.`)

  // --- Exact integer totals against the approved reconciliation ------------------------------
  const amountFields: Partial<Record<BusinessStore, string>> = {}
  const sums = {} as Record<'purchases' | 'payments' | 'credits', bigint>
  for (const table of ['purchases', 'payments', 'supplier_credits'] as const) {
    const store = STORE_FOR_TABLE[table] as 'purchases' | 'payments' | 'credits'
    const field = modernOf[table].get(AMOUNT_FIELD[table] as string)
    if (!field) return refuse('integrity', `${table}.dbf has no amount mapping.`)
    amountFields[store] = field
    let total = 0n
    for (const r of records[store]) {
      const v = r.fields[field]
      if (typeof v !== 'number' || !Number.isSafeInteger(v)) {
        return refuse('integrity', `${store} ${r.sourceKey} has no exact integer amount.`)
      }
      total += BigInt(v)
    }
    sums[store] = total
  }
  const outstanding = sums.purchases - sums.payments - sums.credits
  const agg = run.result.aggregate
  const all = [sums.purchases, sums.payments, sums.credits, outstanding]
  if (all.some(v => v > MAX_SAFE || v < -MAX_SAFE))
    return refuse('integrity', 'A financial total exceeds the safe range.')
  const totals: ImportTotals = {
    totalPurchases: Number(sums.purchases),
    totalPayments: Number(sums.payments),
    totalCredits: Number(sums.credits),
    outstandingBalance: Number(outstanding)
  }
  if (
    !agg ||
    agg.totalPurchases !== totals.totalPurchases ||
    agg.totalPayments !== totals.totalPayments ||
    agg.totalCredits !== totals.totalCredits ||
    agg.outstandingBalance !== totals.outstandingBalance
  ) {
    return refuse(
      'integrity',
      'Transformed record totals differ from the approved reconciliation totals.'
    )
  }

  // --- The stored report is regenerated from the approved run at the commit timestamp --------
  const reconciliationReport = generateReconciliationReport(run.result, committedAt)
  const counts = Object.fromEntries(BUSINESS_STORES.map(s => [s, records[s].length])) as Record<
    BusinessStore,
    number
  >
  const reportCounts = Object.fromEntries(
    reconciliationReport.fileSummaries.map(f => [STORE_FOR_TABLE[f.table], f.activeRecords])
  )
  if (
    CANONICAL_TABLE_ORDER.some(t => reportCounts[STORE_FOR_TABLE[t]] !== counts[STORE_FOR_TABLE[t]])
  ) {
    return refuse(
      'integrity',
      'The reconciliation report counts differ from the records to be stored.'
    )
  }

  const audits = new Map(run.result.tableAudits.map(a => [a.table, a]))
  const storedSources: StoredSourceFile[] = identity.files.map(f => {
    const a = audits.get(f.table)
    return {
      table: f.table,
      fileName: mappings[f.table].file.fileName,
      sha256: f.sha256,
      byteLength: f.byteLength,
      origin: a?.fileOrigin ?? 'unknown',
      denomination: a?.denomination ?? 'unknown',
      denominationSource: a?.denominationSource ?? 'unknown',
      confirmedAt: a?.confirmedAt ?? null
    }
  })
  const recordCount = Object.values(counts).reduce((n, c) => n + c, 0)

  const runRecord: ImportRunRecord = {
    importRunId,
    importIdentity: identity.importIdentity,
    sourceManifestHash: identity.sourceManifestHash,
    mappingIdentity: identity.mappingIdentity,
    transformationRulesVersion: identity.transformationRulesVersion,
    committedAt,
    outcome: 'success',
    reconciliationRunId: run.id,
    approvalRecordedAt: approval.recordedAt,
    sources: storedSources,
    mappings: Object.fromEntries(
      CANONICAL_TABLE_ORDER.map(t => [t, fieldDecisions(mappings[t])])
    ) as ImportRunRecord['mappings'],
    recordCounts: counts,
    totals,
    reconciliationReport
  }
  const registry: ImportRegistryRecord = {
    importIdentity: identity.importIdentity,
    sourceManifestHash: identity.sourceManifestHash,
    mappingIdentity: identity.mappingIdentity,
    transformationRulesVersion: identity.transformationRulesVersion,
    importRunId,
    committedAt,
    outcome: 'success',
    recordCount
  }
  return {
    ok: true,
    prepared: {
      identity,
      registry,
      run: runRecord,
      records,
      expected: { counts, totals, amountFields }
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Atomic commit
// ---------------------------------------------------------------------------------------------

export interface CommitHooks {
  /** Test seam: called synchronously before each add inside the transaction. May throw. */
  beforeAdd?: (store: DemoStoreName, index: number) => void
}

export type CommitOutcome =
  | { status: 'committed' | 'duplicate'; registry: ImportRegistryRecord }
  | ({ status: 'failed' } & StorageFailure)

class RegistryConflictError extends Error {
  constructor() {
    super('registry conflict')
    this.name = 'RegistryConflictError'
  }
}

/**
 * Commits a prepared migration in ONE read-write transaction over every store, or nothing.
 * Resolves only from the transaction's complete or abort event. Never rejects.
 */
export function commitPreparedMigration(
  db: IDBDatabase,
  prepared: PreparedMigration,
  hooks: CommitHooks = {}
): Promise<CommitOutcome> {
  return new Promise(resolve => {
    let tx: IDBTransaction
    try {
      tx = db.transaction([...ALL_STORES], 'readwrite')
    } catch (error) {
      resolve({ status: 'failed', ...classifyStorageError(error, 'interrupted') })
      return
    }
    let duplicate: ImportRegistryRecord | null = null
    let cause: unknown = null
    const fail = (error: unknown) => {
      if (cause === null) cause = error
      try {
        tx.abort()
      } catch {
        // already finished or aborting
      }
    }
    tx.oncomplete = () =>
      resolve(
        duplicate
          ? { status: 'duplicate', registry: duplicate }
          : { status: 'committed', registry: prepared.registry }
      )
    tx.onabort = () =>
      resolve({ status: 'failed', ...classifyStorageError(cause ?? tx.error, 'aborted') })

    try {
      const registry = tx.objectStore('importRegistry')
      const lookup = registry.get(prepared.registry.importIdentity)
      lookup.onsuccess = () => {
        const existing = lookup.result as ImportRegistryRecord | undefined
        if (existing) {
          const same =
            existing.outcome === 'success' &&
            existing.sourceManifestHash === prepared.registry.sourceManifestHash &&
            existing.mappingIdentity === prepared.registry.mappingIdentity &&
            existing.transformationRulesVersion === prepared.registry.transformationRulesVersion
          if (same)
            duplicate = existing // idempotent no-op: write nothing, let the transaction complete
          else fail(new RegistryConflictError())
          return
        }
        try {
          hooks.beforeAdd?.('importRegistry', 0)
          registry.add(prepared.registry) // add rejects an existing key; never overwrites
          hooks.beforeAdd?.('importRuns', 0)
          tx.objectStore('importRuns').add(prepared.run)
          for (const store of BUSINESS_STORES) {
            const target = tx.objectStore(store)
            prepared.records[store].forEach((record, index) => {
              hooks.beforeAdd?.(store, index)
              target.add(record)
            })
          }
        } catch (error) {
          fail(error)
        }
      }
    } catch (error) {
      fail(error)
    }
  })
}

// ---------------------------------------------------------------------------------------------
// Read-back
// ---------------------------------------------------------------------------------------------

export interface VerificationResult {
  ok: boolean
  counts: Record<BusinessStore, number>
  totals: Partial<Record<'purchases' | 'payments' | 'credits', number>>
  mismatches: string[]
}

/** Canonical text of a value, or null when it cannot be canonically encoded (e.g. a float). */
function canonicalOrNull(value: unknown): string | null {
  try {
    return canonicalJson(value)
  } catch {
    return null
  }
}

/** Every persisted property of a business record, in a fixed shape for exact comparison. */
const recordShape = (r: StoredBusinessRecord) => ({
  importIdentity: r.importIdentity,
  sourceKey: r.sourceKey,
  importRunId: r.importRunId,
  sourceTable: r.sourceTable,
  sourceFileSha256: r.sourceFileSha256,
  sourceRecordIndex: r.sourceRecordIndex,
  supplierKey: r.supplierKey ?? null,
  purchaseKey: r.purchaseKey ?? null,
  fields: r.fields,
  minorUnitFields: r.minorUnitFields
})

/** Registry fields that must match exactly. committedAt may differ for a duplicate attempt. */
const registryShape = (r: ImportRegistryRecord) => ({
  importIdentity: r.importIdentity,
  sourceManifestHash: r.sourceManifestHash,
  mappingIdentity: r.mappingIdentity,
  transformationRulesVersion: r.transformationRulesVersion,
  importRunId: r.importRunId,
  outcome: r.outcome,
  recordCount: r.recordCount
})

/**
 * Run fields determined by the import identity. Excluded because they may legitimately differ for
 * a duplicate attempt: commit and approval timestamps, the session run number, the report
 * timestamp and checksum, and per-file origin, file name and denomination provenance (which are not
 * part of the identity).
 */
const runShape = (r: ImportRunRecord) => ({
  importRunId: r.importRunId,
  importIdentity: r.importIdentity,
  sourceManifestHash: r.sourceManifestHash,
  mappingIdentity: r.mappingIdentity,
  transformationRulesVersion: r.transformationRulesVersion,
  outcome: r.outcome,
  sources: r.sources.map(f => ({ table: f.table, sha256: f.sha256, byteLength: f.byteLength })),
  mappings: r.mappings,
  recordCounts: r.recordCounts,
  totals: r.totals,
  report: {
    status: r.reconciliationReport.status,
    aggregate: r.reconciliationReport.aggregate
      ? {
          totalPurchases: r.reconciliationReport.aggregate.totalPurchases,
          totalPayments: r.reconciliationReport.aggregate.totalPayments,
          totalCredits: r.reconciliationReport.aggregate.totalCredits,
          outstandingBalance: r.reconciliationReport.aggregate.outstandingBalance
        }
      : null,
    fileSummaries: r.reconciliationReport.fileSummaries.map(f => ({
      table: f.table,
      activeRecords: f.activeRecords,
      deletedExcluded: f.deletedExcluded
    })),
    supplierBalances: r.reconciliationReport.supplierBalances.map(b => ({
      supplierId: b.supplierId,
      outstandingBalance: b.outstandingBalance
    }))
  }
})

/**
 * Read-only read-back of everything stored for the import identity, compared exactly with the
 * prepared migration: the registry entry, the import run and every business record (identity,
 * ownership, source key and index, source SHA-256, references, every transformed field value and
 * the minor-unit field list), including missing and unexpected records. Neither the stored data
 * nor the prepared migration is modified. Mismatch messages name stores and source keys only.
 */
export function verifyCommittedImport(
  db: IDBDatabase,
  prepared: PreparedMigration
): Promise<VerificationResult> {
  const identity = prepared.registry.importIdentity
  return new Promise(resolve => {
    const counts = {} as Record<BusinessStore, number>
    const totals: VerificationResult['totals'] = {}
    const mismatches: string[] = []
    let tx: IDBTransaction
    try {
      tx = db.transaction([...ALL_STORES], 'readonly')
    } catch {
      resolve({ ok: false, counts, totals, mismatches: ['The demo store could not be read.'] })
      return
    }
    const reg = tx.objectStore('importRegistry').get(identity)
    const run = tx.objectStore('importRuns').get(prepared.registry.importRunId)
    const stored = {} as Record<BusinessStore, StoredBusinessRecord[]>
    for (const store of BUSINESS_STORES) {
      const req = tx.objectStore(store).index('byImport').getAll(identity)
      req.onsuccess = () => {
        stored[store] = req.result as StoredBusinessRecord[]
      }
    }
    tx.onabort = () =>
      resolve({ ok: false, counts, totals, mismatches: ['The read-back transaction was aborted.'] })
    tx.oncomplete = () => {
      // --- Registry and run linkage ---
      const registry = reg.result as ImportRegistryRecord | undefined
      const runRecord = run.result as ImportRunRecord | undefined
      if (!registry) mismatches.push('The registry entry is missing.')
      else if (
        canonicalOrNull(registryShape(registry)) !==
        canonicalOrNull(registryShape(prepared.registry))
      ) {
        mismatches.push('The registry entry differs from the expected import.')
      }
      if (!runRecord) mismatches.push('The import run is missing.')
      else {
        if (registry && registry.importRunId !== runRecord.importRunId)
          mismatches.push('The registry entry does not link to the import run.')
        if (canonicalOrNull(runShape(runRecord)) !== canonicalOrNull(runShape(prepared.run))) {
          mismatches.push('The import run differs from the expected import.')
        }
      }

      // --- Business records, compared one by one ---
      for (const store of BUSINESS_STORES) {
        const rows = stored[store] ?? []
        counts[store] = rows.length
        if (rows.length !== prepared.expected.counts[store]) {
          mismatches.push(
            `${store}: expected ${prepared.expected.counts[store]} records, found ${rows.length}.`
          )
        }
        const expectedByKey = new Map(prepared.records[store].map(r => [r.sourceKey, r]))
        const seen = new Set<string>()
        for (const row of rows) {
          const key = typeof row.sourceKey === 'string' ? row.sourceKey : String(row.sourceKey)
          if (seen.has(key)) mismatches.push(`${store} ${key}: stored more than once.`)
          seen.add(key)
          const expected = expectedByKey.get(key)
          if (!expected) {
            mismatches.push(`${store} ${key}: unexpected record.`)
            continue
          }
          const actual = canonicalOrNull(recordShape(row))
          if (actual === null)
            mismatches.push(
              `${store} ${key}: contains a value that is not exact (for example a non-integer number).`
            )
          else if (actual !== canonicalOrNull(recordShape(expected)))
            mismatches.push(`${store} ${key}: differs from the expected record.`)
        }
        for (const key of expectedByKey.keys()) {
          if (!seen.has(key)) mismatches.push(`${store} ${key}: missing.`)
        }

        // --- Exact integer totals (also implied by the record comparison) ---
        const field = prepared.expected.amountFields[store]
        if (field && (store === 'purchases' || store === 'payments' || store === 'credits')) {
          let sum = 0n
          let exact = true
          for (const r of rows) {
            const v = r.fields?.[field]
            if (typeof v === 'number' && Number.isSafeInteger(v)) sum += BigInt(v)
            else exact = false
          }
          if (exact) totals[store] = Number(sum)
        }
      }
      const e = prepared.expected.totals
      if (totals.purchases !== e.totalPurchases) mismatches.push('Stored purchase total differs.')
      if (totals.payments !== e.totalPayments) mismatches.push('Stored payment total differs.')
      if (totals.credits !== e.totalCredits) mismatches.push('Stored credit total differs.')
      resolve({ ok: mismatches.length === 0, counts, totals, mismatches })
    }
  })
}

/**
 * Failure result for a read-back mismatch. A completed transaction is never described as rolled
 * back: the message states what was (or already was) committed.
 */
export function verificationFailureResult(
  outcome: 'committed' | 'duplicate',
  mismatches: string[],
  evidence: { demoStoreId?: string; sourceSha256?: Record<ReconTable, string> } = {}
): MigrationCommitResult {
  const lead =
    outcome === 'committed'
      ? 'The transaction COMMITTED and its data remains stored, but read-back verification failed. It was not rolled back.'
      : 'An identical import was already committed. Nothing new was written, but the stored import failed read-back verification.'
  return {
    ok: false,
    code: 'verification-failed',
    phase: 'after-commit',
    transactionOutcome: outcome,
    error: `${lead} ${mismatches.join(' ')}`,
    ...evidence
  }
}

function readAll<T>(
  db: IDBDatabase,
  store: DemoStoreName,
  query?: (s: IDBObjectStore) => IDBRequest
): Promise<T[]> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readonly')
    const req = query ? query(tx.objectStore(store)) : tx.objectStore(store).getAll()
    tx.oncomplete = () => resolve(req.result as T[])
    tx.onabort = () => reject(tx.error)
  })
}

export const listImportRegistry = (db: IDBDatabase) =>
  readAll<ImportRegistryRecord>(db, 'importRegistry')

export const readImportRecords = (db: IDBDatabase, store: BusinessStore, importIdentity: string) =>
  readAll<StoredBusinessRecord>(db, store, s => s.index('byImport').getAll(importIdentity))

export async function getImportRun(
  db: IDBDatabase,
  importRunId: string
): Promise<ImportRunRecord | undefined> {
  const [run] = await readAll<ImportRunRecord>(db, 'importRuns', s => s.getAll(importRunId))
  return run
}

// ---------------------------------------------------------------------------------------------
// Adapter
// ---------------------------------------------------------------------------------------------

export interface AdapterOptions extends OpenOptions {
  hooks?: CommitHooks
}

export function createIndexedDbMigrationAdapter(
  options: AdapterOptions = {}
): MigrationCommitAdapter {
  return {
    kind: 'indexeddb-atomic',
    async commit(request: AtomicMigrationRequest): Promise<MigrationCommitResult> {
      const prepared = await prepareAtomicMigration(request)
      if (!prepared.ok) {
        return {
          ok: false,
          code: prepared.code,
          phase: 'before-transaction',
          error: `Nothing was written. ${prepared.reasons.join(' ')}`
        }
      }
      const p = prepared.prepared
      const evidence = {
        demoStoreId: p.identity.importIdentity,
        sourceSha256: Object.fromEntries(p.identity.files.map(f => [f.table, f.sha256])) as Record<
          ReconTable,
          string
        >
      }
      const opened = await openDemoStore(options)
      if (!opened.ok)
        return {
          ok: false,
          code: opened.code,
          phase: 'before-transaction',
          error: opened.message,
          ...evidence
        }
      const db = opened.db
      try {
        const outcome = await commitPreparedMigration(db, p, options.hooks)
        if (outcome.status === 'failed') {
          return {
            ok: false,
            code: outcome.code,
            phase: 'transaction',
            error: outcome.message,
            ...evidence
          }
        }
        const verification = await verifyCommittedImport(db, p)
        if (!verification.ok)
          return verificationFailureResult(outcome.status, verification.mismatches, evidence)
        const recordCounts = Object.fromEntries(
          CANONICAL_TABLE_ORDER.map(t => [t, p.expected.counts[STORE_FOR_TABLE[t]]])
        ) as Record<ReconTable, number>
        return {
          ok: true,
          outcome: outcome.status,
          demoStoreId: evidence.demoStoreId,
          recordCounts,
          sourceSha256: evidence.sourceSha256
        }
      } finally {
        db.close()
      }
    }
  }
}

/** Browser storage usage and quota, when the StorageManager API is available. */
export async function estimateStorageQuota(
  storage: Pick<StorageManager, 'estimate'> | undefined = typeof navigator === 'undefined'
    ? undefined
    : navigator.storage
): Promise<{ usage: number; quota: number } | null> {
  if (!storage || typeof storage.estimate !== 'function') return null
  try {
    const { usage, quota } = await storage.estimate()
    return typeof usage === 'number' && typeof quota === 'number' ? { usage, quota } : null
  } catch {
    return null
  }
}
