import { beforeAll, describe, expect, it } from 'vitest'
import {
  RECON_TABLES,
  generateReconciliationReport,
  reconcile,
  sumMinorUnits
} from './reconciliation'
import type { ReconciliationInput } from './reconciliation'
import { generateSyntheticDataset } from './syntheticData'
import { tableSignature } from './mappingEditor'
import { parseSampleFiles } from '@/test/fixtures/parsedSample'
import { confirmFile, deepFreeze, fd, makeFile } from '@/test/fixtures/previewFixtures'
import type { RawRow } from '@/test/fixtures/previewFixtures'
import type { ReconException, ReconTable } from '@/types/reconciliation'
import type { ParsedFile } from '@/types/schema'

// ---------------------------------------------------------------------------------------------
// Real synthetic bundle (confirmed through the trusted bundled path)
// ---------------------------------------------------------------------------------------------

let sample: ParsedFile[]
beforeAll(async () => {
  sample = await parseSampleFiles()
})

const bundledInput = (files: ParsedFile[] = sample): ReconciliationInput => {
  const input: ReconciliationInput = {}
  for (const table of RECON_TABLES) {
    const file = files.find(f => f.fileName === `${table}.dbf`) as ParsedFile
    input[table] = confirmFile({ ...file, origin: 'bundled-synthetic' })
  }
  return input
}
const manualInput = (files: ParsedFile[] = sample): ReconciliationInput => {
  const input: ReconciliationInput = {}
  for (const table of RECON_TABLES) {
    const file = files.find(f => f.fileName === `${table}.dbf`) as ParsedFile
    input[table] = confirmFile({ ...file, origin: 'manual-upload' }, 'minor-units')
  }
  return input
}
const codes = (es: ReconException[]) => es.map(e => e.code)

// Independent arithmetic straight from the generator's fixture, using plain BigInt loops.
function independent() {
  const d = generateSyntheticDataset()
  const big = (v: unknown) => BigInt(v as number)
  const rows = d.suppliers.map(s => {
    const id = s.SUPP_ID as string
    let p = 0n
    let pay = 0n
    let cr = 0n
    for (const r of d.purchases) if (r.SUPP_ID === id) p += big(r.TOTAL_AMT)
    for (const r of d.payments) if (r.SUPP_ID === id) pay += big(r.PAY_AMT)
    for (const r of d.supplier_credits) if (r.SUPP_ID === id) cr += big(r.CRED_AMT)
    return { id, name: s.SUPP_NAME as string, p, pay, cr, balance: p - pay - cr }
  })
  return { d, rows }
}

describe('synthetic dataset reconciliation', () => {
  it('reconciles all five tables with record counts totalling 347', () => {
    const r = reconcile(bundledInput())
    expect(r.blockers).toEqual([])
    expect(
      r.fileSummaries.map(f => [
        f.table,
        f.activeRecords,
        f.parsedRecords,
        f.declaredRecords,
        f.deletedExcluded
      ])
    ).toEqual([
      ['products', 60, 60, 60, 0],
      ['suppliers', 24, 24, 24, 0],
      ['purchases', 120, 120, 120, 0],
      ['payments', 120, 120, 120, 0],
      ['supplier_credits', 23, 23, 23, 0]
    ])
    expect(r.fileSummaries.reduce((n, f) => n + f.activeRecords, 0)).toBe(347)
  })

  it('matches independent integer arithmetic for every one of the 24 supplier accounts', () => {
    const r = reconcile(bundledInput())
    const { rows } = independent()
    expect(r.suppliers).toHaveLength(24)
    r.suppliers.forEach((s, i) => {
      const exp = rows[i]
      expect(s.supplierId).toBe(exp.id)
      expect(s.supplierName).toBe(exp.name)
      expect(BigInt(s.totalPurchases as number)).toBe(exp.p)
      expect(BigInt(s.totalPayments as number)).toBe(exp.pay)
      expect(BigInt(s.totalCredits as number)).toBe(exp.cr)
      expect(BigInt(s.outstandingBalance as number)).toBe(exp.balance)
      expect(s.explanation).toBe(
        `purchases ${exp.p} - payments ${exp.pay} - credits ${exp.cr} = ${exp.balance}`
      )
      expect(Number.isSafeInteger(s.outstandingBalance)).toBe(true)
    })
  })

  it('preserves the single intentionally negative balance and verifies its amount', () => {
    const r = reconcile(bundledInput())
    const { d, rows } = independent()
    expect(r.negativeBalanceSupplierIds).toEqual(['SUP00024'])
    const sup = r.suppliers.find(s => s.supplierId === 'SUP00024')!
    expect(sup.outstandingBalance).toBe(-36220)
    expect(sup.isNegative).toBe(true)
    expect(sup.status).toBe('credit-surplus')
    expect(sup.warning).toMatch(/Credit surplus: payments and credits exceed purchases by 36220/)
    expect(r.suppliers.filter(s => (s.outstandingBalance as number) < 0)).toHaveLength(1)
    // Independent derivation: the surplus is exactly the overcharge-refund credit, which is 20%
    // (rounded down) of its purchase, and every other purchase of this supplier is settled.
    const refund = d.supplier_credits.find(
      c => c.SUPP_ID === 'SUP00024' && c.NOTE === 'Overcharge refund credit'
    )!
    const purchase = d.purchases.find(p => p.PURCH_ID === refund.PURCH_ID)!
    expect(BigInt(refund.CRED_AMT as number)).toBe(
      (BigInt(purchase.TOTAL_AMT as number) * 20n) / 100n
    )
    expect(rows.find(x => x.id === 'SUP00024')!.balance).toBe(-BigInt(refund.CRED_AMT as number))
    expect(refund.CRED_AMT).toBe(36220)
  })

  it('reports positive balances for every other supplier', () => {
    const r = reconcile(bundledInput())
    const others = r.suppliers.filter(s => s.supplierId !== 'SUP00024')
    expect(others).toHaveLength(23)
    expect(
      others.every(s => (s.outstandingBalance as number) > 0 && s.status === 'outstanding')
    ).toBe(true)
  })

  it('computes aggregates that match the fixture and satisfy the balance invariant', () => {
    const r = reconcile(bundledInput())
    const { d, rows } = independent()
    const sum = (list: Record<string, unknown>[], f: string) =>
      list.reduce((n, x) => n + BigInt(x[f] as number), 0n)
    const agg = r.aggregate!
    expect(BigInt(agg.totalPurchases as number)).toBe(sum(d.purchases, 'TOTAL_AMT'))
    expect(BigInt(agg.totalPayments as number)).toBe(sum(d.payments, 'PAY_AMT'))
    expect(BigInt(agg.totalCredits as number)).toBe(sum(d.supplier_credits, 'CRED_AMT'))
    expect(BigInt(agg.outstandingBalance as number)).toBe(rows.reduce((n, x) => n + x.balance, 0n))
    expect(agg.unattributedNet).toBe(0)
    expect(agg.complete).toBe(true)
    expect(r.invariantHolds).toBe(true)
    expect(r.suppliers.reduce((n, s) => n + (s.outstandingBalance as number), 0)).toBe(
      agg.outstandingBalance
    )
    expect(agg.outstandingBalance).toBe(
      (agg.totalPurchases as number) - (agg.totalPayments as number) - (agg.totalCredits as number)
    )
  })

  it('reports inventory quantity and partial, unpaid and over-settled purchases', () => {
    const r = reconcile(bundledInput())
    const { d } = independent()
    expect(r.inventory).toEqual({
      productCount: 60,
      totalQuantityOnHand: d.products.reduce((n, p) => n + (p.QTY_ONHAND as number), 0)
    })
    const paid = new Map<string, number>()
    for (const p of d.payments)
      paid.set(p.PURCH_ID as string, (paid.get(p.PURCH_ID as string) ?? 0) + (p.PAY_AMT as number))
    for (const c of d.supplier_credits)
      paid.set(c.PURCH_ID as string, (paid.get(c.PURCH_ID as string) ?? 0) + (c.CRED_AMT as number))
    const exp = { fullySettled: 0, partiallySettled: 0, unpaid: 0, overSettled: 0 }
    for (const p of d.purchases) {
      const s = paid.get(p.PURCH_ID as string) ?? 0
      const t = p.TOTAL_AMT as number
      if (s > t) exp.overSettled++
      else if (s === t) exp.fullySettled++
      else if (s === 0) exp.unpaid++
      else exp.partiallySettled++
    }
    expect(r.settlement).toEqual(exp)
    expect(exp.partiallySettled).toBeGreaterThan(0)
    expect(exp.unpaid).toBeGreaterThan(0)
    expect(exp.overSettled).toBe(1)
    expect(d.supplier_credits.some(c => c.CRED_TYPE === 'RETURN')).toBe(true)
  })

  it('finishes "passed with warnings" with only the expected surplus warnings and no errors', () => {
    const r = reconcile(bundledInput())
    expect(r.status).toBe('passed-with-warnings')
    expect(r.exceptions.filter(e => e.severity === 'error')).toEqual([])
    expect(codes(r.exceptions).sort()).toEqual(['NEGATIVE_BALANCE', 'PURCHASE_OVER_SETTLED'])
    expect(r.suppliers.every(s => s.status !== 'indeterminate')).toBe(true)
  })

  it('records mapping provenance and denomination source for every table', () => {
    const r = reconcile(bundledInput())
    expect(r.tableAudits).toHaveLength(5)
    for (const a of r.tableAudits) {
      expect(a.denominationSource).toBe('synthetic-schema-match')
      expect(a.denomination).toBe('minor-units')
      expect(a.fileOrigin).toBe('bundled-synthetic')
      expect(a.fieldProvenance.aiAssisted).toBe(0)
      expect(a.fieldProvenance.deterministic).toBeGreaterThan(0)
      expect(a.mappingSignature.length).toBeGreaterThan(10)
    }
  })

  it('gives the same results through a user-confirmed manual path, with the audit trail showing it', () => {
    const manual = reconcile(manualInput())
    const trusted = reconcile(bundledInput())
    expect(manual.status).toBe('passed-with-warnings')
    expect(manual.suppliers).toEqual(trusted.suppliers)
    expect(
      manual.tableAudits.every(
        a => a.denominationSource === 'user-confirmed' && a.fileOrigin === 'manual-upload'
      )
    ).toBe(true)
  })

  it('is deterministic and never scales stored minor units', () => {
    const a = reconcile(bundledInput())
    const b = reconcile(bundledInput())
    expect(a).toEqual(b)
    const { d } = independent()
    expect(a.aggregate!.totalPayments).toBeLessThan(
      d.payments.reduce((n, p) => n + (p.PAY_AMT as number), 0) * 2
    )
    expect(a.aggregate!.totalPayments).toBe(
      d.payments.reduce((n, p) => n + (p.PAY_AMT as number), 0)
    )
  })

  it('leaves source files and confirmed mappings untouched', () => {
    const input = bundledInput()
    for (const confirmed of Object.values(input)) {
      deepFreeze(confirmed)
    }
    const before = JSON.stringify(
      Object.values(input).map(c => [c.file.records, c.table, c.signature])
    )
    expect(() => reconcile(input)).not.toThrow()
    const after = JSON.stringify(
      Object.values(input).map(c => [c.file.records, c.table, c.signature])
    )
    expect(after).toBe(before)
  })
})

// ---------------------------------------------------------------------------------------------
// Blocking behaviour
// ---------------------------------------------------------------------------------------------

describe('blocked states', () => {
  it('blocks when a table has no confirmed mapping', () => {
    const input = bundledInput()
    delete input.payments
    const r = reconcile(input)
    expect(r.status).toBe('blocked')
    expect(r.blockers.join(' ')).toMatch(/payments\.dbf: no confirmed mapping/)
    expect(r.suppliers).toEqual([])
    expect(r.aggregate).toBeNull()
  })

  it('blocks on an unconfirmed denomination and computes nothing', () => {
    const input = manualInput()
    const files = RECON_TABLES.map(t => input[t]!.file)
    const unconfirmed: ReconciliationInput = {}
    for (const f of files) {
      const t = f.fileName.replace('.dbf', '') as ReconTable
      // A manual file whose denomination was never confirmed (the editor would refuse this).
      const base = input[t]!
      unconfirmed[t] = { ...base, table: { ...base.table, confirmation: null, canProceed: false } }
    }
    const r = reconcile(unconfirmed)
    expect(r.status).toBe('blocked')
    expect(r.blockers.join(' ')).toMatch(/invalid or has unresolved blockers|denomination/)
    expect(r.suppliers).toEqual([])
  })

  it('blocks a stripped denomination even when the snapshot claims it can proceed', () => {
    const input = manualInput()
    const base = input.purchases!
    input.purchases = { ...base, table: { ...base.table, confirmation: null } }
    const r = reconcile(input)
    expect(r.status).toBe('blocked')
    expect(r.blockers.join(' ')).toMatch(
      /purchases\.dbf: monetary denomination for (UNIT_COST|TOTAL_AMT) is unknown/
    )
  })

  it('blocks a tampered mapping signature', () => {
    const input = bundledInput()
    input.suppliers = { ...input.suppliers!, signature: 'forged' }
    const r = reconcile(input)
    expect(r.status).toBe('blocked')
    expect(r.blockers.join(' ')).toMatch(/signature/)
  })

  it('blocks a forged synthetic-schema trust claim on a manual upload', () => {
    const input = manualInput()
    const base = input.payments!
    input.payments = {
      ...base,
      table: {
        ...base.table,
        confirmation: {
          ...base.table.confirmation!,
          denominationSource: 'synthetic-schema-match',
          confirmedAt: null
        }
      }
    }
    input.payments.signature = tableSignature(input.payments.table)
    const r = reconcile(input)
    expect(r.status).toBe('blocked')
    expect(r.blockers.join(' ')).toMatch(/trust claim could not be verified/)
  })

  it('blocks when a required field or monetary classification is missing', () => {
    const input = bundledInput()
    const base = input.payments!
    const fields = base.table.fields.filter(f => f.mapping.legacyField.name !== 'PAY_AMT')
    const table = { ...base.table, fields }
    input.payments = { ...base, table, signature: tableSignature(table) }
    const r = reconcile(input)
    expect(r.status).toBe('blocked')
    expect(r.blockers.join(' ')).toMatch(/required field PAY_AMT is missing/)
  })

  it('blocks on unsupported fields and on invalid mappings', () => {
    const input = bundledInput()
    const base = input.products!
    const withBad = { ...base.table, canProceed: false }
    input.products = { ...base, table: withBad }
    expect(reconcile(input).blockers.join(' ')).toMatch(/products\.dbf: the mapping is invalid/)
  })
})

// ---------------------------------------------------------------------------------------------
// Controlled scenarios with a tiny synthetic bundle
// ---------------------------------------------------------------------------------------------

type Rows = Record<ReconTable, RawRow[]>
const FIELDS: Record<ReconTable, ReturnType<typeof fd>[]> = {
  suppliers: [fd('SUPP_ID', 'C', 8), fd('SUPP_NAME', 'C', 20)],
  products: [fd('PROD_ID', 'C', 8), fd('SUPP_ID', 'C', 8), fd('QTY_ONHAND', 'N', 8)],
  purchases: [
    fd('PURCH_ID', 'C', 8),
    fd('SUPP_ID', 'C', 8),
    fd('PROD_ID', 'C', 8),
    fd('QTY', 'N', 6),
    fd('UNIT_COST', 'N', 18),
    fd('TOTAL_AMT', 'N', 18)
  ],
  payments: [
    fd('PAY_ID', 'C', 8),
    fd('SUPP_ID', 'C', 8),
    fd('PURCH_ID', 'C', 8),
    fd('PAY_AMT', 'N', 18)
  ],
  supplier_credits: [
    fd('CREDIT_ID', 'C', 8),
    fd('SUPP_ID', 'C', 8),
    fd('PURCH_ID', 'C', 8),
    fd('CRED_AMT', 'N', 18)
  ]
}

const baseRows = (): Rows => ({
  suppliers: [
    { raw: { SUPP_ID: 'S1', SUPP_NAME: 'Fictional One' } },
    { raw: { SUPP_ID: 'S2', SUPP_NAME: 'Fictional Two' } }
  ],
  products: [
    { raw: { PROD_ID: 'P1', SUPP_ID: 'S1', QTY_ONHAND: '10' } },
    { raw: { PROD_ID: 'P2', SUPP_ID: 'S2', QTY_ONHAND: '5' } }
  ],
  purchases: [
    {
      raw: {
        PURCH_ID: 'PU1',
        SUPP_ID: 'S1',
        PROD_ID: 'P1',
        QTY: '10',
        UNIT_COST: '100',
        TOTAL_AMT: '1000'
      }
    },
    {
      raw: {
        PURCH_ID: 'PU2',
        SUPP_ID: 'S1',
        PROD_ID: 'P1',
        QTY: '5',
        UNIT_COST: '100',
        TOTAL_AMT: '500'
      }
    },
    {
      raw: {
        PURCH_ID: 'PU3',
        SUPP_ID: 'S2',
        PROD_ID: 'P2',
        QTY: '3',
        UNIT_COST: '100',
        TOTAL_AMT: '300'
      }
    }
  ],
  payments: [
    { raw: { PAY_ID: 'PY1', SUPP_ID: 'S1', PURCH_ID: 'PU1', PAY_AMT: '700' } }, // partial
    { raw: { PAY_ID: 'PY2', SUPP_ID: 'S2', PURCH_ID: 'PU3', PAY_AMT: '300' } }
  ],
  supplier_credits: [
    { raw: { CREDIT_ID: 'CR1', SUPP_ID: 'S1', PURCH_ID: 'PU1', CRED_AMT: '100' } },
    { raw: { CREDIT_ID: 'CR2', SUPP_ID: 'S2', PURCH_ID: 'PU3', CRED_AMT: '50' } } // surplus
  ]
})

function scenario(
  edit?: (rows: Rows) => void,
  tweak?: (files: Record<ReconTable, ParsedFile>) => void
) {
  const rows = baseRows()
  edit?.(rows)
  const files = {} as Record<ReconTable, ParsedFile>
  for (const t of RECON_TABLES) files[t] = makeFile(`${t}.dbf`, FIELDS[t], rows[t])
  tweak?.(files)
  const input: ReconciliationInput = {}
  for (const t of RECON_TABLES) input[t] = confirmFile(files[t], 'minor-units')
  return reconcile(input)
}
const supplier = (r: ReturnType<typeof scenario>, id: string) =>
  r.suppliers.find(s => s.supplierId === id)!

describe('balances, partial payments, credits and surplus', () => {
  it('computes purchases - payments - credits exactly', () => {
    const r = scenario()
    expect(r.blockers).toEqual([])
    const s1 = supplier(r, 'S1')
    expect([s1.totalPurchases, s1.totalPayments, s1.totalCredits, s1.outstandingBalance]).toEqual([
      1500, 700, 100, 700
    ])
    expect(s1.status).toBe('outstanding')
    const s2 = supplier(r, 'S2')
    expect(s2.outstandingBalance).toBe(-50)
    expect(s2.isNegative).toBe(true)
    expect(s2.warning).toMatch(/Credit surplus/)
    expect(r.negativeBalanceSupplierIds).toEqual(['S2'])
    expect(r.aggregate).toMatchObject({
      totalPurchases: 1800,
      totalPayments: 1000,
      totalCredits: 150,
      outstandingBalance: 650,
      unattributedNet: 0,
      complete: true
    })
    expect(r.invariantHolds).toBe(true)
    expect(r.inventory).toEqual({ productCount: 2, totalQuantityOnHand: 15 })
    expect(r.settlement).toEqual({
      fullySettled: 0,
      partiallySettled: 1,
      unpaid: 1,
      overSettled: 1
    })
    expect(r.status).toBe('passed-with-warnings')
    expect(codes(r.exceptions).sort()).toEqual(['NEGATIVE_BALANCE', 'PURCHASE_OVER_SETTLED'])
  })

  it('treats a supplier with no activity as an exact zero balance, not an unknown', () => {
    const r = scenario(rows => {
      rows.suppliers.push({ raw: { SUPP_ID: 'S3', SUPP_NAME: 'Quiet' } })
    })
    const s3 = supplier(r, 'S3')
    expect(s3.outstandingBalance).toBe(0)
    expect(s3.status).toBe('balanced')
    expect(s3.purchaseCount + s3.paymentCount + s3.creditCount).toBe(0)
  })

  it('reports a fully settled supplier as balanced', () => {
    const r = scenario(rows => {
      rows.payments[0].raw.PAY_AMT = '900'
    })
    expect(supplier(r, 'S1').outstandingBalance).toBe(500)
    const r2 = scenario(rows => {
      rows.payments[0].raw.PAY_AMT = '1400'
    })
    expect(supplier(r2, 'S1').outstandingBalance).toBe(0)
    expect(supplier(r2, 'S1').status).toBe('balanced')
  })

  it('does not scale minor units even when values look like round major amounts', () => {
    const r = scenario(rows => {
      rows.purchases[0].raw.UNIT_COST = '1'
      rows.purchases[0].raw.TOTAL_AMT = '10'
    })
    expect(supplier(r, 'S1').totalPurchases).toBe(510)
  })
})

describe('identifier, duplicate and orphan validation', () => {
  it('flags duplicate purchase ids, excludes them and makes the supplier indeterminate', () => {
    const r = scenario(rows => {
      rows.purchases.push({ raw: { ...rows.purchases[0].raw } })
    })
    expect(r.status).toBe('failed')
    expect(codes(r.exceptions)).toContain('DUPLICATE_ID')
    const s1 = supplier(r, 'S1')
    expect(s1.status).toBe('indeterminate')
    expect(s1.outstandingBalance).toBeNull()
    expect(s1.explanation).toMatch(/not computed/)
    expect(supplier(r, 'S2').outstandingBalance).toBe(-50) // unaffected supplier still exact
    expect(r.aggregate!.complete).toBe(false)
    expect(r.invariantHolds).toBeNull()
  })

  it('flags duplicate payment, credit, product and supplier identifiers', () => {
    const dupPay = scenario(rows => rows.payments.push({ raw: { ...rows.payments[0].raw } }))
    expect(dupPay.exceptions.find(e => e.code === 'DUPLICATE_ID')).toMatchObject({
      table: 'payments',
      recordId: 'PY1'
    })
    expect(supplier(dupPay, 'S1').outstandingBalance).toBeNull()
    const dupCredit = scenario(rows =>
      rows.supplier_credits.push({ raw: { ...rows.supplier_credits[0].raw } })
    )
    expect(dupCredit.exceptions.find(e => e.code === 'DUPLICATE_ID')?.table).toBe(
      'supplier_credits'
    )
    const dupProduct = scenario(rows => rows.products.push({ raw: { ...rows.products[0].raw } }))
    expect(dupProduct.exceptions.find(e => e.code === 'DUPLICATE_ID')?.table).toBe('products')
    expect(dupProduct.inventory!.totalQuantityOnHand).toBeNull()
    const dupSupplier = scenario(rows =>
      rows.suppliers.push({ raw: { SUPP_ID: 'S1', SUPP_NAME: 'Again' } })
    )
    expect(dupSupplier.suppliers.filter(s => s.supplierId === 'S1')).toHaveLength(1)
    expect(supplier(dupSupplier, 'S1').status).toBe('indeterminate')
  })

  it('flags missing and malformed identifiers', () => {
    const r = scenario(rows => {
      rows.payments[0].raw.PAY_ID = ''
      rows.supplier_credits[0].raw.CREDIT_ID = 'bad id!'
    })
    expect(codes(r.exceptions)).toEqual(expect.arrayContaining(['MISSING_ID', 'INVALID_ID']))
    expect(r.status).toBe('failed')
    expect(supplier(r, 'S1').outstandingBalance).toBeNull()
  })

  it('flags orphan purchases and keeps their valid amounts in an explicit unattributed bucket', () => {
    const r = scenario(rows => {
      rows.purchases.push({
        raw: {
          PURCH_ID: 'PU9',
          SUPP_ID: 'GHOST',
          PROD_ID: 'P1',
          QTY: '2',
          UNIT_COST: '100',
          TOTAL_AMT: '200'
        }
      })
    })
    expect(r.exceptions.find(e => e.code === 'ORPHAN_SUPPLIER_REFERENCE')).toMatchObject({
      table: 'purchases',
      recordId: 'PU9'
    })
    expect(r.status).toBe('failed')
    expect(r.aggregate).toMatchObject({ totalPurchases: 2000, unattributedNet: 200 })
    expect(r.invariantHolds).toBe(true)
    expect(r.suppliers.map(s => s.supplierId)).toEqual(['S1', 'S2'])
    expect(supplier(r, 'S1').outstandingBalance).toBe(700)
  })

  it('flags orphan payments and credits (unknown purchase or supplier) and supplier mismatches', () => {
    const r = scenario(rows => {
      rows.payments.push({ raw: { PAY_ID: 'PY9', SUPP_ID: 'S1', PURCH_ID: 'NOPE', PAY_AMT: '10' } })
      rows.supplier_credits.push({
        raw: { CREDIT_ID: 'CR9', SUPP_ID: 'GHOST', PURCH_ID: 'PU1', CRED_AMT: '5' }
      })
      rows.payments.push({ raw: { PAY_ID: 'PY8', SUPP_ID: 'S2', PURCH_ID: 'PU1', PAY_AMT: '1' } })
    })
    const c = r.exceptions.map(e => `${e.code}:${e.recordId}`)
    expect(c).toContain('ORPHAN_PURCHASE_REFERENCE:PY9')
    expect(c).toContain('ORPHAN_SUPPLIER_REFERENCE:CR9')
    expect(c).toContain('SUPPLIER_MISMATCH:CR9')
    expect(c).toContain('SUPPLIER_MISMATCH:PY8')
    expect(r.status).toBe('failed')
    // Nothing is dropped silently: the totals include every valid amount.
    expect(r.aggregate!.totalPayments).toBe(1000 + 10 + 1)
    expect(r.aggregate!.totalCredits).toBe(155)
    expect(r.suppliers.some(s => s.exceptionCodes.includes('ORPHAN_PURCHASE_REFERENCE'))).toBe(true)
  })

  it('flags orphan products and missing references', () => {
    const r = scenario(rows => {
      rows.purchases[0].raw.PROD_ID = 'NOPROD'
      rows.purchases[1].raw.PROD_ID = ''
      rows.products[0].raw.SUPP_ID = 'GHOST'
    })
    expect(codes(r.exceptions)).toEqual(
      expect.arrayContaining([
        'ORPHAN_PRODUCT_REFERENCE',
        'MISSING_PRODUCT_REFERENCE',
        'ORPHAN_SUPPLIER_REFERENCE'
      ])
    )
  })
})

describe('malformed, missing, negative and overflowing amounts', () => {
  it.each([
    ['malformed text', '12x', 'MALFORMED_AMOUNT'],
    ['decimal in a whole-number field', '12.50', 'MALFORMED_AMOUNT'],
    ['blank', '', 'MISSING_AMOUNT'],
    ['negative', '-5', 'NEGATIVE_AMOUNT'],
    ['beyond the safe integer range', '9007199254740992', 'MALFORMED_AMOUNT']
  ])('handles a %s payment amount without inventing a balance', (_label, value, code) => {
    const r = scenario(rows => {
      rows.payments[0].raw.PAY_AMT = value
    })
    expect(r.status).toBe('failed')
    const e = r.exceptions.find(x => x.code === code)!
    expect(e).toMatchObject({
      table: 'payments',
      recordId: 'PY1',
      field: 'PAY_AMT',
      severity: 'error'
    })
    const s1 = supplier(r, 'S1')
    expect(s1.status).toBe('indeterminate')
    expect(s1.outstandingBalance).toBeNull()
    expect(s1.isNegative).toBe(false)
    expect(r.aggregate!.complete).toBe(false)
    expect(r.aggregate!.totalPayments).toBe(300) // the unusable amount is excluded, not defaulted
    expect(supplier(r, 'S2').outstandingBalance).toBe(-50)
  })

  it('reports an overflow message for out-of-range values', () => {
    const r = scenario(rows => {
      rows.payments[0].raw.PAY_AMT = '9007199254740992'
    })
    expect(r.exceptions.find(e => e.code === 'MALFORMED_AMOUNT')?.message).toMatch(
      /Integer overflow/
    )
  })

  it('detects a supplier total that exceeds the safe range even when each amount is valid', () => {
    const big = '9000000000000000'
    const r = scenario(rows => {
      rows.purchases[0] = {
        raw: {
          PURCH_ID: 'PU1',
          SUPP_ID: 'S1',
          PROD_ID: 'P1',
          QTY: '1',
          UNIT_COST: big,
          TOTAL_AMT: big
        }
      }
      rows.purchases[1] = {
        raw: {
          PURCH_ID: 'PU2',
          SUPP_ID: 'S1',
          PROD_ID: 'P1',
          QTY: '1',
          UNIT_COST: big,
          TOTAL_AMT: big
        }
      }
    })
    expect(codes(r.exceptions)).toContain('SUM_OVERFLOW')
    const s1 = supplier(r, 'S1')
    expect(s1.outstandingBalance).toBeNull()
    expect(s1.totalPurchases).toBeNull()
    expect(r.aggregate!.totalPurchases).toBeNull()
    expect(r.aggregate!.outstandingBalance).toBeNull()
    expect(r.status).toBe('failed')
  })

  it('handles malformed purchase and credit amounts and keeps other suppliers exact', () => {
    const r = scenario(rows => {
      rows.purchases[2].raw.TOTAL_AMT = 'abc'
      rows.supplier_credits[0].raw.CRED_AMT = '-1'
    })
    expect(supplier(r, 'S2').status).toBe('indeterminate')
    expect(supplier(r, 'S1').status).toBe('indeterminate')
    expect(codes(r.exceptions)).toEqual(
      expect.arrayContaining(['MALFORMED_AMOUNT', 'NEGATIVE_AMOUNT'])
    )
  })
})

describe('quantity and amount consistency', () => {
  it('flags QTY x UNIT_COST that disagrees with TOTAL_AMT and refuses to trust that purchase', () => {
    const r = scenario(rows => {
      rows.purchases[0].raw.TOTAL_AMT = '999'
    })
    const e = r.exceptions.find(x => x.code === 'PURCHASE_AMOUNT_MISMATCH')!
    expect(e.message).toMatch(/QTY 10 x UNIT_COST 100 = 1000, but TOTAL_AMT is 999/)
    expect(supplier(r, 'S1').outstandingBalance).toBeNull()
    expect(r.status).toBe('failed')
  })

  it('flags zero, negative and malformed quantities', () => {
    for (const [qty, code] of [
      ['0', 'NON_POSITIVE_QUANTITY'],
      ['-2', 'NON_POSITIVE_QUANTITY'],
      ['x', 'MALFORMED_QUANTITY'],
      ['', 'MALFORMED_QUANTITY']
    ] as const) {
      const r = scenario(rows => {
        rows.purchases[0].raw.QTY = qty
      })
      expect(codes(r.exceptions)).toContain(code)
      expect(supplier(r, 'S1').status).toBe('indeterminate')
    }
  })

  it('flags negative and malformed inventory quantities', () => {
    const neg = scenario(rows => {
      rows.products[0].raw.QTY_ONHAND = '-3'
    })
    expect(codes(neg.exceptions)).toContain('NEGATIVE_QUANTITY')
    expect(neg.inventory!.totalQuantityOnHand).toBeNull()
    const bad = scenario(rows => {
      rows.products[0].raw.QTY_ONHAND = '1.5'
    })
    expect(codes(bad.exceptions)).toContain('MALFORMED_QUANTITY')
  })

  it('warns when a purchase supplier differs from the product supplier', () => {
    const r = scenario(rows => {
      rows.purchases[2].raw.PROD_ID = 'P1'
    })
    const w = r.exceptions.find(e => e.code === 'PRODUCT_SUPPLIER_DIFFERS')!
    expect(w.severity).toBe('warning')
    expect(r.status).toBe('passed-with-warnings')
  })
})

describe('record counts and deleted records', () => {
  it('excludes deleted records from totals and reports them', () => {
    const r = scenario(rows => {
      rows.payments.push({
        raw: { PAY_ID: 'PYDEL', SUPP_ID: 'S1', PURCH_ID: 'PU1', PAY_AMT: '999999' },
        deleted: true
      })
    })
    expect(supplier(r, 'S1').outstandingBalance).toBe(700)
    const summary = r.fileSummaries.find(f => f.table === 'payments')!
    expect(summary).toMatchObject({ parsedRecords: 3, activeRecords: 2, deletedExcluded: 1 })
    expect(r.exceptions.find(e => e.code === 'DELETED_RECORDS_EXCLUDED')).toMatchObject({
      severity: 'info',
      table: 'payments'
    })
    expect(r.status).toBe('passed-with-warnings')
  })

  it('does not treat a deleted duplicate as a duplicate', () => {
    const r = scenario(rows => {
      rows.purchases.push({ raw: { ...rows.purchases[0].raw }, deleted: true })
    })
    expect(codes(r.exceptions)).not.toContain('DUPLICATE_ID')
  })

  it('flags a header record count that disagrees with the parsed records', () => {
    const r = scenario(undefined, files => {
      files.payments = { ...files.payments, header: { ...files.payments.header, recordCount: 5 } }
    })
    expect(r.exceptions.find(e => e.code === 'RECORD_COUNT_MISMATCH')).toMatchObject({
      table: 'payments',
      severity: 'error'
    })
    expect(r.status).toBe('failed')
  })

  it('reconciles empty tables to exact zeros without inventing activity', () => {
    const r = scenario(rows => {
      for (const t of RECON_TABLES) rows[t] = []
    })
    expect(r.suppliers).toEqual([])
    expect(r.aggregate).toMatchObject({
      totalPurchases: 0,
      totalPayments: 0,
      totalCredits: 0,
      outstandingBalance: 0
    })
    expect(r.inventory).toEqual({ productCount: 0, totalQuantityOnHand: 0 })
    expect(r.status).toBe('passed')
  })
})

describe('confirmed major units', () => {
  it('converts by exact decimal-string shift and reconciles in minor units', () => {
    const F = {
      ...FIELDS,
      purchases: [
        fd('PURCH_ID', 'C', 8),
        fd('SUPP_ID', 'C', 8),
        fd('PROD_ID', 'C', 8),
        fd('QTY', 'N', 6),
        fd('UNIT_COST', 'N', 12, 2),
        fd('TOTAL_AMT', 'N', 12, 2)
      ],
      payments: [
        fd('PAY_ID', 'C', 8),
        fd('SUPP_ID', 'C', 8),
        fd('PURCH_ID', 'C', 8),
        fd('PAY_AMT', 'N', 12, 2)
      ],
      supplier_credits: [
        fd('CREDIT_ID', 'C', 8),
        fd('SUPP_ID', 'C', 8),
        fd('PURCH_ID', 'C', 8),
        fd('CRED_AMT', 'N', 12, 2)
      ]
    }
    const rows = baseRows()
    rows.purchases = [
      {
        raw: {
          PURCH_ID: 'PU1',
          SUPP_ID: 'S1',
          PROD_ID: 'P1',
          QTY: '3',
          UNIT_COST: '1.15',
          TOTAL_AMT: '3.45'
        }
      }
    ]
    rows.payments = [{ raw: { PAY_ID: 'PY1', SUPP_ID: 'S1', PURCH_ID: 'PU1', PAY_AMT: '0.07' } }]
    rows.supplier_credits = []
    const input: ReconciliationInput = {}
    for (const t of RECON_TABLES) {
      input[t] = confirmFile(makeFile(`${t}.dbf`, F[t], rows[t]), 'major-units')
    }
    const r = reconcile(input)
    expect(r.blockers).toEqual([])
    expect(supplier(r, 'S1')).toMatchObject({
      totalPurchases: 345,
      totalPayments: 7,
      outstandingBalance: 338
    })
    expect(r.tableAudits.find(a => a.table === 'payments')).toMatchObject({
      denomination: 'major-units',
      denominationSource: 'user-confirmed'
    })
  })

  it('reports precision loss in major units as a malformed amount', () => {
    const rows = baseRows()
    const F = {
      ...FIELDS,
      payments: [
        fd('PAY_ID', 'C', 8),
        fd('SUPP_ID', 'C', 8),
        fd('PURCH_ID', 'C', 8),
        fd('PAY_AMT', 'N', 12, 2)
      ]
    }
    rows.payments = [{ raw: { PAY_ID: 'PY1', SUPP_ID: 'S1', PURCH_ID: 'PU1', PAY_AMT: '0.075' } }]
    const input: ReconciliationInput = {}
    for (const t of RECON_TABLES) {
      const denom = t === 'payments' ? 'major-units' : 'minor-units'
      input[t] = confirmFile(makeFile(`${t}.dbf`, F[t], rows[t]), denom)
    }
    const r = reconcile(input)
    expect(r.exceptions.find(e => e.code === 'MALFORMED_AMOUNT')?.message).toMatch(/Precision loss/)
    expect(supplier(r, 'S1').outstandingBalance).toBeNull()
  })
})

describe('integer utilities', () => {
  it('sums exactly and rejects unsafe inputs', () => {
    expect(sumMinorUnits([])).toBe(0)
    expect(sumMinorUnits([1250, -250, 7])).toBe(1007)
    expect(sumMinorUnits([Number.MAX_SAFE_INTEGER, -Number.MAX_SAFE_INTEGER])).toBe(0)
    expect(() => sumMinorUnits([1.5])).toThrow()
    expect(() => sumMinorUnits([Number.MAX_SAFE_INTEGER, 1])).toThrow(/safe range/)
    expect(() => sumMinorUnits([Number.NaN])).toThrow()
    expect(() => sumMinorUnits([Number.MAX_SAFE_INTEGER + 2])).toThrow()
  })
})

describe('JSON reconciliation report', () => {
  it('contains totals, balances, warnings, audit data and dual-format amounts', () => {
    const result = reconcile(bundledInput())
    const report = generateReconciliationReport(result, '2026-01-01T00:00:00.000Z')
    expect(report.status).toBe('passed-with-warnings')
    expect(report.timestamp).toBe('2026-01-01T00:00:00.000Z')
    expect(report.supplierBalances).toHaveLength(24)
    expect(report.warnings).toHaveLength(2)
    expect(report.errors).toEqual([])
    expect(report.fileSummaries).toHaveLength(5)
    expect(report.tableAudits).toHaveLength(5)
    const surplus = report.supplierBalances.find(s => s.supplierId === 'SUP00024')!
    expect(surplus.outstandingBalance).toBe(-36220)
    expect(surplus.formatted.outstandingBalance).toBe('-$362.20')
    expect(report.aggregate!.formatted.totalPurchases).toMatch(/^\$[\d,]+\.\d{2}$/)
    expect(report.currency.note).toMatch(/integer minor units/)
    expect(report.checksum.algorithm).toBe('fnv1a-64')
    expect(report.checksum.value).toMatch(/^[0-9a-f]{16}$/)
  })

  it('is serialisable, deterministic, and its checksum reacts to any change', () => {
    const a = generateReconciliationReport(reconcile(bundledInput()), 't')
    const b = generateReconciliationReport(reconcile(bundledInput()), 't')
    expect(JSON.parse(JSON.stringify(a))).toEqual(a)
    expect(a).toEqual(b)
    const changed = generateReconciliationReport(scenario(), 't')
    expect(changed.checksum.value).not.toBe(a.checksum.value)
    expect(
      generateReconciliationReport(reconcile(bundledInput()), 'other').checksum.value
    ).not.toBe(a.checksum.value)
  })

  it('reports blocked state explicitly and carries no figures', () => {
    const input = bundledInput()
    delete input.suppliers
    const report = generateReconciliationReport(reconcile(input), 't')
    expect(report.status).toBe('blocked')
    expect(report.blockers.length).toBeGreaterThan(0)
    expect(report.aggregate).toBeNull()
    expect(report.supplierBalances).toEqual([])
    expect(report.inventory).toBeNull()
  })
})
