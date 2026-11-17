/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DBFParser } from '../dbfParser'
import type { ParseResult } from '../../types/dbf'
import {
  SYNTHETIC_TABLE_SPECS,
  computeSupplierBalances,
  createSyntheticBundleFiles,
  generateSyntheticDBFFiles,
  generateSyntheticDataset,
  renderSchemaReference,
  type SyntheticRow
} from './index'

const EXPECTED_FILES = [
  'products.dbf',
  'suppliers.dbf',
  'purchases.dbf',
  'payments.dbf',
  'supplier_credits.dbf'
]

async function parseBundle(): Promise<Record<string, ParseResult>> {
  const parser = new DBFParser()
  const out: Record<string, ParseResult> = {}
  for (const file of createSyntheticBundleFiles()) {
    out[file.name] = await parser.parseFile(file)
  }
  return out
}

const dataset = generateSyntheticDataset()
const files = generateSyntheticDBFFiles()
const num = (v: unknown): number => v as number

describe('synthetic DBF bundle', () => {
  it('produces exactly the five expected files', () => {
    expect(files.map(f => f.fileName).sort()).toEqual([...EXPECTED_FILES].sort())
    expect(createSyntheticBundleFiles().map(f => f.name)).toEqual(files.map(f => f.fileName))
  })

  it('parses every file with the DBFParser without errors', async () => {
    const results = await parseBundle()
    for (const name of EXPECTED_FILES) {
      const result = results[name]
      expect(result.success, name).toBe(true)
      expect(result.header?.version).toBe(0x03)
      expect(result.validationReport.findings.filter(x => x.severity === 'ERROR')).toEqual([])
    }
  })

  it('keeps every file between 20 and 500 records', async () => {
    const results = await parseBundle()
    for (const name of EXPECTED_FILES) {
      const count = results[name].records?.length ?? 0
      expect(count, name).toBeGreaterThanOrEqual(20)
      expect(count, name).toBeLessThanOrEqual(500)
      expect(results[name].header?.recordCount).toBe(count)
    }
  })

  it('has valid binary header and record geometry', () => {
    for (const { fileName, bytes } of files) {
      const spec = SYNTHETIC_TABLE_SPECS.find(s => s.fileName === fileName)!
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      const headerSize = view.getUint16(8, true)
      const recordSize = view.getUint16(10, true)
      const recordCount = view.getUint32(4, true)

      expect(view.getUint8(0)).toBe(0x03)
      expect(headerSize).toBe(32 + spec.fields.length * 32 + 1)
      expect(recordSize).toBe(1 + spec.fields.reduce((n, f) => n + f.length, 0))
      expect(bytes.length).toBe(headerSize + recordCount * recordSize + 1)
      expect(bytes[headerSize - 1]).toBe(0x0d)
      expect(bytes[bytes.length - 1]).toBe(0x1a)

      spec.fields.forEach((field, i) => {
        const offset = 32 + i * 32
        const nameBytes = Array.from(bytes.slice(offset, offset + 11))
        const end = nameBytes.indexOf(0)
        expect(end).toBeGreaterThan(0)
        expect(end).toBeLessThanOrEqual(10)
        expect(nameBytes.slice(0, end).every(b => b >= 0x20 && b < 0x7f)).toBe(true)
        expect(nameBytes.slice(end).every(b => b === 0)).toBe(true)
        expect(String.fromCharCode(bytes[offset + 11])).toBe(field.type)
        expect('CNDL').toContain(field.type)
        expect(bytes[offset + 16]).toBe(field.length)
        expect(bytes[offset + 17]).toBe(0)
      })
    }
  })

  it('stores monetary values as integer minor units', async () => {
    const results = await parseBundle()
    for (const spec of SYNTHETIC_TABLE_SPECS) {
      const monetary = spec.fields.filter(f => f.monetary)
      const records = results[spec.fileName].records ?? []
      for (const field of monetary) {
        expect(field.type).toBe('N')
        expect(field.decimalCount).toBe(0)
        for (const record of records) {
          expect(record.rawValues[field.name].trim()).toMatch(/^\d+$/)
        }
      }
    }
    for (const rows of Object.values(dataset)) {
      for (const row of rows) {
        for (const value of Object.values(row)) {
          if (typeof value === 'number') expect(Number.isSafeInteger(value)).toBe(true)
        }
      }
    }
  })

  it('references only existing suppliers, products and purchases', () => {
    const suppliers = new Set(dataset.suppliers.map(r => r.SUPP_ID))
    const products = new Set(dataset.products.map(r => r.PROD_ID))
    const purchases = new Map(dataset.purchases.map(r => [r.PURCH_ID, r]))

    for (const table of ['products', 'purchases', 'payments', 'supplier_credits'] as const) {
      for (const row of dataset[table]) expect(suppliers.has(row.SUPP_ID)).toBe(true)
    }
    for (const row of dataset.purchases) expect(products.has(row.PROD_ID)).toBe(true)
    for (const table of ['payments', 'supplier_credits'] as const) {
      for (const row of dataset[table]) {
        const purchase = purchases.get(row.PURCH_ID)
        expect(purchase).toBeDefined()
        expect(purchase?.SUPP_ID).toBe(row.SUPP_ID)
      }
    }
    for (const rows of Object.values(dataset) as SyntheticRow[][]) {
      const keys = rows.map(r => Object.values(r)[0])
      expect(new Set(keys).size).toBe(keys.length)
    }
  })

  it('is deterministic across repeated generation', () => {
    const again = generateSyntheticDBFFiles()
    expect(again.length).toBe(files.length)
    again.forEach((file, i) => {
      expect(file.fileName).toBe(files[i].fileName)
      expect(Buffer.from(file.bytes).equals(Buffer.from(files[i].bytes))).toBe(true)
    })
    expect(generateSyntheticDataset()).toEqual(dataset)
  })

  it('matches the committed public/synthetic-data files and schema doc', () => {
    for (const { fileName, bytes } of files) {
      const committed = readFileSync(join(process.cwd(), 'public', 'synthetic-data', fileName))
      expect(committed.equals(Buffer.from(bytes)), fileName).toBe(true)
    }
    const doc = readFileSync(join(process.cwd(), 'docs', 'synthetic-data-schema.md'), 'utf8')
    expect(doc).toBe(renderSchemaReference().trimEnd() + '\n')
  })

  it('documents every field and the monetary unit in the schema reference', () => {
    const doc = renderSchemaReference()
    expect(doc).toContain('integer minor units')
    for (const spec of SYNTHETIC_TABLE_SPECS) {
      expect(doc).toContain(spec.fileName)
      for (const field of spec.fields) expect(doc).toContain(`| ${field.name} |`)
    }
  })
})

describe('synthetic financial scenarios', () => {
  const purchaseTotal = new Map(dataset.purchases.map(p => [p.PURCH_ID, num(p.TOTAL_AMT)]))
  const sumBy = (rows: typeof dataset.payments, field: string): Map<unknown, number> => {
    const m = new Map<unknown, number>()
    for (const r of rows) m.set(r.PURCH_ID, (m.get(r.PURCH_ID) ?? 0) + num(r[field]))
    return m
  }
  const paid = sumBy(dataset.payments, 'PAY_AMT')
  const credited = sumBy(dataset.supplier_credits, 'CRED_AMT')

  it('computes purchase totals as QTY x UNIT_COST', () => {
    for (const p of dataset.purchases) expect(num(p.TOTAL_AMT)).toBe(num(p.QTY) * num(p.UNIT_COST))
  })

  it('includes partial payments and unpaid balances', () => {
    const settled = (id: unknown): number => (paid.get(id) ?? 0) + (credited.get(id) ?? 0)
    const partial = [...purchaseTotal].filter(([id, t]) => paid.has(id) && settled(id) < t)
    const unpaid = [...purchaseTotal].filter(([id]) => !paid.has(id))
    expect(partial.length).toBeGreaterThan(0)
    expect(unpaid.length).toBeGreaterThan(0)
  })

  it('includes returns and adjustments that never exceed their purchase except the surplus case', () => {
    const types = new Set(dataset.supplier_credits.map(c => c.CRED_TYPE))
    expect(types).toEqual(new Set(['RETURN', 'ADJUST']))
    const overSettled = [...purchaseTotal].filter(
      ([id, t]) => (paid.get(id) ?? 0) + (credited.get(id) ?? 0) > t
    )
    expect(overSettled).toHaveLength(1)
    for (const [id, t] of purchaseTotal) {
      expect(paid.get(id) ?? 0).toBeLessThanOrEqual(t)
    }
  })

  it('has at least one supplier credit surplus and reconciles all balances as integers', () => {
    const balances = computeSupplierBalances(dataset)
    const surplus = balances.filter(b => b.balance < 0)
    expect(surplus.length).toBeGreaterThanOrEqual(1)
    expect(balances.some(b => b.balance > 0)).toBe(true)
    for (const b of balances) {
      expect(Number.isSafeInteger(b.balance)).toBe(true)
      expect(b.balance).toBe(b.purchased - b.paid - b.credited)
    }
    const total = (key: 'purchased' | 'paid' | 'credited'): number =>
      balances.reduce((n, b) => n + b[key], 0)
    expect(total('purchased')).toBe([...purchaseTotal.values()].reduce((a, b) => a + b, 0))
    expect(total('paid')).toBe(dataset.payments.reduce((n, p) => n + num(p.PAY_AMT), 0))
    expect(total('credited')).toBe(
      dataset.supplier_credits.reduce((n, c) => n + num(c.CRED_AMT), 0)
    )
  })

  it('uses only fictional ASCII text', () => {
    for (const rows of Object.values(dataset)) {
      for (const row of rows) {
        for (const value of Object.values(row)) {
          if (typeof value === 'string') expect(value).toMatch(/^[\x20-\x7e]*$/)
        }
      }
    }
  })
})
