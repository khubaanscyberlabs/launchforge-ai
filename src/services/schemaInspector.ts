/**
 * Schema Inspector service. Pure functions over parsed DBF metadata.
 * Relationship inference is a name-pattern heuristic, not proof of a foreign key.
 */

import type { FieldDescriptor } from '@/types/dbf'
import type {
  FieldAnalysis,
  FileAnalysis,
  FileMetadata,
  ParsedFile,
  Relationship,
  SchemaAnalysis
} from '@/types/schema'

/** Substrings required by Requirement 3.5. */
export const MONETARY_SUBSTRINGS = ['PRICE', 'AMOUNT', 'BALANCE', 'CREDIT', 'PAYMENT'] as const

/**
 * Additional hints applied to numeric fields only, so abbreviated legacy names such as
 * TOTAL_AMT or CRED_LIMIT are also flagged. This extends the required list.
 */
export const NUMERIC_MONETARY_HINTS = ['AMT', 'COST', 'LIMIT'] as const

export function tableNameFromFile(fileName: string): string {
  return fileName.replace(/\.dbf$/i, '').toLowerCase()
}

export function versionLabel(version: number): string {
  const hex = `0x${version.toString(16).padStart(2, '0')}`
  if (version === 0x03) return `dBase III (${hex})`
  if (version === 0x04) return `dBase IV (${hex})`
  return `Unknown (${hex})`
}

function formatDate(date: Date): string {
  if (Number.isNaN(date.getTime())) return 'Unknown'
  const y = String(date.getFullYear()).padStart(4, '0')
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/** Field types the parser reads. Anything else is skipped and never interpreted. */
export const SUPPORTED_FIELD_TYPES = ['C', 'N', 'D', 'L', 'M'] as const

export function isSupportedFieldType(type: string): boolean {
  return (SUPPORTED_FIELD_TYPES as readonly string[]).includes(type)
}

export type MonetaryClass = 'amount' | 'name-hint' | null

/**
 * - 'amount': numeric (N) field whose name matches a required substring or an AMT/COST/LIMIT hint.
 * - 'name-hint': supported non-numeric field (for example CREDIT_ID) whose name matches a required
 *   substring. It is an identifier or label, not a monetary amount.
 * - null: no match, or the field type is unsupported and therefore not interpreted at all.
 */
export function classifyMonetaryField(field: FieldDescriptor): MonetaryClass {
  if (!isSupportedFieldType(field.type)) return null
  const name = field.name.toUpperCase()
  const required = MONETARY_SUBSTRINGS.some(s => name.includes(s))
  if (field.type === 'N') {
    return required || NUMERIC_MONETARY_HINTS.some(s => name.includes(s)) ? 'amount' : null
  }
  return required ? 'name-hint' : null
}

/** Numeric fields that look like monetary amounts. */
export function identifyMonetaryFields(fields: FieldDescriptor[]): FieldDescriptor[] {
  return fields.filter(field => classifyMonetaryField(field) === 'amount')
}

/** Non-numeric fields whose names match a monetary keyword (identifiers, labels). */
export function identifyMonetaryNameHints(fields: FieldDescriptor[]): FieldDescriptor[] {
  return fields.filter(field => classifyMonetaryField(field) === 'name-hint')
}

export function identifyFloatingPointCandidates(fields: FieldDescriptor[]): FieldDescriptor[] {
  return fields.filter(field => field.type === 'N' && field.decimalCount > 0)
}

/** Splits a key-like field name into its stem and pattern, or null if it is not key-like. */
function keyParts(fieldName: string): { stem: string; pattern: Relationship['pattern'] } | null {
  const name = fieldName.toUpperCase()
  if (name.endsWith('_ID') && name.length > 3) {
    return { stem: name.slice(0, -3), pattern: '<TableName>_ID' }
  }
  if (name.endsWith('NO') && name.length > 2 && !name.endsWith('_NO')) {
    return { stem: name.slice(0, -2), pattern: '<TableName>NO' }
  }
  if (name.endsWith('_NO') && name.length > 3) {
    return { stem: name.slice(0, -3), pattern: '<TableName>NO' }
  }
  return null
}

/**
 * How well a key stem names a table, from 0 (no match) to 1 (exact). A stem matches when it is a
 * prefix of the table name or of one word in it. Closer length means a stronger match.
 */
function stemScore(stem: string, table: string): number {
  const s = stem.replace(/_/g, '').toLowerCase()
  if (s.length < 3) return 0
  const joined = table.replace(/_/g, '').toLowerCase()
  const candidates = [joined, ...table.split('_').filter(word => word.length >= 3)]
  let best = 0
  for (const candidate of candidates) {
    if (candidate.startsWith(s)) best = Math.max(best, s.length / candidate.length)
  }
  return best
}

/**
 * Infers directed candidate foreign keys: a field in file A whose name equals a key field
 * of file B, where B's key stem identifies B's table. Edges point from A (referencing)
 * to B (referenced).
 */
export function inferRelationships(files: ParsedFile[]): Relationship[] {
  if (files.length < 2) return []
  const relationships: Relationship[] = []

  for (const target of files) {
    const targetTable = tableNameFromFile(target.fileName)
    // A table's own key is its best-matching key-like field. Weaker matches (for example
    // SUPP_ID in supplier_credits, whose own key is CREDIT_ID) are foreign keys, not targets.
    const scored = target.descriptors.map(field => {
      const parts = keyParts(field.name)
      return { field, score: parts ? stemScore(parts.stem, targetTable) : 0 }
    })
    const bestScore = Math.max(0, ...scored.map(c => c.score))
    const keys = bestScore > 0 ? scored.filter(c => c.score === bestScore).map(c => c.field) : []

    for (const key of keys) {
      const parts = keyParts(key.name)
      if (!parts) continue
      for (const source of files) {
        if (source === target) continue
        const match = source.descriptors.find(f => f.name.toUpperCase() === key.name.toUpperCase())
        if (!match) continue
        const confidence: Relationship['confidence'] =
          match.type !== key.type ? 'low' : match.length === key.length ? 'high' : 'medium'
        relationships.push({
          sourceFile: source.fileName,
          sourceField: match.name,
          targetFile: target.fileName,
          targetField: key.name,
          pattern: parts.pattern,
          confidence
        })
      }
    }
  }

  return relationships.sort(
    (a, b) =>
      a.sourceFile.localeCompare(b.sourceFile) ||
      a.sourceField.localeCompare(b.sourceField) ||
      a.targetFile.localeCompare(b.targetFile)
  )
}

function analyzeFile(file: ParsedFile): FileAnalysis {
  const monetary = new Set(identifyMonetaryFields(file.descriptors).map(f => f.name))
  const hints = new Set(identifyMonetaryNameHints(file.descriptors).map(f => f.name))
  const floating = new Set(identifyFloatingPointCandidates(file.descriptors).map(f => f.name))
  const metadata: FileMetadata = {
    fileName: file.fileName,
    tableName: tableNameFromFile(file.fileName),
    version: versionLabel(file.header.version),
    lastUpdate: formatDate(file.header.lastUpdate),
    recordCount: file.header.recordCount,
    recordSize: file.header.recordSize,
    fieldCount: file.descriptors.length,
    warnings: file.warnings
  }
  const fields: FieldAnalysis[] = file.descriptors.map(d => ({
    name: d.name,
    type: d.type,
    length: d.length,
    decimalCount: d.decimalCount,
    monetary: monetary.has(d.name),
    monetaryNameHint: hints.has(d.name),
    unsupportedType: !isSupportedFieldType(d.type),
    floatingPointCandidate: floating.has(d.name)
  }))
  return { metadata, fields }
}

export function analyzeSchema(files: ParsedFile[]): SchemaAnalysis {
  const analyzed = files.map(analyzeFile)
  const qualified = (pick: (f: FieldAnalysis) => boolean): string[] =>
    analyzed.flatMap(a => a.fields.filter(pick).map(f => `${a.metadata.tableName}.${f.name}`))
  return {
    files: analyzed,
    relationships: inferRelationships(files),
    monetaryFields: qualified(f => f.monetary),
    monetaryNameHints: qualified(f => f.monetaryNameHint),
    floatingPointCandidates: qualified(f => f.floatingPointCandidate)
  }
}
