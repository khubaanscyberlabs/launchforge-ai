/**
 * 06B-03 integration: explicit approval -> deliberate Commit -> atomic IndexedDB adapter.
 * Every test uses an isolated fake-indexeddb factory and synthetic data only.
 */
import { IDBFactory } from 'fake-indexeddb'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import App from '../App'
import { RECON_TABLES } from '@/services/reconciliation'
import { openDemoStore } from '@/services/storage/demoStoreSchema'
import {
  createIndexedDbMigrationAdapter,
  getImportRun,
  listImportRegistry,
  verificationFailureResult
} from '@/services/storage/migrationCommit'
import { sha256Hex } from '@/services/storage/sourceIdentity'
import { generateSyntheticDBFFiles } from '@/services/syntheticData'
import type {
  AtomicMigrationRequest,
  MigrationCommitAdapter,
  MigrationCommitResult
} from '@/types/approval'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const editorSelect = () => screen.getByLabelText('Select table to map')
const selectTable = (name: string) => fireEvent.change(editorSelect(), { target: { value: name } })
const confirmBtn = () => screen.getByRole('button', { name: 'Confirm mapping' })
const dialog = () => screen.getByRole('dialog', { name: 'Approve migration' })
const commitBtn = () => within(dialog()).getByRole('button', { name: /^(Commit|Committing…)$/ })
const auditTypes = () =>
  Array.from(
    screen.getByRole('region', { name: 'Audit Trail' }).querySelectorAll('[data-event]')
  ).map(r => r.getAttribute('data-event'))
const auditRow = (type: string) =>
  screen.getByRole('region', { name: 'Audit Trail' }).querySelectorAll(`[data-event="${type}"]`)
const resultKind = () =>
  dialog().querySelector('[data-commit-result]')?.getAttribute('data-commit-result')
const registryCount = async (factory: IDBFactory) => {
  const r = await openDemoStore({ factory })
  if (!r.ok) throw new Error(r.message)
  const list = await listImportRegistry(r.db)
  r.db.close()
  return list
}

async function loadAndConfirm() {
  fireEvent.click(screen.getByRole('button', { name: 'Load Sample Data' }))
  await screen.findByText(/Confirmed automatically/)
  for (const t of RECON_TABLES) {
    selectTable(`${t}.dbf`)
    fireEvent.click(confirmBtn())
  }
}
function reviewAndApprove() {
  fireEvent.click(screen.getByRole('button', { name: 'Run reconciliation' }))
  fireEvent.click(screen.getByLabelText('I have reviewed the reconciliation'))
  fireEvent.click(screen.getByRole('button', { name: 'Review migration approval' }))
  fireEvent.change(within(dialog()).getByLabelText(/Type APPROVE MIGRATION to approve/), {
    target: { value: 'APPROVE MIGRATION' }
  })
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Record approval' }))
}

/** Holds commits until release(), then delegates to the real adapter. */
function deferred(inner: MigrationCommitAdapter) {
  let release: () => void = () => undefined
  const gate = new Promise<void>(r => (release = r))
  const commit = vi.fn(async (request: AtomicMigrationRequest) => {
    await gate
    return inner.commit(request)
  })
  return {
    adapter: { kind: 'indexeddb-atomic' as const, commit },
    release: () => release(),
    commit
  }
}

describe('deliberate commit of an explicitly approved migration', () => {
  it('commits only on the Commit click, then shows identity, counts, destination and audit hashes', async () => {
    const factory = new IDBFactory()
    const openSpy = vi.spyOn(factory, 'open')
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    render(<App commitAdapter={createIndexedDbMigrationAdapter({ factory })} />)
    await loadAndConfirm()
    reviewAndApprove()
    // Nothing is written on render, review or approval.
    expect(openSpy).not.toHaveBeenCalled()
    expect(auditTypes()).not.toContain('commit-started')
    expect(commitBtn()).toBeEnabled()

    fireEvent.click(commitBtn())
    await waitFor(() => expect(resultKind()).toBe('committed'))
    const panel = within(dialog()).getByRole('status', { name: /Migration committed/ })
    expect(panel).toHaveTextContent(
      'The complete migration transaction committed and read-back verification succeeded.'
    )
    expect(panel).toHaveTextContent(/Import identity: lf-import-v1:[0-9a-f]{64}/)
    expect(panel).toHaveTextContent(
      /Browser-local IndexedDB database "launchforge-demo-store" in this browser profile only/
    )
    const counts = within(panel).getByRole('table', { name: 'Records per source table' })
    expect(
      within(counts)
        .getAllByRole('row')
        .map(r => r.textContent)
    ).toEqual([
      'products.dbf60',
      'suppliers.dbf24',
      'purchases.dbf120',
      'payments.dbf120',
      'supplier_credits.dbf23'
    ])
    expect(within(dialog()).getByRole('heading', { name: /Migration committed/ })).toHaveFocus()

    // Audit: initiation then success, with the storage engine's SHA-256 of each original file.
    expect(auditTypes().slice(-2)).toEqual(['commit-started', 'commit-succeeded'])
    const success = auditRow('commit-succeeded')[0] as HTMLElement
    const generated = generateSyntheticDBFFiles()
    for (const g of generated) {
      expect(success).toHaveTextContent(`${g.fileName} SHA-256 ${await sha256Hex(g.bytes)}`)
    }

    // Storage really holds one import with the reported identity.
    const registry = await registryCount(factory)
    expect(registry).toHaveLength(1)
    expect(panel).toHaveTextContent(registry[0].importIdentity)
    expect(registry[0].recordCount).toBe(347)

    // The same approved snapshot cannot be committed again from the UI.
    expect(commitBtn()).toBeDisabled()
    expect(commitBtn()).toHaveAccessibleDescription(
      /This approved snapshot has already been committed\./
    )
    // The result stays visible after closing the dialog.
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Close' }))
    expect(
      screen
        .getByRole('region', { name: 'Migration Approval' })
        .querySelector('[data-commit-result]')
    ).toHaveAttribute('data-commit-result', 'committed')
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(setItem).not.toHaveBeenCalled()
  })

  it('a fresh approval of identical data is a duplicate no-op with no new writes', async () => {
    const factory = new IDBFactory()
    render(<App commitAdapter={createIndexedDbMigrationAdapter({ factory })} />)
    await loadAndConfirm()
    reviewAndApprove()
    fireEvent.click(commitBtn())
    await waitFor(() => expect(resultKind()).toBe('committed'))
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Close' }))
    reviewAndApprove() // new run, new review, new approval for the same data
    expect(commitBtn()).toBeEnabled()
    fireEvent.click(commitBtn())
    await waitFor(() => expect(resultKind()).toBe('duplicate'))
    expect(within(dialog()).getByRole('status', { name: /Duplicate import/ })).toHaveTextContent(
      'An identical import already exists in the demo store. No new records were written.'
    )
    expect(auditTypes().at(-1)).toBe('commit-duplicate')
    expect(await registryCount(factory)).toHaveLength(1)
  })

  it('rapid repeated clicks start exactly one commit', async () => {
    const factory = new IDBFactory()
    const d = deferred(createIndexedDbMigrationAdapter({ factory }))
    render(<App commitAdapter={d.adapter} />)
    await loadAndConfirm()
    reviewAndApprove()
    const btn = commitBtn()
    act(() => {
      btn.click()
      btn.click()
      btn.click()
    })
    expect(d.commit).toHaveBeenCalledTimes(1)
    expect(commitBtn()).toBeDisabled()
    expect(commitBtn()).toHaveTextContent('Committing…')
    await act(async () => d.release())
    await waitFor(() => expect(resultKind()).toBe('committed'))
    expect(auditTypes().filter(t => t === 'commit-started')).toHaveLength(1)
    expect(await registryCount(factory)).toHaveLength(1)
  })
})

describe('state is locked while a commit is in progress', () => {
  it('blocks source reloads, mapping edits, review changes and closing until the outcome is known', async () => {
    const factory = new IDBFactory()
    const d = deferred(createIndexedDbMigrationAdapter({ factory }))
    render(<App commitAdapter={d.adapter} />)
    await loadAndConfirm()
    reviewAndApprove()
    fireEvent.click(commitBtn())
    expect(
      within(dialog()).getByText(
        /Migration commit in progress\. Source and mapping changes are locked/
      )
    ).toHaveFocus()
    // Closing is not possible while running.
    expect(within(dialog()).getByRole('button', { name: 'Close' })).toBeDisabled()
    fireEvent.keyDown(dialog(), { key: 'Escape' })
    expect(screen.getByRole('dialog')).toBeInTheDocument()

    // Mutations attempted underneath the modal are refused.
    selectTable('suppliers.dbf')
    fireEvent.change(screen.getByLabelText('Modern name for CITY'), { target: { value: 'town' } })
    expect(screen.getByLabelText('Modern name for CITY')).toHaveValue('city')
    fireEvent.click(screen.getByLabelText('I have reviewed the reconciliation'))
    expect(screen.getByLabelText('I have reviewed the reconciliation')).toBeChecked()
    fireEvent.click(screen.getByRole('button', { name: 'Load Sample Data' }))
    await waitFor(() => expect(auditTypes()).toContain('change-blocked'))
    const blocked = Array.from(auditRow('change-blocked'))
      .map(r => r.textContent)
      .join(' ')
    expect(blocked).toMatch(/editing a mapping|editing a confirmed mapping/)
    expect(blocked).toMatch(/review acknowledgment/)
    expect(blocked).toMatch(/loading or replacing a source file/)
    for (const t of RECON_TABLES) {
      expect(
        screen
          .getByRole('list', { name: 'Required confirmed mappings' })
          .querySelector(`[data-table="${t}"]`)
      ).toHaveAttribute('data-state', 'confirmed')
    }

    await act(async () => d.release())
    await waitFor(() => expect(resultKind()).toBe('committed'))
    // The committed import is the originally approved snapshot (no "town" field).
    const r = await openDemoStore({ factory })
    if (!r.ok) throw new Error(r.message)
    const [entry] = await listImportRegistry(r.db)
    const run = await getImportRun(r.db, entry.importRunId)
    expect(run!.mappings.suppliers.find(m => m.legacyName === 'CITY')!.modernName).toBe('city')
    r.db.close()
    // After the outcome, edits work again and invalidate the approval as before.
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Close' }))
    fireEvent.change(screen.getByLabelText('Modern name for CITY'), { target: { value: 'town' } })
    expect(screen.getByLabelText('Modern name for CITY')).toHaveValue('town')
    expect(auditTypes().slice(-2)).toEqual(['reconciliation-withdrawn', 'approval-invalidated'])
  })

  it('unmounting during a commit neither throws nor claims success', async () => {
    const factory = new IDBFactory()
    const d = deferred(createIndexedDbMigrationAdapter({ factory }))
    const errors = vi.spyOn(console, 'error')
    const { unmount } = render(<App commitAdapter={d.adapter} />)
    await loadAndConfirm()
    reviewAndApprove()
    fireEvent.click(commitBtn())
    unmount()
    await act(async () => d.release())
    await d.commit.mock.results[0].value
    expect(screen.queryByText(/Migration committed/)).not.toBeInTheDocument()
    expect(errors).not.toHaveBeenCalled()
  })
})

describe('honest failure reporting', () => {
  it('distinguishes before-commit, rolled-back, committed-but-unverified and unknown outcomes', async () => {
    const outcomes: (MigrationCommitResult | 'throw')[] = [
      {
        ok: false,
        code: 'source-mismatch',
        phase: 'before-transaction',
        error: 'Nothing was written. payments.dbf bytes do not match.'
      },
      {
        ok: false,
        code: 'quota-exceeded',
        phase: 'transaction',
        error:
          'Browser storage quota was exceeded. The transaction was rolled back and nothing was written.',
        demoStoreId: 'lf-import-v1:x',
        sourceSha256: { products: 'b'.repeat(64) } as never
      },
      verificationFailureResult(
        'committed',
        ['payments PAY00001: differs from the expected record.'],
        { demoStoreId: 'lf-import-v1:y' }
      ),
      'throw'
    ]
    const commit = vi.fn(async () => {
      const next = outcomes.shift()!
      if (next === 'throw') throw new Error('boom')
      return next
    })
    render(<App commitAdapter={{ kind: 'indexeddb-atomic', commit }} />)
    await loadAndConfirm()
    reviewAndApprove()

    fireEvent.click(commitBtn())
    await waitFor(() => expect(resultKind()).toBe('failed-before-commit'))
    expect(within(dialog()).getByRole('alert')).toHaveTextContent(
      'The commit did not reach the storage transaction. Nothing was written.'
    )
    expect(auditRow('commit-failed')[0]).toHaveTextContent('failed-before-commit')
    expect(commitBtn()).toBeEnabled() // a failure allows a deliberate retry

    fireEvent.click(commitBtn())
    await waitFor(() => expect(resultKind()).toBe('failed-during-transaction'))
    expect(within(dialog()).getByRole('alert')).toHaveTextContent(
      'The storage transaction was aborted and rolled back. Nothing was written.'
    )
    expect(auditRow('commit-failed')[1]).toHaveTextContent('rolled-back')
    expect(auditRow('commit-failed')[1]).toHaveTextContent(`products.dbf SHA-256 ${'b'.repeat(64)}`)

    fireEvent.click(commitBtn())
    await waitFor(() => expect(resultKind()).toBe('verification-failed-after-commit'))
    const alert = within(dialog()).getByRole('alert')
    expect(alert).toHaveTextContent(
      'The transaction committed and its records may remain stored, but read-back integrity verification failed. Nothing was rolled back.'
    )
    expect(alert).not.toHaveTextContent(/Nothing was written/)
    expect(auditRow('commit-verification-failed')[0]).toHaveTextContent(
      'committed-verification-failed'
    )

    fireEvent.click(commitBtn())
    await waitFor(() => expect(resultKind()).toBe('outcome-unknown'))
    expect(within(dialog()).getByRole('alert')).toHaveTextContent(
      'It is not known whether the transaction committed. Do not assume success.'
    )
    expect(auditTypes().filter(t => t === 'commit-succeeded')).toHaveLength(0)
    expect(commit).toHaveBeenCalledTimes(4)
  })

  it('a real aborted transaction leaves the demo store empty and says so', async () => {
    const factory = new IDBFactory()
    const adapter = createIndexedDbMigrationAdapter({
      factory,
      hooks: {
        beforeAdd: (store, i) => {
          if (store === 'payments' && i === 10)
            throw new DOMException('quota', 'QuotaExceededError')
        }
      }
    })
    render(<App commitAdapter={adapter} />)
    await loadAndConfirm()
    reviewAndApprove()
    fireEvent.click(commitBtn())
    await waitFor(() => expect(resultKind()).toBe('failed-during-transaction'))
    expect(within(dialog()).getByRole('alert')).toHaveTextContent(/quota was exceeded/)
    expect(await registryCount(factory)).toHaveLength(0)
  })
})

describe('source bytes, provenance and missing data', () => {
  it('a manual same-name replacement keeps manual provenance, gets its own bytes and needs fresh approval', async () => {
    const factory = new IDBFactory()
    render(<App commitAdapter={createIndexedDbMigrationAdapter({ factory })} />)
    await loadAndConfirm()
    reviewAndApprove()
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Close' }))
    const original = generateSyntheticDBFFiles().find(f => f.fileName === 'payments.dbf')!.bytes
    fireEvent.change(screen.getByLabelText('Choose DBF file'), {
      target: { files: [new File([original as BlobPart], 'payments.dbf')] }
    })
    await waitFor(() => expect(auditTypes()).toContain('approval-invalidated'))
    expect(screen.getByRole('button', { name: 'Review migration approval' })).toBeDisabled()
    selectTable('payments.dbf')
    expect(screen.getByText(/Manual upload \(untrusted/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('radio', { name: /Minor units/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm denomination' }))
    fireEvent.click(confirmBtn())
    reviewAndApprove()
    fireEvent.click(commitBtn())
    await waitFor(() => expect(resultKind()).toBe('committed'))
    const r = await openDemoStore({ factory })
    if (!r.ok) throw new Error(r.message)
    const [entry] = await listImportRegistry(r.db)
    const run = await getImportRun(r.db, entry.importRunId)
    const payments = run!.sources.find(s => s.table === 'payments')!
    expect(payments).toMatchObject({
      origin: 'manual-upload',
      denominationSource: 'user-confirmed',
      sha256: await sha256Hex(original)
    })
    expect(run!.sources.find(s => s.table === 'products')!.origin).toBe('bundled-synthetic')
    r.db.close()
  })

  it('clearing the loaded files removes the bytes and makes Commit unavailable', async () => {
    render(<App commitAdapter={createIndexedDbMigrationAdapter({ factory: new IDBFactory() })} />)
    await loadAndConfirm()
    reviewAndApprove()
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Close' }))
    fireEvent.click(screen.getByRole('button', { name: 'Clear loaded files' }))
    expect(screen.getByRole('button', { name: 'Review migration approval' })).toBeDisabled()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(auditTypes()).toContain('approval-invalidated')
  })
})
