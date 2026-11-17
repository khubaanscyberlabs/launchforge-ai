/**
 * Deterministic Schema Mapping Engine.
 *
 * Pure functions: field metadata in, mapping proposals out. No record values are read, and
 * nothing here performs I/O or network access.
 *
 * Financial rule: monetary denomination is never guessed. Values already in integer minor units
 * are preserved unchanged (never multiplied by 100). Unknown datasets block monetary conversion
 * until the denomination is explicitly confirmed.
 */

import type { FieldDescriptor } from '@/types/dbf'
import type {
  AIMapping,
  AIMergeResult,
  FieldMapping,
  FieldMetadataPayload,
  MappingIssue,
  MappingOptions,
  MonetaryDenomination,
  MonetaryMapping,
  TableMapping,
  TargetType,
  ValidationResult
} from '@/types/mapping'
import type { ParsedFile } from '@/types/schema'
import { classifyMonetaryField, isSupportedFieldType, tableNameFromFile } from './schemaInspector'
import { SYNTHETIC_TABLE_SPECS } from './syntheticData'

export const MAX_EXPLANATION_WORDS = 100
const NAME_PATTERN = /^[a-z][A-Za-z0-9]*$/

const TYPE_LABEL: Record<string, string> = {
  C: 'character',
  N: 'numeric',
  D: 'date',
  L: 'logical',
  M: 'memo stub'
}

// ---------------------------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------------------------

/** Converts a legacy name to camelCase using letters and digits only, never starting with a digit. */
export function toCamelCase(legacyName: string, fallbackIndex = 0): string {
  const words = legacyName
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(word => word.length > 0)

  let name = words
    .map((word, i) => {
      const mixed = /[a-z]/.test(word) && /[A-Z]/.test(word)
      const base = mixed ? word : word.toLowerCase()
      return i === 0
        ? base.charAt(0).toLowerCase() + base.slice(1)
        : base.charAt(0).toUpperCase() + base.slice(1)
    })
    .join('')

  if (name === '') return `field${fallbackIndex + 1}`
  if (/^[0-9]/.test(name)) name = `field${name.charAt(0).toUpperCase()}${name.slice(1)}`
  return name
}

/** Validates a target field name against Requirement 4.7 and uniqueness (case-insensitive). */
export function validateFieldName(name: string, existingNames: string[] = []): ValidationResult {
  const errors: string[] = []
  if (name.trim() === '') {
    errors.push('Field name must not be empty.')
  } else {
    if (/[^A-Za-z0-9]/.test(name)) {
      errors.push('Field name may contain only letters (a-z, A-Z) and digits (0-9).')
    }
    if (/^[0-9]/.test(name)) errors.push('Field name must not start with a digit.')
    if (!/^[0-9]/.test(name) && !/[^A-Za-z0-9]/.test(name) && !NAME_PATTERN.test(name)) {
      errors.push('Field name must start with a lowercase letter (camelCase).')
    }
    if (existingNames.some(existing => existing.toLowerCase() === name.toLowerCase())) {
      errors.push(`Field name "${name}" duplicates another field (case-insensitive).`)
    }
  }
  return { valid: errors.length === 0, errors }
}

/** Case-insensitive duplicate detection. Returns each duplicated name once, lowercased. */
export function findDuplicateNames(names: string[]): string[] {
  const seen = new Set<string>()
  const duplicates = new Set<string>()
  for (const name of names) {
    const key = name.toLowerCase()
    if (seen.has(key)) duplicates.add(key)
    seen.add(key)
  }
  return [...duplicates]
}

// ---------------------------------------------------------------------------------------------
// Single-field rules
// ---------------------------------------------------------------------------------------------

function isIdentifierName(name: string): boolean {
  return /(_ID|_NO|NO)$/i.test(name) && name.length > 2
}

function baseTargetType(field: FieldDescriptor): TargetType {
  switch (field.type) {
    case 'C':
      return 'string'
    case 'N':
      return field.decimalCount > 0 ? 'decimal' : 'integer'
    case 'D':
      return 'date'
    case 'L':
      return 'boolean'
    case 'M':
      return 'null'
    default:
      return 'unsupported'
  }
}

function monetaryRule(
  field: FieldDescriptor,
  denomination: MonetaryDenomination
): { targetType: TargetType; monetary: MonetaryMapping; note: string; issue?: MappingIssue } {
  const natural = baseTargetType(field)
  const issue = (code: MappingIssue['code'], message: string): MappingIssue => ({
    code,
    severity: 'error',
    message,
    legacyName: field.name
  })

  if (denomination === 'minor-units') {
    if (field.decimalCount > 0) {
      return {
        targetType: 'decimal',
        monetary: { denomination, conversion: 'blocked', requiresConfirmation: true },
        note: 'Declared as minor units but the field has decimals. Not converted. Review the source.',
        issue: issue(
          'MINOR_UNITS_WITH_DECIMALS',
          `${field.name} is declared as integer minor units but has ${field.decimalCount} decimal places.`
        )
      }
    }
    return {
      targetType: 'integer',
      monetary: { denomination, conversion: 'none', requiresConfirmation: false },
      note: 'Already stored in integer minor units (1/100 of the base unit). Value is preserved unchanged. No x100 multiplier is applied.'
    }
  }

  if (denomination === 'major-units') {
    if (field.decimalCount > 2) {
      return {
        targetType: natural,
        monetary: { denomination, conversion: 'blocked', requiresConfirmation: true },
        note: 'Major-unit value has more than 2 decimal places and cannot convert exactly to minor units. Not converted.',
        issue: issue(
          'MAJOR_UNITS_PRECISION',
          `${field.name} has ${field.decimalCount} decimal places; exact conversion to minor units is not possible.`
        )
      }
    }
    return {
      targetType: 'integer',
      monetary: { denomination, conversion: 'multiply-by-100', requiresConfirmation: false },
      note: 'Confirmed as major units. Convert to integer minor units by an exact x100 decimal-string shift, never floating-point.'
    }
  }

  return {
    targetType: natural,
    monetary: { denomination, conversion: 'blocked', requiresConfirmation: true },
    note: 'Monetary denomination is unconfirmed. Conversion is blocked until the user confirms whether values are minor or major units.',
    issue: issue(
      'MONETARY_DENOMINATION_UNCONFIRMED',
      `${field.name} looks monetary but its denomination has not been confirmed.`
    )
  }
}

export function provideExplanation(mapping: FieldMapping): string {
  const f = mapping.legacyField
  const label = TYPE_LABEL[f.type] ?? 'unsupported'
  const parts = [
    `Legacy field ${f.name} has type ${f.type} (${label}, length ${f.length}, decimals ${f.decimalCount}).`
  ]
  if (mapping.status === 'unsupported') {
    parts.push('This type is not supported, so the field is listed but excluded and never trusted.')
  } else {
    parts.push(`Rule: ${f.type} maps to ${mapping.targetType}.`)
    if (mapping.role === 'identifier')
      parts.push('The name marks an identifier, so it is not money.')
    if (mapping.role === 'monetary') parts.push(mapping.transformationNote)
    if (mapping.targetType === 'null') parts.push('Memo values are not migrated.')
  }
  parts.push(
    `Provenance: ${mapping.provenance === 'ai-assisted' ? 'AI-assisted' : 'deterministic rule-based'}.`
  )
  return parts.join(' ')
}

function buildMapping(
  field: FieldDescriptor,
  modernName: string,
  denomination: MonetaryDenomination
): FieldMapping {
  const issues: MappingIssue[] = []
  let targetType = baseTargetType(field)
  let role: FieldMapping['role'] = 'general'
  let monetary: MonetaryMapping | undefined
  let note: string
  const supported = isSupportedFieldType(field.type)

  if (!supported) {
    note =
      'Unsupported legacy field type. Excluded from migration and never interpreted as a value.'
    issues.push({
      code: 'UNSUPPORTED_FIELD_TYPE',
      severity: 'warning',
      message: `Field ${field.name} has unsupported type '${field.type}' and will not be migrated.`,
      legacyName: field.name
    })
  } else if (classifyMonetaryField(field) === 'amount') {
    role = 'monetary'
    const rule = monetaryRule(field, denomination)
    targetType = rule.targetType
    monetary = rule.monetary
    note = rule.note
    if (rule.issue) issues.push(rule.issue)
  } else if (field.type === 'C' && isIdentifierName(field.name)) {
    role = 'identifier'
    note = 'Identifier preserved as text. It is not a monetary value and is not converted.'
  } else {
    switch (field.type) {
      case 'C':
        note = 'Trimmed text copied as a string.'
        break
      case 'N':
        note =
          field.decimalCount > 0
            ? 'Numeric with decimals kept as an exact decimal string. No floating-point conversion.'
            : 'Whole number kept as an integer.'
        break
      case 'D':
        note = 'YYYYMMDD parsed as a date. Blank or invalid dates become null.'
        break
      case 'L':
        note = 'T/Y/1 map to true and F/N/0 to false. Blank maps to null.'
        break
      default:
        note = 'Memo stub. The value is not migrated.'
    }
  }

  const mapping: FieldMapping = {
    legacyField: field,
    modernName,
    targetType,
    // DBF has no null marker. Blank dates, logicals and numerics become null; text stays a string.
    nullable: field.type !== 'C',
    transformationNote: note,
    explanation: '',
    provenance: 'deterministic',
    status: supported ? 'proposed' : 'unsupported',
    role,
    ...(monetary ? { monetary } : {}),
    issues
  }
  mapping.explanation = provideExplanation(mapping)
  return mapping
}

/**
 * Target types a user may choose. Monetary, identifier, memo and unsupported fields are locked to
 * the engine's proposal so financial values cannot be reinterpreted. Other fields may only move
 * to types that cannot lose information.
 */
export function allowedTargetTypes(mapping: FieldMapping): TargetType[] {
  if (mapping.status === 'unsupported') return ['unsupported']
  if (mapping.role === 'monetary' || mapping.role === 'identifier') return [mapping.targetType]
  const f = mapping.legacyField
  switch (f.type) {
    case 'C':
      return ['string']
    case 'N':
      return f.decimalCount > 0 ? ['decimal', 'string'] : ['integer', 'decimal', 'string']
    case 'D':
      return ['date', 'string']
    case 'L':
      return ['boolean', 'string']
    default:
      return [mapping.targetType]
  }
}

// ---------------------------------------------------------------------------------------------
// Table-level generation
// ---------------------------------------------------------------------------------------------

/** Deterministic rules for a list of fields. Names are unique case-insensitively. */
export function generateMappings(
  fields: FieldDescriptor[],
  options: MappingOptions = {}
): FieldMapping[] {
  const denomination = options.denomination ?? 'unconfirmed'
  const used = new Set<string>()

  return fields.map((field, index) => {
    const base = toCamelCase(field.name, index)
    let name = base
    let suffix = 2
    while (used.has(name.toLowerCase())) name = `${base}${suffix++}`
    used.add(name.toLowerCase())

    const mapping = buildMapping(field, name, denomination)
    if (name !== base) {
      mapping.issues.push({
        code: 'NAME_COLLISION_RESOLVED',
        severity: 'warning',
        message: `${field.name} would collide with another name as "${base}". Renamed to "${name}".`,
        legacyName: field.name
      })
    }
    return mapping
  })
}

export const applyDeterministicRules = generateMappings

/** Re-checks names, e.g. after edits: invalid, empty or case-insensitive duplicate names. */
export function validateMappingConsistency(mappings: FieldMapping[]): ValidationResult[] {
  return mappings.map((mapping, index) => {
    const others = mappings.filter((_, i) => i !== index).map(m => m.modernName)
    return validateFieldName(mapping.modernName, others)
  })
}

export function generateTableMapping(file: ParsedFile, options: MappingOptions = {}): TableMapping {
  const denomination = options.denomination ?? 'unconfirmed'
  const mappings = generateMappings(file.descriptors, { denomination })
  const issues = mappings.flatMap(m => m.issues)
  const consistency = validateMappingConsistency(mappings)
  consistency.forEach((result, i) => {
    if (!result.valid) {
      issues.push({
        code: 'INVALID_NAME',
        severity: 'error',
        message: result.errors.join(' '),
        legacyName: mappings[i].legacyField.name
      })
    }
  })
  return {
    fileName: file.fileName,
    tableName: tableNameFromFile(file.fileName),
    denomination,
    mappings,
    issues,
    requiresMonetaryConfirmation: mappings.some(m => m.monetary?.requiresConfirmation === true),
    valid: !issues.some(issue => issue.severity === 'error')
  }
}

export function generateSchemaMappings(
  files: ParsedFile[],
  denominations: Record<string, MonetaryDenomination> = {}
): TableMapping[] {
  return files.map(file =>
    generateTableMapping(file, { denomination: denominations[file.fileName] ?? 'unconfirmed' })
  )
}

/**
 * Returns 'minor-units' only when the file's name and every field (name, type, length, decimals)
 * exactly match one of the five generated synthetic tables. Callers pass the result explicitly;
 * the engine never infers a denomination on its own.
 */
export function syntheticDenomination(file: ParsedFile): MonetaryDenomination {
  const spec = SYNTHETIC_TABLE_SPECS.find(s => s.fileName === file.fileName.toLowerCase())
  if (!spec || spec.fields.length !== file.descriptors.length) return 'unconfirmed'
  const exact = spec.fields.every((expected, i) => {
    const actual = file.descriptors[i]
    return (
      actual.name === expected.name &&
      actual.type === expected.type &&
      actual.length === expected.length &&
      actual.decimalCount === expected.decimalCount
    )
  })
  return exact ? 'minor-units' : 'unconfirmed'
}

// ---------------------------------------------------------------------------------------------
// AI extension point (no network, no model calls)
// ---------------------------------------------------------------------------------------------

/** Field metadata only: names, types, lengths and decimals. Never record values. */
export function buildMinimizedPayload(fields: FieldDescriptor[]): FieldMetadataPayload[] {
  return fields.map(f => ({
    name: f.name,
    type: f.type,
    length: f.length,
    decimalCount: f.decimalCount
  }))
}

const AI_TYPES: TargetType[] = ['string', 'integer', 'decimal', 'boolean', 'date', 'null']

/**
 * Merges externally supplied recommendations into deterministic mappings. Each suggestion is
 * validated; anything unsafe is rejected and the deterministic mapping is kept with its
 * "deterministic" provenance. Unsupported and monetary-amount fields keep their target type, and
 * the monetary conversion rule is never changed by a suggestion.
 */
export function mergeAIRecommendations(
  deterministic: FieldMapping[],
  suggestions: AIMapping[],
  aiModel: string
): AIMergeResult {
  const accepted: string[] = []
  const rejected: AIMergeResult['rejected'] = []
  const result = deterministic.map(m => ({ ...m, issues: [...m.issues] }))

  for (const suggestion of suggestions) {
    const index = result.findIndex(m => m.legacyField.name === suggestion.fieldName)
    const reject = (reason: string) => rejected.push({ fieldName: suggestion.fieldName, reason })
    if (index < 0) {
      reject('Unknown field')
      continue
    }
    const current = result[index]
    const rec = suggestion.recommendation
    const others = result.filter((_, i) => i !== index).map(m => m.modernName)

    if (current.status === 'unsupported') {
      reject('Unsupported fields cannot be remapped')
    } else if (!AI_TYPES.includes(rec.targetType)) {
      reject('Invalid target type')
    } else if (!(suggestion.confidence >= 0 && suggestion.confidence <= 1)) {
      reject('Confidence must be between 0 and 1')
    } else if (!validateFieldName(rec.modernName, others).valid) {
      reject('Invalid or duplicate field name')
    } else if (current.role === 'monetary' && rec.targetType !== current.targetType) {
      reject('Monetary field target type is locked')
    } else if (current.role === 'identifier' && rec.targetType !== 'string') {
      reject('Identifier fields must stay strings')
    } else {
      result[index] = {
        ...current,
        modernName: rec.modernName,
        targetType: rec.targetType,
        nullable: rec.nullable,
        provenance: 'ai-assisted',
        aiModel,
        aiConfidence: suggestion.confidence,
        explanation: `AI-assisted suggestion from ${aiModel}: ${suggestion.reasoning}`
          .split(/\s+/)
          .slice(0, MAX_EXPLANATION_WORDS)
          .join(' ')
      }
      accepted.push(suggestion.fieldName)
    }
  }
  return { mappings: result, accepted, rejected }
}
