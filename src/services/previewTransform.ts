/**
 * Deterministic preview transformation (Task 2.4). Pure functions, no I/O.
 *
 * Source records are read, never modified. Financial values use BigInt and decimal-string
 * arithmetic only: no floating point is involved in any conversion or in formatting.
 *
 * - Minor-unit monetary integers are preserved exactly (never multiplied by 100). Currency
 *   formatting such as 1250 -> $12.50 is display only.
 * - Explicitly confirmed major units convert by an exact decimal-string shift of 2 places, and
 *   precision loss, overflow and ambiguous values are rejected (the cell becomes null and is
 *   flagged).
 */

import type { DBFRecord } from '@/types/dbf'
import type { ConfirmedMapping, FieldMapping } from '@/types/mapping'

export const PREVIEW_PAGE_SIZE = 100

export interface CurrencyConfig {
  symbol: string
  decimalPlaces: number
  thousandsSeparator: string
  minorUnitMultiplier: number
}

export const DEFAULT_CURRENCY: CurrencyConfig = {
  symbol: '$',
  decimalPlaces: 2,
  thousandsSeparator: ',',
  minorUnitMultiplier: 100
}

/**
 * Same exact minor-unit arithmetic with no currency symbol. Used where the currency of the data is
 * not verified, so no symbol is invented. Scale (2 decimals) is still an assumption of this display.
 */
export const SYMBOL_FREE_CURRENCY: CurrencyConfig = { ...DEFAULT_CURRENCY, symbol: '' }

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER)

export interface PreviewCell {
  /** Transformed value. Integers and decimals are exact strings. */
  value: string | boolean | null
  /** Text shown in the transformed pane (includes display-only currency formatting). */
  display: string
  /** The source value was already null/blank, so a null result is expected. */
  sourceNull: boolean
  /** A non-null source value became null. */
  nullFromValue: boolean
  /** Why the value could not be transformed. */
  error?: string
}

export interface PreviewRow {
  id: number
  sourceValues: Record<string, string>
  transformedValues: Record<string, PreviewCell>
  /** True only when a non-null source value produced a null result. */
  hasNullTransformation: boolean
}

export interface PaginatedRows<T> {
  currentPage: number
  totalPages: number
  pageSize: number
  totalRecords: number
  records: T[]
}

export interface PreviewResult {
  rows: PreviewRow[]
  deletedExcluded: number
}

/** Display-only formatting of integer minor units, e.g. 1250 -> "$12.50", -1250 -> "-$12.50". */
export function formatMinorUnits(
  value: string | bigint | number,
  currency: CurrencyConfig = DEFAULT_CURRENCY
): string {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) {
    throw new Error('Monetary value must be a safe integer')
  }
  const big = typeof value === 'bigint' ? value : BigInt(value)
  const negative = big < 0n
  const abs = negative ? -big : big
  const factor = 10n ** BigInt(currency.decimalPlaces)
  const whole = (abs / factor)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, currency.thousandsSeparator)
  const fraction = (abs % factor).toString().padStart(currency.decimalPlaces, '0')
  return `${negative ? '-' : ''}${currency.symbol}${whole}${currency.decimalPlaces > 0 ? `.${fraction}` : ''}`
}

type Parsed = { ok: true; value: string } | { ok: false; error: string }

/** Exact whole-number parse. Rejects decimals, junk and values outside the safe integer range. */
export function parseExactInteger(raw: string): Parsed {
  const t = raw.trim()
  if (/^[+-]?\d*\.\d*$/.test(t) && /\d/.test(t)) {
    return { ok: false, error: 'Decimal point in a whole-number field is ambiguous' }
  }
  if (!/^[+-]?\d+$/.test(t)) return { ok: false, error: 'Not a valid whole number' }
  const big = BigInt(t)
  if (big > MAX_SAFE || big < -MAX_SAFE) return { ok: false, error: 'Integer overflow' }
  return { ok: true, value: big.toString() }
}

/**
 * Exact conversion of a confirmed major-unit decimal string to integer minor units by shifting the
 * decimal point two places. Rejects more than two significant decimals (precision loss).
 */
export function convertMajorToMinor(raw: string): Parsed {
  const t = raw.trim()
  const m = /^([+-])?(\d*)(?:\.(\d*))?$/.exec(t)
  if (!m || (m[2] === '' && (m[3] ?? '') === '')) {
    return { ok: false, error: 'Not a valid monetary number' }
  }
  const frac = (m[3] ?? '').replace(/0+$/, '')
  if (frac.length > 2) {
    return { ok: false, error: 'Precision loss: more than 2 decimal places' }
  }
  const minor = BigInt(m[2] || '0') * 100n + BigInt((frac + '00').slice(0, 2))
  const signed = m[1] === '-' ? -minor : minor
  if (signed > MAX_SAFE || signed < -MAX_SAFE) return { ok: false, error: 'Integer overflow' }
  return { ok: true, value: signed.toString() }
}

function parseDecimalString(raw: string): Parsed {
  const t = raw.trim()
  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(t))
    return { ok: false, error: 'Not a valid decimal number' }
  return { ok: true, value: t }
}

function parseIsoDate(raw: string): Parsed {
  const t = raw.trim()
  if (!/^\d{8}$/.test(t)) return { ok: false, error: 'Invalid date' }
  const y = Number(t.slice(0, 4))
  const mo = Number(t.slice(4, 6))
  const d = Number(t.slice(6, 8))
  const date = new Date(Date.UTC(y, mo - 1, d))
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) {
    return { ok: false, error: 'Invalid date' }
  }
  return { ok: true, value: `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)}` }
}

function transformCell(
  record: DBFRecord,
  mapping: FieldMapping,
  currency: CurrencyConfig
): PreviewCell {
  const legacy = mapping.legacyField
  const raw = record.rawValues[legacy.name] ?? ''
  const blank = raw.trim() === ''
  // Memo stubs are null by design in the parser; blank numeric, date and logical values are null.
  const sourceNull = legacy.type === 'M' ? true : legacy.type === 'C' ? false : blank

  const result = (
    value: string | boolean | null,
    display?: string,
    error?: string
  ): PreviewCell => ({
    value,
    display: display ?? (value === null ? 'null' : String(value)),
    sourceNull,
    nullFromValue: value === null && !sourceNull,
    error
  })
  const fail = (error: string): PreviewCell => result(null, `null (${error})`, error)

  if (mapping.targetType === 'null') return result(null)
  if (mapping.targetType === 'unsupported') return fail('Unsupported field type')
  if (legacy.type === 'M') return result(null)
  if (sourceNull) return result(null)

  switch (mapping.targetType) {
    case 'string': {
      const text = raw.trim()
      return result(text, text === '' ? '(empty)' : text)
    }
    case 'boolean': {
      const v = record.values[legacy.name]
      return typeof v === 'boolean' ? result(v) : fail('Unrecognised logical value')
    }
    case 'date': {
      const p = parseIsoDate(raw)
      return p.ok ? result(p.value) : fail(p.error)
    }
    case 'decimal': {
      const p = parseDecimalString(raw)
      return p.ok ? result(p.value) : fail(p.error)
    }
    case 'integer': {
      if (mapping.role === 'monetary') {
        const conversion = mapping.monetary?.conversion
        if (conversion === 'multiply-by-100') {
          const p = convertMajorToMinor(raw)
          return p.ok
            ? result(p.value, `${p.value} → ${formatMinorUnits(p.value, currency)}`)
            : fail(p.error)
        }
        if (conversion === 'none') {
          const p = parseExactInteger(raw)
          return p.ok
            ? result(p.value, `${p.value} → ${formatMinorUnits(p.value, currency)}`)
            : fail(p.error)
        }
        return fail('Monetary conversion is blocked')
      }
      const p = parseExactInteger(raw)
      return p.ok ? result(p.value) : fail(p.error)
    }
    default:
      return fail('Unsupported target type')
  }
}

/** True when the file is the bundled synthetic dataset and every monetary field matched its schema. */
function isVerifiedSyntheticTable({ file, table }: ConfirmedMapping): boolean {
  const monetary = table.fields.filter(f => f.mapping.role === 'monetary')
  return (
    file.origin === 'bundled-synthetic' &&
    monetary.every(f => f.mapping.monetary?.denominationSource === 'synthetic-schema-match')
  )
}

/**
 * Transforms all non-deleted records with a confirmed mapping. The mapping must be confirmed,
 * valid and free of unsupported fields; otherwise an error is thrown and nothing is produced.
 */
export function buildPreview(confirmed: ConfirmedMapping): PreviewResult {
  const { table, file } = confirmed
  if (!table.canProceed) throw new Error('Mapping is invalid and cannot be previewed')
  if (table.fields.some(f => f.mapping.status === 'unsupported')) {
    throw new Error('Mappings with unsupported fields cannot be previewed')
  }
  if (table.hasMonetaryFields && !table.confirmation) {
    throw new Error('Monetary denomination is not confirmed')
  }
  const mappings = table.fields.map(f => f.mapping)
  // Only the trusted bundled synthetic dataset has a verified currency (fictional USD). Anything
  // else is shown without a symbol; the integer values are identical either way.
  const currency = isVerifiedSyntheticTable(confirmed) ? DEFAULT_CURRENCY : SYMBOL_FREE_CURRENCY
  const rows: PreviewRow[] = []
  let deletedExcluded = 0

  for (const record of file.records) {
    if (record.isDeleted) {
      deletedExcluded++
      continue
    }
    const sourceValues: Record<string, string> = {}
    const transformedValues: Record<string, PreviewCell> = {}
    for (const mapping of mappings) {
      sourceValues[mapping.legacyField.name] = (
        record.rawValues[mapping.legacyField.name] ?? ''
      ).trim()
      transformedValues[mapping.modernName] = transformCell(record, mapping, currency)
    }
    rows.push({
      id: record.index,
      sourceValues,
      transformedValues,
      hasNullTransformation: Object.values(transformedValues).some(c => c.nullFromValue)
    })
  }
  return { rows, deletedExcluded }
}

export function filterNullTransformations(rows: PreviewRow[]): PreviewRow[] {
  return rows.filter(r => r.hasNullTransformation)
}

export function paginate<T>(
  records: T[],
  page: number,
  pageSize: number = PREVIEW_PAGE_SIZE
): PaginatedRows<T> {
  const size = Math.min(Math.max(1, Math.floor(pageSize)), PREVIEW_PAGE_SIZE)
  const totalPages = Math.max(1, Math.ceil(records.length / size))
  const currentPage = Math.min(Math.max(1, Math.floor(page) || 1), totalPages)
  const start = (currentPage - 1) * size
  return {
    currentPage,
    totalPages,
    pageSize: size,
    totalRecords: records.length,
    records: records.slice(start, start + size)
  }
}
