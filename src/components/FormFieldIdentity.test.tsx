/**
 * 06B-07-40 (R3): every form control has a stable id and name (Chrome DevTools issue "A form field
 * element should have an id or name attribute"), ids are unique in the document, and each control
 * keeps an accessible name. This is a jsdom check only; it does not replace a browser audit.
 */
import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import '@testing-library/jest-dom/vitest'
import App from '../App'
import { RECON_TABLES } from '@/services/reconciliation'

const CONTROLS = 'input, select, textarea'

function accessibleName(el: Element): string {
  const aria = el.getAttribute('aria-label')
  if (aria) return aria
  const labelledBy = el.getAttribute('aria-labelledby')
  if (labelledBy) {
    return labelledBy
      .split(' ')
      .map(id => document.getElementById(id)?.textContent ?? '')
      .join(' ')
      .trim()
  }
  const id = el.getAttribute('id')
  const forLabel = id ? document.querySelector(`label[for="${CSS.escape(id)}"]`) : null
  if (forLabel?.textContent) return forLabel.textContent.trim()
  return el.closest('label')?.textContent?.trim() ?? ''
}

function auditControls() {
  const controls = Array.from(document.querySelectorAll(CONTROLS))
  const problems: string[] = []
  const ids = new Map<string, number>()
  for (const el of controls) {
    const id = el.getAttribute('id')
    const where = `${el.tagName.toLowerCase()}[${el.getAttribute('aria-label') ?? el.getAttribute('type') ?? ''}]`
    if (!id) problems.push(`${where}: missing id`)
    if (!el.getAttribute('name')) problems.push(`${where}: missing name`)
    if (!accessibleName(el)) problems.push(`${where}: no accessible name`)
    if (id) ids.set(id, (ids.get(id) ?? 0) + 1)
  }
  for (const [id, n] of ids) if (n > 1) problems.push(`duplicate id ${id} x${n}`)
  // Every id referenced by a label must resolve to a form control.
  for (const label of document.querySelectorAll('label[for]')) {
    const target = document.getElementById(label.getAttribute('for') as string)
    if (!target || !target.matches(CONTROLS))
      problems.push(`label for=${label.getAttribute('for')}`)
  }
  return { controls, problems }
}

describe('form control identity', () => {
  it('gives every control in the full workflow an id, a name and an accessible name', async () => {
    render(<App />)
    // Upload control is present before any data is loaded.
    expect(auditControls().problems).toEqual([])

    fireEvent.click(screen.getByRole('button', { name: 'Load Sample Data' }))
    await screen.findByText(/Confirmed automatically/)
    for (const t of RECON_TABLES) {
      fireEvent.change(screen.getByLabelText('Select table to map'), {
        target: { value: `${t}.dbf` }
      })
      // Per-field mapping rows: repeated rows must not repeat ids.
      const rowAudit = auditControls()
      expect(rowAudit.problems).toEqual([])
      expect(rowAudit.controls.length).toBeGreaterThan(8)
      fireEvent.click(screen.getByRole('button', { name: 'Confirm mapping' }))
    }
    fireEvent.click(screen.getByRole('button', { name: 'Run reconciliation' }))
    fireEvent.click(screen.getByLabelText('I have reviewed the reconciliation'))
    fireEvent.click(screen.getByRole('button', { name: 'Review migration approval' }))
    const dialog = screen.getByRole('dialog', { name: 'Approve migration' })
    expect(within(dialog).getByLabelText(/Type APPROVE MIGRATION to approve/)).toHaveAttribute(
      'name',
      'approval-phrase'
    )
    const all = auditControls()
    expect(all.problems).toEqual([])
    // The preview and schema inspector controls are part of the same audited document.
    expect(screen.getByLabelText('Select file to inspect')).toHaveAttribute('name')
    expect(screen.getByLabelText(/Show only rows with null transformations/)).toHaveAttribute('id')
  })

  it('keeps ids stable and unique across a different table selection', async () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Load Sample Data' }))
    await screen.findByText(/Confirmed automatically/)
    const select = screen.getByLabelText('Select table to map')
    const idsFor = (name: string) => {
      fireEvent.change(select, { target: { value: name } })
      return Array.from(document.querySelectorAll(CONTROLS)).map(e => e.id)
    }
    const first = idsFor('purchases.dbf')
    const again = idsFor('purchases.dbf')
    expect(again).toEqual(first)
    const other = idsFor('payments.dbf')
    expect(new Set(other).size).toBe(other.length)
    expect(other).not.toEqual(first)
  })
})
