/**
 * Pure editing model for the Mapping Editor (Task 2.3).
 *
 * Builds on the deterministic Mapping Engine. All state is in memory. Nothing here performs I/O.
 *
 * Source trust: only a file whose `origin` is 'bundled-synthetic' (set by the application's own
 * Load Sample Data action) AND whose schema exactly matches a bundled synthetic table receives
 * the minor-unit denomination automatically. File names, schemas and field names alone never
 * establish trust.
 */

import type {
  DenominationConfirmation,
  EditedField,
  EditedTable,
  FieldEdit,
  FieldErrors,
  FieldMapping,
  MonetaryDenomination,
  TableEditState,
  TargetType
} from '@/types/mapping'
import type { ParsedFile } from '@/types/schema'
import { validateAISuggestions } from './aiRecommender'
import {
  MAX_EXPLANATION_WORDS,
  allowedTargetTypes,
  generateTableMapping,
  syntheticDenomination,
  validateFieldName
} from './mappingEngine'

export const NAME_VALIDATION_DEBOUNCE_MS = 300
export const MAX_NOTE_LENGTH = 500

export { allowedTargetTypes }

export const EMPTY_EDIT_STATE: TableEditState = { confirmation: null, edits: {} }

const TARGET_LABELS: Record<TargetType, string> = {
  string: 'string',
  integer: 'integer',
  decimal: 'decimal',
  boolean: 'boolean',
  date: 'date',
  null: 'null (memo stub)',
  unsupported: 'unsupported'
}

export const targetTypeLabel = (t: TargetType): string => TARGET_LABELS[t]

/** The denomination confirmation in force for a file, or null when none exists. */
export function resolveConfirmation(
  file: ParsedFile,
  state: TableEditState
): DenominationConfirmation | null {
  if (isAutoTrusted(file)) {
    return {
      denomination: 'minor-units',
      denominationSource: 'synthetic-schema-match',
      fileOrigin: 'bundled-synthetic',
      confirmedAt: null
    }
  }
  return state.confirmation
}

/** Trusted only through the bundled-synthetic action plus an exact schema match. */
export function isAutoTrusted(file: ParsedFile): boolean {
  return file.origin === 'bundled-synthetic' && syntheticDenomination(file) === 'minor-units'
}

export function createUserConfirmation(
  file: ParsedFile,
  denomination: 'minor-units' | 'major-units',
  now: Date = new Date()
): DenominationConfirmation {
  return {
    denomination,
    denominationSource: 'user-confirmed',
    fileOrigin: file.origin ?? 'unknown',
    confirmedAt: now.toISOString()
  }
}

export function applyFieldEdit(
  state: TableEditState,
  legacyName: string,
  patch: FieldEdit
): TableEditState {
  return {
    ...state,
    edits: { ...state.edits, [legacyName]: { ...state.edits[legacyName], ...patch } }
  }
}

function truncateWords(text: string, max: number): string {
  const words = text.trim().split(/\s+/)
  return words.length <= max ? text.trim() : words.slice(0, max).join(' ')
}

export function buildEditedTable(file: ParsedFile, state: TableEditState): EditedTable {
  const confirmation = resolveConfirmation(file, state)
  const denomination: MonetaryDenomination = confirmation?.denomination ?? 'unconfirmed'
  const table = generateTableMapping(file, { denomination })

  // Optional AI suggestions are re-validated on every build, so stale or unsafe data never applies.
  // They replace only name, type and nullable, and only where validation passes.
  const proposals = state.ai
    ? validateAISuggestions(table.mappings, state.ai.suggestions, state.ai.model).mappings
    : table.mappings

  const fields: EditedField[] = proposals.map(baseline => {
    const edit = state.edits[baseline.legacyField.name] ?? {}
    const allowed = allowedTargetTypes(baseline)
    const editedKeys: (keyof FieldEdit)[] = []
    const errors: FieldErrors = { name: [], targetType: [], note: [] }
    const mapping: FieldMapping = { ...baseline, issues: [...baseline.issues] }

    if (edit.modernName !== undefined) {
      mapping.modernName = edit.modernName
      if (edit.modernName !== baseline.modernName) editedKeys.push('modernName')
    }
    if (edit.targetType !== undefined && edit.targetType !== baseline.targetType) {
      if (allowed.includes(edit.targetType)) {
        mapping.targetType = edit.targetType
        editedKeys.push('targetType')
      } else {
        errors.targetType.push(
          `Target type ${targetTypeLabel(edit.targetType)} is not allowed for this field.`
        )
      }
    }
    if (baseline.status !== 'unsupported' && edit.nullable !== undefined) {
      mapping.nullable = edit.nullable
      if (edit.nullable !== baseline.nullable) editedKeys.push('nullable')
    }
    if (edit.transformationNote !== undefined) {
      mapping.transformationNote = edit.transformationNote
      if (edit.transformationNote !== baseline.transformationNote) {
        editedKeys.push('transformationNote')
      }
      if (edit.transformationNote.trim() === '') {
        errors.note.push('Transformation note must not be empty.')
      } else if (edit.transformationNote.length > MAX_NOTE_LENGTH) {
        errors.note.push(`Transformation note must be at most ${MAX_NOTE_LENGTH} characters.`)
      }
    }

    // Monetary audit metadata. Provenance stays 'deterministic': user edits never become AI.
    if (mapping.monetary) {
      mapping.monetary = {
        ...mapping.monetary,
        denominationSource: confirmation?.denominationSource ?? 'unconfirmed'
      }
    }
    const explanation =
      editedKeys.length > 0
        ? `${baseline.explanation} User edited: ${editedKeys.join(', ')}.`
        : baseline.explanation
    mapping.explanation = truncateWords(explanation, MAX_EXPLANATION_WORDS)

    return { mapping, baseline, editedKeys, errors, allowedTypes: allowed }
  })

  // Name validation against every other field's current name, case-insensitively.
  fields.forEach((field, i) => {
    const others = fields.filter((_, j) => j !== i).map(f => f.mapping.modernName)
    field.errors.name = validateFieldName(field.mapping.modernName, others).errors
  })

  const blockers: string[] = []
  for (const field of fields) {
    const legacy = field.mapping.legacyField
    if (field.mapping.status === 'unsupported') {
      blockers.push(
        `Field ${legacy.name} has unsupported type '${legacy.type}'. Unsupported fields cannot proceed.`
      )
    }
    for (const issue of field.mapping.issues) {
      if (issue.severity === 'error') blockers.push(issue.message)
    }
    const all = [...field.errors.name, ...field.errors.targetType, ...field.errors.note]
    for (const message of all) blockers.push(`${legacy.name}: ${message}`)
  }

  const hasMonetaryFields = fields.some(f => f.mapping.role === 'monetary')
  const blockerList = [...new Set(blockers)]
  return {
    fileName: file.fileName,
    tableName: table.tableName,
    fields,
    confirmation,
    hasMonetaryFields,
    aiApplied: proposals.some(m => m.provenance === 'ai-assisted'),
    autoTrusted: isAutoTrusted(file),
    blockers: blockerList,
    canProceed: blockerList.length === 0
  }
}

/** Stable signature of what the user confirmed, so later edits invalidate the confirmation. */
export function tableSignature(table: EditedTable): string {
  return JSON.stringify([
    table.confirmation?.denomination ?? 'unconfirmed',
    table.fields.map(f => [
      f.mapping.legacyField.name,
      f.mapping.modernName,
      f.mapping.targetType,
      f.mapping.nullable,
      f.mapping.transformationNote,
      f.mapping.provenance
    ])
  ])
}
