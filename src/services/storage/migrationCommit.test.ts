import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { openDemoStore } from './demoStoreSchema'
import {
  buildAtomicMigrationRequest,
  commitPreparedMigration,
  createIndexedDbMigrationAdapter,
  estimateStorageQuota,
  getImportRun,
  listImportRegistry,
  prepareAtomicMigration,
  readImportRecords,
  sourceBytesMismatch,
  verifyCommittedImport
} from './migrationCommit'
import type { PreparedMigration } from './migrationCommit'
import { sha256Hex } from './sourceIdentity'
import { generateSyntheticDataset } from '../syntheticData'
import { buildApprovedWorkflow } from '@/test/fixtures/approvedMigration'
import type { ApprovedWorkflow } from '@/test/fixtures/approvedMigration'
import type { AtomicMigrationRequest } from '@/types/approval'
import type { BusinessStore } from '@/types/storage'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const STORES: BusinessStore[] = [
  'products',
  'suppliers',
  'purchases',
  'purchaseLines',
  'payments',
  'credits'
]
const EXPECTED_COUNTS = {
  products: 60,
  suppliers: 24,
  purchases: 120,
  purchaseLines: 0,
  payments: 120,
  credits: 23
}

let base: ApprovedWorkflow
beforeAll(async () => {
  base = await buildApprovedWorkflow()
})

async function prepare(request: AtomicMigrationRequest = base.request): Promise<PreparedMigration> {
  const result = await prepareAtomicMigration(request)
  if (!result.ok) throw new Error(`${result.code}: ${result.reasons.join(' ')}`)
  return result.prepared
}
async function openDb(factory: IDBFactory) {
  const r = await openDemoStore({ factory })
  if (!r.ok) throw new Error(r.message)
  return r.db
}
async function storeCounts(factory: IDBFactory) {
  const db = await openDb(factory)
  const counts: Record<string, number> = {}
  for (const s of [...STORES, 'importRegistry', 'importRuns'] as const) {
    counts[s] = await new Promise<number>(resolve => {
      const tx = db.transaction(s, 'readonly')
      const req = tx.objectStore(s).count()
      tx.oncomplete = () => resolve(req.result)
    })
  }
  db.close()
  return counts
}
const allEmpty = (counts: Record<string, number>) => Object.values(counts).every(n => n === 0)
const sum = (rows: Record<string, unknown>[], f: string) =>
  rows.reduce((n, r) => n + BigInt(r[f] as number), 0n)

describe('preparation', () => {
  it('derives counts, exact totals, source hashes and identity from the approved snapshot', async () => {
    const p = await prepare()
    const d = generateSyntheticDataset()
    expect(p.expected.counts).toEqual(EXPECTED_COUNTS)
    expect(BigInt(p.expected.totals.totalPurchases)).toBe(sum(d.purchases, 'TOTAL_AMT'))
    expect(BigInt(p.expected.totals.totalPayments)).toBe(sum(d.payments, 'PAY_AMT'))
    expect(BigInt(p.expected.totals.totalCredits)).toBe(sum(d.supplier_credits, 'CRED_AMT'))
    expect(p.expected.totals).toEqual({
      totalPurchases: base.state.run!.result.aggregate!.totalPurchases,
      totalPayments: base.state.run!.result.aggregate!.totalPayments,
      totalCredits: base.state.run!.result.aggregate!.totalCredits,
      outstandingBalance: base.state.run!.result.aggregate!.outstandingBalance
    })
    for (const f of p.run.sources) {
      expect(f.sha256).toBe(await sha256Hex(base.sources[f.table].bytes))
      expect(f).toMatchObject({
        origin: 'bundled-synthetic',
        denomination: 'minor-units',
        denominationSource: 'synthetic-schema-match'
      })
    }
    expect(p.records.purchaseLines).toEqual([]) // the source schema has no line table; none are invented
    expect(p.run.reconciliationReport.timestamp).toBe(base.request.committedAt)
    expect(p.run.reconciliationReport.status).toBe('passed-with-warnings')
    expect(p.registry).toMatchObject({
      outcome: 'success',
      recordCount: 347,
      importRunId: `${p.identity.importIdentity}/run`
    })
  })

  it('is deterministic for the same request', async () => {
    expect(await prepare()).toEqual(await prepare())
  })

  it('does not mutate source bytes or parsed sources', async () => {
    const bytesBefore = Object.fromEntries(
      Object.entries(base.sources).map(([t, s]) => [t, (s.bytes as Uint8Array).slice()])
    )
    const filesBefore = JSON.stringify(base.files.map(f => f.records))
    await prepare()
    for (const [t, s] of Object.entries(base.sources)) expect(s.bytes).toEqual(bytesBefore[t])
    expect(JSON.stringify(base.files.map(f => f.records))).toBe(filesBefore)
  })
})

describe('successful atomic multi-store commit', () => {
  it('writes every record, the run and the registry entry, and reports success after completion', async () => {
    const factory = new IDBFactory()
    const result = await createIndexedDbMigrationAdapter({ factory }).commit(base.request)
    expect(result).toMatchObject({
      ok: true,
      outcome: 'committed',
      recordCounts: {
        products: 60,
        suppliers: 24,
        purchases: 120,
        payments: 120,
        supplier_credits: 23
      }
    })
    const counts = await storeCounts(factory)
    expect(counts).toEqual({ ...EXPECTED_COUNTS, importRegistry: 1, importRuns: 1 })
  })

  it('persists exact integer minor-unit amounts and survives reopening', async () => {
    const factory = new IDBFactory()
    const p = await prepare()
    await createIndexedDbMigrationAdapter({ factory }).commit(base.request)
    const db = await openDb(factory) // a fresh connection, as after a browser restart
    const d = generateSyntheticDataset()
    const payments = await readImportRecords(db, 'payments', p.identity.importIdentity)
    expect(payments).toHaveLength(120)
    for (const row of payments) {
      const source = d.payments.find(x => x.PAY_ID === row.sourceKey)!
      expect(row.fields.payAmt).toBe(source.PAY_AMT)
      expect(Number.isSafeInteger(row.fields.payAmt)).toBe(true)
      expect(row.minorUnitFields).toEqual(['payAmt'])
      expect(row.supplierKey).toBe(source.SUPP_ID)
      expect(row.purchaseKey).toBe(source.PURCH_ID)
    }
    const purchases = await readImportRecords(db, 'purchases', p.identity.importIdentity)
    expect(
      sum(
        purchases.map(r => r.fields),
        'totalAmt'
      )
    ).toBe(sum(d.purchases, 'TOTAL_AMT'))
    const credits = await readImportRecords(db, 'credits', p.identity.importIdentity)
    expect(credits.find(c => c.sourceKey === 'CRD00001')!.fields.creditId).toBe('CRD00001') // identifier stays a string
    const registry = await listImportRegistry(db)
    expect(registry).toEqual([p.registry])
    const run = await getImportRun(db, p.registry.importRunId)
    expect(run!.totals).toEqual(p.expected.totals)
    expect(run!.reconciliationReport.aggregate!.totalPurchases).toBe(
      p.expected.totals.totalPurchases
    )
    expect(run!.mappings.supplier_credits.find(m => m.legacyName === 'CREDIT_ID')!.role).toBe(
      'identifier'
    )
    expect((await verifyCommittedImport(db, p)).ok).toBe(true)
    db.close()
  })
})

describe('duplicates and idempotency', () => {
  it('a repeated submission is an idempotent no-op that writes nothing', async () => {
    const factory = new IDBFactory()
    const adapter = createIndexedDbMigrationAdapter({ factory })
    expect((await adapter.commit(base.request)).ok).toBe(true)
    const again = await adapter.commit(base.request)
    expect(again).toMatchObject({ ok: true, outcome: 'duplicate' })
    expect(await storeCounts(factory)).toEqual({
      ...EXPECTED_COUNTS,
      importRegistry: 1,
      importRuns: 1
    })
  })

  it('stays a no-op after a refresh: new adapter, new connection, later timestamp', async () => {
    const factory = new IDBFactory()
    await createIndexedDbMigrationAdapter({ factory }).commit(base.request)
    const later = await buildApprovedWorkflow({ committedAt: '2026-06-01T00:00:00.000Z' })
    const result = await createIndexedDbMigrationAdapter({ factory }).commit(later.request)
    expect(result).toMatchObject({ ok: true, outcome: 'duplicate' })
    const db = await openDb(factory)
    const [entry] = await listImportRegistry(db)
    expect(entry.committedAt).toBe(base.request.committedAt) // the original entry is not overwritten
    db.close()
  })

  it('concurrent identical attempts commit exactly once', async () => {
    const factory = new IDBFactory()
    const adapter = createIndexedDbMigrationAdapter({ factory })
    const results = await Promise.all([
      adapter.commit(base.request),
      adapter.commit(base.request),
      adapter.commit(base.request)
    ])
    const outcomes = results.map(r => (r.ok ? r.outcome : r.code)).sort()
    expect(outcomes).toEqual(['committed', 'duplicate', 'duplicate'])
    expect(await storeCounts(factory)).toEqual({
      ...EXPECTED_COUNTS,
      importRegistry: 1,
      importRuns: 1
    })
  })

  it('different source bytes with the same filenames form a distinct import', async () => {
    const factory = new IDBFactory()
    await createIndexedDbMigrationAdapter({ factory }).commit(base.request)
    // Same records, different header update day in suppliers.dbf (byte 3).
    const changed = await buildApprovedWorkflow({
      mutateBytes: (table, bytes) => {
        if (table === 'suppliers') bytes[3] = bytes[3] === 2 ? 3 : 2
        return bytes
      }
    })
    const result = await createIndexedDbMigrationAdapter({ factory }).commit(changed.request)
    expect(result).toMatchObject({ ok: true, outcome: 'committed' })
    const db = await openDb(factory)
    const registry = await listImportRegistry(db)
    expect(registry).toHaveLength(2)
    expect(new Set(registry.map(r => r.sourceManifestHash)).size).toBe(2)
    expect(registry[0].mappingIdentity).toBe(registry[1].mappingIdentity)
    for (const entry of registry)
      expect(await readImportRecords(db, 'suppliers', entry.importIdentity)).toHaveLength(24)
    db.close()
  })

  it('identical source bytes with a different mapping form a distinct import', async () => {
    const factory = new IDBFactory()
    const first = await prepare()
    await createIndexedDbMigrationAdapter({ factory }).commit(base.request)
    const edited = await buildApprovedWorkflow({
      edits: { suppliers: { CITY: { modernName: 'town' } } }
    })
    const result = await createIndexedDbMigrationAdapter({ factory }).commit(edited.request)
    expect(result).toMatchObject({ ok: true, outcome: 'committed' })
    const db = await openDb(factory)
    const registry = await listImportRegistry(db)
    expect(registry).toHaveLength(2)
    expect(registry[0].sourceManifestHash).toBe(registry[1].sourceManifestHash)
    expect(registry[0].mappingIdentity).not.toBe(registry[1].mappingIdentity)
    const second = registry.find(r => r.importIdentity !== first.identity.importIdentity)!
    const suppliers = await readImportRecords(db, 'suppliers', second.importIdentity)
    expect(suppliers[0].fields).toHaveProperty('town')
    const originals = await readImportRecords(db, 'suppliers', first.identity.importIdentity)
    expect(originals[0].fields).toHaveProperty('city') // the earlier import is untouched
    db.close()
  })

  it('enforces the unique registry key at the storage level', async () => {
    const factory = new IDBFactory()
    const p = await prepare()
    const db = await openDb(factory)
    expect((await commitPreparedMigration(db, p)).status).toBe('committed')
    const error = await new Promise<string>(resolve => {
      const tx = db.transaction('importRegistry', 'readwrite')
      tx.objectStore('importRegistry').add({ ...p.registry })
      tx.onabort = () => resolve(tx.error?.name ?? '')
      tx.oncomplete = () => resolve('completed')
    })
    expect(error).toBe('ConstraintError')
    db.close()
  })

  it('refuses a conflicting registry entry under the same key and writes nothing', async () => {
    const factory = new IDBFactory()
    const p = await prepare()
    const db = await openDb(factory)
    await new Promise<void>(resolve => {
      const tx = db.transaction('importRegistry', 'readwrite')
      tx.objectStore('importRegistry').add({ ...p.registry, sourceManifestHash: 'something-else' })
      tx.oncomplete = () => resolve()
    })
    const outcome = await commitPreparedMigration(db, p)
    expect(outcome).toMatchObject({ status: 'failed', code: 'registry-conflict' })
    db.close()
    const counts = await storeCounts(factory)
    expect(counts.importRegistry).toBe(1)
    expect(STORES.every(s => counts[s] === 0)).toBe(true)
  })
})

describe('failure and rollback', () => {
  it('rolls back everything when a write fails midway (forced error after 50 payments)', async () => {
    const factory = new IDBFactory()
    const result = await createIndexedDbMigrationAdapter({
      factory,
      hooks: {
        beforeAdd: (store, index) => {
          if (store === 'payments' && index === 50) throw new Error('injected failure')
        }
      }
    }).commit(base.request)
    expect(result).toMatchObject({ ok: false, code: 'aborted' })
    expect(result.ok ? '' : result.error).toMatch(/Nothing was written/)
    expect(allEmpty(await storeCounts(factory))).toBe(true)
  })

  it('reports a forced transaction abort accurately', async () => {
    const factory = new IDBFactory()
    const result = await createIndexedDbMigrationAdapter({
      factory,
      hooks: {
        beforeAdd: store => {
          if (store === 'credits') throw new DOMException('abort', 'AbortError')
        }
      }
    }).commit(base.request)
    expect(result).toMatchObject({ ok: false, code: 'aborted' })
    expect(allEmpty(await storeCounts(factory))).toBe(true)
  })

  it('handles QuotaExceededError with a full rollback', async () => {
    const factory = new IDBFactory()
    const result = await createIndexedDbMigrationAdapter({
      factory,
      hooks: {
        beforeAdd: (store, index) => {
          if (store === 'products' && index === 10)
            throw new DOMException('quota', 'QuotaExceededError')
        }
      }
    }).commit(base.request)
    expect(result).toMatchObject({ ok: false, code: 'quota-exceeded' })
    expect(result.ok ? '' : result.error).toMatch(/quota was exceeded.*nothing was written/i)
    expect(allEmpty(await storeCounts(factory))).toBe(true)
  })

  it('rolls back on a real ConstraintError raised by IndexedDB in the last store', async () => {
    const factory = new IDBFactory()
    const p = await prepare()
    const broken: PreparedMigration = {
      ...p,
      records: { ...p.records, credits: [...p.records.credits, { ...p.records.credits[0] }] }
    }
    const db = await openDb(factory)
    expect(await commitPreparedMigration(db, broken)).toMatchObject({
      status: 'failed',
      code: 'constraint'
    })
    db.close()
    expect(allEmpty(await storeCounts(factory))).toBe(true)
    // A clean retry afterwards commits normally.
    expect(await createIndexedDbMigrationAdapter({ factory }).commit(base.request)).toMatchObject({
      ok: true,
      outcome: 'committed'
    })
  })

  it('reports an interrupted operation when the database is closed', async () => {
    const factory = new IDBFactory()
    const p = await prepare()
    const db = await openDb(factory)
    db.close()
    expect(await commitPreparedMigration(db, p)).toMatchObject({
      status: 'failed',
      code: 'interrupted'
    })
  })

  it('reports IndexedDB unavailability after a valid preparation', async () => {
    expect(
      await createIndexedDbMigrationAdapter({ factory: null }).commit(base.request)
    ).toMatchObject({
      ok: false,
      code: 'indexeddb-unavailable'
    })
  })

  it('never reports success for a failed commit (no committed outcome is returned)', async () => {
    const factory = new IDBFactory()
    const results = await Promise.all(
      [
        'products',
        'suppliers',
        'purchases',
        'payments',
        'credits',
        'importRuns',
        'importRegistry'
      ].map(target =>
        createIndexedDbMigrationAdapter({
          factory,
          name: `fail-${target}`,
          hooks: {
            beforeAdd: store => {
              if (store === target) throw new Error('x')
            }
          }
        }).commit(base.request)
      )
    )
    expect(results.every(r => !r.ok)).toBe(true)
  })
})

describe('approval boundary', () => {
  const refuses = async (request: AtomicMigrationRequest, code: string) => {
    const factory = new IDBFactory()
    const openSpy = vi.spyOn(factory, 'open')
    const result = await createIndexedDbMigrationAdapter({ factory }).commit(request)
    expect(result).toMatchObject({ ok: false, code })
    expect(openSpy).not.toHaveBeenCalled() // nothing is opened, so nothing can be written
    return result
  }

  it('rejects a request without an explicit approval, even with an approved:true flag', async () => {
    await refuses(
      { ...base.request, approval: null, approved: true } as unknown as AtomicMigrationRequest,
      'not-approved'
    )
  })

  it('rejects an unreviewed run with a forged approval object', async () => {
    const unreviewed = await buildApprovedWorkflow({ review: false })
    const forged = {
      runId: unreviewed.state.run!.id,
      bindingKey: 'forged',
      recordedAt: 'x',
      status: 'approved-not-committed' as const
    }
    await refuses(
      {
        ...unreviewed.request,
        approval: forged,
        tables: base.request.tables,
        report: base.request.report
      },
      'not-approved'
    )
  })

  it('rejects a forged binding key, a different run id and a non-approved status', async () => {
    const a = base.request.approval
    await refuses(
      { ...base.request, approval: { ...a, bindingKey: `${a.bindingKey}x` } },
      'not-approved'
    )
    await refuses({ ...base.request, approval: { ...a, runId: a.runId + 1 } }, 'not-approved')
    await refuses({ ...base.request, runId: base.request.runId + 1 }, 'not-approved')
    await refuses(
      { ...base.request, approval: { ...a, status: 'pending' as never } },
      'not-approved'
    )
  })

  it('rejects a stale context in which a source file was replaced', async () => {
    const files = [...base.files]
    files[1] = { ...files[1] }
    await refuses(
      { ...base.request, context: { files, confirmations: base.confirmations } },
      'not-approved'
    )
  })

  it('refuses to build a request without a current approval', () => {
    expect(() =>
      buildAtomicMigrationRequest(
        null,
        { files: base.files, confirmations: base.confirmations, run: base.state.run },
        base.sources,
        base.request.committedAt
      )
    ).toThrow(/No current explicit approval/)
  })

  it('rejects requests whose tables or report are not the approved snapshot', async () => {
    const tables = [...base.request.tables]
    ;[tables[0], tables[1]] = [
      { ...tables[0], mapping: tables[1].mapping },
      { ...tables[1], mapping: tables[0].mapping }
    ]
    await refuses({ ...base.request, tables }, 'invalid-request')
    await refuses({ ...base.request, tables: base.request.tables.slice(1) }, 'invalid-request')
    await refuses({ ...base.request, committedAt: 'yesterday' }, 'invalid-request')
  })
})

describe('source byte binding', () => {
  it('rejects missing, empty, mislabelled or swapped source bytes', async () => {
    const s = base.sources
    const factory = new IDBFactory()
    const adapter = createIndexedDbMigrationAdapter({ factory })
    const cases = [
      { ...s, payments: undefined },
      { ...s, payments: { fileName: 'payments.dbf', bytes: new Uint8Array(0) } },
      { ...s, payments: { ...s.payments, fileName: 'PAYMENTS.DBF' } },
      { ...s, payments: { fileName: 'payments.dbf', bytes: s.purchases.bytes } }
    ]
    for (const sources of cases) {
      expect(
        await adapter.commit({ ...base.request, sources } as AtomicMigrationRequest)
      ).toMatchObject({ ok: false, code: 'source-mismatch' })
    }
    expect(allEmpty(await storeCounts(factory))).toBe(true)
  })

  it('rejects bytes that differ from the reconciled file by a single record byte', async () => {
    const bytes = (base.sources.suppliers.bytes as Uint8Array).slice()
    bytes[bytes.length - 5] = bytes[bytes.length - 5] === 0x41 ? 0x42 : 0x41
    expect(
      sourceBytesMismatch(
        bytes,
        base.files.find(f => f.fileName === 'suppliers.dbf')!
      )
    ).toMatch(/record/)
    expect(
      sourceBytesMismatch(
        base.sources.suppliers.bytes,
        base.files.find(f => f.fileName === 'suppliers.dbf')!
      )
    ).toBeNull()
    const factory = new IDBFactory()
    const result = await createIndexedDbMigrationAdapter({ factory }).commit({
      ...base.request,
      sources: { ...base.sources, suppliers: { fileName: 'suppliers.dbf', bytes } }
    })
    expect(result).toMatchObject({ ok: false, code: 'source-mismatch' })
  })

  it('refuses when SHA-256 is unavailable instead of inventing an identity', async () => {
    const factory = new IDBFactory()
    const openSpy = vi.spyOn(factory, 'open')
    vi.stubGlobal('crypto', {})
    const result = await createIndexedDbMigrationAdapter({ factory }).commit(base.request)
    expect(result).toMatchObject({ ok: false, code: 'hash-unavailable' })
    expect(openSpy).not.toHaveBeenCalled()
  })
})

describe('boundaries', () => {
  it('makes no network or localStorage calls during prepare, commit and read-back', async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const xhr = vi.fn()
    vi.stubGlobal('XMLHttpRequest', xhr)
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    const getItem = vi.spyOn(Storage.prototype, 'getItem')
    const factory = new IDBFactory()
    await createIndexedDbMigrationAdapter({ factory }).commit(base.request)
    await createIndexedDbMigrationAdapter({ factory }).commit(base.request)
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(xhr).not.toHaveBeenCalled()
    expect(setItem).not.toHaveBeenCalled()
    expect(getItem).not.toHaveBeenCalled()
  })

  it('storage source contains no network, localStorage or timer usage', () => {
    const dir = join(process.cwd(), 'src', 'services', 'storage')
    for (const name of readdirSync(dir).filter(n => !n.includes('.test.'))) {
      const code = readFileSync(join(dir, name), 'utf8')
      expect(code, name).not.toMatch(
        /\bfetch\(|XMLHttpRequest|localStorage|sessionStorage|setTimeout|setInterval|navigator\.sendBeacon|WebSocket/
      )
    }
  })

  // 06B-03 contract: exactly one guarded integration point (App.tsx), no component-level storage
  // access, and a Commit button that is disabled unless the recomputed eligibility allows it.
  it('is connected to the UI only through App.tsx, behind conditional Commit authorization', () => {
    const files: string[] = []
    const walk = (dir: string) => {
      for (const n of readdirSync(dir)) {
        const p = join(dir, n)
        if (statSync(p).isDirectory()) walk(p)
        else if (/\.tsx?$/.test(n) && !n.includes('.test.')) files.push(p)
      }
    }
    walk(join(process.cwd(), 'src', 'components'))
    files.push(join(process.cwd(), 'src', 'main.tsx'))
    for (const f of files) {
      const code = readFileSync(f, 'utf8')
      expect(code, f).not.toMatch(
        /services\/storage|fake-indexeddb|createIndexedDbMigrationAdapter|indexedDB/
      )
    }
    const app = readFileSync(join(process.cwd(), 'src', 'App.tsx'), 'utf8')
    expect(app).not.toMatch(/fake-indexeddb|\bindexedDB\b/)
    expect(app.match(/adapter\.commit\(/g)).toHaveLength(1) // a single write path
    expect(app).toMatch(/const onCommit = async \(\) => \{\s+if \(commitLock\.current\) return/)
    const gate = readFileSync(join(process.cwd(), 'src', 'components', 'ApprovalGate.tsx'), 'utf8')
    expect(gate).toMatch(
      /const canCommit = !!commitEligibility\?\.canCommit && !committing && !!onCommit/
    )
    expect(gate).toMatch(/disabled=\{!canCommit\}/)
    expect(gate).toMatch(/if \(canCommit\) onCommit\?\.\(\)/)
  })

  it('estimates storage quota when available and returns null otherwise', async () => {
    expect(
      await estimateStorageQuota({ estimate: async () => ({ usage: 10, quota: 100 }) })
    ).toEqual({ usage: 10, quota: 100 })
    expect(
      await estimateStorageQuota({
        estimate: async () => {
          throw new Error('x')
        }
      })
    ).toBeNull()
    expect(await estimateStorageQuota(undefined)).toBeNull()
  })
})
