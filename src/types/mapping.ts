/**
 * Types for the deterministic Schema Mapping Engine (Task 2.1).
 * Mapping proposals contain field metadata only, never record values.
 */

import type { FieldDescriptor } from './dbf'

export type TargetType =
  | 'string'
  | 'integer'
  | 'decimal'
  | 'boolean'
  | 'date'
  /** Memo stub: the value is not migrated. */
  | 'null'
  /** Legacy field type the parser skips. Never trusted, never migrated. */
  | 'unsupported'

export type MappingProvenance = 'deterministic' | 'ai-assisted'

export type FieldRole = 'identifier' | 'monetary' | 'general'

/**
 * What the dataset's monetary integers mean. It is never inferred from names or values.
 * - minor-units: values are already integer minor units (e.g. 1250 = 12.50). Preserved as is.
 * - major-units: values are in whole or decimal major units and need conversion to minor units.
 * - unconfirmed: unknown. Monetary conversion is blocked until the user confirms.
 */
export type MonetaryDenomination = 'minor-units' | 'major-units' | 'unconfirmed'

export type DenominationSource = 'synthetic-schema-match' | 'user-confirmed' | 'unconfirmed'

export interface MonetaryMapping {
  /** Set by the Mapping Editor once a confirmation exists. */
  denominationSource?: DenominationSource
  denomination: MonetaryDenomination
  /** 'none' = keep value unchanged. 'multiply-by-100' = exact integer/decimal-string conversion. */
  conversion: 'none' | 'multiply-by-100' | 'blocked'
  requiresConfirmation: boolean
}

export interface MappingIssue {
  code:
    | 'MONETARY_DENOMINATION_UNCONFIRMED'
    | 'MINOR_UNITS_WITH_DECIMALS'
    | 'MAJOR_UNITS_PRECISION'
    | 'UNSUPPORTED_FIELD_TYPE'
    | 'NAME_COLLISION_RESOLVED'
    | 'DUPLICATE_NAME'
    | 'INVALID_NAME'
  severity: 'error' | 'warning'
  message: string
  legacyName: string
}

export interface FieldMapping {
  legacyField: FieldDescriptor
  modernName: string
  targetType: TargetType
  nullable: boolean
  /** Always present: states exactly what happens to the value. */
  transformationNote: string
  /** Human-readable rule explanation, at most 100 words. */
  explanation: string
  provenance: MappingProvenance
  /** 'unsupported' fields are listed but excluded from migration. */
  status: 'proposed' | 'unsupported'
  role: FieldRole
  /** Present only for monetary-amount fields. */
  monetary?: MonetaryMapping
  aiModel?: string
  aiConfidence?: number
  issues: MappingIssue[]
}

export interface MappingOptions {
  /** Denomination for monetary-amount fields in this table. Default: 'unconfirmed'. */
  denomination?: MonetaryDenomination
}

export interface TableMapping {
  fileName: string
  tableName: string
  denomination: MonetaryDenomination
  mappings: FieldMapping[]
  issues: MappingIssue[]
  /** True when a monetary-amount field exists and its denomination is unconfirmed. */
  requiresMonetaryConfirmation: boolean
  /** False when any error-severity issue remains. */
  valid: boolean
}

export interface ValidationResult {
  valid: boolean
  errors: string[]
}

/** Data-minimized description of a field, safe to hand to an optional AI recommender. */
export interface FieldMetadataPayload {
  name: string
  type: string
  length: number
  decimalCount: number
}

export interface AIMapping {
  fieldName: string
  recommendation: {
    modernName: string
    targetType: TargetType
    nullable: boolean
    transformationNote?: string
  }
  reasoning: string
  /** 0 to 1 */
  confidence: number
}

/**
 * Extension point for a future local AI recommender (Task 2.2). No implementation, network
 * access or endpoint lives in this task.
 */
export interface AIRecommender {
  isAvailable(signal?: AbortSignal): Promise<boolean>
  recommendMappings(fields: FieldMetadataPayload[], signal?: AbortSignal): Promise<AIMapping[]>
  /** Milliseconds */
  timeout: number
}

export interface AIMergeResult {
  mappings: FieldMapping[]
  accepted: string[]
  rejected: { fieldName: string; reason: string }[]
}

/** In-memory audit record of how a table's monetary denomination was established. */
export interface DenominationConfirmation {
  denomination: 'minor-units' | 'major-units'
  /** 'synthetic-schema-match' requires BOTH the trusted bundled origin and an exact schema match. */
  denominationSource: 'synthetic-schema-match' | 'user-confirmed'
  fileOrigin: import('./schema').FileOrigin | 'unknown'
  /** ISO timestamp of a user confirmation; null for the automatic trusted-bundle case. */
  confirmedAt: string | null
}

export interface FieldEdit {
  modernName?: string
  targetType?: TargetType
  nullable?: boolean
  transformationNote?: string
}

/** Raw AI suggestions kept in memory. They are re-validated every time mappings are built. */
export interface AISuggestionState {
  model: string
  suggestions: AIMapping[]
}

export interface TableEditState {
  confirmation: DenominationConfirmation | null
  /** Present only after the user explicitly requested AI suggestions. */
  ai?: AISuggestionState
  /** Radio selection not yet confirmed. */
  pendingDenomination?: 'minor-units' | 'major-units'
  /** Keyed by legacy field name. */
  edits: Record<string, FieldEdit>
}

export interface FieldErrors {
  name: string[]
  targetType: string[]
  note: string[]
}

export interface EditedField {
  mapping: FieldMapping
  baseline: FieldMapping
  editedKeys: (keyof FieldEdit)[]
  errors: FieldErrors
  allowedTypes: TargetType[]
}

export interface EditedTable {
  fileName: string
  tableName: string
  fields: EditedField[]
  confirmation: DenominationConfirmation | null
  /** True when the file has monetary-amount fields. */
  hasMonetaryFields: boolean
  /** True when validated AI suggestions are part of the baseline proposal. */
  aiApplied: boolean
  /** True when the trusted bundled-synthetic action supplied the denomination. */
  autoTrusted: boolean
  blockers: string[]
  canProceed: boolean
}

/** The exact mapping the user confirmed, with its denomination and audit metadata. In memory only. */
export interface ConfirmedMapping {
  file: import('./schema').ParsedFile
  /** Snapshot taken at confirmation: fields, denomination and audit record. */
  table: EditedTable
  /** Signature of the confirmed mapping. A different signature means the confirmation is stale. */
  signature: string
}
