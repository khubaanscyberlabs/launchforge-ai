/**
 * DBF Parser Types for LaunchForge AI — Legacy Revival Studio
 *
 * Supports dBase III (0x03) and dBase IV (0x04) formats only
 * Field types: Character (C), Numeric (N), Date (D), Logical (L), Memo stub (M)
 */

export type DBFVersion = 0x03 | 0x04
export type DBFFieldType = 'C' | 'N' | 'D' | 'L' | 'M'

export interface DBFHeader {
  version: DBFVersion
  lastUpdate: Date
  recordCount: number
  headerSize: number
  recordSize: number
}

export interface FieldDescriptor {
  name: string
  type: string
  length: number
  decimalCount: number
  byteOffset: number
}

export interface DBFRecord {
  index: number
  isDeleted: boolean
  values: Record<string, string | boolean | Date | null>
  rawValues: Record<string, string>
  unsupportedFieldBytes: Record<string, Uint8Array>
}

export interface ValidationFinding {
  severity: 'ERROR' | 'WARNING' | 'INFO'
  message: string
  byteOffset?: number
  fieldIndex?: number
  fieldName?: string
}

export interface ValidationReport {
  findings: ValidationFinding[]
  status: 'PASS' | 'FAIL'
  hasErrors: boolean
  hasWarnings: boolean
}

export interface ParseResult {
  success: boolean
  header?: DBFHeader
  descriptors?: FieldDescriptor[]
  records?: DBFRecord[]
  validationReport: ValidationReport
  error?: string
}

export interface DBFParserOptions {
  maxFileSize?: number // Default: 50MB
  strictValidation?: boolean // Default: true
}

// Character field encoding (dBase uses ASCII/Code Page 437)
export type DBFEncoding = 'ascii' | 'cp437' | 'latin1'

// Date format: YYYYMMDD (8 chars)
export type DBFDateString = string // Format: 'YYYYMMDD'

// Logical field values
export type DBFLogicalValue = boolean | null // true, false, or null for unknown

// Numeric field values (preserve as string to avoid floating-point issues)
export type DBFNumericValue = string // Raw numeric string

// Memo stub value (always null as we don't support DBT files)
export type DBFMemoValue = null
