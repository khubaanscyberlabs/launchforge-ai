/**
 * 06B-02-FIX-01 (A): read-back verification must detect changes to individual persisted records
 * even when record counts and aggregate totals are unchanged.
 */
import { IDBFactory } from 'fake-indexeddb'
import { beforeAll, describe, expect, it } from 'vitest'
import { openDemoStore } from './demoStoreSchema'
import {
  createIndexedDbMigrationAdapter,
  prepareAtomicMigration,
  verificationFailureResult,
  verifyCommittedImport
} from './migrationCommit'
import type { PreparedMigration } from './migrationCommit'
import { canonicalJson } from './sourceIdentity'
import { buildApprovedWorkflow } from '@/test/fixtures/approvedMigration'
import type { ApprovedWorkflow } from '@/test/fixtures/approvedMigration'
import type { DemoStoreName, StoredBusinessRecord } from '@/types/storage'

let base: ApprovedWorkflow
let prepared: PreparedMigration
beforeAll(async () => {
  base = await buildApprovedWorkflow()
  const r = await prepareAtomicMigration(base.request)
  if (!r.ok) throw new Error(r.reasons.join(' '))
  prepared = r.prepared
})

async function committedDb() {
  const factory = new IDBFactory()
  const result = await createIndexedDbMigrationAdapter({ factory }).commit(base.request)
  if (!result.ok || result.outcome !== 'committed') throw new Error('setup commit failed')
  const opened = await openDemoStore({ factory })
  if (!opened.ok) throw new Error(opened.message)
  return { factory, db: opened.db }
}

/** Raw write inside one transaction, simulating corruption or tampering of stored data. */
function tamper(
  db: IDBDatabase,
  store: DemoStoreName,
  edit: (s: IDBObjectStore, done: () => void) => void
) {
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite')
    edit(tx.objectStore(store), () => undefined)
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error)
  })
}
const getRecord = (db: IDBDatabase, store: DemoStoreName, key: IDBValidKey) =>
  new Promise<StoredBusinessRecord>(resolve => {
    const tx = db.transaction(store, 'readonly')
    const req = tx.objectStore(store).get(key)
    tx.oncomplete = () => resolve(structuredClone(req.result))
  })
const key = (sourceKey: string): IDBValidKey => [prepared.identity.importIdentity, sourceKey]
const putRecord = (db: IDBDatabase, store: DemoStoreName, record: unknown) =>
  tamper(db, store, s => {
    s.put(record)
  })

/** Asserts detection while counts and aggregate totals are still exactly as expected. */
async function expectDetected(db: IDBDatabase, pattern: RegExp) {
  const v = await verifyCommittedImport(db, prepared)
  expect(v.ok).toBe(false)
  expect(v.counts).toEqual(prepared.expected.counts)
  expect(v.totals).toEqual({
    purchases: prepared.expected.totals.totalPurchases,
    payments: prepared.expected.totals.totalPayments,
    credits: prepared.expected.totals.totalCredits
  })
  expect(v.mismatches.join(' ')).toMatch(pattern)
  return v
}

describe('baseline', () => {
  it('an untouched committed import verifies cleanly', async () => {
    const { db } = await committedDb()
    expect(await verifyCommittedImport(db, prepared)).toMatchObject({ ok: true, mismatches: [] })
    db.close()
  })
})

describe('per-record changes are detected with identical counts and totals', () => {
  it('a changed text field (supplier name)', async () => {
    const { db } = await committedDb()
    const r = await getRecord(db, 'suppliers', key('SUP00001'))
    await putRecord(db, 'suppliers', { ...r, fields: { ...r.fields, suppName: 'Tampered Name' } })
    await expectDetected(db, /suppliers SUP00001: differs/)
    db.close()
  })

  it('two payment amounts swapped (aggregate total unchanged)', async () => {
    const { db } = await committedDb()
    const a = await getRecord(db, 'payments', key('PAY00001'))
    const b = await getRecord(db, 'payments', key('PAY00002'))
    expect(a.fields.payAmt).not.toBe(b.fields.payAmt)
    await putRecord(db, 'payments', { ...a, fields: { ...a.fields, payAmt: b.fields.payAmt } })
    await putRecord(db, 'payments', { ...b, fields: { ...b.fields, payAmt: a.fields.payAmt } })
    const v = await expectDetected(db, /payments PAY00001: differs/)
    expect(v.mismatches.join(' ')).toMatch(/payments PAY00002: differs/)
    db.close()
  })

  it('an amount moved between two purchases by one minor unit', async () => {
    const { db } = await committedDb()
    const a = await getRecord(db, 'purchases', key('PUR00001'))
    const b = await getRecord(db, 'purchases', key('PUR00002'))
    await putRecord(db, 'purchases', {
      ...a,
      fields: { ...a.fields, totalAmt: (a.fields.totalAmt as number) + 1 }
    })
    await putRecord(db, 'purchases', {
      ...b,
      fields: { ...b.fields, totalAmt: (b.fields.totalAmt as number) - 1 }
    })
    await expectDetected(db, /purchases PUR00001: differs.*purchases PUR00002: differs/)
    db.close()
  })

  it.each([
    [
      'supplier reference',
      'payments',
      'PAY00003',
      (r: StoredBusinessRecord) => ({
        ...r,
        supplierKey: r.supplierKey === 'SUP00001' ? 'SUP00002' : 'SUP00001'
      })
    ],
    [
      'purchase reference',
      'credits',
      'CRD00001',
      (r: StoredBusinessRecord) => ({
        ...r,
        purchaseKey: 'PUR00001' === r.purchaseKey ? 'PUR00002' : 'PUR00001'
      })
    ],
    [
      'source-file SHA-256',
      'products',
      'PRD00001',
      (r: StoredBusinessRecord) => ({ ...r, sourceFileSha256: '0'.repeat(64) })
    ],
    [
      'source record index',
      'products',
      'PRD00002',
      (r: StoredBusinessRecord) => ({ ...r, sourceRecordIndex: r.sourceRecordIndex + 100 })
    ],
    [
      'import run link',
      'purchases',
      'PUR00003',
      (r: StoredBusinessRecord) => ({ ...r, importRunId: 'other/run' })
    ],
    [
      'source table',
      'credits',
      'CRD00002',
      (r: StoredBusinessRecord) => ({ ...r, sourceTable: 'payments' })
    ],
    [
      'minor-unit field list',
      'payments',
      'PAY00004',
      (r: StoredBusinessRecord) => ({ ...r, minorUnitFields: [] })
    ],
    [
      'an extra field',
      'suppliers',
      'SUP00002',
      (r: StoredBusinessRecord) => ({ ...r, fields: { ...r.fields, injected: 'x' } })
    ],
    [
      'a removed field',
      'suppliers',
      'SUP00003',
      (r: StoredBusinessRecord) => {
        const fields = { ...r.fields }
        delete fields.city
        return { ...r, fields }
      }
    ],
    [
      'an identifier stored as a number',
      'credits',
      'CRD00003',
      (r: StoredBusinessRecord) => ({ ...r, fields: { ...r.fields, credType: 7 } })
    ],
    [
      'a boolean flipped',
      'products',
      'PRD00003',
      (r: StoredBusinessRecord) => ({ ...r, fields: { ...r.fields, active: !r.fields.active } })
    ]
  ] as const)('a changed %s', async (_label, store, sourceKey, change) => {
    const { db } = await committedDb()
    const r = await getRecord(db, store, key(sourceKey))
    await putRecord(db, store, change(r))
    await expectDetected(db, new RegExp(`${store} ${sourceKey}: differs`))
    db.close()
  })

  it('an amount stored as a string with the same digits', async () => {
    const { db } = await committedDb()
    const r = await getRecord(db, 'credits', key('CRD00004'))
    await putRecord(db, 'credits', {
      ...r,
      fields: { ...r.fields, credAmt: String(r.fields.credAmt) }
    })
    const v = await verifyCommittedImport(db, prepared)
    expect(v.ok).toBe(false)
    expect(v.counts).toEqual(prepared.expected.counts)
    expect(v.mismatches.join(' ')).toMatch(/credits CRD00004: differs/)
    db.close()
  })

  it('a non-integer amount', async () => {
    const { db } = await committedDb()
    const r = await getRecord(db, 'payments', key('PAY00005'))
    await putRecord(db, 'payments', {
      ...r,
      fields: { ...r.fields, payAmt: (r.fields.payAmt as number) + 0.5 }
    })
    const v = await verifyCommittedImport(db, prepared)
    expect(v.ok).toBe(false)
    expect(v.mismatches.join(' ')).toMatch(/payments PAY00005: contains a value that is not exact/)
    db.close()
  })

  it('a record replaced by a different record under a new key (count unchanged)', async () => {
    const { db } = await committedDb()
    const r = await getRecord(db, 'payments', key('PAY00006'))
    await tamper(db, 'payments', s => {
      s.delete(key('PAY00006'))
      s.add({ ...r, sourceKey: 'PAY99999', fields: { ...r.fields, payId: 'PAY99999' } })
    })
    const v = await expectDetected(db, /payments PAY99999: unexpected record/)
    expect(v.mismatches.join(' ')).toMatch(/payments PAY00006: missing/)
    db.close()
  })

  it('a record moved to another import identity (ownership)', async () => {
    const { db } = await committedDb()
    const r = await getRecord(db, 'suppliers', key('SUP00004'))
    await tamper(db, 'suppliers', s => {
      s.delete(key('SUP00004'))
      s.add({ ...r, importIdentity: 'lf-import-v1:someone-else' })
    })
    const v = await verifyCommittedImport(db, prepared)
    expect(v.ok).toBe(false)
    expect(v.mismatches.join(' ')).toMatch(
      /suppliers: expected 24 records, found 23.*suppliers SUP00004: missing/
    )
    db.close()
  })
})

describe('registry and run linkage', () => {
  it('a registry entry pointing at a different run', async () => {
    const { db } = await committedDb()
    await tamper(db, 'importRegistry', s => {
      s.put({ ...prepared.registry, importRunId: 'other/run' })
    })
    await expectDetected(db, /registry entry differs.*does not link to the import run/)
    db.close()
  })

  it('a changed source SHA-256 or mapping decision in the import run', async () => {
    const { db } = await committedDb()
    const runKey = prepared.registry.importRunId
    const original = await new Promise<Record<string, unknown>>(resolve => {
      const tx = db.transaction('importRuns', 'readonly')
      const req = tx.objectStore('importRuns').get(runKey)
      tx.oncomplete = () => resolve(structuredClone(req.result))
    })
    const sources = (original.sources as { sha256: string }[]).map((f, i) =>
      i === 2 ? { ...f, sha256: 'f'.repeat(64) } : f
    )
    await tamper(db, 'importRuns', s => {
      s.put({ ...original, sources })
    })
    await expectDetected(db, /import run differs/)
    db.close()
  })

  it('a missing registry entry or run', async () => {
    const { db } = await committedDb()
    await tamper(db, 'importRegistry', s => {
      s.delete(prepared.registry.importIdentity)
    })
    await tamper(db, 'importRuns', s => {
      s.delete(prepared.registry.importRunId)
    })
    await expectDetected(db, /registry entry is missing.*import run is missing/)
    db.close()
  })
})

describe('determinism, immutability and duplicates', () => {
  it('verification does not modify the prepared migration or the stored data', async () => {
    const { db } = await committedDb()
    const preparedBefore = canonicalJson(JSON.parse(JSON.stringify(prepared)))
    const storedBefore = JSON.stringify(await getRecord(db, 'payments', key('PAY00001')))
    const a = await verifyCommittedImport(db, prepared)
    const b = await verifyCommittedImport(db, prepared)
    expect(a).toEqual(b)
    expect(canonicalJson(JSON.parse(JSON.stringify(prepared)))).toBe(preparedBefore)
    expect(JSON.stringify(await getRecord(db, 'payments', key('PAY00001')))).toBe(storedBefore)
    db.close()
  })

  it('a duplicate with different timestamps and provenance still verifies cleanly', async () => {
    const factory = new IDBFactory()
    await createIndexedDbMigrationAdapter({ factory }).commit(base.request)
    const later = await buildApprovedWorkflow({
      origin: 'manual-upload',
      committedAt: '2026-09-09T09:09:09.000Z'
    })
    const laterPrepared = await prepareAtomicMigration(later.request)
    expect(laterPrepared.ok && laterPrepared.prepared.identity.importIdentity).toBe(
      prepared.identity.importIdentity
    )
    expect(laterPrepared.ok && laterPrepared.prepared.run.sources[0].denominationSource).toBe(
      'user-confirmed'
    )
    const result = await createIndexedDbMigrationAdapter({ factory }).commit(later.request)
    expect(result).toMatchObject({ ok: true, outcome: 'duplicate' })
  })

  it('a duplicate attempt against tampered stored data reports verification failure without new writes', async () => {
    const { factory, db } = await committedDb()
    const r = await getRecord(db, 'suppliers', key('SUP00005'))
    await putRecord(db, 'suppliers', { ...r, fields: { ...r.fields, suppName: 'Tampered' } })
    db.close()
    const result = await createIndexedDbMigrationAdapter({ factory }).commit(base.request)
    expect(result).toMatchObject({
      ok: false,
      code: 'verification-failed',
      transactionOutcome: 'duplicate'
    })
    expect(result.ok ? '' : result.error).toMatch(
      /already committed\. Nothing new was written.*suppliers SUP00005: differs/
    )
    expect(result.ok ? '' : result.error).not.toMatch(/rolled back/)
  })

  it('a committed-then-failed verification never claims a rollback', () => {
    const result = verificationFailureResult('committed', [
      'payments PAY00001: differs from the expected record.'
    ])
    expect(result).toMatchObject({
      ok: false,
      code: 'verification-failed',
      transactionOutcome: 'committed'
    })
    const message = result.ok ? '' : result.error
    expect(message).toMatch(/COMMITTED and its data remains stored.*It was not rolled back\./)
    expect(message).not.toMatch(/Nothing was written/)
  })
})
