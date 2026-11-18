import { beforeAll, describe, expect, it } from 'vitest'
import {
  PREVIEW_PAGE_SIZE,
  buildPreview,
  convertMajorToMinor,
  filterNullTransformations,
  formatMinorUnits,
  paginate,
  parseExactInteger
} from './previewTransform'
import { buildEditedTable, tableSignature } from './mappingEditor'
import { generateSyntheticDataset } from './syntheticData'
import { parseSampleFiles } from '@/test/fixtures/parsedSample'
import { confirmFile, deepFreeze, fd, makeFile } from '@/test/fixtures/previewFixtures'
import type { ConfirmedMapping } from '@/types/mapping'
import type { ParsedFile } from '@/types/schema'

let sample: ParsedFile[]
beforeAll(async () => {
  sample = await parseSampleFiles()
})
const bundled = (name: string): ParsedFile => ({
  ...sample.find(f => f.fileName === name)!,
  origin: 'bundled-synthetic'
})

describe('display-only currency formatting', () => {
  it.each([
    [1250, '$12.50'],
    [0, '$0.00'],
    [5, '$0.05'],
    [99, '$0.99'],
    [100, '$1.00'],
    [-1250, '-$12.50'],
    [-5, '-$0.05'],
    [123456789, '$1,234,567.89'],
    [Number.MAX_SAFE_INTEGER, '$90,071,992,547,409.91']
  ])('formats %s as %s', (minor, expected) => {
    expect(formatMinorUnits(minor)).toBe(expected)
    expect(formatMinorUnits(String(minor))).toBe(expected)
    expect(formatMinorUnits(BigInt(minor))).toBe(expected)
  })

  it('rejects non-integer or unsafe numbers instead of rounding', () => {
    expect(() => formatMinorUnits(12.5)).toThrow()
    expect(() => formatMinorUnits(Number.MAX_SAFE_INTEGER + 2)).toThrow()
  })
})

describe('exact integer parsing', () => {
  it('canonicalizes safely and preserves negatives', () => {
    expect(parseExactInteger('  000123 ')).toEqual({ ok: true, value: '123' })
    expect(parseExactInteger('+7')).toEqual({ ok: true, value: '7' })
    expect(parseExactInteger('-1250')).toEqual({ ok: true, value: '-1250' })
    expect(parseExactInteger('-0')).toEqual({ ok: true, value: '0' })
    expect(parseExactInteger('9007199254740991')).toEqual({ ok: true, value: '9007199254740991' })
  })

  it('rejects overflow, decimals, and junk', () => {
    expect(parseExactInteger('9007199254740992')).toMatchObject({
      ok: false,
      error: 'Integer overflow'
    })
    expect(parseExactInteger('-9007199254740992')).toMatchObject({ ok: false })
    expect(parseExactInteger('12.00')).toMatchObject({ ok: false })
    expect(parseExactInteger('12.')).toMatchObject({ ok: false })
    for (const bad of ['', 'abc', '1e5', '1 2', '--1', '0x10']) {
      expect(parseExactInteger(bad)).toMatchObject({ ok: false })
    }
  })
})

describe('exact major-to-minor conversion (no floating point)', () => {
  it.each([
    ['12.50', '1250'],
    ['12', '1200'],
    ['0.05', '5'],
    ['.5', '50'],
    ['-12.34', '-1234'],
    ['+1.5', '150'],
    ['12.500', '1250'],
    ['0.07', '7'], // 0.07 * 100 = 7.000000000000001 in floating point
    ['1.15', '115'], // 1.15 * 100 = 114.99999999999999 in floating point
    ['19.99', '1999'],
    ['-0.00', '0']
  ])('%s -> %s', (input, expected) => {
    expect(convertMajorToMinor(input)).toEqual({ ok: true, value: expected })
  })

  it('rejects precision loss, overflow and ambiguous input', () => {
    expect(convertMajorToMinor('12.345')).toMatchObject({ ok: false })
    expect(convertMajorToMinor('0.001')).toMatchObject({ ok: false })
    expect(convertMajorToMinor('90071992547409.92')).toMatchObject({
      ok: false,
      error: 'Integer overflow'
    })
    for (const bad of ['', '.', '-', '1e5', '1,250.00', '$12.50', '1 2', '12.5.0']) {
      expect(convertMajorToMinor(bad)).toMatchObject({ ok: false })
    }
  })
})

describe('pagination', () => {
  const items = (n: number) => Array.from({ length: n }, (_, i) => i)

  it('uses at most 100 records per page and clamps pages', () => {
    expect(PREVIEW_PAGE_SIZE).toBe(100)
    expect(paginate(items(0), 1)).toMatchObject({
      totalPages: 1,
      currentPage: 1,
      totalRecords: 0,
      records: []
    })
    expect(paginate(items(100), 1)).toMatchObject({ totalPages: 1 })
    const two = paginate(items(101), 2)
    expect(two).toMatchObject({ totalPages: 2, currentPage: 2, records: [100] })
    const p120 = paginate(items(120), 2)
    expect(p120.records).toHaveLength(20)
    expect(paginate(items(120), 99).currentPage).toBe(2)
    expect(paginate(items(120), -3).currentPage).toBe(1)
    expect(paginate(items(120), Number.NaN).currentPage).toBe(1)
    expect(paginate(items(500), 1, 1000).records).toHaveLength(100)
    expect(paginate(items(500), 1, 0).pageSize).toBe(1)
    expect(paginate(items(500), 5).records[99]).toBe(499)
  })
})

describe('all five synthetic datasets', () => {
  const expected: Record<string, number> = {
    'products.dbf': 60,
    'suppliers.dbf': 24,
    'purchases.dbf': 120,
    'payments.dbf': 120,
    'supplier_credits.dbf': 23
  }

  it.each(Object.entries(expected))(
    'previews %s with %i rows and no null transformations',
    (name, count) => {
      const confirmed = confirmFile(bundled(name))
      const { rows, deletedExcluded } = buildPreview(confirmed)
      expect(rows).toHaveLength(count)
      expect(deletedExcluded).toBe(0)
      expect(filterNullTransformations(rows)).toEqual([])
      expect(paginate(rows, 1).totalPages).toBe(count > 100 ? 2 : 1)
    }
  )

  it('totals 347 rows across the bundle', () => {
    const total = Object.keys(expected).reduce(
      (n, name) => n + buildPreview(confirmFile(bundled(name))).rows.length,
      0
    )
    expect(total).toBe(347)
  })

  it('preserves every monetary integer exactly with no x100 scaling', () => {
    const dataset = generateSyntheticDataset()
    const checks: [string, keyof typeof dataset, string, string][] = [
      ['purchases.dbf', 'purchases', 'TOTAL_AMT', 'totalAmt'],
      ['purchases.dbf', 'purchases', 'UNIT_COST', 'unitCost'],
      ['payments.dbf', 'payments', 'PAY_AMT', 'payAmt'],
      ['supplier_credits.dbf', 'supplier_credits', 'CRED_AMT', 'credAmt'],
      ['suppliers.dbf', 'suppliers', 'CRED_LIMIT', 'credLimit'],
      ['products.dbf', 'products', 'UNIT_PRICE', 'unitPrice']
    ]
    for (const [file, table, legacy, modern] of checks) {
      const { rows } = buildPreview(confirmFile(bundled(file)))
      rows.forEach((row, i) => {
        const original = dataset[table][i][legacy] as number
        const cell = row.transformedValues[modern]
        expect(cell.value).toBe(String(original))
        expect(row.sourceValues[legacy]).toBe(String(original))
        expect(cell.display).toBe(`${original} → ${formatMinorUnits(original)}`)
        expect(cell.nullFromValue).toBe(false)
      })
    }
  })

  it('keeps integer totals identical before and after transformation', () => {
    const dataset = generateSyntheticDataset()
    const { rows } = buildPreview(confirmFile(bundled('payments.dbf')))
    const transformed = rows.reduce(
      (n, r) => n + BigInt(r.transformedValues.payAmt.value as string),
      0n
    )
    const original = dataset.payments.reduce((n, r) => n + BigInt(r.PAY_AMT as number), 0n)
    expect(transformed).toBe(original)
  })

  it('keeps identifiers as strings and transforms dates and logicals deterministically', () => {
    const { rows } = buildPreview(confirmFile(bundled('suppliers.dbf')))
    const dataset = generateSyntheticDataset()
    expect(rows[0].transformedValues.suppId.value).toBe('SUP00001')
    expect(rows[0].transformedValues.active.value).toBe(true)
    const created = String(dataset.suppliers[0].CREATED)
    expect(rows[0].transformedValues.created.value).toBe(
      `${created.slice(0, 4)}-${created.slice(4, 6)}-${created.slice(6, 8)}`
    )
    expect(buildPreview(confirmFile(bundled('suppliers.dbf')))).toEqual(
      buildPreview(confirmFile(bundled('suppliers.dbf')))
    )
  })

  it('renders 500 rows within the 3 second budget', () => {
    const fields = [fd('ID', 'C', 8), fd('PRICE_AMT', 'N', 12)]
    const rows = Array.from({ length: 500 }, (_, i) => ({
      raw: { ID: `R${i}`, PRICE_AMT: String(i * 100) }
    }))
    const file = makeFile('big.dbf', fields, rows)
    const start = performance.now()
    const result = buildPreview(confirmFile(file))
    expect(result.rows).toHaveLength(500)
    expect(performance.now() - start).toBeLessThan(3000)
  })
})

describe('source record immutability', () => {
  it('never modifies the parsed source records', () => {
    const file = deepFreeze(bundled('purchases.dbf'))
    const before = JSON.stringify(file.records)
    expect(() => buildPreview(confirmFile(file))).not.toThrow()
    expect(JSON.stringify(file.records)).toBe(before)
    const rows = buildPreview(confirmFile(file)).rows
    rows[0].sourceValues.PURCH_ID = 'tampered'
    expect(file.records[0].rawValues.PURCH_ID.trim()).not.toBe('tampered')
  })
})

describe('monetary edge cases', () => {
  const money = [fd('ID', 'C', 6), fd('PAY_AMT', 'N', 14)]
  const run = (values: string[], denom: 'minor-units' | 'major-units' = 'minor-units') =>
    buildPreview(
      confirmFile(
        makeFile(
          'm.dbf',
          money,
          values.map((v, i) => ({ raw: { ID: `r${i}`, PAY_AMT: v } }))
        ),
        denom
      )
    ).rows

  it('preserves negative minor-unit amounts exactly', () => {
    const [row] = run(['    -1250'])
    expect(row.transformedValues.payAmt.value).toBe('-1250')
    expect(row.transformedValues.payAmt.display).toBe('-1250 → -$12.50')
    expect(row.hasNullTransformation).toBe(false)
  })

  it('does not scale minor units even for large values', () => {
    const [row] = run(['9007199254740991'])
    expect(row.transformedValues.payAmt.value).toBe('9007199254740991')
  })

  it('flags overflow, decimals in an integer field and junk as null-from-value', () => {
    const rows = run(['9007199254740992', '12.50', 'abc'])
    rows.forEach(r => {
      expect(r.transformedValues.payAmt.value).toBeNull()
      expect(r.transformedValues.payAmt.nullFromValue).toBe(true)
      expect(r.transformedValues.payAmt.error).toBeTruthy()
      expect(r.hasNullTransformation).toBe(true)
    })
    expect(rows[0].transformedValues.payAmt.error).toBe('Integer overflow')
  })

  it('treats a blank amount as an expected null, not a transformation fault', () => {
    const [row] = run(['          '])
    expect(row.transformedValues.payAmt.value).toBeNull()
    expect(row.transformedValues.payAmt.sourceNull).toBe(true)
    expect(row.hasNullTransformation).toBe(false)
  })

  it('converts explicitly confirmed major units exactly and rejects precision loss', () => {
    const decimalMoney = [fd('ID', 'C', 6), fd('PAY_AMT', 'N', 12, 2)]
    const file = makeFile(
      'major.dbf',
      decimalMoney,
      ['1250.00', '0.07', '1.15', '-12.34', '12.345'].map((v, i) => ({
        raw: { ID: `r${i}`, PAY_AMT: v }
      }))
    )
    const confirmed = confirmFile(file, 'major-units')
    expect(confirmed.table.fields[1].mapping.monetary?.conversion).toBe('multiply-by-100')
    const { rows } = buildPreview(confirmed)
    expect(rows.map(r => r.transformedValues.payAmt.value)).toEqual([
      '125000',
      '7',
      '115',
      '-1234',
      null
    ])
    expect(rows[0].transformedValues.payAmt.display).toBe('125000 → $1,250.00')
    expect(rows[4].transformedValues.payAmt.error).toMatch(/Precision loss/)
    expect(rows[4].hasNullTransformation).toBe(true)
  })
})

describe('null-transformation detection and edge values', () => {
  const fields = [
    fd('ID', 'C', 6),
    fd('WHEN', 'D', 8),
    fd('FLAG', 'L', 1),
    fd('NOTES', 'M', 10),
    fd('QTY', 'N', 6)
  ]
  const file = makeFile('edge.dbf', fields, [
    { raw: { ID: 'ok', WHEN: '20260131', FLAG: 'T', NOTES: '', QTY: '5' } },
    { raw: { ID: 'baddate', WHEN: '20261345', FLAG: 'T', NOTES: '', QTY: '5' } },
    { raw: { ID: 'badflag', WHEN: '20260131', FLAG: 'X', NOTES: '', QTY: '5' } },
    { raw: { ID: 'badqty', WHEN: '20260131', FLAG: 'F', NOTES: '', QTY: '5x' } },
    { raw: { ID: 'blanks', WHEN: '        ', FLAG: ' ', NOTES: '', QTY: '      ' } },
    { raw: { ID: 'memo', WHEN: '20260131', FLAG: 'T', NOTES: '0000000012', QTY: '1' } },
    { raw: { ID: 'gone', WHEN: '20260131', FLAG: 'T', NOTES: '', QTY: '1' }, deleted: true }
  ])
  const { rows, deletedExcluded } = buildPreview(confirmFile(file))

  it('flags only non-null source values that became null', () => {
    expect(rows.map(r => r.hasNullTransformation)).toEqual([false, true, true, true, false, false])
    expect(rows[1].transformedValues.when.error).toBe('Invalid date')
    expect(rows[2].transformedValues.flag.error).toBe('Unrecognised logical value')
    expect(rows[3].transformedValues.qty.error).toBe('Not a valid whole number')
    expect(filterNullTransformations(rows).map(r => r.sourceValues.ID)).toEqual([
      'baddate',
      'badflag',
      'badqty'
    ])
  })

  it('does not flag blank values or memo stubs (null by design)', () => {
    expect(rows[4].transformedValues.when.sourceNull).toBe(true)
    expect(rows[4].transformedValues.qty.value).toBeNull()
    expect(rows[5].transformedValues.notes.value).toBeNull()
    expect(rows[5].transformedValues.notes.nullFromValue).toBe(false)
  })

  it('excludes deleted records and reports the count', () => {
    expect(rows).toHaveLength(6)
    expect(deletedExcluded).toBe(1)
    expect(rows.every(r => r.sourceValues.ID !== 'gone')).toBe(true)
  })

  it('handles an empty dataset', () => {
    const empty = makeFile('empty.dbf', fields, [])
    expect(buildPreview(confirmFile(empty))).toEqual({ rows: [], deletedExcluded: 0 })
  })
})

describe('refuses unsafe mappings', () => {
  it('throws for an unconfirmed monetary denomination, invalid names and unsupported fields', () => {
    const f = makeFile(
      'x.dbf',
      [fd('ID', 'C', 4), fd('PAY_AMT', 'N', 8)],
      [{ raw: { ID: 'a', PAY_AMT: '5' } }]
    )
    const unconfirmed = buildEditedTable(f, { confirmation: null, edits: {} })
    const snapshot = (table: typeof unconfirmed): ConfirmedMapping => ({
      file: f,
      table,
      signature: tableSignature(table)
    })
    expect(() => buildPreview(snapshot(unconfirmed))).toThrow(/invalid/)

    const invalidName = buildEditedTable(
      { ...f, origin: 'bundled-synthetic' },
      { confirmation: null, edits: { ID: { modernName: '1bad' } } }
    )
    expect(() => buildPreview(snapshot(invalidName))).toThrow()

    const unsupported = makeFile('u.dbf', [fd('ID', 'C', 4), fd('RAW', 'F', 8, 2)], [])
    const t = buildEditedTable(unsupported, { confirmation: null, edits: {} })
    expect(() =>
      buildPreview({ file: unsupported, table: t, signature: tableSignature(t) })
    ).toThrow()
  })
})
