/**
 * SHA-256 source identity and deterministic dataset import identity.
 *
 * - Every source file is hashed from its ORIGINAL bytes with Web Crypto SHA-256.
 * - The dataset manifest lists the five file digests in canonical table order.
 * - The mapping identity hashes every confirmed field decision per table.
 * - The import identity hashes the manifest digest, mapping identity and rule versions.
 * All encodings are canonical JSON (sorted keys, no undefined, safe integers only), so identical
 * sources and mappings always give the identical identity.
 */

import type { ConfirmedMapping } from '@/types/mapping'
import type { ReconTable } from '@/types/reconciliation'
import type { DatasetIdentity, StoredFieldDecision } from '@/types/storage'

export const MANIFEST_VERSION = 'lf-manifest-v1'
export const MAPPING_IDENTITY_VERSION = 'lf-mapping-v1'
/** Bump when any value transformation rule (previewTransform, monetary rules) changes. */
export const TRANSFORMATION_RULES_VERSION = 'lf-transform-v1'
export const IMPORT_IDENTITY_VERSION = 'lf-import-v1'

export const CANONICAL_TABLE_ORDER: readonly ReconTable[] = [
  'products',
  'suppliers',
  'purchases',
  'payments',
  'supplier_credits'
]

export class HashUnavailableError extends Error {
  constructor() {
    super('Web Crypto SHA-256 is not available in this browser context.')
    this.name = 'HashUnavailableError'
  }
}

const isPlainObject = (v: object): boolean => {
  const proto = Object.getPrototypeOf(v)
  return proto === Object.prototype || proto === null
}

/**
 * Canonical JSON: object keys sorted by UTF-16 code unit, arrays in order, numbers restricted to
 * safe integers, and undefined, NaN, functions and other types rejected. Unambiguous by
 * construction.
 *
 * The output is written directly as text, never by assigning keys into an intermediate object, so
 * own keys such as "__proto__", "constructor" and "prototype" are encoded like any other key and
 * cannot change a prototype. Only own enumerable string keys are read, via property descriptors,
 * so accessors are never invoked and inherited properties are never included.
 */
export function canonicalJson(value: unknown): string {
  const encode = (v: unknown): string => {
    if (v === null) return 'null'
    if (typeof v === 'boolean') return v ? 'true' : 'false'
    if (typeof v === 'string') return JSON.stringify(v)
    if (typeof v === 'number') {
      if (!Number.isSafeInteger(v)) throw new Error('Canonical encoding accepts safe integers only')
      return JSON.stringify(v)
    }
    if (Array.isArray(v)) return `[${v.map(encode).join(',')}]`
    if (typeof v === 'object' && isPlainObject(v)) {
      const keys = Object.keys(v).sort()
      const parts = keys.map(key => {
        const descriptor = Object.getOwnPropertyDescriptor(v, key)
        if (!descriptor || !('value' in descriptor)) {
          throw new Error(`Canonical encoding rejects accessor properties (${key})`)
        }
        if (descriptor.value === undefined)
          throw new Error(`Canonical encoding rejects undefined (${key})`)
        return `${JSON.stringify(key)}:${encode(descriptor.value)}`
      })
      return `{${parts.join(',')}}`
    }
    throw new Error('Canonical encoding rejects unsupported value types')
  }
  return encode(value)
}

function subtle(): SubtleCrypto {
  const s = globalThis.crypto?.subtle
  if (!s || typeof s.digest !== 'function') throw new HashUnavailableError()
  return s
}

const toHex = (buffer: ArrayBuffer): string =>
  Array.from(new Uint8Array(buffer), b => b.toString(16).padStart(2, '0')).join('')

/** SHA-256 of the exact bytes given. The input is copied, never modified. */
export async function sha256Hex(bytes: ArrayBuffer | Uint8Array): Promise<string> {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  const copy = new Uint8Array(view.byteLength)
  copy.set(view)
  return toHex(await subtle().digest('SHA-256', copy))
}

export const sha256OfText = (text: string): Promise<string> =>
  sha256Hex(new TextEncoder().encode(text))

/** Every confirmed decision that affects or documents how a field is transformed. */
export function fieldDecisions(mapping: ConfirmedMapping): StoredFieldDecision[] {
  return mapping.table.fields.map(({ mapping: m }) => ({
    legacyName: m.legacyField.name,
    legacyType: m.legacyField.type,
    length: m.legacyField.length,
    decimalCount: m.legacyField.decimalCount,
    modernName: m.modernName,
    targetType: m.targetType,
    nullable: m.nullable,
    role: m.role,
    status: m.status,
    provenance: m.provenance,
    transformationNote: m.transformationNote,
    denomination: m.monetary?.denomination ?? null,
    conversion: m.monetary?.conversion ?? null
  }))
}

export interface IdentitySource {
  table: ReconTable
  sha256: string
  byteLength: number
}

export async function computeDatasetIdentity(
  sources: IdentitySource[],
  mappings: Record<ReconTable, ConfirmedMapping>,
  transformationRulesVersion: string = TRANSFORMATION_RULES_VERSION
): Promise<DatasetIdentity> {
  const files = CANONICAL_TABLE_ORDER.map(table => {
    const matches = sources.filter(s => s.table === table)
    if (matches.length !== 1) throw new Error(`Exactly one source is required for ${table}.dbf`)
    const { sha256, byteLength } = matches[0]
    if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error(`Invalid SHA-256 digest for ${table}.dbf`)
    return { table, sha256, byteLength }
  })
  if (sources.length !== CANONICAL_TABLE_ORDER.length) {
    throw new Error('The manifest must contain exactly the five required tables')
  }
  const sourceManifestHash = await sha256OfText(canonicalJson({ version: MANIFEST_VERSION, files }))
  const mappingIdentity = await sha256OfText(
    canonicalJson({
      version: MAPPING_IDENTITY_VERSION,
      tables: CANONICAL_TABLE_ORDER.map(table => ({
        table,
        fields: fieldDecisions(mappings[table])
      }))
    })
  )
  const importIdentity = `${IMPORT_IDENTITY_VERSION}:${await sha256OfText(
    canonicalJson({
      version: IMPORT_IDENTITY_VERSION,
      sourceManifestHash,
      mappingIdentity,
      transformationRulesVersion
    })
  )}`
  return { importIdentity, sourceManifestHash, mappingIdentity, transformationRulesVersion, files }
}
