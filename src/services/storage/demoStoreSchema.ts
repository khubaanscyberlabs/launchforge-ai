/**
 * Versioned browser-local IndexedDB schema for the LaunchForge demo store.
 *
 * Upgrades run step by step from the stored version to the requested one, inside the upgrade
 * transaction, and only ever add structure: no store is deleted or cleared, so earlier imports
 * are never overwritten.
 */

import type { DemoStoreName } from '@/types/storage'
import { classifyStorageError, failure } from './storageErrors'
import type { StorageFailure } from './storageErrors'

export const DEMO_STORE_NAME = 'launchforge-demo-store'
export const DEMO_STORE_VERSION = 1

export const BUSINESS_STORES = [
  'products',
  'suppliers',
  'purchases',
  'purchaseLines',
  'payments',
  'credits'
] as const

/** Every store written by the atomic migration transaction. */
export const ALL_STORES: readonly DemoStoreName[] = [
  'importRegistry',
  'importRuns',
  ...BUSINESS_STORES
]

export type SchemaMigration = (db: IDBDatabase, tx: IDBTransaction) => void

/** Migration n upgrades the schema from version n-1 to version n. */
export const DEMO_STORE_MIGRATIONS: Record<number, SchemaMigration> = {
  1: db => {
    const registry = db.createObjectStore('importRegistry', { keyPath: 'importIdentity' })
    registry.createIndex('bySourceManifest', 'sourceManifestHash', { unique: false })
    registry.createIndex('byCommittedAt', 'committedAt', { unique: false })

    const runs = db.createObjectStore('importRuns', { keyPath: 'importRunId' })
    runs.createIndex('byImportIdentity', 'importIdentity', { unique: true })

    for (const name of BUSINESS_STORES) {
      const store = db.createObjectStore(name, { keyPath: ['importIdentity', 'sourceKey'] })
      store.createIndex('byImport', 'importIdentity', { unique: false })
      if (name !== 'suppliers') {
        store.createIndex('bySupplier', ['importIdentity', 'supplierKey'], { unique: false })
      }
      if (name === 'payments' || name === 'credits' || name === 'purchaseLines') {
        store.createIndex('byPurchase', ['importIdentity', 'purchaseKey'], { unique: false })
      }
    }
  }
}

export interface OpenOptions {
  factory?: IDBFactory | null
  name?: string
  version?: number
  migrations?: Record<number, SchemaMigration>
}

export type OpenResult = { ok: true; db: IDBDatabase } | ({ ok: false } & StorageFailure)

function defaultFactory(): IDBFactory | null {
  try {
    return typeof indexedDB === 'undefined' ? null : indexedDB
  } catch {
    return null
  }
}

/** Opens (creating or upgrading) the demo store. Never rejects; failures are classified. */
export function openDemoStore(options: OpenOptions = {}): Promise<OpenResult> {
  const factory = options.factory === undefined ? defaultFactory() : options.factory
  const name = options.name ?? DEMO_STORE_NAME
  const version = options.version ?? DEMO_STORE_VERSION
  const migrations = options.migrations ?? DEMO_STORE_MIGRATIONS
  if (!factory) return Promise.resolve({ ok: false, ...failure('indexeddb-unavailable') })

  return new Promise(resolve => {
    let settled = false
    const settle = (result: OpenResult) => {
      if (settled) {
        if (result.ok) result.db.close()
        return
      }
      settled = true
      resolve(result)
    }

    let request: IDBOpenDBRequest
    try {
      request = factory.open(name, version)
    } catch (error) {
      settle({ ok: false, ...classifyStorageError(error, 'open-failed') })
      return
    }

    request.onupgradeneeded = event => {
      const db = request.result
      const tx = request.transaction as IDBTransaction
      try {
        for (let v = event.oldVersion + 1; v <= version; v++) {
          const migrate = migrations[v]
          if (!migrate) throw new Error(`No schema migration for version ${v}`)
          migrate(db, tx)
        }
      } catch {
        tx.abort()
      }
    }
    request.onsuccess = () => {
      const db = request.result
      // Let a newer tab upgrade the schema instead of blocking it.
      db.onversionchange = () => db.close()
      settle({ ok: true, db })
    }
    request.onerror = () =>
      settle({ ok: false, ...classifyStorageError(request.error, 'open-failed') })
    request.onblocked = () => settle({ ok: false, ...failure('blocked') })
  })
}

export function deleteDemoStore(
  factory: IDBFactory,
  name: string = DEMO_STORE_NAME
): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = factory.deleteDatabase(name)
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error)
  })
}
