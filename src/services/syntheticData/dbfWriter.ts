/**
 * Minimal dBase III (0x03) writer. Emits a 32-byte header, one 32-byte descriptor
 * per field, the 0x0D terminator, fixed-width records and a 0x1A end-of-file marker.
 */

import type { SyntheticFieldSpec, SyntheticRow, SyntheticTableSpec } from './schema.ts'

const MAX_FIELD_NAME_BYTES = 10

function isAscii(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code < 0x20 || code > 0x7e) return false
  }
  return true
}

function encodeValue(field: SyntheticFieldSpec, value: unknown): string {
  switch (field.type) {
    case 'C': {
      if (typeof value !== 'string' || !isAscii(value) || value.length > field.length) {
        throw new Error(`Invalid character value for ${field.name}`)
      }
      return value.padEnd(field.length, ' ')
    }
    case 'N': {
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
        throw new Error(`Numeric value for ${field.name} must be a non-negative integer`)
      }
      const text = String(value)
      if (text.length > field.length) throw new Error(`Numeric overflow in ${field.name}`)
      return text.padStart(field.length, ' ')
    }
    case 'D': {
      if (typeof value !== 'string' || !/^\d{8}$/.test(value)) {
        throw new Error(`Invalid date value for ${field.name}`)
      }
      return value
    }
    case 'L': {
      if (typeof value !== 'boolean') throw new Error(`Invalid logical value for ${field.name}`)
      return value ? 'T' : 'F'
    }
  }
}

export function writeDBF(spec: SyntheticTableSpec, rows: readonly SyntheticRow[]): Uint8Array {
  const fieldCount = spec.fields.length
  const headerSize = 32 + fieldCount * 32 + 1
  const recordSize = 1 + spec.fields.reduce((sum, field) => sum + field.length, 0)
  const bytes = new Uint8Array(headerSize + rows.length * recordSize + 1)
  const view = new DataView(bytes.buffer)

  view.setUint8(0, 0x03)
  view.setUint8(1, 126) // 2026 - 1900
  view.setUint8(2, 1)
  view.setUint8(3, 1)
  view.setUint32(4, rows.length, true)
  view.setUint16(8, headerSize, true)
  view.setUint16(10, recordSize, true)

  spec.fields.forEach((field, index) => {
    if (field.name.length > MAX_FIELD_NAME_BYTES || !/^[A-Z][A-Z0-9_]*$/.test(field.name)) {
      throw new Error(`Invalid DBF field name: ${field.name}`)
    }
    if (field.length < 1 || field.length > 255) throw new Error(`Invalid width: ${field.name}`)
    const offset = 32 + index * 32
    for (let i = 0; i < field.name.length; i++) bytes[offset + i] = field.name.charCodeAt(i)
    bytes[offset + 11] = field.type.charCodeAt(0)
    bytes[offset + 16] = field.length
    bytes[offset + 17] = field.decimalCount
  })
  bytes[headerSize - 1] = 0x0d

  rows.forEach((row, rowIndex) => {
    let offset = headerSize + rowIndex * recordSize
    bytes[offset++] = 0x20 // not deleted
    for (const field of spec.fields) {
      const text = encodeValue(field, row[field.name])
      for (let i = 0; i < text.length; i++) bytes[offset++] = text.charCodeAt(i)
    }
  })
  bytes[bytes.length - 1] = 0x1a
  return bytes
}
