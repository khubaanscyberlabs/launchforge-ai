import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  CANONICAL_TABLE_ORDER,
  HashUnavailableError,
  TRANSFORMATION_RULES_VERSION,
  canonicalJson,
  computeDatasetIdentity,
  sha256Hex,
  sha256OfText
} from './sourceIdentity'
import { buildApprovedWorkflow, syntheticBytes } from '@/test/fixtures/approvedMigration'
import type { ApprovedWorkflow } from '@/test/fixtures/approvedMigration'
import type { ConfirmedMapping } from '@/types/mapping'
import type { ReconTable } from '@/types/reconciliation'

afterEach(() => vi.unstubAllGlobals())

describe('SHA-256 known test vectors (FIPS 180-2)', () => {
  it.each([
    ['', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
    ['abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
    [
      'abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq',
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1'
    ]
  ])('SHA-256(%j)', async (text, expected) => {
    expect(await sha256OfText(text)).toBe(expected)
  })

  it('hashes exactly the bytes of a Uint8Array view, not its whole buffer', async () => {
    const buffer = new TextEncoder().encode('xxabcxx')
    expect(await sha256Hex(buffer.subarray(2, 5))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    )
    expect(await sha256Hex(new TextEncoder().encode('abc').buffer as ArrayBuffer)).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    )
  })

  it('does not modify the input bytes', async () => {
    const bytes = syntheticBytes().payments
    const before = bytes.slice()
    await sha256Hex(bytes)
    expect(bytes).toEqual(before)
  })

  it('reports Web Crypto unavailability explicitly', async () => {
    vi.stubGlobal('crypto', {})
    await expect(sha256Hex(new Uint8Array([1]))).rejects.toBeInstanceOf(HashUnavailableError)
  })
})

describe('canonical encoding', () => {
  it('is independent of key insertion order and unambiguous', () => {
    expect(canonicalJson({ b: 1, a: [true, null, 'x'] })).toBe(
      canonicalJson({ a: [true, null, 'x'], b: 1 })
    )
    expect(canonicalJson({ a: '1' })).not.toBe(canonicalJson({ a: 1 }))
    expect(canonicalJson(['a,b'])).not.toBe(canonicalJson(['a', 'b']))
  })

  it.each([
    ['undefined', { a: undefined }],
    ['NaN', { a: Number.NaN }],
    ['a float', { a: 1.5 }],
    ['an unsafe integer', { a: Number.MAX_SAFE_INTEGER + 2 }],
    ['a Date', { a: new Date(0) }],
    ['a Map', { a: new Map() }],
    ['a function', { a: () => 1 }]
  ])('rejects %s', (_label, value) => {
    expect(() => canonicalJson(value)).toThrow()
  })
})

describe('deterministic five-file dataset identity', () => {
  let base: ApprovedWorkflow
  beforeAll(async () => {
    base = await buildApprovedWorkflow()
  })
  const mappingsOf = (w: ApprovedWorkflow) =>
    Object.fromEntries(
      CANONICAL_TABLE_ORDER.map(t => [t, w.state.run!.snapshot[t]!.mapping])
    ) as Record<ReconTable, ConfirmedMapping>
  const hashedSources = async (bytes: Record<ReconTable, Uint8Array>) =>
    Promise.all(
      CANONICAL_TABLE_ORDER.map(async table => ({
        table,
        sha256: await sha256Hex(bytes[table]),
        byteLength: bytes[table].byteLength
      }))
    )

  it('is identical across repeated computation and input ordering', async () => {
    const sources = await hashedSources(syntheticBytes())
    const a = await computeDatasetIdentity(sources, mappingsOf(base))
    const b = await computeDatasetIdentity([...sources].reverse(), mappingsOf(base))
    expect(a).toEqual(b)
    expect(a.importIdentity).toMatch(/^lf-import-v1:[0-9a-f]{64}$/)
    expect(a.files.map(f => f.table)).toEqual([
      'products',
      'suppliers',
      'purchases',
      'payments',
      'supplier_credits'
    ])
    expect(a.transformationRulesVersion).toBe(TRANSFORMATION_RULES_VERSION)
  })

  it('is identical for an independently rebuilt workflow with the same bytes and mappings', async () => {
    const again = await buildApprovedWorkflow()
    const sources = await hashedSources(syntheticBytes())
    expect(await computeDatasetIdentity(sources, mappingsOf(again))).toEqual(
      await computeDatasetIdentity(sources, mappingsOf(base))
    )
  })

  it('changes when any source byte changes, even with the same filename', async () => {
    const bytes = syntheticBytes()
    const original = await computeDatasetIdentity(await hashedSources(bytes), mappingsOf(base))
    const changed = { ...bytes, payments: bytes.payments.slice() }
    changed.payments[changed.payments.length - 2] ^= 0x01
    const mutated = await computeDatasetIdentity(await hashedSources(changed), mappingsOf(base))
    expect(mutated.files.find(f => f.table === 'payments')!.sha256).not.toBe(
      original.files.find(f => f.table === 'payments')!.sha256
    )
    expect(mutated.files.find(f => f.table === 'products')!.sha256).toBe(
      original.files.find(f => f.table === 'products')!.sha256
    )
    expect(mutated.sourceManifestHash).not.toBe(original.sourceManifestHash)
    expect(mutated.importIdentity).not.toBe(original.importIdentity)
    expect(mutated.mappingIdentity).toBe(original.mappingIdentity)
  })

  it('changes when a mapping decision changes, with identical bytes', async () => {
    const edited = await buildApprovedWorkflow({
      edits: { suppliers: { CITY: { modernName: 'town' } } }
    })
    const sources = await hashedSources(syntheticBytes())
    const a = await computeDatasetIdentity(sources, mappingsOf(base))
    const b = await computeDatasetIdentity(sources, mappingsOf(edited))
    expect(b.sourceManifestHash).toBe(a.sourceManifestHash)
    expect(b.mappingIdentity).not.toBe(a.mappingIdentity)
    expect(b.importIdentity).not.toBe(a.importIdentity)
  })

  it('changes when the transformation-rule version changes', async () => {
    const sources = await hashedSources(syntheticBytes())
    const a = await computeDatasetIdentity(sources, mappingsOf(base))
    const b = await computeDatasetIdentity(sources, mappingsOf(base), 'lf-transform-v2')
    expect(b.importIdentity).not.toBe(a.importIdentity)
  })

  it('rejects incomplete, duplicated or malformed manifests', async () => {
    const sources = await hashedSources(syntheticBytes())
    await expect(computeDatasetIdentity(sources.slice(1), mappingsOf(base))).rejects.toThrow(
      /Exactly one source/
    )
    await expect(
      computeDatasetIdentity([...sources, sources[0]], mappingsOf(base))
    ).rejects.toThrow()
    await expect(
      computeDatasetIdentity(
        [{ ...sources[0], sha256: 'abc' }, ...sources.slice(1)],
        mappingsOf(base)
      )
    ).rejects.toThrow(/Invalid SHA-256/)
  })
})

describe('canonical JSON hardening (06B-02-FIX-01 B)', () => {
  it('encodes "__proto__" as an ordinary key instead of dropping it', () => {
    const parsed = JSON.parse('{"__proto__":{"x":1},"b":2}')
    expect(Object.keys(parsed)).toContain('__proto__')
    expect(canonicalJson(parsed)).toBe('{"__proto__":{"x":1},"b":2}')
    expect(canonicalJson(parsed)).not.toBe(canonicalJson({ b: 2 }))
  })

  it('encodes "constructor" and "prototype" keys in sorted position', () => {
    const parsed = JSON.parse('{"prototype":"p","constructor":"c","a":1,"__proto__":null}')
    expect(canonicalJson(parsed)).toBe('{"__proto__":null,"a":1,"constructor":"c","prototype":"p"}')
  })

  it('has no prototype side effects', () => {
    const parsed = JSON.parse(
      '{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}}}'
    )
    canonicalJson(parsed)
    canonicalJson({ nested: [parsed] })
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
    expect(Object.prototype).not.toHaveProperty('polluted')
    expect(Object.getPrototypeOf(parsed)).toBe(Object.prototype)
  })

  it('accepts null-prototype objects and keeps sorting by UTF-16 code unit', () => {
    const o = Object.create(null) as Record<string, unknown>
    o.b = 1
    o.__proto__ = 'own'
    o.B = 2
    o._ = 3
    o['10'] = 4
    o['9'] = 5
    expect(canonicalJson(o)).toBe('{"10":4,"9":5,"B":2,"_":3,"__proto__":"own","b":1}')
  })

  it('rejects accessor properties without invoking them, and ignores nothing silently', () => {
    let invoked = false
    const o = {}
    Object.defineProperty(o, 'secret', { enumerable: true, get: () => ((invoked = true), 1) })
    expect(() => canonicalJson(o)).toThrow(/accessor/)
    expect(invoked).toBe(false)
    expect(() => canonicalJson(Object.create({ inherited: 1 }))).toThrow(/unsupported/)
  })

  it('matches the previous encoding for ordinary data (no integer-like keys)', () => {
    const value = {
      version: 'v',
      files: [{ table: 't', sha256: 'a'.repeat(64), byteLength: 12 }],
      flag: true,
      none: null
    }
    const sortedPlain = (v: unknown): unknown =>
      Array.isArray(v)
        ? v.map(sortedPlain)
        : v && typeof v === 'object'
          ? Object.fromEntries(
              Object.keys(v)
                .sort()
                .map(k => [k, sortedPlain((v as Record<string, unknown>)[k])])
            )
          : v
    expect(canonicalJson(value)).toBe(JSON.stringify(sortedPlain(value)))
  })

  it('keeps the exact identity of the synthetic dataset recorded before this change', async () => {
    const w = await buildApprovedWorkflow()
    const bytes = syntheticBytes()
    const sources = await Promise.all(
      CANONICAL_TABLE_ORDER.map(async table => ({
        table,
        sha256: await sha256Hex(bytes[table]),
        byteLength: bytes[table].byteLength
      }))
    )
    const mappings = Object.fromEntries(
      CANONICAL_TABLE_ORDER.map(t => [t, w.state.run!.snapshot[t]!.mapping])
    ) as Record<ReconTable, ConfirmedMapping>
    const identity = await computeDatasetIdentity(sources, mappings)
    expect(identity.importIdentity).toBe(
      'lf-import-v1:5c266fdd6795655c51a7bd624b7280e1b757ea4ce0677d5a823e1c3de6b26859'
    )
    expect(identity.sourceManifestHash).toBe(
      '99107d7cc70ce41795add383062151452d83a3c25387b3e91f2dfeebec23b79f'
    )
    expect(identity.mappingIdentity).toBe(
      'cdf690fd69f26ff3e5af4e08d6ccb21a90eab2db7f68bbfede81ce51d0998c2b'
    )
  })
})
