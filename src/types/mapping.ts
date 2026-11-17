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

export interface MonetaryMapping {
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
  isAvailable(): Promise<boolean>
  recommendMappings(fields: FieldMetadataPayload[]): Promise<AIMapping[]>
  /** Milliseconds */
  timeout: number
}

export interface AIMergeResult {
  mappings: FieldMapping[]
  accepted: string[]
  rejected: { fieldName: string; reason: string }[]
}
