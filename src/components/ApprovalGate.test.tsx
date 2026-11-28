import { StrictMode } from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import App from '../App'
import { RECON_TABLES } from '@/services/reconciliation'
import { generateSyntheticDBFFiles, generateSyntheticDataset } from '@/services/syntheticData'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const editorSelect = () => screen.getByLabelText('Select table to map')
const selectTable = (name: string) => fireEvent.change(editorSelect(), { target: { value: name } })
const openBtn = () => screen.getByRole('button', { name: 'Review migration approval' })
const runBtn = () => screen.getByRole('button', { name: 'Run reconciliation' })
const reviewBox = () => screen.getByLabelText('I have reviewed the reconciliation')
const dialog = () => screen.getByRole('dialog', { name: 'Approve migration' })
const phraseInput = () => within(dialog()).getByLabelText(/Type APPROVE MIGRATION to approve/)
const recordBtn = () => within(dialog()).getByRole('button', { name: 'Record approval' })
const approvalState = () =>
  screen
    .getByRole('region', { name: 'Migration Approval' })
    .querySelector('[data-approval-state]')
    ?.getAttribute('data-approval-state')
const auditTypes = () =>
  Array.from(
    screen.getByRole('region', { name: 'Audit Trail' }).querySelectorAll('[data-event]')
  ).map(r => r.getAttribute('data-event'))

async function loadAndConfirmAll() {
  fireEvent.click(screen.getByRole('button', { name: 'Load Sample Data' }))
  await screen.findByText(/Confirmed automatically/)
  for (const t of RECON_TABLES) {
    selectTable(`${t}.dbf`)
    fireEvent.click(screen.getByRole('button', { name: 'Confirm mapping' }))
  }
}
async function readyForApproval() {
  await loadAndConfirmAll()
  fireEvent.click(runBtn())
  fireEvent.click(reviewBox())
}
async function approveNow() {
  await readyForApproval()
  fireEvent.click(openBtn())
  fireEvent.change(phraseInput(), { target: { value: 'APPROVE MIGRATION' } })
  fireEvent.click(recordBtn())
}

describe('eligibility gates', () => {
  it('is unavailable with no data, listing every unmet requirement', () => {
    render(<App />)
    expect(openBtn()).toBeDisabled()
    expect(approvalState()).toBe('not-eligible')
    const reasons = screen.getByRole('list', { name: 'Approval requirements not met' })
    expect(reasons).toHaveTextContent(
      /Mappings not confirmed: products\.dbf, suppliers\.dbf, purchases\.dbf, payments\.dbf, supplier_credits\.dbf/
    )
    expect(reasons).toHaveTextContent(/Run reconciliation first/)
    expect(openBtn()).toHaveAccessibleDescription(/Mappings not confirmed/)
  })

  it('stays unavailable with a missing mapping', async () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Load Sample Data' }))
    await screen.findByText(/Confirmed automatically/)
    for (const t of RECON_TABLES.slice(0, 4)) {
      selectTable(`${t}.dbf`)
      fireEvent.click(screen.getByRole('button', { name: 'Confirm mapping' }))
    }
    expect(openBtn()).toBeDisabled()
    expect(screen.getByRole('list', { name: 'Approval requirements not met' })).toHaveTextContent(
      'supplier_credits.dbf'
    )
  })

  it('stays unavailable after reconciliation until the review is acknowledged', async () => {
    render(<App />)
    await loadAndConfirmAll()
    fireEvent.click(runBtn())
    expect(openBtn()).toBeDisabled()
    expect(screen.getByRole('list', { name: 'Approval requirements not met' })).toHaveTextContent(
      /Acknowledge "I have reviewed the reconciliation" first\. This is not approval\./
    )
    fireEvent.click(reviewBox())
    expect(openBtn()).toBeEnabled()
    expect(approvalState()).toBe('eligible')
    expect(screen.queryByText(/Approval: recorded/)).not.toBeInTheDocument() // review is not approval
    expect(auditTypes()).toEqual(['reconciliation-run', 'review-acknowledged'])
  })

  it('withdrawing the review acknowledgment makes approval unavailable again', async () => {
    render(<App />)
    await readyForApproval()
    fireEvent.click(reviewBox())
    expect(openBtn()).toBeDisabled()
    expect(auditTypes().at(-1)).toBe('review-withdrawn')
  })

  it('cannot open for a failed reconciliation (review cannot even be acknowledged)', async () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Load Sample Data' }))
    await screen.findByText(/Confirmed automatically/)
    // Upload a corrupted payments file (duplicate PAY_ID) as a manual file and confirm it.
    const bytes = generateSyntheticDBFFiles()
      .find(f => f.fileName === 'payments.dbf')!
      .bytes.slice()
    const d = generateSyntheticDataset()
    const second = String(d.payments[1].PAY_ID)
    const first = String(d.payments[0].PAY_ID)
    const text = new TextDecoder('latin1').decode(bytes)
    const idx = text.indexOf(second)
    for (let i = 0; i < first.length; i++) bytes[idx + i] = first.charCodeAt(i)
    fireEvent.change(screen.getByLabelText('Choose DBF file'), {
      target: { files: [new File([bytes as BlobPart], 'payments.dbf')] }
    })
    await waitFor(() =>
      expect(
        within(editorSelect()).getByRole('option', { name: 'payments.dbf' })
      ).toBeInTheDocument()
    )
    await screen.findByText(/File: payments\.dbf/)
    for (const t of RECON_TABLES) {
      selectTable(`${t}.dbf`)
      if (t === 'payments') {
        fireEvent.click(screen.getByRole('radio', { name: /Minor units/ }))
        fireEvent.click(screen.getByRole('button', { name: 'Confirm denomination' }))
      }
      fireEvent.click(screen.getByRole('button', { name: 'Confirm mapping' }))
    }
    fireEvent.click(runBtn())
    expect(screen.getByText('Reconciliation status: Failed')).toBeInTheDocument()
    expect(reviewBox()).toBeDisabled()
    expect(openBtn()).toBeDisabled()
    expect(screen.getByRole('list', { name: 'Approval requirements not met' })).toHaveTextContent(
      /status is failed/
    )
    expect(screen.getByRole('list', { name: 'Approval requirements not met' })).toHaveTextContent(
      /error-level exception/
    )
  })
})

describe('approval dialog', () => {
  it('shows the full summary from actual results', async () => {
    render(<App />)
    await readyForApproval()
    fireEvent.click(openBtn())
    const d = dialog()
    expect(d).toHaveAttribute('aria-modal', 'true')
    expect(d).toHaveAccessibleDescription(/type APPROVE MIGRATION to record your approval/)
    const summary = within(d).getByLabelText('Approval summary')
    expect(summary).toHaveTextContent('Reconciliation statusPassed with Warnings')
    expect(summary).toHaveTextContent('Total purchases316484240 minor units ($3,164,842.40)')
    expect(summary).toHaveTextContent('Total payments230671833 minor units ($2,306,718.33)')
    expect(summary).toHaveTextContent('Total supplier credits9831690 minor units ($98,316.90)')
    expect(summary).toHaveTextContent('Outstanding balance75980717 minor units ($759,807.17)')
    expect(summary).toHaveTextContent('Supplier accounts24')
    expect(summary).toHaveTextContent(
      /Isolated browser-local IndexedDB demo store.*No customer or production database is involved\..*Written only by the Commit action/
    )
    const table = within(d).getByRole('table', { name: 'Source files and record counts' })
    const rows = within(table).getAllByRole('row').slice(1)
    expect(rows.map(r => within(r).getByRole('rowheader').textContent)).toEqual([
      'products.dbf',
      'suppliers.dbf',
      'purchases.dbf',
      'payments.dbf',
      'supplier_credits.dbf'
    ])
    expect(
      within(rows[2])
        .getAllByRole('cell')
        .map(c => c.textContent)
    ).toEqual(expect.arrayContaining(['bundled-synthetic', 'minor-units', '120', '0']))
    expect(rows[4]).toHaveTextContent('identifier')
    expect(rows[4]).toHaveTextContent('monetary (1): Deterministic')
    const warnings = within(d).getByRole('list', { name: 'Approval warnings' })
    expect(warnings).toHaveTextContent('NEGATIVE_BALANCE (SUP00024)')
    expect(warnings).toHaveTextContent('PURCHASE_OVER_SETTLED (PUR00021)')
    expect(within(d).queryByText(/approved at|committed at/i)).not.toBeInTheDocument()
  })

  it('enables Record approval only for the exact phrase', async () => {
    render(<App />)
    await readyForApproval()
    fireEvent.click(openBtn())
    expect(recordBtn()).toBeDisabled()
    for (const bad of [
      'approve migration',
      'Approve Migration',
      'APPROVE MIGRATION ',
      ' APPROVE MIGRATION',
      'APPROVE  MIGRATION',
      'APPROVE MIGRATIO',
      'APPROVE'
    ]) {
      fireEvent.change(phraseInput(), { target: { value: bad } })
      expect(recordBtn()).toBeDisabled()
      expect(within(dialog()).getByText('Phrase does not match exactly.')).toBeInTheDocument()
    }
    fireEvent.change(phraseInput(), { target: { value: 'APPROVE MIGRATION' } })
    expect(recordBtn()).toBeEnabled()
    expect(within(dialog()).getByText('Phrase matches.')).toBeInTheDocument()
  })

  // 06B-03 contract: Commit stays disabled through every unauthorized stage, with reasons, and
  // becomes available only after explicit approval of the current run. No App test here injects a
  // storage adapter, so nothing can be written even when it becomes enabled.
  it('keeps Commit disabled until explicit approval, explaining why at each stage', async () => {
    render(<App />)
    await readyForApproval()
    fireEvent.click(openBtn())
    const commit = within(dialog()).getByRole('button', { name: 'Commit' })
    expect(commit).toBeDisabled()
    expect(commit).toHaveAccessibleDescription(
      /reviewed and explicitly approved.*Nothing is written until you click Commit\..*Record explicit approval first by typing APPROVE MIGRATION\./
    )
    fireEvent.change(phraseInput(), { target: { value: 'approve migration' } })
    expect(commit).toBeDisabled()
    fireEvent.change(phraseInput(), { target: { value: 'APPROVE MIGRATION' } })
    expect(commit).toBeDisabled() // a matching phrase alone is not approval
    fireEvent.click(recordBtn())
    const enabled = within(dialog()).getByRole('button', { name: 'Commit' })
    expect(enabled).toBeEnabled()
    expect(enabled).toHaveAccessibleDescription(
      /atomic transaction\. It runs only when you click it\./
    )
    expect(auditTypes()).not.toContain('commit-started') // approval never writes by itself
  })

  it('records approval in session memory only, without claiming a commit', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    render(<App />)
    await approveNow()
    expect(within(dialog()).getByRole('status')).toHaveTextContent(
      /Approval recorded in session memory for reconciliation run 1\. It is not persisted, and no migration has been committed\./
    )
    expect(approvalState()).toBe('approved-not-committed')
    expect(
      screen.getByText(
        /Approval: recorded in session memory for the current reconciliation\. Not persisted\. Migration commit: not performed\./
      )
    ).toBeInTheDocument()
    expect(auditTypes()).toEqual([
      'reconciliation-run',
      'review-acknowledged',
      'approval-dialog-opened',
      'approval-recorded'
    ])
    expect(
      screen.queryByText(/migrated successfully|commit succeeded|records written/i)
    ).not.toBeInTheDocument()
    expect(setItem).not.toHaveBeenCalled()
  })

  it('cancel closes without approving or writing, and records the cancellation', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    render(<App />)
    await readyForApproval()
    fireEvent.click(openBtn())
    fireEvent.change(phraseInput(), { target: { value: 'APPROVE MIGRATION' } })
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(approvalState()).toBe('eligible')
    expect(auditTypes().slice(-2)).toEqual(['approval-dialog-opened', 'approval-cancelled'])
    expect(setItem).not.toHaveBeenCalled()
    // Reopening starts with an empty phrase.
    fireEvent.click(openBtn())
    expect(phraseInput()).toHaveValue('')
  })
})

describe('keyboard and focus', () => {
  it('focuses the phrase input, traps Tab in both directions, and Escape cancels and restores focus', async () => {
    const user = userEvent.setup()
    render(<App />)
    await readyForApproval()
    openBtn().focus()
    await user.keyboard('{Enter}')
    expect(phraseInput()).toHaveFocus()
    const focusables = () =>
      Array.from(
        dialog().querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled])')
      )
    // Only the input and Cancel are enabled before the phrase matches.
    expect(focusables().map(e => e.textContent || e.tagName)).toEqual(['INPUT', 'Cancel'])
    await user.tab()
    expect(within(dialog()).getByRole('button', { name: 'Cancel' })).toHaveFocus()
    await user.tab()
    expect(phraseInput()).toHaveFocus() // wrapped forward
    await user.tab({ shift: true })
    expect(within(dialog()).getByRole('button', { name: 'Cancel' })).toHaveFocus() // wrapped back
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await waitFor(() => expect(openBtn()).toHaveFocus())
    expect(auditTypes().at(-1)).toBe('approval-cancelled')
  })

  it('pulls focus back into the dialog if it escapes', async () => {
    render(<App />)
    await readyForApproval()
    fireEvent.click(openBtn())
    act(() => {
      screen.getByRole('button', { name: 'Load Sample Data' }).focus()
    })
    expect(dialog().contains(document.activeElement)).toBe(true)
  })

  it('completes the whole approval with the keyboard only', async () => {
    const user = userEvent.setup()
    render(<App />)
    await readyForApproval()
    openBtn().focus()
    await user.keyboard('{Enter}')
    await user.keyboard('APPROVE MIGRATION')
    await user.tab()
    expect(recordBtn()).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(approvalState()).toBe('approved-not-committed')
    // Focus stays inside the dialog after the phrase input is replaced by the status message.
    await waitFor(() =>
      expect(within(dialog()).getByRole('button', { name: 'Close' })).toHaveFocus()
    )
    await user.keyboard('{Escape}')
    await waitFor(() => expect(openBtn()).toHaveFocus())
    expect(auditTypes().at(-1)).toBe('approval-recorded') // closing after approval is not a cancel
    expect(approvalState()).toBe('approved-not-committed')
  })
})

describe('stale state invalidates approval', () => {
  it('a mapping edit invalidates the approval and reverting does not restore it', async () => {
    render(<App />)
    await approveNow()
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Close' }))
    selectTable('suppliers.dbf')
    fireEvent.change(screen.getByLabelText('Modern name for CITY'), { target: { value: 'town' } })
    expect(approvalState()).toBe('not-eligible')
    expect(auditTypes().slice(-2)).toEqual(['reconciliation-withdrawn', 'approval-invalidated'])
    fireEvent.change(screen.getByLabelText('Modern name for CITY'), { target: { value: 'city' } })
    fireEvent.click(screen.getByRole('button', { name: 'Confirm mapping' }))
    expect(approvalState()).toBe('not-eligible')
    expect(screen.getByRole('list', { name: 'Approval requirements not met' })).toHaveTextContent(
      /Run reconciliation first/
    )
    // A fresh run and review are required, and approval must be given again.
    fireEvent.click(runBtn())
    fireEvent.click(reviewBox())
    expect(approvalState()).toBe('eligible')
  })

  it('source replacement invalidates the approval and leaves the replaced table unconfirmed', async () => {
    render(<App />)
    await approveNow()
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Close' }))
    const b = generateSyntheticDBFFiles().find(f => f.fileName === 'purchases.dbf')!
    fireEvent.change(screen.getByLabelText('Choose DBF file'), {
      target: { files: [new File([b.bytes as BlobPart], 'purchases.dbf')] }
    })
    await waitFor(() => expect(approvalState()).toBe('not-eligible'))
    expect(screen.getByRole('list', { name: 'Approval requirements not met' })).toHaveTextContent(
      /Mappings not confirmed: purchases\.dbf/
    )
    expect(auditTypes()).toContain('approval-invalidated')
  })

  it('a new reconciliation run invalidates the approval', async () => {
    render(<App />)
    await approveNow()
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Close' }))
    fireEvent.click(runBtn())
    expect(approvalState()).toBe('not-eligible')
    expect(reviewBox()).not.toBeChecked()
    expect(auditTypes().slice(-2)).toEqual(['approval-invalidated', 'reconciliation-run'])
  })

  it('reloading the sample bundle invalidates everything', async () => {
    render(<App />)
    await approveNow()
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Close' }))
    fireEvent.click(screen.getByRole('button', { name: 'Load Sample Data' }))
    await waitFor(() => expect(approvalState()).toBe('not-eligible'))
    expect(screen.queryByTestId('reconciliation-result')).not.toBeInTheDocument()
  })

  it('a change while the dialog is open disables approval inside the dialog', async () => {
    render(<App />)
    await readyForApproval()
    fireEvent.click(openBtn())
    fireEvent.change(phraseInput(), { target: { value: 'APPROVE MIGRATION' } })
    // An asynchronous source load completes while the dialog is open.
    const b = generateSyntheticDBFFiles().find(f => f.fileName === 'payments.dbf')!
    fireEvent.change(screen.getByLabelText('Choose DBF file'), {
      target: { files: [new File([b.bytes as BlobPart], 'payments.dbf')] }
    })
    await waitFor(() =>
      expect(within(dialog()).getByRole('alert')).toHaveTextContent(
        /approval is no longer available/
      )
    )
    expect(within(dialog()).queryByRole('button', { name: 'Record approval' })).toBeDisabled()
    expect(approvalState()).toBe('not-eligible')
  })

  it('table switching and remounting under StrictMode keep a valid approval', async () => {
    render(
      <StrictMode>
        <App />
      </StrictMode>
    )
    await approveNow()
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Close' }))
    for (const t of ['suppliers.dbf', 'payments.dbf', 'products.dbf']) {
      selectTable(t)
      fireEvent.change(screen.getByLabelText('Select table to preview'), { target: { value: t } })
    }
    expect(approvalState()).toBe('approved-not-committed')
    // StrictMode double-invokes reducers: each event must appear exactly once.
    expect(auditTypes()).toEqual([
      'reconciliation-run',
      'review-acknowledged',
      'approval-dialog-opened',
      'approval-recorded'
    ])
  })
})

describe('boundaries', () => {
  it('makes no network, storage or IndexedDB calls through review, approval and cancel', async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const idbOpen = vi.fn()
    vi.stubGlobal('indexedDB', { open: idbOpen })
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    render(<App />)
    await approveNow()
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Close' }))
    fireEvent.click(openBtn())
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Close' }))
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(idbOpen).not.toHaveBeenCalled()
    expect(setItem).not.toHaveBeenCalled()
  })

  it('shows the audit trail panel from the start with accurate, commit-free entries', async () => {
    render(<App />)
    const panel = screen.getByRole('region', { name: 'Audit Trail' })
    expect(within(panel).getByText('No events yet.')).toBeInTheDocument()
    expect(panel).toHaveTextContent(/No migration commit has been performed in this session\./)
    await approveNow()
    const rows = Array.from(panel.querySelectorAll('[data-event]'))
    rows.forEach(r => expect(r.textContent).toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/))
    expect(panel.querySelector('[data-event="approval-recorded"]')).toHaveTextContent(
      'approved-not-committed'
    )
    expect(panel.textContent).not.toMatch(/commit (succeeded|success)|migrated/i)
  })
})

describe('authorization hardening (06A-02-FIX-01)', () => {
  it('double activation of Record approval records exactly one approval', async () => {
    render(<App />)
    await readyForApproval()
    fireEvent.click(openBtn())
    fireEvent.change(phraseInput(), { target: { value: 'APPROVE MIGRATION' } })
    const btn = recordBtn()
    fireEvent.click(btn)
    fireEvent.click(btn)
    expect(auditTypes().filter(t => t === 'approval-recorded')).toHaveLength(1)
    expect(approvalState()).toBe('approved-not-committed')
  })

  it('withdrawing the review while the dialog is open disables approval in the dialog', async () => {
    render(<App />)
    await readyForApproval()
    fireEvent.click(openBtn())
    fireEvent.change(phraseInput(), { target: { value: 'APPROVE MIGRATION' } })
    // Change the authoritative state underneath the open dialog.
    act(() => {
      reviewBox().click()
    })
    expect(within(dialog()).getByRole('alert')).toHaveTextContent(/approval is no longer available/)
    expect(within(dialog()).getByRole('button', { name: 'Record approval' })).toBeDisabled()
    expect(auditTypes()).not.toContain('approval-recorded')
  })

  it('a new reconciliation while the dialog is open cannot be approved under the old summary', async () => {
    render(<App />)
    await readyForApproval()
    fireEvent.click(openBtn())
    fireEvent.change(phraseInput(), { target: { value: 'APPROVE MIGRATION' } })
    act(() => {
      runBtn().click()
      reviewBox().click()
    })
    // Run 2 is reviewed and eligible, but the dialog was opened for run 1.
    expect(within(dialog()).getByRole('alert')).toHaveTextContent(/approval is no longer available/)
    expect(within(dialog()).getByRole('button', { name: 'Record approval' })).toBeDisabled()
    expect(auditTypes()).not.toContain('approval-recorded')
  })
})
