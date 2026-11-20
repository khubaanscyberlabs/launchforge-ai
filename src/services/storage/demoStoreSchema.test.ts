import { IDBFactory } from 'fake-indexeddb'
import { describe, expect, it } from 'vitest'
import {
  ALL_STORES,
  DEMO_STORE_MIGRATIONS,
  DEMO_STORE_NAME,
  DEMO_STORE_VERSION,
  openDemoStore
} from './demoStoreSchema'

const open = async (factory: IDBFactory, extra: Parameters<typeof openDemoStore>[0] = {}) => {
  const result = await openDemoStore({ factory, ...extra })
  if (!result.ok) throw new Error(result.message)
  return result.db
}
const put = (db: IDBDatabase, store: string, value: unknown) =>
  new Promise<void>((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite')
    tx.objectStore(store).add(value)
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error)
  })
const getAll = (db: IDBDatabase, store: string) =>
  new Promise<unknown[]>((resolve, reject) => {
    const tx = db.transaction(store, 'readonly')
    const req = tx.objectStore(store).getAll()
    tx.oncomplete = () => resolve(req.result)
    tx.onabort = () => reject(tx.error)
  })

describe('demo store schema', () => {
  it('creates every required store with deterministic keys and indexes', async () => {
    const db = await open(new IDBFactory())
    expect(db.name).toBe(DEMO_STORE_NAME)
    expect(db.version).toBe(DEMO_STORE_VERSION)
    expect([...db.objectStoreNames].sort()).toEqual([...ALL_STORES].sort())
    expect([...ALL_STORES].sort()).toEqual([
      'credits',
      'importRegistry',
      'importRuns',
      'payments',
      'products',
      'purchaseLines',
      'purchases',
      'suppliers'
    ])
    const tx = db.transaction([...ALL_STORES], 'readonly')
    expect(tx.objectStore('importRegistry').keyPath).toBe('importIdentity')
    expect([...tx.objectStore('importRegistry').indexNames].sort()).toEqual([
      'byCommittedAt',
      'bySourceManifest'
    ])
    expect(tx.objectStore('importRuns').keyPath).toBe('importRunId')
    expect(tx.objectStore('importRuns').index('byImportIdentity').unique).toBe(true)
    for (const store of [
      'products',
      'suppliers',
      'purchases',
      'purchaseLines',
      'payments',
      'credits'
    ]) {
      expect(tx.objectStore(store).keyPath).toEqual(['importIdentity', 'sourceKey'])
      expect([...tx.objectStore(store).indexNames]).toContain('byImport')
    }
    expect([...tx.objectStore('suppliers').indexNames]).not.toContain('bySupplier')
    expect([...tx.objectStore('payments').indexNames].sort()).toEqual([
      'byImport',
      'byPurchase',
      'bySupplier'
    ])
    db.close()
  })

  it('reopens without re-running migrations or losing data', async () => {
    const factory = new IDBFactory()
    const db = await open(factory)
    await put(db, 'importRegistry', {
      importIdentity: 'id-1',
      outcome: 'success',
      sourceManifestHash: 'm',
      committedAt: 'c'
    })
    db.close()
    const again = await open(factory)
    expect(await getAll(again, 'importRegistry')).toHaveLength(1)
    again.close()
  })

  it('upgrades to a future version step by step without overwriting stored imports', async () => {
    const factory = new IDBFactory()
    const v1 = await open(factory)
    await put(v1, 'importRegistry', {
      importIdentity: 'id-1',
      outcome: 'success',
      sourceManifestHash: 'm',
      committedAt: 'c'
    })
    v1.close()
    const migrations = {
      ...DEMO_STORE_MIGRATIONS,
      2: (_db: IDBDatabase, tx: IDBTransaction) => {
        tx.objectStore('importRegistry').createIndex('byOutcome', 'outcome', { unique: false })
      }
    }
    const v2 = await open(factory, { version: 2, migrations })
    expect(v2.version).toBe(2)
    const tx = v2.transaction('importRegistry', 'readonly')
    expect([...tx.objectStore('importRegistry').indexNames]).toContain('byOutcome')
    expect(await getAll(v2, 'importRegistry')).toEqual([
      expect.objectContaining({ importIdentity: 'id-1' })
    ])
    v2.close()
  })

  it('refuses to open a newer database with an older application version', async () => {
    const factory = new IDBFactory()
    const v2 = await open(factory, {
      version: 2,
      migrations: { ...DEMO_STORE_MIGRATIONS, 2: () => undefined }
    })
    v2.close()
    const result = await openDemoStore({ factory, version: 1 })
    expect(result).toMatchObject({ ok: false, code: 'version' })
  })

  it('aborts the upgrade, creating nothing, when a migration is missing or throws', async () => {
    const factory = new IDBFactory()
    const missing = await openDemoStore({ factory, version: 3 })
    expect(missing.ok).toBe(false)
    const throwing = await openDemoStore({
      factory,
      migrations: {
        1: db => {
          db.createObjectStore('importRegistry', { keyPath: 'importIdentity' })
          throw new Error('boom')
        }
      }
    })
    expect(throwing.ok).toBe(false)
    const fresh = await open(factory)
    expect([...fresh.objectStoreNames]).toHaveLength(ALL_STORES.length) // the failed upgrade left nothing behind
    fresh.close()
  })

  it('reports IndexedDB unavailability and open failures without throwing', async () => {
    expect(await openDemoStore({ factory: null })).toMatchObject({
      ok: false,
      code: 'indexeddb-unavailable'
    })
    const broken = {
      open: () => {
        throw new Error('denied')
      }
    } as unknown as IDBFactory
    expect(await openDemoStore({ factory: broken })).toMatchObject({
      ok: false,
      code: 'open-failed'
    })
  })

  it('reports a blocked upgrade while an older connection stays open', async () => {
    const factory = new IDBFactory()
    const raw = await new Promise<IDBDatabase>(resolve => {
      const req = factory.open(DEMO_STORE_NAME, 1)
      req.onupgradeneeded = () =>
        DEMO_STORE_MIGRATIONS[1](req.result, req.transaction as IDBTransaction)
      req.onsuccess = () => resolve(req.result) // deliberately no onversionchange handler
    })
    const result = await openDemoStore({
      factory,
      version: 2,
      migrations: { ...DEMO_STORE_MIGRATIONS, 2: () => undefined }
    })
    expect(result).toMatchObject({ ok: false, code: 'blocked' })
    raw.close()
  })
})
