import { beforeAll, describe, expect, it } from 'vitest'
import {
  EMPTY_EDIT_STATE,
  MAX_NOTE_LENGTH,
  allowedTargetTypes,
  applyFieldEdit,
  buildEditedTable,
  createUserConfirmation,
  isAutoTrusted,
  resolveConfirmation,
  tableSignature
} from './mappingEditor'
import { generateMappings, MAX_EXPLANATION_WORDS } from './mappingEngine'
import { parseSampleFiles } from '@/test/fixtures/parsedSample'
import type { FieldDescriptor } from '@/types/dbf'
import type { TableEditState } from '@/types/mapping'
import type { ParsedFile } from '@/types/schema'

let sample: ParsedFile[]
beforeAll(async () => {
  sample = await parseSampleFiles()
})

const bundled = (f: ParsedFile): ParsedFile => ({ ...f, origin: 'bundled-synthetic' })
const manual = (f: ParsedFile): ParsedFile => ({ ...f, origin: 'manual-upload' })
const byName = (files: ParsedFile[], name: string) => files.find(f => f.fileName === name)!
const fd = (name: string, type: string, length = 10, decimalCount = 0): FieldDescriptor => ({
  name,
  type,
  length,
  decimalCount,
  byteOffset: 32
})
const custom = (fields: FieldDescriptor[], origin?: ParsedFile['origin']): ParsedFile => ({
  fileName: 'legacy.dbf',
  origin,
  header: {
    version: 0x03,
    lastUpdate: new Date(2026, 0, 1),
    recordCount: 0,
    headerSize: 33 + fields.length * 32,
    recordSize: 1
  },
  descriptors: fields,
  records: [],
  warnings: []
})
const words = (t: string) => t.trim().split(/\s+/).length

describe('source trust', () => {
  it('trusts only the bundled-synthetic origin with an exact schema match', () => {
    for (const f of sample) {
      expect(isAutoTrusted(bundled(f))).toBe(true)
      const c = resolveConfirmation(bundled(f), EMPTY_EDIT_STATE)
      expect(c).toEqual({
        denomination: 'minor-units',
        denominationSource: 'synthetic-schema-match',
        fileOrigin: 'bundled-synthetic',
        confirmedAt: null
      })
    }
  })

  it('never trusts a manual upload that impersonates the synthetic schema and filename', () => {
    for (const f of sample) {
      const m = manual(f)
      expect(isAutoTrusted(m)).toBe(false)
      expect(resolveConfirmation(m, EMPTY_EDIT_STATE)).toBeNull()
      const t = buildEditedTable(m, EMPTY_EDIT_STATE)
      expect(t.autoTrusted).toBe(false)
      expect(t.confirmation).toBeNull()
    }
    // A file with no origin at all is untrusted too.
    const none: ParsedFile = { ...sample[0], origin: undefined }
    expect(isAutoTrusted(none)).toBe(false)
  })

  it('does not trust a bundled origin when the schema differs', () => {
    const altered = bundled({
      ...sample[0],
      descriptors: sample[0].descriptors.map((d, i) =>
        i === 3 ? { ...d, length: d.length + 1 } : d
      )
    })
    expect(isAutoTrusted(altered)).toBe(false)
  })

  it('ignores a stored user confirmation on an auto-trusted bundled file', () => {
    const state: TableEditState = {
      ...EMPTY_EDIT_STATE,
      confirmation: createUserConfirmation(sample[0], 'major-units')
    }
    expect(resolveConfirmation(bundled(sample[0]), state)?.denomination).toBe('minor-units')
  })

  it('blocks an impersonating manual file until the user confirms, then records the origin', () => {
    const m = manual(byName(sample, 'purchases.dbf'))
    const before = buildEditedTable(m, EMPTY_EDIT_STATE)
    expect(before.canProceed).toBe(false)
    expect(before.blockers.join(' ')).toMatch(/denomination has not been confirmed/)
    const state: TableEditState = {
      ...EMPTY_EDIT_STATE,
      confirmation: createUserConfirmation(m, 'minor-units', new Date('2026-02-03T04:05:06Z'))
    }
    const after = buildEditedTable(m, state)
    expect(after.canProceed).toBe(true)
    expect(after.confirmation).toEqual({
      denomination: 'minor-units',
      denominationSource: 'user-confirmed',
      fileOrigin: 'manual-upload',
      confirmedAt: '2026-02-03T04:05:06.000Z'
    })
    const total = after.fields.find(f => f.mapping.legacyField.name === 'TOTAL_AMT')!
    expect(total.mapping.monetary).toMatchObject({
      denomination: 'minor-units',
      denominationSource: 'user-confirmed',
      conversion: 'none'
    })
  })

  it('records an unknown origin when none is set', () => {
    expect(
      createUserConfirmation({ ...sample[0], origin: undefined }, 'major-units').fileOrigin
    ).toBe('unknown')
  })
})

describe('monetary handling', () => {
  it('preserves minor units with no multiplication for trusted and confirmed files', () => {
    const t = buildEditedTable(bundled(byName(sample, 'payments.dbf')), EMPTY_EDIT_STATE)
    const amt = t.fields.find(f => f.mapping.legacyField.name === 'PAY_AMT')!
    expect(amt.mapping.monetary?.conversion).toBe('none')
    expect(amt.mapping.targetType).toBe('integer')
    expect(amt.mapping.transformationNote).toMatch(/No x100/)
  })

  it('uses exact x100 conversion only for explicitly confirmed major units with valid precision', () => {
    const file = custom([fd('PRICE', 'N', 10, 2)], 'manual-upload')
    const state: TableEditState = {
      ...EMPTY_EDIT_STATE,
      confirmation: createUserConfirmation(file, 'major-units')
    }
    const t = buildEditedTable(file, state)
    expect(t.fields[0].mapping.monetary?.conversion).toBe('multiply-by-100')
    expect(t.fields[0].mapping.transformationNote).toMatch(/never floating-point/)
    expect(t.canProceed).toBe(true)

    const tooPrecise = custom([fd('PRICE', 'N', 10, 4)], 'manual-upload')
    const blocked = buildEditedTable(tooPrecise, {
      ...EMPTY_EDIT_STATE,
      confirmation: createUserConfirmation(tooPrecise, 'major-units')
    })
    expect(blocked.canProceed).toBe(false)
    expect(blocked.blockers.join(' ')).toMatch(/decimal places/)
  })

  it('blocks a minor-unit confirmation on a field with decimals', () => {
    const file = custom([fd('PRICE', 'N', 10, 2)], 'manual-upload')
    const t = buildEditedTable(file, {
      ...EMPTY_EDIT_STATE,
      confirmation: createUserConfirmation(file, 'minor-units')
    })
    expect(t.canProceed).toBe(false)
  })

  it('keeps CREDIT_ID an identifier and locks monetary and identifier target types', () => {
    const credits = buildEditedTable(
      bundled(byName(sample, 'supplier_credits.dbf')),
      EMPTY_EDIT_STATE
    )
    const id = credits.fields.find(f => f.mapping.legacyField.name === 'CREDIT_ID')!
    expect(id.mapping.role).toBe('identifier')
    expect(id.allowedTypes).toEqual(['string'])
    const amt = credits.fields.find(f => f.mapping.legacyField.name === 'CRED_AMT')!
    expect(amt.allowedTypes).toEqual(['integer'])

    const state = applyFieldEdit(
      applyFieldEdit(EMPTY_EDIT_STATE, 'CREDIT_ID', { targetType: 'integer' }),
      'CRED_AMT',
      { targetType: 'decimal' }
    )
    const t = buildEditedTable(bundled(byName(sample, 'supplier_credits.dbf')), state)
    const id2 = t.fields.find(f => f.mapping.legacyField.name === 'CREDIT_ID')!
    const amt2 = t.fields.find(f => f.mapping.legacyField.name === 'CRED_AMT')!
    expect(id2.mapping.targetType).toBe('string')
    expect(amt2.mapping.targetType).toBe('integer')
    expect(id2.errors.targetType[0]).toMatch(/not allowed/)
    expect(amt2.errors.targetType[0]).toMatch(/not allowed/)
    expect(t.canProceed).toBe(false)
  })

  it('only allows information-preserving target type changes for general fields', () => {
    const m = generateMappings([
      fd('NAME', 'C'),
      fd('QTY', 'N', 6),
      fd('RATIO', 'N', 6, 3),
      fd('WHEN', 'D', 8),
      fd('FLAG', 'L', 1),
      fd('MEMO', 'M'),
      fd('RAW', 'F')
    ])
    expect(m.map(allowedTargetTypes)).toEqual([
      ['string'],
      ['integer', 'decimal', 'string'],
      ['decimal', 'string'],
      ['date', 'string'],
      ['boolean', 'string'],
      ['null'],
      ['unsupported']
    ])
  })
})

describe('editing and validation', () => {
  let file: ParsedFile
  beforeAll(() => {
    file = bundled(byName(sample, 'suppliers.dbf'))
  })

  it('applies edits without losing other values', () => {
    let state = applyFieldEdit(EMPTY_EDIT_STATE, 'CITY', { modernName: 'town' })
    state = applyFieldEdit(state, 'CITY', { nullable: true })
    state = applyFieldEdit(state, 'CITY', { transformationNote: 'Custom note' })
    state = applyFieldEdit(state, 'TERMS_DAYS', { targetType: 'string' })
    const t = buildEditedTable(file, state)
    const city = t.fields.find(f => f.mapping.legacyField.name === 'CITY')!
    expect(city.mapping).toMatchObject({
      modernName: 'town',
      nullable: true,
      transformationNote: 'Custom note',
      provenance: 'deterministic'
    })
    expect(city.editedKeys.sort()).toEqual(['modernName', 'nullable', 'transformationNote'])
    const terms = t.fields.find(f => f.mapping.legacyField.name === 'TERMS_DAYS')!
    expect(terms.mapping.targetType).toBe('string')
    expect(t.canProceed).toBe(true)
    const untouched = t.fields.find(f => f.mapping.legacyField.name === 'SUPP_NAME')!
    expect(untouched.editedKeys).toEqual([])
  })

  it('reports empty, invalid, leading-digit and case-insensitive duplicate names', () => {
    const errorsFor = (name: string) => {
      const t = buildEditedTable(
        file,
        applyFieldEdit(EMPTY_EDIT_STATE, 'CITY', { modernName: name })
      )
      return t.fields.find(f => f.mapping.legacyField.name === 'CITY')!.errors.name.join(' ')
    }
    expect(errorsFor('')).toMatch(/empty/)
    expect(errorsFor('bad name!')).toMatch(/only letters/)
    expect(errorsFor('1city')).toMatch(/start with a digit/)
    expect(errorsFor('SUPPNAME')).toMatch(/duplicates/)
    expect(errorsFor('suppName')).toMatch(/duplicates/)
    expect(errorsFor('town')).toBe('')
  })

  it('flags both fields of a duplicate pair and blocks progression', () => {
    const state = applyFieldEdit(EMPTY_EDIT_STATE, 'CITY', { modernName: 'ACTIVE' })
    const t = buildEditedTable(file, state)
    const active = t.fields.find(f => f.mapping.legacyField.name === 'ACTIVE')!
    expect(active.errors.name.join(' ')).toMatch(/duplicates/)
    expect(t.canProceed).toBe(false)
    expect(t.blockers.some(b => b.startsWith('CITY:'))).toBe(true)
  })

  it('validates transformation notes', () => {
    const empty = buildEditedTable(
      file,
      applyFieldEdit(EMPTY_EDIT_STATE, 'CITY', { transformationNote: '  ' })
    )
    expect(empty.canProceed).toBe(false)
    const long = buildEditedTable(
      file,
      applyFieldEdit(EMPTY_EDIT_STATE, 'CITY', {
        transformationNote: 'x'.repeat(MAX_NOTE_LENGTH + 1)
      })
    )
    expect(long.canProceed).toBe(false)
  })

  it('allows editing monetary notes without changing the conversion rule', () => {
    const state = applyFieldEdit(EMPTY_EDIT_STATE, 'CRED_LIMIT', {
      transformationNote: 'Reviewed.'
    })
    const t = buildEditedTable(file, state)
    const f = t.fields.find(x => x.mapping.legacyField.name === 'CRED_LIMIT')!
    expect(f.mapping.transformationNote).toBe('Reviewed.')
    expect(f.mapping.monetary?.conversion).toBe('none')
    expect(f.mapping.targetType).toBe('integer')
  })

  it('blocks tables containing unsupported field types and never trusts them', () => {
    const f = custom([fd('NAME', 'C'), fd('TOTAL_AMOUNT', 'F', 10, 2)], 'manual-upload')
    const t = buildEditedTable(f, EMPTY_EDIT_STATE)
    const raw = t.fields[1]
    expect(raw.mapping.status).toBe('unsupported')
    expect(raw.mapping.role).toBe('general')
    expect(raw.mapping.monetary).toBeUndefined()
    expect(raw.allowedTypes).toEqual(['unsupported'])
    expect(t.hasMonetaryFields).toBe(false)
    expect(t.canProceed).toBe(false)
    expect(t.blockers.join(' ')).toMatch(/unsupported type 'F'/)
    const edited = buildEditedTable(
      f,
      applyFieldEdit(EMPTY_EDIT_STATE, 'TOTAL_AMOUNT', { nullable: false, targetType: 'decimal' })
    )
    expect(edited.fields[1].mapping.targetType).toBe('unsupported')
    expect(edited.fields[1].mapping.nullable).toBe(true)
    expect(edited.canProceed).toBe(false)
  })
})

describe('provenance and explanations', () => {
  it('keeps provenance deterministic even after user edits, with explanations within 100 words', () => {
    const file = bundled(byName(sample, 'products.dbf'))
    let state = EMPTY_EDIT_STATE
    for (const d of file.descriptors) {
      state = applyFieldEdit(state, d.name, { nullable: true, transformationNote: 'edited' })
    }
    const t = buildEditedTable(file, state)
    for (const f of t.fields) {
      expect(f.mapping.provenance).toBe('deterministic')
      expect(f.mapping.aiModel).toBeUndefined()
      expect(words(f.mapping.explanation)).toBeLessThanOrEqual(MAX_EXPLANATION_WORDS)
      expect(f.mapping.explanation).not.toMatch(/AI-assisted/)
    }
    expect(t.fields[0].mapping.explanation).toMatch(/User edited/)
  })

  it('invalidates a confirmation signature after any edit', () => {
    const file = bundled(byName(sample, 'products.dbf'))
    const a = tableSignature(buildEditedTable(file, EMPTY_EDIT_STATE))
    const b = tableSignature(
      buildEditedTable(file, applyFieldEdit(EMPTY_EDIT_STATE, 'PROD_NAME', { modernName: 'title' }))
    )
    expect(a).not.toBe(b)
    expect(a).toBe(tableSignature(buildEditedTable(file, EMPTY_EDIT_STATE)))
  })

  it('every synthetic table is confirmable out of the box when trusted', () => {
    for (const f of sample) {
      const t = buildEditedTable(bundled(f), EMPTY_EDIT_STATE)
      expect(t.canProceed).toBe(true)
      expect(t.fields).toHaveLength(f.descriptors.length)
    }
  })
})
