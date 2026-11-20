/** Classifies IndexedDB and storage failures into safe, accurate messages (no record data). */

import type { MigrationFailureCode } from '@/types/approval'

export interface StorageFailure {
  code: MigrationFailureCode
  message: string
}

const MESSAGES: Partial<Record<MigrationFailureCode, string>> = {
  'indexeddb-unavailable':
    'IndexedDB is not available in this browser context. Nothing was written.',
  'open-failed': 'The browser-local demo store could not be opened. Nothing was written.',
  blocked:
    'The demo store is open in another tab with an older version. Close other tabs and retry. Nothing was written.',
  version:
    'The demo store was created by a newer version of this application. Nothing was written.',
  'quota-exceeded':
    'Browser storage quota was exceeded. The transaction was rolled back and nothing was written.',
  constraint:
    'A storage uniqueness constraint was violated. The transaction was rolled back and nothing was written.',
  'registry-conflict':
    'The import registry holds a conflicting entry for this identity. Nothing was written.',
  aborted: 'The storage transaction was aborted. Nothing was written.',
  interrupted:
    'The storage operation was interrupted (the database closed or the transaction ended). Nothing was written.',
  schema: 'The demo store schema is missing a required object store. Nothing was written.',
  unknown: 'The storage transaction failed. Nothing was written.'
}

export function failure(code: MigrationFailureCode, message?: string): StorageFailure {
  return { code, message: message ?? MESSAGES[code] ?? MESSAGES.unknown! }
}

const nameOf = (error: unknown): string =>
  error && typeof error === 'object' && 'name' in error
    ? String((error as { name: unknown }).name)
    : ''

export function classifyStorageError(
  error: unknown,
  fallback: MigrationFailureCode = 'unknown'
): StorageFailure {
  switch (nameOf(error)) {
    case 'QuotaExceededError':
      return failure('quota-exceeded')
    case 'ConstraintError':
      return failure('constraint')
    case 'VersionError':
      return failure('version')
    case 'InvalidStateError':
    case 'TransactionInactiveError':
      return failure('interrupted')
    case 'NotFoundError':
      return failure('schema')
    case 'AbortError':
      return failure('aborted')
    case 'RegistryConflictError':
      return failure('registry-conflict')
    default:
      return failure(fallback)
  }
}
