/**
 * 06B-07-40 (R5): invariant checks with fast-check (already a dev dependency, previously unused).
 * Seeds are fixed, so every run generates the same cases and a failure reproduces exactly.
 * Each property states an invariant that example-based tests only sample at a few points.
 */
import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { RECON_TABLES, reconcile } from './reconciliation'
import type { ReconciliationInput } from './reconciliation'
import { SYMBOL_FREE_CURRENCY, convertMajorToMinor, formatMinorUnits } from './previewTransform'
import { APPROVAL_PHRASE, validateConfirmationPhrase } from './approvalGate'
import { computeDatasetIdentity } from './storage/sourceIdentity'
import { confirmFile, fd, makeFile } from '@/test/fixtures/previewFixtures'
import type { RawRow } from '@/test/fixtures/previewFixtures'
import type { ReconTable } from '@/types/reconciliation'
import type { ConfirmedMapping } from '@/types/mapping'

const SEED = 20260628
const run = (runs: number) => ({ seed: SEED, numRuns: runs })
const MAX = Number.MAX_SAFE_INTEGER

describe('exact integer money handling', () => {
  it('formatting never changes the integer: digits and sign of the output equal the input', () => {
    fc.assert(
      fc.property(fc.integer({ min: -MAX, max: MAX }), n => {
        const text = formatMinorUnits(n, SYMBOL_FREE_CURRENCY)
        expect(text).toMatch(/^-?\d{1,3}(,\d{3})*\.\d{2}$/)
        const digits = BigInt(text.replace(/[^\d]/g, ''))
        expect(digits).toBe(BigInt(n < 0 ? -n : n))
        expect(text.startsWith('-')).toBe(n < 0)
      }),
      run(300)
    )
  })

  it('major-to-minor conversion is an exact decimal shift for every representable amount', () => {
    fc.assert(
      fc.property(fc.bigInt({ min: -BigInt(MAX), max: BigInt(MAX) }), cents => {
        const abs = cents < 0n ? -cents : cents
        const major = `${cents < 0n ? '-' : ''}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`
        expect(convertMajorToMinor(major)).toEqual({ ok: true, value: cents.toString() })
      }),
      run(300)
    )
  })

  it('major-to-minor conversion rejects any amount that would lose precision', () => {
    fc.assert(
      fc.property(
        fc.nat({ max: 1_000_000 }),
        fc.nat({ max: 99 }),
        fc.integer({ min: 1, max: 9 }),
        (whole, cents, extra) => {
          const text = `${whole}.${cents.toString().padStart(2, '0')}${extra}`
          expect(convertMajorToMinor(text).ok).toBe(false)
        }
      ),
      run(200)
    )
  })
})

describe('approval authorization', () => {
  it('only the exact phrase is accepted; any case change or padding is rejected', () => {
    fc.assert(
      fc.property(
        fc.array(fc.boolean(), {
          minLength: APPROVAL_PHRASE.length,
          maxLength: APPROVAL_PHRASE.length
        }),
        fc.constantFrom('', ' ', '\t', '\u00a0', '\n'),
        fc.constantFrom('', ' ', '\t', '\u00a0', '\n'),
        (flips, lead, trail) => {
          const toggled = [...APPROVAL_PHRASE]
            .map((c, i) =>
              flips[i] ? (c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase()) : c
            )
            .join('')
          const candidate = `${lead}${toggled}${trail}`
          expect(validateConfirmationPhrase(candidate)).toBe(candidate === APPROVAL_PHRASE)
        }
      ),
      run(300)
    )
    expect(validateConfirmationPhrase(APPROVAL_PHRASE)).toBe(true)
  })

  it('arbitrary strings are accepted only when identical to the phrase', () => {
    fc.assert(
      fc.property(fc.string(), s => validateConfirmationPhrase(s) === (s === APPROVAL_PHRASE)),
      run(300)
    )
  })
})

// ---------------------------------------------------------------------------------------------
// Financial conservation over generated ledgers
// ---------------------------------------------------------------------------------------------

const FIELDS: Record<ReconTable, ReturnType<typeof fd>[]> = {
  suppliers: [fd('SUPP_ID', 'C', 8), fd('SUPP_NAME', 'C', 20)],
  products: [fd('PROD_ID', 'C', 8), fd('SUPP_ID', 'C', 8), fd('QTY_ONHAND', 'N', 8)],
  purchases: [
    fd('PURCH_ID', 'C', 8),
    fd('SUPP_ID', 'C', 8),
    fd('PROD_ID', 'C', 8),
    fd('QTY', 'N', 6),
    fd('UNIT_COST', 'N', 18),
    fd('TOTAL_AMT', 'N', 18)
  ],
  payments: [
    fd('PAY_ID', 'C', 8),
    fd('SUPP_ID', 'C', 8),
    fd('PURCH_ID', 'C', 8),
    fd('PAY_AMT', 'N', 18)
  ],
  supplier_credits: [
    fd('CREDIT_ID', 'C', 8),
    fd('SUPP_ID', 'C', 8),
    fd('PURCH_ID', 'C', 8),
    fd('CRED_AMT', 'N', 18)
  ]
}

interface Ledger {
  supplierCount: number
  purchases: { s: number; amount: number }[]
  payments: { s: number; p: number; amount: number }[]
  credits: { s: number; p: number; amount: number }[]
}

const amount = fc.integer({ min: 0, max: 5_000_000_000 })
const ledger: fc.Arbitrary<Ledger> = fc
  .record({
    supplierCount: fc.integer({ min: 1, max: 5 }),
    purchases: fc.array(fc.record({ s: fc.nat(4), amount }), { minLength: 1, maxLength: 8 })
  })
  .chain(base =>
    fc.record({
      supplierCount: fc.constant(base.supplierCount),
      purchases: fc.constant(base.purchases),
      payments: fc.array(
        fc.record({ s: fc.nat(4), p: fc.nat(base.purchases.length - 1), amount }),
        { maxLength: 8 }
      ),
      credits: fc.array(fc.record({ s: fc.nat(4), p: fc.nat(base.purchases.length - 1), amount }), {
        maxLength: 8
      })
    })
  )

function reconcileLedger(l: Ledger) {
  const sid = (i: number) => `S${(i % l.supplierCount) + 1}`
  const rows: Record<ReconTable, RawRow[]> = {
    suppliers: Array.from({ length: l.supplierCount }, (_, i) => ({
      raw: { SUPP_ID: `S${i + 1}`, SUPP_NAME: `Fictional ${i + 1}` }
    })),
    products: [{ raw: { PROD_ID: 'P1', SUPP_ID: 'S1', QTY_ONHAND: '1' } }],
    purchases: l.purchases.map((p, i) => ({
      raw: {
        PURCH_ID: `PU${i}`,
        SUPP_ID: sid(p.s),
        PROD_ID: 'P1',
        QTY: '1',
        UNIT_COST: String(p.amount),
        TOTAL_AMT: String(p.amount)
      }
    })),
    payments: l.payments.map((p, i) => ({
      raw: {
        PAY_ID: `PY${i}`,
        SUPP_ID: sid(p.s),
        PURCH_ID: `PU${p.p}`,
        PAY_AMT: String(p.amount)
      }
    })),
    supplier_credits: l.credits.map((c, i) => ({
      raw: {
        CREDIT_ID: `CR${i}`,
        SUPP_ID: sid(c.s),
        PURCH_ID: `PU${c.p}`,
        CRED_AMT: String(c.amount)
      }
    }))
  }
  const input: ReconciliationInput = {}
  for (const t of RECON_TABLES)
    input[t] = confirmFile(makeFile(`${t}.dbf`, FIELDS[t], rows[t]), 'minor-units')
  return { result: reconcile(input), sid }
}

describe('financial conservation', () => {
  it('totals equal independent BigInt sums and supplier balances add up to the outstanding figure', () => {
    fc.assert(
      fc.property(ledger, l => {
        const { result, sid } = reconcileLedger(l)
        expect(result.blockers).toEqual([])
        const sum = (xs: { amount: number }[]) => xs.reduce((n, x) => n + BigInt(x.amount), 0n)
        const P = sum(l.purchases)
        const Y = sum(l.payments)
        const C = sum(l.credits)
        expect(result.aggregate).not.toBeNull()
        const agg = result.aggregate!
        expect(BigInt(agg.totalPurchases!)).toBe(P)
        expect(BigInt(agg.totalPayments!)).toBe(Y)
        expect(BigInt(agg.totalCredits!)).toBe(C)
        expect(BigInt(agg.outstandingBalance!)).toBe(P - Y - C)
        expect(agg.unattributedNet).toBe(0)
        expect(result.invariantHolds).toBe(true)
        // Per-supplier independent arithmetic.
        for (const s of result.suppliers) {
          const mine = (xs: { s: number; amount: number }[]) =>
            sum(xs.filter(x => sid(x.s) === s.supplierId))
          expect(BigInt(s.outstandingBalance!)).toBe(
            mine(l.purchases) - mine(l.payments) - mine(l.credits)
          )
        }
        const balances = result.suppliers.reduce((n, s) => n + BigInt(s.outstandingBalance!), 0n)
        expect(balances).toBe(P - Y - C)
      }),
      run(60)
    )
  })

  it('records and settlement counts conserve the purchase count', () => {
    fc.assert(
      fc.property(ledger, l => {
        const { result } = reconcileLedger(l)
        const s = result.settlement
        expect(s).not.toBeNull()
        expect(s!.fullySettled + s!.partiallySettled + s!.unpaid + s!.overSettled).toBe(
          l.purchases.length
        )
      }),
      run(60)
    )
  })
})

// ---------------------------------------------------------------------------------------------
// Import identity
// ---------------------------------------------------------------------------------------------

const digest = fc.string({
  unit: fc.constantFrom(...'0123456789abcdef'.split('')),
  minLength: 64,
  maxLength: 64
})
const sourceSet = fc.record({
  digests: fc.array(digest, { minLength: 5, maxLength: 5 }),
  sizes: fc.array(fc.integer({ min: 1, max: 50_000_000 }), { minLength: 5, maxLength: 5 })
})
const mappings = Object.fromEntries(
  RECON_TABLES.map(t => [t, confirmFile(makeFile(`${t}.dbf`, FIELDS[t], []), 'minor-units')])
) as Record<ReconTable, ConfirmedMapping>

describe('duplicate import identity', () => {
  const toSources = (s: { digests: string[]; sizes: number[] }) =>
    RECON_TABLES.map((table, i) => ({ table, sha256: s.digests[i], byteLength: s.sizes[i] }))

  it('is stable for identical content regardless of the order sources are supplied in', async () => {
    await fc.assert(
      fc.asyncProperty(sourceSet, fc.nat(4), async (s, rotate) => {
        const sources = toSources(s)
        const rotated = [...sources.slice(rotate), ...sources.slice(0, rotate)]
        const a = await computeDatasetIdentity(sources, mappings)
        const b = await computeDatasetIdentity(rotated, mappings)
        const c = await computeDatasetIdentity(sources, mappings)
        expect(b.importIdentity).toBe(a.importIdentity)
        expect(c.importIdentity).toBe(a.importIdentity)
        expect(a.importIdentity).toMatch(/^lf-import-v1:[0-9a-f]{64}$/)
      }),
      run(40)
    )
  })

  it('changes when any single source file digest or length changes', async () => {
    await fc.assert(
      fc.asyncProperty(sourceSet, fc.nat(4), digest, async (s, which, other) => {
        fc.pre(other !== s.digests[which])
        const base = await computeDatasetIdentity(toSources(s), mappings)
        const digests = [...s.digests]
        digests[which] = other
        const changed = await computeDatasetIdentity(toSources({ ...s, digests }), mappings)
        expect(changed.importIdentity).not.toBe(base.importIdentity)
        const sizes = [...s.sizes]
        sizes[which] += 1
        const resized = await computeDatasetIdentity(toSources({ ...s, sizes }), mappings)
        expect(resized.importIdentity).not.toBe(base.importIdentity)
      }),
      run(40)
    )
  })
})
