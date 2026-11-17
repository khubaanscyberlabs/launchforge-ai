import { beforeAll, describe, expect, it } from 'vitest'
import { parseSampleFiles } from '@/test/fixtures/parsedSample'
import {
  analyzeSchema,
  classifyMonetaryField,
  isSupportedFieldType,
  identifyMonetaryNameHints,
  type MonetaryClass,
  identifyFloatingPointCandidates,
  identifyMonetaryFields,
  inferRelationships,
  tableNameFromFile,
  versionLabel
} from './schemaInspector'
import type { FieldDescriptor } from '@/types/dbf'
import type { ParsedFile } from '@/types/schema'

function fake(fileName: string, fields: [string, string, number, number?][]): ParsedFile {
  return {
    fileName,
    header: {
      version: 0x03,
      lastUpdate: new Date(2024, 0, 15),
      recordCount: 1,
      headerSize: 65,
      recordSize: 10
    },
    descriptors: fields.map(([name, type, length, decimalCount = 0], i) => ({
      name,
      type,
      length,
      decimalCount,
      byteOffset: 32 + i * 32
    })),
    records: [],
    warnings: []
  }
}

const field = (name: string, type = 'N', decimalCount = 0): FieldDescriptor => ({
  name,
  type,
  length: 10,
  decimalCount,
  byteOffset: 32
})

describe('field classification', () => {
  it('flags required monetary substrings case-insensitively on numeric fields', () => {
    const names = ['unit_price', 'Amount', 'BALANCE_DUE', 'credit_x', 'PaymentRef', 'NAME']
    const flagged = identifyMonetaryFields(names.map(n => field(n, 'N'))).map(f => f.name)
    expect(flagged).toEqual(names.slice(0, 5))
  })

  it('flags abbreviated amount names only on numeric fields', () => {
    expect(identifyMonetaryFields([field('TOTAL_AMT'), field('UNIT_COST')])).toHaveLength(2)
    expect(identifyMonetaryFields([field('AMT_NOTE', 'C')])).toHaveLength(0)
    expect(classifyMonetaryField(field('AMT_NOTE', 'C'))).toBeNull()
  })

  it('treats character fields with monetary keywords as name-based hints, not amounts', () => {
    const names = ['unit_price', 'Amount', 'BALANCE_DUE', 'credit_x', 'PaymentRef']
    const fields = names.map(n => field(n, 'C'))
    expect(identifyMonetaryFields(fields)).toEqual([])
    expect(identifyMonetaryNameHints(fields).map(f => f.name)).toEqual(names)
  })

  it('never interprets unsupported field types as monetary', () => {
    expect(classifyMonetaryField(field('AMOUNT', 'F', 2))).toBeNull()
    expect(classifyMonetaryField(field('TOTAL_AMT', 'B'))).toBeNull()
    expect(isSupportedFieldType('F')).toBe(false)
  })

  it('classifies the synthetic sample fields correctly', async () => {
    const files = await parseSampleFiles()
    const type = (table: string, name: string): MonetaryClass => {
      const f = files
        .find(x => x.fileName === `${table}.dbf`)!
        .descriptors.find(d => d.name === name)!
      return classifyMonetaryField(f)
    }
    expect(type('supplier_credits', 'CREDIT_ID')).toBe('name-hint')
    expect(type('purchases', 'TOTAL_AMT')).toBe('amount')
    expect(type('payments', 'PAY_AMT')).toBe('amount')
    expect(type('supplier_credits', 'CRED_AMT')).toBe('amount')
    expect(type('products', 'UNIT_COST')).toBe('amount')
    expect(type('suppliers', 'CRED_LIMIT')).toBe('amount')
    const analysis = analyzeSchema(files)
    expect(analysis.monetaryNameHints).toEqual(['supplier_credits.CREDIT_ID'])
    expect(analysis.monetaryFields).not.toContain('supplier_credits.CREDIT_ID')
  })

  it('identifies numeric fields with nonzero decimals only', () => {
    const fields = [field('A', 'N', 2), field('B', 'N', 0), field('C', 'C', 2)]
    expect(identifyFloatingPointCandidates(fields).map(f => f.name)).toEqual(['A'])
  })
})

describe('helpers', () => {
  it('derives table names and version labels', () => {
    expect(tableNameFromFile('Supplier_Credits.DBF')).toBe('supplier_credits')
    expect(versionLabel(0x03)).toBe('dBase III (0x03)')
    expect(versionLabel(0x04)).toBe('dBase IV (0x04)')
    expect(versionLabel(0x99)).toBe('Unknown (0x99)')
  })
})

describe('relationship inference', () => {
  let files: ParsedFile[]
  beforeAll(async () => {
    files = await parseSampleFiles()
  })

  it('infers exactly the seven directed sample relationships', () => {
    const edges = inferRelationships(files).map(
      r => `${r.sourceFile}.${r.sourceField}>${r.targetFile}.${r.targetField}`
    )
    expect(edges.sort()).toEqual(
      [
        'payments.dbf.PURCH_ID>purchases.dbf.PURCH_ID',
        'payments.dbf.SUPP_ID>suppliers.dbf.SUPP_ID',
        'products.dbf.SUPP_ID>suppliers.dbf.SUPP_ID',
        'purchases.dbf.PROD_ID>products.dbf.PROD_ID',
        'purchases.dbf.SUPP_ID>suppliers.dbf.SUPP_ID',
        'supplier_credits.dbf.PURCH_ID>purchases.dbf.PURCH_ID',
        'supplier_credits.dbf.SUPP_ID>suppliers.dbf.SUPP_ID'
      ].sort()
    )
  })

  it('never infers a relationship from a table to itself or from its own key', () => {
    for (const r of inferRelationships(files)) expect(r.sourceFile).not.toBe(r.targetFile)
  })

  it('uses real field metadata for confidence', () => {
    const all = inferRelationships(files)
    expect(all.every(r => r.confidence === 'high' && r.pattern === '<TableName>_ID')).toBe(true)
    const mismatched = inferRelationships([
      fake('suppliers.dbf', [['SUPP_ID', 'C', 8]]),
      fake('orders.dbf', [['SUPP_ID', 'C', 12]]),
      fake('notes.dbf', [['SUPP_ID', 'N', 8]])
    ])
    expect(mismatched.map(r => [r.sourceFile, r.confidence])).toEqual([
      ['notes.dbf', 'low'],
      ['orders.dbf', 'medium']
    ])
  })

  it('supports the <TableName>NO pattern', () => {
    const rels = inferRelationships([
      fake('customer.dbf', [['CUSTNO', 'C', 6]]),
      fake('invoice.dbf', [
        ['INVNO', 'C', 6],
        ['CUSTNO', 'C', 6]
      ])
    ])
    expect(rels).toHaveLength(1)
    expect(rels[0]).toMatchObject({
      sourceFile: 'invoice.dbf',
      sourceField: 'CUSTNO',
      targetFile: 'customer.dbf',
      pattern: '<TableName>NO'
    })
  })

  it('returns nothing for one file or unrelated files', () => {
    expect(inferRelationships([files[0]])).toEqual([])
    expect(
      inferRelationships([fake('a.dbf', [['FOO', 'C', 4]]), fake('b.dbf', [['BAR', 'C', 4]])])
    ).toEqual([])
  })
})

describe('analyzeSchema', () => {
  it('reports metadata, monetary fields and relationships for the sample bundle', async () => {
    const analysis = analyzeSchema(await parseSampleFiles())
    expect(analysis.files).toHaveLength(5)
    const total = analysis.files.reduce((n, f) => n + f.metadata.recordCount, 0)
    expect(total).toBe(347)
    const products = analysis.files.find(f => f.metadata.tableName === 'products')!
    expect(products.metadata).toMatchObject({
      version: 'dBase III (0x03)',
      lastUpdate: '2026-01-01',
      fieldCount: 7
    })
    expect(analysis.monetaryFields).toEqual(
      expect.arrayContaining([
        'products.UNIT_PRICE',
        'purchases.TOTAL_AMT',
        'payments.PAY_AMT',
        'supplier_credits.CRED_AMT',
        'suppliers.CRED_LIMIT'
      ])
    )
    expect(analysis.floatingPointCandidates).toEqual([])
    expect(analysis.relationships).toHaveLength(7)
  })
})
