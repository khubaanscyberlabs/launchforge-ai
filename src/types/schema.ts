/**
 * Types for the Schema Inspector (Task 1.5).
 * Parsed files are held in React memory only and are never persisted.
 */

import type { DBFHeader, DBFRecord, FieldDescriptor } from './dbf'

export interface ParsedFile {
  fileName: string
  header: DBFHeader
  descriptors: FieldDescriptor[]
  records: DBFRecord[]
  warnings: string[]
}

export interface FileMetadata {
  fileName: string
  tableName: string
  version: string
  lastUpdate: string
  recordCount: number
  recordSize: number
  fieldCount: number
  /** Existing DBFParser warnings for this file. */
  warnings: string[]
}

export interface Relationship {
  /** Referencing (child) file and field. */
  sourceFile: string
  sourceField: string
  /** Referenced (parent) file and field. */
  targetFile: string
  targetField: string
  pattern: '<TableName>_ID' | '<TableName>NO'
  confidence: 'high' | 'medium' | 'low'
}

export interface FieldAnalysis {
  name: string
  type: string
  length: number
  decimalCount: number
  /** Numeric field that looks like a monetary amount. */
  monetary: boolean
  /** Non-numeric field whose name matches a monetary keyword (for example an identifier). */
  monetaryNameHint: boolean
  /** Field type the parser skips; never interpreted as monetary or financial. */
  unsupportedType: boolean
  floatingPointCandidate: boolean
}

export interface FileAnalysis {
  metadata: FileMetadata
  fields: FieldAnalysis[]
}

export interface SchemaAnalysis {
  files: FileAnalysis[]
  relationships: Relationship[]
  /** "<table>.<FIELD>" for every numeric monetary-amount field. */
  monetaryFields: string[]
  /** "<table>.<FIELD>" for non-numeric fields with monetary-looking names. */
  monetaryNameHints: string[]
  /** "<table>.<FIELD>" for every numeric field with decimalCount > 0. */
  floatingPointCandidates: string[]
}
