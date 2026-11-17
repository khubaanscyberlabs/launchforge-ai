import { beforeAll, describe, expect, it } from 'vitest'
import {
  MAX_EXPLANATION_WORDS,
  buildMinimizedPayload,
  findDuplicateNames,
  generateMappings,
  generateSchemaMappings,
  generateTableMapping,
  mergeAIRecommendations,
  provideExplanation,
  syntheticDenomination,
  toCamelCase,
  validateFieldName,
  validateMappingConsistency
} from './mappingEngine'
import { SYNTHETIC_TABLE_SPECS, generateSyntheticDataset } from './syntheticData'
import { parseSampleFiles } from '@/test/fixtures/parsedSample'
import type { FieldDescriptor } from '@/types/dbf'
import type { AIMapping } from '@/types/mapping'
import type { ParsedFile } from '@/types/schema'

const fd = (name: string, type: string, length = 10, decimalCount = 0): FieldDescriptor => ({
  name,
  type,
  length,
  decimalCount,
  byteOffset: 32
})

const one = (field: FieldDescriptor, denomination?: 'minor-units' | 'major-units') =>
  generateMappings([field], { denomination })[0]

const words = (text: string): number => text.trim().split(/\s+/).length

describe('type rules', () => {
  it.each([
    [fd('NAME', 'C', 20), 'string', false],
    [fd('QTY', 'N', 6, 0), 'integer', true],
    [fd('RATIO', 'N', 8, 3), 'decimal', true],
    [fd('CREATED', 'D', 8), 'date', true],
    [fd('ACTIVE', 'L', 1), 'boolean', true],
    [fd('NOTES', 'M', 10), 'null', true]
  ])('maps %o to %s (nullable %s)', (field, target, nullable) => {
    const m = one(field)
    expect(m.targetType).toBe(target)
    expect(m.nullable).toBe(nullable)
    expect(m.status).toBe('proposed')
    expect(m.legacyField).toBe(field)
  })

  it('explains the memo stub as not migrated', () => {
    const m = one(fd('NOTES', 'M'))
    expect(m.transformationNote).toMatch(/not migrated/)
    expect(m.explanation).toMatch(/Memo values are not migrated/)
  })

  it('never treats a non-monetary decimal numeric as money', () => {
    const m = one(fd('RATIO', 'N', 8, 3))
    expect(m.role).toBe('general')
    expect(m.monetary).toBeUndefined()
    expect(m.transformationNote).toMatch(/exact decimal string/)
  })
})

describe('unsupported field types', () => {
  it.each(['F', 'B', 'G', 'Y', '@'])('lists type %s as unsupported and excluded', type => {
    const m = one(fd('TOTAL_AMOUNT', type, 10, 2))
    expect(m.status).toBe('unsupported')
    expect(m.targetType).toBe('unsupported')
    expect(m.role).toBe('general')
    expect(m.monetary).toBeUndefined()
    expect(m.issues.map(i => i.code)).toEqual(['UNSUPPORTED_FIELD_TYPE'])
    expect(m.transformationNote).toMatch(/Excluded from migration/)
    expect(m.explanation).toMatch(/never trusted/)
  })

  it('does not block a table or request monetary confirmation because of unsupported fields', () => {
    const file = tableFrom('x.dbf', [fd('PRICE', 'F', 10, 2), fd('NAME', 'C')])
    const t = generateTableMapping(file)
    expect(t.requiresMonetaryConfirmation).toBe(false)
    expect(t.valid).toBe(true)
  })
})

describe('camelCase names', () => {
  it.each([
    ['SUPP_ID', 'suppId'],
    ['UNIT_COST', 'unitCost'],
    ['PURCH_DATE', 'purchDate'],
    ['qty_onhand', 'qtyOnhand'],
    ['CustName', 'custName'],
    ['first-name', 'firstName'],
    ['A B  C', 'aBC'],
    ['__X__', 'x'],
    ['1ST_CODE', 'field1stCode'],
    ['9', 'field9'],
    ['É_ID', 'id'],
    ['___', 'field1']
  ])('%s -> %s', (input, expected) => {
    const name = toCamelCase(input)
    expect(name).toBe(expected)
    expect(validateFieldName(name).valid).toBe(true)
  })

  it('always yields valid names for odd input', () => {
    for (const input of ['', ' ', '!!', '123', 'a.b', 'ÄÖ', 'X-Y_Z 9']) {
      expect(validateFieldName(toCamelCase(input, 3)).valid).toBe(true)
    }
  })
})

describe('name validation and duplicates', () => {
  it('rejects empty, illegal, digit-leading and non-camel names', () => {
    expect(validateFieldName('').errors[0]).toMatch(/empty/)
    expect(validateFieldName('a_b').errors[0]).toMatch(/only letters/)
    expect(validateFieldName('9abc').errors[0]).toMatch(/start with a digit/)
    expect(validateFieldName('Abc').errors[0]).toMatch(/lowercase/)
    expect(validateFieldName('abc').valid).toBe(true)
  })

  it('detects duplicates case-insensitively', () => {
    expect(validateFieldName('suppId', ['SUPPID']).valid).toBe(false)
    expect(findDuplicateNames(['abc', 'ABC', 'x', 'X', 'y'])).toEqual(['abc', 'x'])
    expect(findDuplicateNames(['a', 'b'])).toEqual([])
  })

  it('makes colliding generated names unique and reports it', () => {
    const maps = generateMappings([fd('CUST_ID', 'C'), fd('CUSTID', 'C'), fd('Cust-Id', 'C')])
    expect(maps.map(m => m.modernName)).toEqual(['custId', 'custid2', 'custId3'])
    expect(findDuplicateNames(maps.map(m => m.modernName))).toEqual([])
    expect(maps[0].issues).toEqual([])
    expect(maps[1].issues[0].code).toBe('NAME_COLLISION_RESOLVED')
  })

  it('flags manually edited duplicate or invalid names', () => {
    const maps = generateMappings([fd('A', 'C'), fd('B', 'C')])
    maps[1] = { ...maps[1], modernName: 'A' }
    const results = validateMappingConsistency(maps)
    expect(results[0].valid).toBe(false)
    expect(results[1].valid).toBe(false)
    maps[1] = { ...maps[1], modernName: 'b' }
    expect(validateMappingConsistency(maps).every(r => r.valid)).toBe(true)
  })
})

describe('monetary handling and minor-unit preservation', () => {
  const money = fd('TOTAL_AMT', 'N', 12, 0)

  it('preserves already-minor-unit integers with no x100 multiplier', () => {
    const m = one(money, 'minor-units')
    expect(m.role).toBe('monetary')
    expect(m.targetType).toBe('integer')
    expect(m.monetary).toEqual({
      denomination: 'minor-units',
      conversion: 'none',
      requiresConfirmation: false
    })
    expect(m.transformationNote).toMatch(/preserved unchanged/)
    expect(m.transformationNote).toMatch(/No x100/)
    expect(m.issues).toEqual([])
  })

  it('blocks conversion for unconfirmed denominations and never assumes units', () => {
    const m = one(money)
    expect(m.monetary).toEqual({
      denomination: 'unconfirmed',
      conversion: 'blocked',
      requiresConfirmation: true
    })
    expect(m.issues[0]).toMatchObject({
      code: 'MONETARY_DENOMINATION_UNCONFIRMED',
      severity: 'error'
    })
    expect(m.transformationNote).not.toMatch(/multiplier of 100|multiply/i)
    const t = generateTableMapping(tableFrom('x.dbf', [money]))
    expect(t.requiresMonetaryConfirmation).toBe(true)
    expect(t.valid).toBe(false)
  })

  it('applies x100 only after major units are explicitly confirmed', () => {
    const whole = one(money, 'major-units')
    expect(whole.monetary?.conversion).toBe('multiply-by-100')
    expect(whole.targetType).toBe('integer')
    const cents = one(fd('PRICE', 'N', 10, 2), 'major-units')
    expect(cents.monetary?.conversion).toBe('multiply-by-100')
    expect(cents.transformationNote).toMatch(/never floating-point/)
    const tooPrecise = one(fd('PRICE', 'N', 10, 4), 'major-units')
    expect(tooPrecise.monetary?.conversion).toBe('blocked')
    expect(tooPrecise.issues[0].code).toBe('MAJOR_UNITS_PRECISION')
  })

  it('rejects a minor-unit declaration on a field with decimals', () => {
    const m = one(fd('PRICE', 'N', 10, 2), 'minor-units')
    expect(m.monetary?.conversion).toBe('blocked')
    expect(m.targetType).toBe('decimal')
    expect(m.issues[0].code).toBe('MINOR_UNITS_WITH_DECIMALS')
  })

  it('keeps identifiers as identifiers, never money', () => {
    const m = one(fd('CREDIT_ID', 'C', 8), 'minor-units')
    expect(m.role).toBe('identifier')
    expect(m.targetType).toBe('string')
    expect(m.monetary).toBeUndefined()
    expect(m.transformationNote).toMatch(/not a monetary value/)
    const hint = one(fd('PAYMENT_NOTE', 'C', 20), 'minor-units')
    expect(hint.role).toBe('general')
    expect(hint.monetary).toBeUndefined()
  })
})

describe('provenance and explanations', () => {
  it('labels every rule-based mapping deterministic, never AI-assisted', () => {
    const maps = generateMappings([
      fd('A', 'C'),
      fd('B', 'N'),
      fd('C', 'D'),
      fd('D', 'L'),
      fd('E', 'M'),
      fd('F', 'F')
    ])
    for (const m of maps) {
      expect(m.provenance).toBe('deterministic')
      expect(m.aiModel).toBeUndefined()
      expect(m.aiConfidence).toBeUndefined()
      expect(m.explanation).toMatch(/deterministic rule-based/)
      expect(m.explanation).not.toMatch(/AI-assisted/)
    }
  })

  it('keeps every explanation within 100 words and fills all required properties', () => {
    const maps = generateMappings(
      [fd('A', 'C'), fd('TOTAL_AMT', 'N', 12), fd('X', 'F'), fd('CREDIT_ID', 'C', 8)],
      { denomination: 'minor-units' }
    )
    for (const m of maps) {
      expect(words(m.explanation)).toBeLessThanOrEqual(MAX_EXPLANATION_WORDS)
      expect(words(provideExplanation(m))).toBeLessThanOrEqual(MAX_EXPLANATION_WORDS)
      expect(m.legacyField.name).toBeTruthy()
      expect(m.legacyField.type).toBeTruthy()
      expect(m.modernName).toBeTruthy()
      expect(m.targetType).toBeTruthy()
      expect(typeof m.nullable).toBe('boolean')
      expect(m.transformationNote).toBeTruthy()
      expect(m.provenance).toBeTruthy()
    }
  })

  it('is deterministic', () => {
    const fields = [fd('A_B', 'C'), fd('C_D', 'N', 5, 1)]
    expect(generateMappings(fields)).toEqual(generateMappings(fields))
  })
})

describe('all five synthetic table schemas', () => {
  let files: ParsedFile[]
  beforeAll(async () => {
    files = await parseSampleFiles()
  })

  it('maps every field of every table with unique valid names', () => {
    expect(files).toHaveLength(5)
    for (const file of files) {
      const t = generateTableMapping(file, { denomination: syntheticDenomination(file) })
      expect(t.mappings).toHaveLength(file.descriptors.length)
      expect(t.valid).toBe(true)
      expect(t.requiresMonetaryConfirmation).toBe(false)
      const names = t.mappings.map(m => m.modernName)
      expect(findDuplicateNames(names)).toEqual([])
      names.forEach(n => expect(validateFieldName(n).valid).toBe(true))
      expect(t.mappings.every(m => m.provenance === 'deterministic')).toBe(true)
      expect(t.mappings.every(m => m.status === 'proposed')).toBe(true)
    }
  })

  it('matches each table spec: types, monetary fields and identifiers', () => {
    const expectedType = { C: 'string', N: 'integer', D: 'date', L: 'boolean' } as const
    for (const spec of SYNTHETIC_TABLE_SPECS) {
      const file = files.find(f => f.fileName === spec.fileName)!
      const t = generateTableMapping(file, { denomination: 'minor-units' })
      spec.fields.forEach((field, i) => {
        const m = t.mappings[i]
        expect(m.targetType).toBe(expectedType[field.type])
        expect(m.role === 'monetary').toBe(field.monetary === true)
        if (field.monetary) expect(m.monetary?.conversion).toBe('none')
        else expect(m.monetary).toBeUndefined()
      })
    }
    const credits = generateTableMapping(
      files.find(f => f.fileName === 'supplier_credits.dbf')!,
      {
        denomination: 'minor-units'
      }
    )
    const creditId = credits.mappings.find(m => m.legacyField.name === 'CREDIT_ID')!
    expect(creditId.role).toBe('identifier')
    expect(creditId.targetType).toBe('string')
    expect(creditId.modernName).toBe('creditId')
  })

  it('proposes the expected names for the suppliers table', () => {
    const t = generateTableMapping(
      files.find(f => f.fileName === 'suppliers.dbf')!,
      {
        denomination: 'minor-units'
      }
    )
    expect(t.mappings.map(m => m.modernName)).toEqual([
      'suppId',
      'suppName',
      'city',
      'termsDays',
      'credLimit',
      'active',
      'created'
    ])
  })

  it('detects the synthetic bundle explicitly and rejects look-alikes', () => {
    files.forEach(f => expect(syntheticDenomination(f)).toBe('minor-units'))
    const renamed = { ...files[0], fileName: 'other.dbf' }
    expect(syntheticDenomination(renamed)).toBe('unconfirmed')
    const altered = {
      ...files[0],
      descriptors: files[0].descriptors.map((d, i) =>
        i === 3 ? { ...d, length: d.length + 1 } : d
      )
    }
    expect(syntheticDenomination(altered)).toBe('unconfirmed')
    const fewer = { ...files[0], descriptors: files[0].descriptors.slice(1) }
    expect(syntheticDenomination(fewer)).toBe('unconfirmed')
  })

  it('without explicit confirmation the same bundle requires monetary confirmation', () => {
    const tables = generateSchemaMappings(files)
    expect(tables.every(t => t.denomination === 'unconfirmed')).toBe(true)
    expect(
      tables
        .filter(t => t.requiresMonetaryConfirmation)
        .map(t => t.tableName)
        .sort()
    ).toEqual(['payments', 'products', 'purchases', 'supplier_credits', 'suppliers'])
    const confirmed = generateSchemaMappings(
      files,
      Object.fromEntries(files.map(f => [f.fileName, syntheticDenomination(f)]))
    )
    expect(confirmed.every(t => t.valid)).toBe(true)
  })

  it('does not alter or read source records (mapping carries metadata only)', () => {
    const before = JSON.stringify(generateSyntheticDataset())
    generateSchemaMappings(files)
    expect(JSON.stringify(generateSyntheticDataset())).toBe(before)
    const serialized = JSON.stringify(generateTableMapping(files[0]))
    const firstRecord = files[0].records[0]
    for (const raw of Object.values(firstRecord.rawValues)) {
      if (raw.trim().length > 5) expect(serialized).not.toContain(raw.trim())
    }
  })
})

describe('AI extension point (no network)', () => {
  const base = () =>
    generateMappings(
      [fd('NAME', 'C'), fd('TOTAL_AMT', 'N', 12), fd('X', 'F'), fd('CUST_ID', 'C')],
      {
        denomination: 'minor-units'
      }
    )
  const suggestion = (
    fieldName: string,
    modernName: string,
    targetType: AIMapping['recommendation']['targetType'],
    confidence = 0.8
  ): AIMapping => ({
    fieldName,
    recommendation: { modernName, targetType, nullable: true },
    reasoning: 'Looks like a display name.',
    confidence
  })

  it('builds a data-minimized payload with metadata only', () => {
    const payload = buildMinimizedPayload([fd('A', 'N', 5, 2)])
    expect(payload).toEqual([{ name: 'A', type: 'N', length: 5, decimalCount: 2 }])
    expect(Object.keys(payload[0]).sort()).toEqual(['decimalCount', 'length', 'name', 'type'])
  })

  it('accepts a valid suggestion and labels only that mapping AI-assisted', () => {
    const r = mergeAIRecommendations(
      base(),
      [suggestion('NAME', 'displayName', 'string')],
      'local-model'
    )
    expect(r.accepted).toEqual(['NAME'])
    expect(r.mappings[0]).toMatchObject({
      provenance: 'ai-assisted',
      modernName: 'displayName',
      aiModel: 'local-model',
      aiConfidence: 0.8
    })
    expect(r.mappings[1].provenance).toBe('deterministic')
    expect(words(r.mappings[0].explanation)).toBeLessThanOrEqual(MAX_EXPLANATION_WORDS)
  })

  it('rejects unsafe suggestions and keeps deterministic provenance', () => {
    const r = mergeAIRecommendations(
      base(),
      [
        suggestion('X', 'priceValue', 'decimal'),
        suggestion('TOTAL_AMT', 'total', 'decimal'),
        suggestion('CUST_ID', 'custId', 'integer'),
        suggestion('NAME', 'Bad_Name', 'string'),
        suggestion('NAME', 'custId', 'string'),
        suggestion('NAME', 'ok', 'string', 1.5),
        suggestion('NAME', 'ok', 'float' as never),
        suggestion('MISSING', 'ok', 'string')
      ],
      'm'
    )
    expect(r.accepted).toEqual([])
    expect(r.rejected.map(x => x.fieldName)).toEqual([
      'X',
      'TOTAL_AMT',
      'CUST_ID',
      'NAME',
      'NAME',
      'NAME',
      'NAME',
      'MISSING'
    ])
    expect(r.mappings.every(m => m.provenance === 'deterministic')).toBe(true)
    expect(r.mappings.map(m => m.targetType)).toEqual(base().map(m => m.targetType))
  })

  it('does not mutate the deterministic input', () => {
    const input = base()
    const copy = JSON.stringify(input)
    mergeAIRecommendations(input, [suggestion('NAME', 'displayName', 'string')], 'm')
    expect(JSON.stringify(input)).toBe(copy)
  })
})

function tableFrom(fileName: string, descriptors: FieldDescriptor[]): ParsedFile {
  return {
    fileName,
    header: {
      version: 0x03,
      lastUpdate: new Date(2026, 0, 1),
      recordCount: 0,
      headerSize: 33 + descriptors.length * 32,
      recordSize: 1
    },
    descriptors,
    records: [],
    warnings: []
  }
}
