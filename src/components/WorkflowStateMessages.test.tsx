/**
 * 06B-07-40 (R1): approval and reconciliation wording must match the live workflow stage.
 * Wording is derived from state; audit events remain historical and are asserted unchanged.
 */
import { IDBFactory } from 'fake-indexeddb'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import App from '../App'
import { RECON_TABLES } from '@/services/reconciliation'
import { createIndexedDbMigrationAdapter } from '@/services/storage/migrationCommit'
import { WORKFLOW_STAGE_TEXT, deriveWorkflowStage } from '@/services/commitWorkflow'
import type { WorkflowStage } from '@/services/commitWorkflow'
import { IDLE_COMMIT } from '@/services/approvalGate'
import type { MigrationCommitResult } from '@/types/approval'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const dialog = () => screen.getByRole('dialog', { name: 'Approve migration' })
const commitBtn = () => within(dialog()).getByRole('button', { name: /^(Commit|Committing…)$/ })
const gate = () => screen.getByRole('region', { name: 'Migration Approval' })
const recon = () => screen.getByTestId('reconciliation-result')
const statusLine = () => gate().querySelector('[data-approval-state]') as HTMLElement
const STALE_CLAIMS =
  /no migration has been (committed|approved or performed)|Commit pending storage|Not active yet/i

async function loadAndConfirm() {
  fireEvent.click(screen.getByRole('button', { name: 'Load Sample Data' }))
  await screen.findByText(/Confirmed automatically/)
  for (const t of RECON_TABLES) {
    fireEvent.change(screen.getByLabelText('Select table to map'), {
      target: { value: `${t}.dbf` }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Confirm mapping' }))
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
const resultKind = () =>
  dialog().querySelector('[data-commit-result]')?.getAttribute('data-commit-result')

describe('deriveWorkflowStage', () => {
  const finished = (result: MigrationCommitResult | null) => ({
    ...IDLE_COMMIT,
    status: 'finished' as const,
    result
  })
  const base = { reviewed: true, approved: true, commitForCurrent: true }

  it('maps every commit result kind to a distinct, truthful stage', () => {
    const cases: [MigrationCommitResult | null, WorkflowStage][] = [
      [{ ok: true, outcome: 'committed' } as MigrationCommitResult, 'commit-successful'],
      [{ ok: true, outcome: 'duplicate' } as MigrationCommitResult, 'duplicate-import'],
      [
        {
          ok: false,
          phase: 'before-transaction',
          code: 'quota-exceeded',
          error: 'e'
        } as MigrationCommitResult,
        'commit-failed'
      ],
      [
        {
          ok: false,
          phase: 'transaction',
          code: 'quota-exceeded',
          error: 'e'
        } as MigrationCommitResult,
        'commit-failed'
      ],
      [
        {
          ok: false,
          phase: 'after-commit',
          transactionOutcome: 'committed',
          code: 'quota-exceeded',
          error: 'e'
        } as MigrationCommitResult,
        'commit-verification-failed'
      ],
      [null, 'commit-outcome-unknown']
    ]
    for (const [result, stage] of cases) {
      expect(deriveWorkflowStage({ ...base, commit: finished(result) })).toBe(stage)
    }
  })

  it('ignores a commit that belongs to different data or an approval that is no longer current', () => {
    const commit = finished({ ok: true, outcome: 'committed' } as MigrationCommitResult)
    expect(deriveWorkflowStage({ ...base, commit, commitForCurrent: false })).toBe(
      'approval-recorded'
    )
    expect(deriveWorkflowStage({ ...base, approved: false, commit })).toBe('review-acknowledged')
    expect(deriveWorkflowStage({ ...base, approved: false, reviewed: false, commit })).toBe(
      'review-pending'
    )
    expect(
      deriveWorkflowStage({ ...base, commit: { ...IDLE_COMMIT, status: 'in-progress' } })
    ).toBe('commit-running')
  })

  it('never claims "not performed" or "pending" once a later stage is reached', () => {
    const later: WorkflowStage[] = [
      'commit-running',
      'commit-successful',
      'duplicate-import',
      'commit-failed',
      'commit-verification-failed',
      'commit-outcome-unknown'
    ]
    for (const stage of later) {
      const t = WORKFLOW_STAGE_TEXT[stage]
      const all = [t.commitLine, t.reconciliationBanner, t.reviewNote, t.dialogApprovalNote(1)]
      for (const text of all) expect(text).not.toMatch(/not performed|pending|not approved/i)
    }
  })
})

describe('displayed wording follows the workflow after each outcome', () => {
  it('stages: review acknowledged, approval recorded (commit pending), then committed', async () => {
    const factory = new IDBFactory()
    render(<App commitAdapter={createIndexedDbMigrationAdapter({ factory })} />)
    await loadAndConfirm()
    fireEvent.click(screen.getByRole('button', { name: 'Run reconciliation' }))
    expect(recon()).toHaveTextContent('Migration approval: not performed.')
    fireEvent.click(screen.getByLabelText('I have reviewed the reconciliation'))
    expect(recon()).toHaveTextContent(
      'Review acknowledged in memory. No migration has been approved or performed.'
    )

    reviewAndApprove()
    expect(statusLine()).toHaveTextContent('Migration commit: not performed.')
    expect(recon()).toHaveTextContent(
      /Approval has been recorded in this session\. The migration commit is pending\./
    )
    expect(
      within(dialog()).getByText(/no migration has been committed\. Commit pending\./)
    ).toBeInTheDocument()

    fireEvent.click(commitBtn())
    await waitFor(() => expect(resultKind()).toBe('committed'))
    expect(statusLine()).toHaveAttribute('data-approval-state', 'approved-commit-successful')
    expect(statusLine()).toHaveTextContent('Migration commit: succeeded and read-back verified.')
    expect(dialog()).not.toHaveTextContent(STALE_CLAIMS)
    expect(gate()).not.toHaveTextContent(STALE_CLAIMS)
    expect(recon()).not.toHaveTextContent(STALE_CLAIMS)
    expect(recon()).toHaveTextContent(/Approval was recorded and the migration commit succeeded/)
    expect(recon()).not.toHaveTextContent(/Migration approval: not performed/)

    // Historical audit events keep what was true when they were written.
    const audit = screen.getByRole('region', { name: 'Audit Trail' })
    expect(audit.querySelector('[data-event="approval-recorded"]')).toHaveTextContent(
      'No migration commit was performed.'
    )
    expect(audit.querySelector('[data-event="commit-succeeded"]')).toBeInTheDocument()
  })

  it('duplicate import is reported as a duplicate, not as a fresh commit or as nothing', async () => {
    const factory = new IDBFactory()
    render(<App commitAdapter={createIndexedDbMigrationAdapter({ factory })} />)
    await loadAndConfirm()
    reviewAndApprove()
    fireEvent.click(commitBtn())
    await waitFor(() => expect(resultKind()).toBe('committed'))
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Close' }))
    reviewAndApprove()
    fireEvent.click(commitBtn())
    await waitFor(() => expect(resultKind()).toBe('duplicate'))
    expect(statusLine()).toHaveAttribute('data-approval-state', 'approved-duplicate-import')
    expect(statusLine()).toHaveTextContent(
      'Migration commit: duplicate import, no new records written.'
    )
    expect(recon()).toHaveTextContent(/Duplicate import: an identical import already exists/)
    expect(gate()).not.toHaveTextContent(STALE_CLAIMS)
    expect(recon()).not.toHaveTextContent(STALE_CLAIMS)
  })

  it('a rolled-back failure says nothing was written and does not claim success', async () => {
    const commit = vi.fn(async (): Promise<MigrationCommitResult> => ({
      ok: false,
      code: 'quota-exceeded',
      phase: 'transaction',
      error: 'rolled back'
    }))
    render(<App commitAdapter={{ kind: 'indexeddb-atomic', commit }} />)
    await loadAndConfirm()
    reviewAndApprove()
    fireEvent.click(commitBtn())
    await waitFor(() => expect(resultKind()).toBe('failed-during-transaction'))
    expect(statusLine()).toHaveTextContent('Migration commit: failed. Nothing was written.')
    expect(recon()).toHaveTextContent(/Commit failed and nothing was written/)
    expect(gate().textContent).not.toMatch(/succeeded|committed and/i)
  })

  it('a commit in flight is described as running', async () => {
    let release: () => void = () => undefined
    const hold = new Promise<void>(r => (release = r))
    const inner = createIndexedDbMigrationAdapter({ factory: new IDBFactory() })
    render(
      <App
        commitAdapter={{
          kind: 'indexeddb-atomic',
          commit: async req => {
            await hold
            return inner.commit(req)
          }
        }}
      />
    )
    await loadAndConfirm()
    reviewAndApprove()
    fireEvent.click(commitBtn())
    expect(statusLine()).toHaveTextContent('Migration commit: in progress.')
    expect(recon()).toHaveTextContent(/migration commit is running/)
    release()
    await waitFor(() => expect(resultKind()).toBe('committed'))
  })
})
