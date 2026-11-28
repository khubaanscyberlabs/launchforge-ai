/**
 * Supplier financial reconciliation engine (Task 3.1, engine only).
 *
 * Pure and deterministic. Inputs are the exact confirmed mappings for the five linked tables.
 * Money is handled as exact integer minor units with BigInt: no floating point, and existing
 * minor-unit values are never multiplied by 100. Nothing is persisted or sent anywhere.
 *
 * Principles:
 * - Unknown or unverifiable denomination or provenance blocks processing entirely.
 * - Nothing is invented: a supplier whose figures depend on an unusable record has a null
 *   balance and an 'indeterminate' status, never a guess.
 * - Every problem is reported as an exception. Nothing is silently ignored.
 */

import type { ConfirmedMapping } from '@/types/mapping'
import type {
  AggregateTotals,
  FileSummary,
  InventorySummary,
  PurchaseSettlement,
  ReconException,
  ReconTable,
  ReconciliationReport,
  ReconciliationResult,
  SupplierReconciliation,
  TableAudit
} from '@/types/reconciliation'
import { tableSignature } from './mappingEditor'
import { syntheticDenomination } from './mappingEngine'
import {
  DEFAULT_CURRENCY,
  SYMBOL_FREE_CURRENCY,
  buildPreview,
  formatMinorUnits
} from './previewTransform'
import type { CurrencyConfig, PreviewCell } from './previewTransform'

export const RECON_TABLES: readonly ReconTable[] = [
  'products',
  'suppliers',
  'purchases',
  'payments',
  'supplier_credits'
]

/** Legacy fields each table must provide, from the actual synthetic schema. */
const REQUIRED_FIELDS: Record<ReconTable, string[]> = {
  suppliers: ['SUPP_ID', 'SUPP_NAME'],
  products: ['PROD_ID', 'SUPP_ID', 'QTY_ONHAND'],
  purchases: ['PURCH_ID', 'SUPP_ID', 'PROD_ID', 'QTY', 'UNIT_COST', 'TOTAL_AMT'],
  payments: ['PAY_ID', 'SUPP_ID', 'PURCH_ID', 'PAY_AMT'],
  supplier_credits: ['CREDIT_ID', 'SUPP_ID', 'PURCH_ID', 'CRED_AMT']
}

/** Fields that must be monetary amounts with a confirmed minor-unit result. */
const AMOUNT_FIELDS: Record<ReconTable, string[]> = {
  suppliers: [],
  products: [],
  purchases: ['UNIT_COST', 'TOTAL_AMT'],
  payments: ['PAY_AMT'],
  supplier_credits: ['CRED_AMT']
}

const PRIMARY_KEY: Record<ReconTable, string> = {
  suppliers: 'SUPP_ID',
  products: 'PROD_ID',
  purchases: 'PURCH_ID',
  payments: 'PAY_ID',
  supplier_credits: 'CREDIT_ID'
}

const ID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER)

export type ReconciliationInput = Partial<Record<ReconTable, ConfirmedMapping>>

// ---------------------------------------------------------------------------------------------
// Integer arithmetic utilities
// ---------------------------------------------------------------------------------------------

/** Exact integer sum. Throws on non-integers, unsafe inputs or a result outside the safe range. */
export function sumMinorUnits(values: number[]): number {
  let total = 0n
  for (const v of values) {
    if (!Number.isSafeInteger(v)) throw new Error('Monetary value must be a safe integer')
    total += BigInt(v)
  }
  if (total > MAX_SAFE || total < -MAX_SAFE) throw new Error('Monetary sum exceeds the safe range')
  return Number(total)
}

const safe = (big: bigint): number | null =>
  big > MAX_SAFE || big < -MAX_SAFE ? null : Number(big)

// ---------------------------------------------------------------------------------------------
// Prerequisites: denomination and mapping provenance
// ---------------------------------------------------------------------------------------------

function checkPrerequisites(input: ReconciliationInput): string[] {
  const blockers: string[] = []
  for (const table of RECON_TABLES) {
    const confirmed = input[table]
    const label = `${table}.dbf`
    if (!confirmed) {
      blockers.push(`${label}: no confirmed mapping. Confirm the mapping before reconciling.`)
      continue
    }
    const { file, table: mapping } = confirmed
    if (tableSignature(mapping) !== confirmed.signature) {
      blockers.push(
        `${label}: the confirmed mapping does not match its signature and cannot be trusted.`
      )
    }
    if (!mapping.canProceed)
      blockers.push(`${label}: the mapping is invalid or has unresolved blockers.`)
    if (mapping.fields.some(f => f.mapping.status === 'unsupported')) {
      blockers.push(`${label}: contains unsupported fields.`)
    }

    const byLegacy = new Map(mapping.fields.map(f => [f.mapping.legacyField.name, f.mapping]))
    for (const name of REQUIRED_FIELDS[table]) {
      if (!byLegacy.has(name)) blockers.push(`${label}: required field ${name} is missing.`)
    }
    for (const name of AMOUNT_FIELDS[table]) {
      const m = byLegacy.get(name)
      if (!m) continue
      if (m.role !== 'monetary' || !m.monetary) {
        blockers.push(`${label}: ${name} is not recognised as a monetary amount.`)
        continue
      }
      if (m.monetary.denomination === 'unconfirmed' || !mapping.confirmation) {
        blockers.push(`${label}: monetary denomination for ${name} is unknown. Confirm it first.`)
      }
      if (m.monetary.conversion === 'blocked') {
        blockers.push(`${label}: the monetary conversion for ${name} is blocked.`)
      }
      if (m.targetType !== 'integer') {
        blockers.push(`${label}: ${name} must map to an integer minor-unit value.`)
      }
      const source = m.monetary.denominationSource
      if (source !== 'synthetic-schema-match' && source !== 'user-confirmed') {
        blockers.push(`${label}: monetary denomination provenance for ${name} is missing.`)
      }
    }
    // Re-verify the trust claim instead of accepting it from the snapshot.
    const claim = mapping.confirmation
    if (claim?.denominationSource === 'synthetic-schema-match') {
      if (file.origin !== 'bundled-synthetic' || syntheticDenomination(file) !== 'minor-units') {
        blockers.push(`${label}: synthetic-schema trust claim could not be verified.`)
      }
    }
    if (claim && claim.denominationSource === 'user-confirmed' && claim.confirmedAt === null) {
      blockers.push(`${label}: user confirmation has no timestamp.`)
    }
  }
  return blockers
}

// ---------------------------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------------------------

interface Rec {
  row: number
  id: string
  fields: Record<string, PreviewCell>
}

interface Money {
  amount: bigint
}

const tableOrder = (t?: ReconTable): number => (t ? RECON_TABLES.indexOf(t) : -1)

function emptyResult(blockers: string[]): ReconciliationResult {
  return {
    status: 'blocked',
    blockers,
    exceptions: [],
    fileSummaries: [],
    tableAudits: [],
    suppliers: [],
    inventory: null,
    aggregate: null,
    settlement: null,
    invariantHolds: null,
    negativeBalanceSupplierIds: []
  }
}

export function reconcile(input: ReconciliationInput): ReconciliationResult {
  const blockers = checkPrerequisites(input)
  if (blockers.length > 0) return emptyResult(blockers)

  const exceptions: ReconException[] = []
  const add = (e: ReconException) => exceptions.push(e)

  // 1. Load rows through the confirmed mappings. A failure here blocks; nothing is guessed.
  const data = {} as Record<ReconTable, Rec[]>
  const fileSummaries: FileSummary[] = []
  const tableAudits: TableAudit[] = []
  for (const table of RECON_TABLES) {
    const confirmed = input[table] as ConfirmedMapping
    let preview
    try {
      preview = buildPreview(confirmed)
    } catch (error) {
      return emptyResult([
        `${table}.dbf: ${error instanceof Error ? error.message : 'could not be transformed'}.`
      ])
    }
    const modern = new Map(
      confirmed.table.fields.map(f => [f.mapping.legacyField.name, f.mapping.modernName])
    )
    const pk = modern.get(PRIMARY_KEY[table]) as string
    data[table] = preview.rows.map((row, i) => {
      const fields: Record<string, PreviewCell> = {}
      for (const name of REQUIRED_FIELDS[table]) {
        fields[name] = row.transformedValues[modern.get(name) as string]
      }
      const idCell = row.transformedValues[pk]
      return { row: i + 1, id: typeof idCell.value === 'string' ? idCell.value : '', fields }
    })
    const file = confirmed.file
    fileSummaries.push({
      table,
      fileName: confirmed.file.fileName,
      declaredRecords: file.header.recordCount,
      parsedRecords: file.records.length,
      deletedExcluded: preview.deletedExcluded,
      activeRecords: preview.rows.length
    })
    if (file.header.recordCount !== file.records.length) {
      add({
        code: 'RECORD_COUNT_MISMATCH',
        severity: 'error',
        table,
        message: `Header declares ${file.header.recordCount} records but ${file.records.length} were parsed.`
      })
    }
    if (preview.deletedExcluded > 0) {
      add({
        code: 'DELETED_RECORDS_EXCLUDED',
        severity: 'info',
        table,
        message: `${preview.deletedExcluded} deleted record(s) were excluded from reconciliation.`
      })
    }
    const claim = confirmed.table.confirmation
    const fieldMappings = confirmed.table.fields.map(f => f.mapping)
    tableAudits.push({
      table,
      fileName: file.fileName,
      fileOrigin: claim?.fileOrigin ?? file.origin ?? 'unknown',
      denomination: claim?.denomination ?? 'not applicable',
      denominationSource: claim?.denominationSource ?? 'not applicable',
      confirmedAt: claim?.confirmedAt ?? null,
      mappingSignature: confirmed.signature,
      fieldProvenance: {
        deterministic: fieldMappings.filter(m => m.provenance === 'deterministic').length,
        aiAssisted: fieldMappings.filter(m => m.provenance === 'ai-assisted').length
      }
    })
  }

  const text = (rec: Rec, field: string): string => {
    const v = rec.fields[field]?.value
    return typeof v === 'string' ? v.trim() : ''
  }

  // 2. Identifier validation and duplicate detection.
  const duplicateIds: Record<ReconTable, Set<string>> = {
    products: new Set(),
    suppliers: new Set(),
    purchases: new Set(),
    payments: new Set(),
    supplier_credits: new Set()
  }
  for (const table of RECON_TABLES) {
    const seen = new Map<string, number>()
    for (const rec of data[table]) {
      if (rec.id === '') {
        add({
          code: 'MISSING_ID',
          severity: 'error',
          table,
          row: rec.row,
          field: PRIMARY_KEY[table],
          message: `Row ${rec.row} has no ${PRIMARY_KEY[table]}.`
        })
        continue
      }
      if (!ID_PATTERN.test(rec.id)) {
        add({
          code: 'INVALID_ID',
          severity: 'error',
          table,
          recordId: rec.id,
          row: rec.row,
          field: PRIMARY_KEY[table],
          message: `Identifier "${rec.id}" is not valid.`
        })
      }
      seen.set(rec.id, (seen.get(rec.id) ?? 0) + 1)
    }
    for (const [id, count] of seen) {
      if (count > 1) {
        duplicateIds[table].add(id)
        add({
          code: 'DUPLICATE_ID',
          severity: 'error',
          table,
          recordId: id,
          field: PRIMARY_KEY[table],
          message: `${PRIMARY_KEY[table]} ${id} appears ${count} times. Duplicated records are excluded from totals.`
        })
      }
    }
  }

  const supplierIds = new Set(data.suppliers.filter(r => r.id !== '').map(r => r.id))
  const productIds = new Set(data.products.filter(r => r.id !== '').map(r => r.id))
  const purchaseById = new Map<string, Rec>()
  for (const rec of data.purchases)
    if (rec.id !== '' && !purchaseById.has(rec.id)) purchaseById.set(rec.id, rec)

  // Suppliers flagged as unusable for a numeric balance, with the reason.
  const indeterminate = new Map<string, Set<string>>()
  const supplierExceptions = new Map<string, Set<string>>()
  const touch = (supplierId: string, code: string, makesIndeterminate: boolean) => {
    if (supplierId === '') return
    if (!supplierExceptions.has(supplierId)) supplierExceptions.set(supplierId, new Set())
    supplierExceptions.get(supplierId)?.add(code)
    if (makesIndeterminate) {
      if (!indeterminate.has(supplierId)) indeterminate.set(supplierId, new Set())
      indeterminate.get(supplierId)?.add(code)
    }
  }

  // 3. Amount extraction. Anything unusable is reported and excluded, never defaulted.
  const readAmount = (
    table: ReconTable,
    rec: Rec,
    field: string,
    supplierId: string
  ): Money | null => {
    const cell = rec.fields[field]
    const base = { table, recordId: rec.id || undefined, row: rec.row, field }
    if (!cell || cell.nullFromValue) {
      add({
        ...base,
        code: 'MALFORMED_AMOUNT',
        severity: 'error',
        message: `${field} is malformed${cell?.error ? ` (${cell.error})` : ''}.`
      })
      touch(supplierId, 'MALFORMED_AMOUNT', true)
      return null
    }
    if (cell.value === null) {
      add({ ...base, code: 'MISSING_AMOUNT', severity: 'error', message: `${field} is missing.` })
      touch(supplierId, 'MISSING_AMOUNT', true)
      return null
    }
    const amount = BigInt(cell.value as string)
    if (amount < 0n) {
      add({
        ...base,
        code: 'NEGATIVE_AMOUNT',
        severity: 'error',
        message: `${field} is negative (${cell.value}). Negative amounts are not accepted and are excluded.`
      })
      touch(supplierId, 'NEGATIVE_AMOUNT', true)
      return null
    }
    if (amount > MAX_SAFE) {
      add({
        ...base,
        code: 'AMOUNT_OVERFLOW',
        severity: 'error',
        message: `${field} exceeds the safe integer range.`
      })
      touch(supplierId, 'AMOUNT_OVERFLOW', true)
      return null
    }
    return { amount }
  }

  const checkSupplierRef = (table: ReconTable, rec: Rec): string => {
    const supplierId = text(rec, 'SUPP_ID')
    if (supplierId === '') {
      add({
        code: 'MISSING_SUPPLIER_REFERENCE',
        severity: 'error',
        table,
        recordId: rec.id || undefined,
        row: rec.row,
        field: 'SUPP_ID',
        message: 'Record has no supplier identifier.'
      })
    } else if (!supplierIds.has(supplierId)) {
      add({
        code: 'ORPHAN_SUPPLIER_REFERENCE',
        severity: 'error',
        table,
        recordId: rec.id || undefined,
        row: rec.row,
        field: 'SUPP_ID',
        message: `Supplier ${supplierId} does not exist in suppliers.dbf.`
      })
    }
    return supplierId
  }

  // Products
  for (const rec of data.products) {
    checkSupplierRef('products', rec)
  }
  let quantityTotal = 0n
  let quantityComplete = true
  for (const rec of data.products) {
    if (duplicateIds.products.has(rec.id)) {
      quantityComplete = false
      continue
    }
    const cell = rec.fields.QTY_ONHAND
    if (!cell || cell.nullFromValue || cell.value === null) {
      add({
        code: cell?.nullFromValue ? 'MALFORMED_QUANTITY' : 'MISSING_QUANTITY',
        severity: 'error',
        table: 'products',
        recordId: rec.id || undefined,
        row: rec.row,
        field: 'QTY_ONHAND',
        message: 'Quantity on hand is missing or malformed.'
      })
      quantityComplete = false
      continue
    }
    const q = BigInt(cell.value as string)
    if (q < 0n) {
      add({
        code: 'NEGATIVE_QUANTITY',
        severity: 'error',
        table: 'products',
        recordId: rec.id || undefined,
        row: rec.row,
        field: 'QTY_ONHAND',
        message: `Quantity on hand is negative (${cell.value}).`
      })
      quantityComplete = false
      continue
    }
    quantityTotal += q
  }

  // Purchases
  interface PurchaseAmt {
    rec: Rec
    supplierId: string
    total: bigint | null
  }
  const purchases: PurchaseAmt[] = []
  for (const rec of data.purchases) {
    const supplierId = checkSupplierRef('purchases', rec)
    const productId = text(rec, 'PROD_ID')
    if (productId === '' || !productIds.has(productId)) {
      add({
        code: productId === '' ? 'MISSING_PRODUCT_REFERENCE' : 'ORPHAN_PRODUCT_REFERENCE',
        severity: 'error',
        table: 'purchases',
        recordId: rec.id || undefined,
        row: rec.row,
        field: 'PROD_ID',
        message:
          productId === ''
            ? 'Purchase has no product identifier.'
            : `Product ${productId} does not exist in products.dbf.`
      })
    }
    if (duplicateIds.purchases.has(rec.id) || rec.id === '') {
      touch(supplierId, 'DUPLICATE_ID', true)
      purchases.push({ rec, supplierId, total: null })
      continue
    }
    const total = readAmount('purchases', rec, 'TOTAL_AMT', supplierId)
    const unit = readAmount('purchases', rec, 'UNIT_COST', supplierId)
    const qtyCell = rec.fields.QTY
    let qty: bigint | null = null
    if (!qtyCell || qtyCell.nullFromValue || qtyCell.value === null) {
      add({
        code: 'MALFORMED_QUANTITY',
        severity: 'error',
        table: 'purchases',
        recordId: rec.id,
        row: rec.row,
        field: 'QTY',
        message: 'Purchase quantity is missing or malformed.'
      })
      touch(supplierId, 'MALFORMED_QUANTITY', true)
    } else {
      qty = BigInt(qtyCell.value as string)
      if (qty <= 0n) {
        add({
          code: 'NON_POSITIVE_QUANTITY',
          severity: 'error',
          table: 'purchases',
          recordId: rec.id,
          row: rec.row,
          field: 'QTY',
          message: `Purchase quantity must be positive (${qtyCell.value}).`
        })
        touch(supplierId, 'NON_POSITIVE_QUANTITY', true)
        qty = null
      }
    }
    if (total && unit && qty !== null && qty * unit.amount !== total.amount) {
      add({
        code: 'PURCHASE_AMOUNT_MISMATCH',
        severity: 'error',
        table: 'purchases',
        recordId: rec.id,
        row: rec.row,
        field: 'TOTAL_AMT',
        message: `QTY ${qty} x UNIT_COST ${unit.amount} = ${qty * unit.amount}, but TOTAL_AMT is ${total.amount}.`
      })
      touch(supplierId, 'PURCHASE_AMOUNT_MISMATCH', true)
    }
    purchases.push({ rec, supplierId, total: total ? total.amount : null })
  }
  // A purchase flagged with an amount mismatch is not trusted: remove its total.
  const mismatched = new Set(
    exceptions.filter(e => e.code === 'PURCHASE_AMOUNT_MISMATCH').map(e => e.recordId)
  )
  for (const p of purchases) if (mismatched.has(p.rec.id)) p.total = null

  // Product cost and supplier consistency (warnings: legitimate data may differ)
  const productByid = new Map(data.products.map(r => [r.id, r]))
  for (const rec of data.purchases) {
    const product = productByid.get(text(rec, 'PROD_ID'))
    if (!product) continue
    if (text(product, 'SUPP_ID') !== text(rec, 'SUPP_ID')) {
      add({
        code: 'PRODUCT_SUPPLIER_DIFFERS',
        severity: 'warning',
        table: 'purchases',
        recordId: rec.id || undefined,
        row: rec.row,
        field: 'PROD_ID',
        message: `Purchase supplier ${text(rec, 'SUPP_ID')} differs from the product's supplier ${text(product, 'SUPP_ID')}.`
      })
    }
  }

  // Payments and credits
  interface Settle {
    rec: Rec
    supplierId: string
    purchaseId: string
    amount: bigint | null
  }
  const readSettlements = (table: 'payments' | 'supplier_credits', field: string): Settle[] =>
    data[table].map(rec => {
      const supplierId = checkSupplierRef(table, rec)
      const purchaseId = text(rec, 'PURCH_ID')
      const parent = purchaseById.get(purchaseId)
      if (purchaseId === '' || !parent) {
        add({
          code: purchaseId === '' ? 'MISSING_PURCHASE_REFERENCE' : 'ORPHAN_PURCHASE_REFERENCE',
          severity: 'error',
          table,
          recordId: rec.id || undefined,
          row: rec.row,
          field: 'PURCH_ID',
          message:
            purchaseId === ''
              ? 'Record has no purchase identifier.'
              : `Purchase ${purchaseId} does not exist in purchases.dbf.`
        })
        touch(supplierId, 'ORPHAN_PURCHASE_REFERENCE', false)
      } else if (text(parent, 'SUPP_ID') !== supplierId) {
        add({
          code: 'SUPPLIER_MISMATCH',
          severity: 'error',
          table,
          recordId: rec.id || undefined,
          row: rec.row,
          field: 'SUPP_ID',
          message: `Supplier ${supplierId} differs from supplier ${text(parent, 'SUPP_ID')} on purchase ${purchaseId}.`
        })
        touch(supplierId, 'SUPPLIER_MISMATCH', false)
      }
      if (duplicateIds[table].has(rec.id) || rec.id === '') {
        touch(supplierId, 'DUPLICATE_ID', true)
        return { rec, supplierId, purchaseId, amount: null }
      }
      const money = readAmount(table, rec, field, supplierId)
      return { rec, supplierId, purchaseId, amount: money ? money.amount : null }
    })
  const payments = readSettlements('payments', 'PAY_AMT')
  const credits = readSettlements('supplier_credits', 'CRED_AMT')

  // Duplicated purchases make their supplier indeterminate (already touched). Mark suppliers
  // of duplicated purchase ids found through other records too.
  for (const p of purchases) if (p.total === null) touch(p.supplierId, 'UNUSABLE_PURCHASE', true)

  // 4. Per-purchase settlement (informational plus over-settlement warning).
  const paidByPurchase = new Map<string, bigint>()
  const creditedByPurchase = new Map<string, bigint>()
  for (const s of payments)
    if (s.amount !== null)
      paidByPurchase.set(s.purchaseId, (paidByPurchase.get(s.purchaseId) ?? 0n) + s.amount)
  for (const s of credits)
    if (s.amount !== null)
      creditedByPurchase.set(s.purchaseId, (creditedByPurchase.get(s.purchaseId) ?? 0n) + s.amount)
  const settlement: PurchaseSettlement = {
    fullySettled: 0,
    partiallySettled: 0,
    unpaid: 0,
    overSettled: 0
  }
  for (const p of purchases) {
    if (p.total === null) continue
    const paid = paidByPurchase.get(p.rec.id) ?? 0n
    const credited = creditedByPurchase.get(p.rec.id) ?? 0n
    const settled = paid + credited
    if (settled > p.total) {
      settlement.overSettled++
      add({
        code: 'PURCHASE_OVER_SETTLED',
        severity: 'warning',
        table: 'purchases',
        recordId: p.rec.id,
        row: p.rec.row,
        message: `Purchase ${p.rec.id} total ${p.total} is exceeded by payments ${paid} plus credits ${credited} by ${settled - p.total}. This produces a credit surplus.`
      })
      touch(p.supplierId, 'PURCHASE_OVER_SETTLED', false)
    } else if (settled === p.total) settlement.fullySettled++
    else if (settled === 0n) settlement.unpaid++
    else settlement.partiallySettled++
  }

  // 5. Supplier balances.
  const sumFor = (list: { supplierId: string; amount: bigint | null }[], id: string): bigint =>
    list.reduce((n, x) => (x.supplierId === id && x.amount !== null ? n + x.amount : n), 0n)
  const countFor = (list: { supplierId: string }[], id: string): number =>
    list.filter(x => x.supplierId === id).length
  const purchaseList = purchases.map(p => ({ supplierId: p.supplierId, amount: p.total }))

  const suppliers: SupplierReconciliation[] = []
  const seenSupplier = new Set<string>()
  for (const rec of data.suppliers) {
    if (rec.id === '' || seenSupplier.has(rec.id)) continue
    seenSupplier.add(rec.id)
    const id = rec.id
    const dup = duplicateIds.suppliers.has(id)
    if (dup) touch(id, 'DUPLICATE_ID', true)
    const bp = sumFor(purchaseList, id)
    const bpay = sumFor(payments, id)
    const bcr = sumFor(credits, id)
    const overflow = [bp, bpay, bcr].some(v => v > MAX_SAFE)
    if (overflow) {
      add({
        code: 'SUM_OVERFLOW',
        severity: 'error',
        table: 'suppliers',
        recordId: id,
        message: 'A supplier total exceeds the safe integer range.'
      })
      touch(id, 'SUM_OVERFLOW', true)
    }
    const reasons = indeterminate.get(id)
    const outstanding = bp - bpay - bcr
    const balanceSafe = safe(outstanding)
    const isIndeterminate = !!reasons || overflow || balanceSafe === null
    const name = text(rec, 'SUPP_NAME')
    let status: SupplierReconciliation['status']
    let balance: number | null = null
    let explanation: string
    let warning: string | undefined
    if (isIndeterminate) {
      status = 'indeterminate'
      explanation = `Balance not computed: ${[...(reasons ?? ['SUM_OVERFLOW'])].sort().join(', ')}. Amounts from records with these exceptions were excluded and nothing was estimated.`
    } else {
      balance = balanceSafe
      explanation = `purchases ${bp} - payments ${bpay} - credits ${bcr} = ${outstanding}`
      if (outstanding < 0n) {
        status = 'credit-surplus'
        warning = `Credit surplus: payments and credits exceed purchases by ${-outstanding} minor units.`
      } else status = outstanding === 0n ? 'balanced' : 'outstanding'
    }
    suppliers.push({
      supplierId: id,
      supplierName: name,
      purchaseCount: countFor(purchaseList, id),
      paymentCount: countFor(payments, id),
      creditCount: countFor(credits, id),
      totalPurchases: safe(bp),
      totalPayments: safe(bpay),
      totalCredits: safe(bcr),
      outstandingBalance: balance,
      isNegative: balance !== null && balance < 0,
      status,
      warning,
      explanation,
      exceptionCodes: [...(supplierExceptions.get(id) ?? [])].sort()
    })
    if (status === 'credit-surplus') {
      add({
        code: 'NEGATIVE_BALANCE',
        severity: 'warning',
        table: 'suppliers',
        recordId: id,
        message: warning as string
      })
    }
  }

  // 6. Aggregates and invariants over every valid amount, attributed or not.
  const allPurchases = purchaseList.reduce((n, x) => (x.amount !== null ? n + x.amount : n), 0n)
  const allPayments = payments.reduce((n, x) => (x.amount !== null ? n + x.amount : n), 0n)
  const allCredits = credits.reduce((n, x) => (x.amount !== null ? n + x.amount : n), 0n)
  const complete =
    purchases.every(p => p.total !== null) &&
    payments.every(p => p.amount !== null) &&
    credits.every(c => c.amount !== null)
  const aggregateOutstanding = allPurchases - allPayments - allCredits
  const attributedNet = (list: { supplierId: string; amount: bigint | null }[]) =>
    list.reduce(
      (n, x) => (supplierIds.has(x.supplierId) && x.amount !== null ? n + x.amount : n),
      0n
    )
  const unattributed =
    allPurchases -
    attributedNet(purchaseList) -
    (allPayments - attributedNet(payments)) -
    (allCredits - attributedNet(credits))
  const aggregateSafe = [allPurchases, allPayments, allCredits, aggregateOutstanding].every(
    v => v <= MAX_SAFE && v >= -MAX_SAFE
  )
  if (!aggregateSafe)
    add({
      code: 'SUM_OVERFLOW',
      severity: 'error',
      message: 'An aggregate total exceeds the safe integer range.'
    })
  const aggregate: AggregateTotals = {
    totalPurchases: aggregateSafe ? safe(allPurchases) : null,
    totalPayments: aggregateSafe ? safe(allPayments) : null,
    totalCredits: aggregateSafe ? safe(allCredits) : null,
    outstandingBalance: aggregateSafe ? safe(aggregateOutstanding) : null,
    unattributedNet: aggregateSafe ? safe(unattributed) : null,
    complete
  }

  let invariantHolds: boolean | null = null
  if (aggregateSafe && suppliers.every(s => s.outstandingBalance !== null)) {
    const sumBalances = suppliers.reduce((n, s) => n + BigInt(s.outstandingBalance as number), 0n)
    // Duplicates and orphans can break attribution; the invariant is only meaningful then too.
    invariantHolds = sumBalances + unattributed === aggregateOutstanding
  }

  const inventory: InventorySummary = {
    productCount: data.products.length,
    totalQuantityOnHand: quantityComplete ? safe(quantityTotal) : null
  }

  exceptions.sort(
    (a, b) =>
      tableOrder(a.table) - tableOrder(b.table) ||
      (a.recordId ?? '').localeCompare(b.recordId ?? '') ||
      a.code.localeCompare(b.code) ||
      (a.row ?? 0) - (b.row ?? 0)
  )
  const hasError = exceptions.some(e => e.severity === 'error')
  const hasWarning = exceptions.some(e => e.severity === 'warning')

  return {
    status: hasError ? 'failed' : hasWarning ? 'passed-with-warnings' : 'passed',
    blockers: [],
    exceptions,
    fileSummaries,
    tableAudits,
    suppliers,
    inventory,
    aggregate,
    settlement,
    invariantHolds,
    negativeBalanceSupplierIds: suppliers.filter(s => s.isNegative).map(s => s.supplierId)
  }
}

// ---------------------------------------------------------------------------------------------
// JSON report
// ---------------------------------------------------------------------------------------------

function fnv1a64(text: string): string {
  let hash = 0xcbf29ce484222325n
  const prime = 0x100000001b3n
  const bytes = new TextEncoder().encode(text)
  for (const b of bytes) {
    hash ^= BigInt(b)
    hash = (hash * prime) & 0xffffffffffffffffn
  }
  return hash.toString(16).padStart(16, '0')
}

/**
 * Currency identity is separate from denomination and minor-unit scale. A denomination (minor or
 * major units) says how stored numbers relate to the base unit; it never says which currency that
 * is. The only source of a verified currency is the trusted bundled synthetic dataset, whose
 * schema declares a fictional USD demo ledger. Anything else (uploads, user-confirmed files, a
 * mix) has no trusted currency metadata, so no code or symbol is attached.
 */
export interface CurrencyIdentity {
  verified: boolean
  /** 'USD' only for the verified bundled synthetic ledger; null when unverified. */
  code: 'USD' | null
  display: CurrencyConfig
}

export function resolveCurrencyIdentity(audits: readonly TableAudit[]): CurrencyIdentity {
  const verified =
    RECON_TABLES.every(t => audits.some(a => a.table === t)) &&
    audits.every(
      a => a.fileOrigin === 'bundled-synthetic' && a.denominationSource === 'synthetic-schema-match'
    )
  return verified
    ? { verified: true, code: 'USD', display: DEFAULT_CURRENCY }
    : { verified: false, code: null, display: SYMBOL_FREE_CURRENCY }
}

const fmtWith =
  (currency: CurrencyConfig) =>
  (v: number | null): string | null =>
    v === null ? null : formatMinorUnits(v, currency)

/** Builds a plain-JSON report. The timestamp is supplied by the caller so output is deterministic. */
export function generateReconciliationReport(
  result: ReconciliationResult,
  timestamp: string
): ReconciliationReport {
  const identity = resolveCurrencyIdentity(result.tableAudits)
  const fmt = fmtWith(identity.display)
  const body = {
    reportVersion: 1 as const,
    timestamp,
    currency: {
      code: identity.code ?? 'UNVERIFIED',
      minorUnitsPerUnit: DEFAULT_CURRENCY.minorUnitMultiplier,
      note: identity.verified
        ? 'All amounts are integer minor units. Formatted strings are display only.'
        : 'All amounts are integer minor units. The currency of this data is unverified: no trusted currency metadata exists, and no symbol is applied. The 100 minor units per unit scale is a display assumption. Formatted strings are display only.'
    },
    status: result.status,
    blockers: result.blockers,
    warnings: result.exceptions.filter(e => e.severity === 'warning').map(e => e.message),
    errors: result.exceptions.filter(e => e.severity === 'error').map(e => e.message),
    fileSummaries: result.fileSummaries,
    tableAudits: result.tableAudits,
    inventory: result.inventory,
    aggregate: result.aggregate
      ? {
          ...result.aggregate,
          formatted: {
            totalPurchases: fmt(result.aggregate.totalPurchases),
            totalPayments: fmt(result.aggregate.totalPayments),
            totalCredits: fmt(result.aggregate.totalCredits),
            outstandingBalance: fmt(result.aggregate.outstandingBalance)
          }
        }
      : null,
    supplierBalances: result.suppliers.map(s => ({
      ...s,
      formatted: {
        totalPurchases: fmt(s.totalPurchases),
        totalPayments: fmt(s.totalPayments),
        totalCredits: fmt(s.totalCredits),
        outstandingBalance: fmt(s.outstandingBalance)
      }
    })),
    exceptions: result.exceptions,
    settlement: result.settlement,
    invariantHolds: result.invariantHolds
  }
  const checksum = { algorithm: 'fnv1a-64' as const, value: fnv1a64(JSON.stringify(body)) }
  return { ...body, checksum }
}
