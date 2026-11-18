import { buildEditedTable, createUserConfirmation, tableSignature } from '@/services/mappingEditor'
import type { DBFRecord, FieldDescriptor } from '@/types/dbf'
import type { ConfirmedMapping, TableEditState } from '@/types/mapping'
import type { ParsedFile } from '@/types/schema'

export const fd = (name: string, type: string, length = 10, decimalCount = 0): FieldDescriptor => ({
  name,
  type,
  length,
  decimalCount,
  byteOffset: 32
})

export interface RawRow {
  raw: Record<string, string>
  deleted?: boolean
}

/** Builds a ParsedFile from raw field strings (as the parser would expose them). */
export function makeFile(
  fileName: string,
  fields: FieldDescriptor[],
  rows: RawRow[],
  origin: ParsedFile['origin'] = 'manual-upload'
): ParsedFile {
  const records: DBFRecord[] = rows.map((row, index) => ({
    index,
    isDeleted: row.deleted === true,
    values: Object.fromEntries(
      fields.map(f => {
        const raw = (row.raw[f.name] ?? '').trim()
        if (f.type === 'L') {
          const u = raw.toUpperCase()
          return [
            f.name,
            ['T', 'Y', '1'].includes(u) ? true : ['F', 'N', '0'].includes(u) ? false : null
          ]
        }
        if (f.type === 'D') return [f.name, /^\d{8}$/.test(raw) ? new Date(2000, 0, 1) : null]
        if (f.type === 'M') return [f.name, null]
        return [f.name, raw]
      })
    ),
    rawValues: Object.fromEntries(fields.map(f => [f.name, row.raw[f.name] ?? ''])),
    unsupportedFieldBytes: {}
  }))
  return {
    fileName,
    origin,
    header: {
      version: 0x03,
      lastUpdate: new Date(2026, 0, 1),
      recordCount: records.length,
      headerSize: 33 + fields.length * 32,
      recordSize: 1 + fields.reduce((n, f) => n + f.length, 0)
    },
    descriptors: fields,
    records,
    warnings: []
  }
}

/** Confirms a file the way the editor does: trusted bundle automatically, otherwise by the user. */
export function confirmFile(
  file: ParsedFile,
  denomination: 'minor-units' | 'major-units' = 'minor-units',
  edits: TableEditState['edits'] = {}
): ConfirmedMapping {
  const state: TableEditState = {
    confirmation:
      file.origin === 'bundled-synthetic' ? null : createUserConfirmation(file, denomination),
    edits
  }
  const table = buildEditedTable(file, state)
  return { file, table, signature: tableSignature(table) }
}

/** Recursively freezes a value so any attempted mutation throws in strict mode. */
export function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const v of Object.values(value as object)) deepFreeze(v)
  }
  return value
}
