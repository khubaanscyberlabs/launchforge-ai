/**
 * 06B-07-40 (R2): currency identity is separate from denomination and minor-unit scale.
 * Only the trusted bundled synthetic dataset gets the fictional USD presentation.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import {
  RECON_TABLES,
  generateReconciliationReport,
  reconcile,
  resolveCurrencyIdentity
} from './reconciliation'
import type { ReconciliationInput } from './reconciliation'
import { formatMinorUnits, SYMBOL_FREE_CURRENCY } from './previewTransform'
import { parseSampleFiles } from '@/test/fixtures/parsedSample'
import { confirmFile } from '@/test/fixtures/previewFixtures'
import type { ParsedFile } from '@/types/schema'

let sample: ParsedFile[]
beforeAll(async () => {
  sample = await parseSampleFiles()
})

function input(origins: Partial<Record<string, 'manual-upload'>> = {}): ReconciliationInput {
  const out: ReconciliationInput = {}
  for (const table of RECON_TABLES) {
    const file = sample.find(f => f.fileName === `${table}.dbf`) as ParsedFile
    out[table] =
      origins[table] === 'manual-upload'
        ? confirmFile({ ...file, origin: 'manual-upload' }, 'minor-units')
        : confirmFile({ ...file, origin: 'bundled-synthetic' })
  }
  return out
}

describe('currency identity', () => {
  it('the bundled synthetic dataset keeps the fictional USD presentation', () => {
    const result = reconcile(input())
    const identity = resolveCurrencyIdentity(result.tableAudits)
    expect(identity).toMatchObject({ verified: true, code: 'USD' })
    const report = generateReconciliationReport(result, '2026-01-01T00:00:00.000Z')
    expect(report.currency.code).toBe('USD')
    expect(report.aggregate?.formatted.totalPurchases).toBe('$3,164,842.40')
    expect(report.aggregate?.totalPurchases).toBe(316484240)
  })

  it('uploaded files with the same bytes and a confirmed denomination get no currency code or symbol', () => {
    const result = reconcile(input(Object.fromEntries(RECON_TABLES.map(t => [t, 'manual-upload']))))
    expect(resolveCurrencyIdentity(result.tableAudits)).toMatchObject({
      verified: false,
      code: null
    })
    const report = generateReconciliationReport(result, '2026-01-01T00:00:00.000Z')
    expect(report.currency.code).toBe('UNVERIFIED')
    expect(report.currency.note).toMatch(/currency of this data is unverified/)
    expect(report.aggregate?.formatted.totalPurchases).toBe('3,164,842.40')
    expect(JSON.stringify(report)).not.toContain('$')
    // Currency identity never changes the integer amounts.
    expect(report.aggregate?.totalPurchases).toBe(316484240)
    expect(report.aggregate?.outstandingBalance).toBe(75980717)
  })

  it('a single uploaded file among bundled files makes the whole run unverified', () => {
    const result = reconcile(input({ payments: 'manual-upload' }))
    expect(resolveCurrencyIdentity(result.tableAudits).verified).toBe(false)
  })

  it('an incomplete audit list is never verified', () => {
    const result = reconcile(input())
    expect(resolveCurrencyIdentity([]).verified).toBe(false)
    expect(resolveCurrencyIdentity(result.tableAudits.slice(1)).verified).toBe(false)
  })

  it('symbol-free formatting keeps exact integer scaling for negatives and large values', () => {
    expect(formatMinorUnits(-36220, SYMBOL_FREE_CURRENCY)).toBe('-362.20')
    expect(formatMinorUnits(Number.MAX_SAFE_INTEGER, SYMBOL_FREE_CURRENCY)).toBe(
      '90,071,992,547,409.91'
    )
  })
})
