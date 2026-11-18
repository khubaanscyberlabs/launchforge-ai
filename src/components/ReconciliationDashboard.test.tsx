import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import ReconciliationDashboard from './ReconciliationDashboard'
import App from '../App'
import { RECON_TABLES, generateReconciliationReport, reconcile } from '@/services/reconciliation'
import { generateSyntheticDBFFiles, generateSyntheticDataset } from '@/services/syntheticData'
import { parseSampleFiles } from '@/test/fixtures/parsedSample'
import { confirmFile, fd, makeFile } from '@/test/fixtures/previewFixtures'
import type { ConfirmedMapping } from '@/types/mapping'
import type { ReconTable } from '@/types/reconciliation'
import type { ParsedFile } from '@/types/schema'

let sample: ParsedFile[]
beforeAll(async () => {
  sample = await parseSampleFiles()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

interface Setup {
  files: ParsedFile[]
  confirmations: Map<ParsedFile, ConfirmedMapping>
}
const bundledSetup = (skip: ReconTable[] = [], unconfirmed: ReconTable[] = []): Setup => {
  const files: ParsedFile[] = []
  const confirmations = new Map<ParsedFile, ConfirmedMapping>()
  for (const t of RECON_TABLES) {
    if (skip.includes(t)) continue
    const file = {
      ...(sample.find(f => f.fileName === `${t}.dbf`) as ParsedFile),
      origin: 'bundled-synthetic' as const
    }
    files.push(file)
    if (!unconfirmed.includes(t)) confirmations.set(file, confirmFile(file))
  }
  return { files, confirmations }
}
const view = (s: Setup) => (
  <ReconciliationDashboard files={s.files} confirmations={s.confirmations} />
)
const runBtn = () => screen.getByRole('button', { name: 'Run reconciliation' })
const run = () => fireEvent.click(runBtn())
const result = () => screen.getByTestId('reconciliation-result')

describe('eligibility and confirmation requirements', () => {
  it('shows every table as not loaded and keeps reconciliation unavailable', () => {
    render(<ReconciliationDashboard files={[]} confirmations={new Map()} />)
    const items = within(
      screen.getByRole('list', { name: 'Required confirmed mappings' })
    ).getAllByRole('listitem')
    expect(items).toHaveLength(5)
    items.forEach(i => expect(i).toHaveTextContent('NOT loaded'))
    expect(runBtn()).toBeDisabled()
    expect(screen.getByRole('status')).toHaveTextContent(
      /not available yet\. Missing or unconfirmed: products\.dbf, suppliers\.dbf, purchases\.dbf, payments\.dbf, supplier_credits\.dbf/
    )
  })

  it('distinguishes loaded-but-unconfirmed from missing tables', () => {
    render(view(bundledSetup(['payments'], ['purchases'])))
    const state = (t: string) =>
      screen
        .getByRole('list', { name: 'Required confirmed mappings' })
        .querySelector(`[data-table="${t}"]`)
    expect(state('payments')).toHaveTextContent('NOT loaded')
    expect(state('purchases')).toHaveTextContent('loaded, mapping NOT confirmed')
    expect(state('suppliers')).toHaveTextContent(
      /confirmed \(origin bundled-synthetic, denomination minor-units, source synthetic-schema-match\)/
    )
    expect(runBtn()).toBeDisabled()
    expect(runBtn()).toHaveAccessibleDescription(/purchases\.dbf, payments\.dbf/)
    run() // a disabled button must not run anything
    expect(screen.queryByTestId('reconciliation-result')).not.toBeInTheDocument()
  })

  it('requires all five: four confirmed mappings are not enough', () => {
    for (const t of RECON_TABLES) {
      const { unmount } = render(view(bundledSetup([], [t])))
      expect(runBtn()).toBeDisabled()
      unmount()
    }
  })

  it('becomes available with all five confirmed mappings', () => {
    render(view(bundledSetup()))
    expect(runBtn()).toBeEnabled()
    expect(screen.queryByText(/not available yet/)).not.toBeInTheDocument()
  })

  it('does not infer trust from file names: a manual impersonator shows its true origin', () => {
    const s = bundledSetup()
    const manual = { ...(s.files[0] as ParsedFile), origin: 'manual-upload' as const }
    s.confirmations.delete(s.files[0])
    s.files[0] = manual
    s.confirmations.set(manual, confirmFile(manual, 'minor-units'))
    render(view(s))
    run()
    expect(screen.getByRole('list', { name: 'Required confirmed mappings' })).toHaveTextContent(
      /products\.dbf: confirmed \(origin manual-upload, denomination minor-units, source user-confirmed\)/
    )
    const audit = within(result()).getByRole('table', { name: /audit metadata/ })
    expect(within(audit).getByRole('row', { name: /products\.dbf/ })).toHaveTextContent(
      'user-confirmed'
    )
  })
})

describe('synthetic results (calculated dynamically, never hardcoded)', () => {
  const total = (list: Record<string, unknown>[], f: string) =>
    list.reduce((n, x) => n + (x[f] as number), 0)

  it('shows the exact aggregates in minor units with display-only formatting', () => {
    render(view(bundledSetup()))
    run()
    const totals = within(result()).getByLabelText('Reconciliation totals')
    expect(totals).toHaveTextContent('Total purchases316484240 minor units ($3,164,842.40)')
    expect(totals).toHaveTextContent('Total payments230671833 minor units ($2,306,718.33)')
    expect(totals).toHaveTextContent('Total supplier credits9831690 minor units ($98,316.90)')
    expect(totals).toHaveTextContent('Outstanding balance75980717 minor units ($759,807.17)')
    expect(totals).toHaveTextContent('Supplier accounts24')
    expect(totals).toHaveTextContent('Supplier balances add up to the total')
    expect(totals).toHaveTextContent('Figures completeYes')
  })

  it('matches the generator fixture rather than constants in the application source', () => {
    const d = generateSyntheticDataset()
    render(view(bundledSetup()))
    run()
    const totals = within(result()).getByLabelText('Reconciliation totals')
    expect(totals).toHaveTextContent(String(total(d.purchases, 'TOTAL_AMT')))
    expect(totals).toHaveTextContent(String(total(d.payments, 'PAY_AMT')))
    expect(totals).toHaveTextContent(String(total(d.supplier_credits, 'CRED_AMT')))
    for (const file of [
      'src/components/ReconciliationDashboard.tsx',
      'src/services/reconciliation.ts'
    ]) {
      const source = readFileSync(join(process.cwd(), file), 'utf8')
      for (const n of ['316484240', '230671833', '9831690', '75980717', '36220']) {
        expect(source).not.toContain(n)
      }
    }
  })

  it('computes different figures for different data', () => {
    const fields = {
      suppliers: [fd('SUPP_ID', 'C', 8), fd('SUPP_NAME', 'C', 20)],
      products: [fd('PROD_ID', 'C', 8), fd('SUPP_ID', 'C', 8), fd('QTY_ONHAND', 'N', 8)],
      purchases: [
        fd('PURCH_ID', 'C', 8),
        fd('SUPP_ID', 'C', 8),
        fd('PROD_ID', 'C', 8),
        fd('QTY', 'N', 6),
        fd('UNIT_COST', 'N', 12),
        fd('TOTAL_AMT', 'N', 12)
      ],
      payments: [
        fd('PAY_ID', 'C', 8),
        fd('SUPP_ID', 'C', 8),
        fd('PURCH_ID', 'C', 8),
        fd('PAY_AMT', 'N', 12)
      ],
      supplier_credits: [
        fd('CREDIT_ID', 'C', 8),
        fd('SUPP_ID', 'C', 8),
        fd('PURCH_ID', 'C', 8),
        fd('CRED_AMT', 'N', 12)
      ]
    }
    const rows = {
      suppliers: [{ raw: { SUPP_ID: 'S1', SUPP_NAME: 'One' } }],
      products: [{ raw: { PROD_ID: 'P1', SUPP_ID: 'S1', QTY_ONHAND: '4' } }],
      purchases: [
        {
          raw: {
            PURCH_ID: 'PU1',
            SUPP_ID: 'S1',
            PROD_ID: 'P1',
            QTY: '2',
            UNIT_COST: '500',
            TOTAL_AMT: '1000'
          }
        }
      ],
      payments: [{ raw: { PAY_ID: 'PY1', SUPP_ID: 'S1', PURCH_ID: 'PU1', PAY_AMT: '600' } }],
      supplier_credits: [
        { raw: { CREDIT_ID: 'CR1', SUPP_ID: 'S1', PURCH_ID: 'PU1', CRED_AMT: '150' } }
      ]
    }
    const s: Setup = { files: [], confirmations: new Map() }
    for (const t of RECON_TABLES) {
      const f = makeFile(`${t}.dbf`, fields[t], rows[t])
      s.files.push(f)
      s.confirmations.set(f, confirmFile(f))
    }
    render(view(s))
    run()
    const totals = within(result()).getByLabelText('Reconciliation totals')
    expect(totals).toHaveTextContent('Total purchases1000 minor units ($10.00)')
    expect(totals).toHaveTextContent('Outstanding balance250 minor units ($2.50)')
    expect(totals).toHaveTextContent('Supplier accounts1')
    expect(screen.getByText(/Reconciliation status: Passed$/)).toBeInTheDocument()
  })

  it('lists all 24 suppliers with their own balances', () => {
    const d = generateSyntheticDataset()
    render(view(bundledSetup()))
    run()
    const table = within(result()).getByRole('table', { name: /Outstanding balance per supplier/ })
    const rows = within(table).getAllByRole('row').slice(1)
    expect(rows).toHaveLength(24)
    d.suppliers.forEach((sup, i) => {
      expect(rows[i]).toHaveAttribute('data-supplier', sup.SUPP_ID as string)
      expect(within(rows[i]).getByRole('rowheader')).toHaveTextContent(sup.SUPP_ID as string)
      expect(rows[i]).toHaveTextContent(sup.SUPP_NAME as string)
      const bal =
        d.purchases
          .filter(p => p.SUPP_ID === sup.SUPP_ID)
          .reduce((n, p) => n + (p.TOTAL_AMT as number), 0) -
        d.payments
          .filter(p => p.SUPP_ID === sup.SUPP_ID)
          .reduce((n, p) => n + (p.PAY_AMT as number), 0) -
        d.supplier_credits
          .filter(p => p.SUPP_ID === sup.SUPP_ID)
          .reduce((n, p) => n + (p.CRED_AMT as number), 0)
      expect(rows[i]).toHaveTextContent(`${bal} (`)
    })
    expect(screen.getByRole('region', { name: 'Supplier balances (scrollable)' })).toHaveAttribute(
      'tabindex',
      '0'
    )
  })

  it('marks the negative supplier with text, not colour alone', () => {
    render(view(bundledSetup()))
    run()
    const neg = result().querySelectorAll('[data-negative="true"]')
    expect(neg).toHaveLength(1)
    expect(neg[0]).toHaveAttribute('data-supplier', 'SUP00024')
    expect(neg[0]).toHaveTextContent('-36220 (-$362.20)')
    expect(neg[0]).toHaveTextContent('⚠ Credit surplus (negative balance)')
    expect(neg[0]).toHaveTextContent(/exceed purchases by 36220 minor units/)
    const positive = result().querySelector('[data-supplier="SUP00001"]') as HTMLElement
    expect(positive).not.toHaveTextContent('Credit surplus')
  })

  it('lists exactly the two expected exceptions with explanations and text severity', () => {
    render(view(bundledSetup()))
    run()
    const list = within(result()).getByRole('list', { name: 'Reconciliation exceptions' })
    const items = within(list).getAllByRole('listitem')
    expect(items).toHaveLength(2)
    const neg = list.querySelector('[data-code="NEGATIVE_BALANCE"]') as HTMLElement
    expect(neg).toHaveTextContent('Warning: NEGATIVE_BALANCE for SUP00024 in suppliers')
    expect(neg).toHaveTextContent(/negative balance is a credit surplus/)
    const over = list.querySelector('[data-code="PURCHASE_OVER_SETTLED"]') as HTMLElement
    expect(over).toHaveTextContent('Warning: PURCHASE_OVER_SETTLED for PUR00021 in purchases')
    expect(over).toHaveTextContent(/exceed its total/)
    expect(result()).toHaveTextContent('Exceptions (0 errors, 2 warnings, 0 info)')
  })

  it('shows record counts, inventory and settlement classifications', () => {
    render(view(bundledSetup()))
    run()
    const counts = within(result()).getByRole('table', { name: 'Record counts per file' })
    const expected: Record<string, string> = {
      'products.dbf': '60',
      'suppliers.dbf': '24',
      'purchases.dbf': '120',
      'payments.dbf': '120',
      'supplier_credits.dbf': '23'
    }
    for (const [file, n] of Object.entries(expected)) {
      expect(
        within(within(counts).getByRole('row', { name: new RegExp(file) })).getAllByRole('cell')[0]
      ).toHaveTextContent(n)
    }
    expect(within(counts).getByRole('row', { name: /Total active records/ })).toHaveTextContent(
      '347'
    )
    expect(within(result()).getByLabelText('Inventory totals')).toHaveTextContent('Products60')
    expect(within(result()).getByLabelText('Inventory totals')).toHaveTextContent(
      'Total quantity on hand11864'
    )
    const settle = within(result()).getByLabelText('Settlement classifications')
    expect(settle).toHaveTextContent('Fully settled purchases84')
    expect(settle).toHaveTextContent('Partially settled purchases25')
    expect(settle).toHaveTextContent('Unpaid purchases10')
    expect(settle).toHaveTextContent('Over-settled purchases1')
  })

  it('shows the confirmed mapping audit metadata', () => {
    render(view(bundledSetup()))
    run()
    const audit = within(result()).getByRole('table', { name: /audit metadata/ })
    const rows = within(audit).getAllByRole('row').slice(1)
    expect(rows).toHaveLength(5)
    rows.forEach(r => {
      expect(r).toHaveTextContent('bundled-synthetic')
      expect(r).toHaveTextContent('minor-units')
      expect(r).toHaveTextContent('synthetic-schema-match')
      expect(r).toHaveTextContent('automatic (trusted bundle)')
      expect(r).toHaveTextContent('0 AI-assisted')
    })
  })
})

describe('states are distinct and never an approval', () => {
  it('presents passed-with-warnings with an explicit not-approved statement', () => {
    render(view(bundledSetup()))
    run()
    const banner = within(result()).getAllByRole('status')[0]
    expect(banner).toHaveAttribute('data-status', 'passed-with-warnings')
    expect(banner).toHaveTextContent('Reconciliation status: Passed with warnings')
    expect(banner).toHaveTextContent(
      'Migration approval: not performed. This result is not an approved migration.'
    )
  })

  const failingSetup = (): Setup => {
    const s = bundledSetup()
    // Duplicate a payment id inside the real payments file.
    const payments = s.files.find(f => f.fileName === 'payments.dbf') as ParsedFile
    const dup = {
      ...payments.records[1],
      index: payments.records.length,
      rawValues: { ...payments.records[1].rawValues, PAY_ID: payments.records[0].rawValues.PAY_ID }
    }
    const broken = {
      ...payments,
      records: [...payments.records, dup],
      header: { ...payments.header, recordCount: payments.records.length + 1 }
    }
    s.confirmations.delete(payments)
    s.files[s.files.indexOf(payments)] = broken
    s.confirmations.set(broken, confirmFile(broken))
    return s
  }

  it('presents a failed result with unreliable figures marked "Not computed"', () => {
    render(view(failingSetup()))
    run()
    const banner = within(result()).getAllByRole('status')[0]
    expect(banner).toHaveAttribute('data-status', 'failed')
    expect(banner).toHaveTextContent('Reconciliation status: Failed')
    expect(banner).toHaveTextContent('not an approved migration')
    expect(result()).toHaveTextContent('Not computed')
    expect(result().querySelectorAll('[data-code="DUPLICATE_ID"]').length).toBeGreaterThan(0)
    expect(within(result()).getByLabelText('Reconciliation totals')).toHaveTextContent(
      'Figures completeNo, some records were excluded'
    )
    expect(screen.getByLabelText('I have reviewed the reconciliation')).toBeDisabled()
    expect(
      screen.getByText(/cannot be acknowledged while the result is failed or blocked/)
    ).toBeInTheDocument()
  })

  it('presents a blocked result with blockers and no figures', () => {
    const s = bundledSetup()
    const [file, confirmed] = [...s.confirmations][2]
    s.confirmations.set(file, { ...confirmed, signature: 'tampered' })
    render(view(s))
    run()
    const banner = within(result()).getAllByRole('status')[0]
    expect(banner).toHaveAttribute('data-status', 'blocked')
    expect(banner).toHaveTextContent('Reconciliation status: Blocked')
    expect(banner).toHaveTextContent('not an approved migration')
    expect(
      within(result()).getByRole('region', { name: 'Reconciliation blockers' })
    ).toHaveTextContent(/signature/)
    expect(within(result()).queryByLabelText('Reconciliation totals')).not.toBeInTheDocument()
    expect(
      within(result()).queryByRole('table', { name: /Outstanding balance per supplier/ })
    ).not.toBeInTheDocument()
    expect(screen.getByLabelText('I have reviewed the reconciliation')).toBeDisabled()
  })

  it('shows a clean pass without warnings', () => {
    const f = {
      suppliers: [fd('SUPP_ID', 'C', 8), fd('SUPP_NAME', 'C', 20)],
      products: [fd('PROD_ID', 'C', 8), fd('SUPP_ID', 'C', 8), fd('QTY_ONHAND', 'N', 8)],
      purchases: [
        fd('PURCH_ID', 'C', 8),
        fd('SUPP_ID', 'C', 8),
        fd('PROD_ID', 'C', 8),
        fd('QTY', 'N', 6),
        fd('UNIT_COST', 'N', 12),
        fd('TOTAL_AMT', 'N', 12)
      ],
      payments: [
        fd('PAY_ID', 'C', 8),
        fd('SUPP_ID', 'C', 8),
        fd('PURCH_ID', 'C', 8),
        fd('PAY_AMT', 'N', 12)
      ],
      supplier_credits: [
        fd('CREDIT_ID', 'C', 8),
        fd('SUPP_ID', 'C', 8),
        fd('PURCH_ID', 'C', 8),
        fd('CRED_AMT', 'N', 12)
      ]
    }
    const r = {
      suppliers: [{ raw: { SUPP_ID: 'S1', SUPP_NAME: 'One' } }],
      products: [{ raw: { PROD_ID: 'P1', SUPP_ID: 'S1', QTY_ONHAND: '4' } }],
      purchases: [
        {
          raw: {
            PURCH_ID: 'PU1',
            SUPP_ID: 'S1',
            PROD_ID: 'P1',
            QTY: '2',
            UNIT_COST: '500',
            TOTAL_AMT: '1000'
          }
        }
      ],
      payments: [{ raw: { PAY_ID: 'PY1', SUPP_ID: 'S1', PURCH_ID: 'PU1', PAY_AMT: '1000' } }],
      supplier_credits: []
    }
    const s: Setup = { files: [], confirmations: new Map() }
    for (const t of RECON_TABLES) {
      const file = makeFile(`${t}.dbf`, f[t], r[t])
      s.files.push(file)
      s.confirmations.set(file, confirmFile(file))
    }
    render(view(s))
    run()
    expect(within(result()).getAllByRole('status')[0]).toHaveAttribute('data-status', 'passed')
    expect(screen.getByText('No exceptions.')).toBeInTheDocument()
    expect(screen.getByLabelText('I have reviewed the reconciliation')).toBeEnabled()
  })
})

describe('review acknowledgment', () => {
  it('is unchecked by default, records review in memory only, and is not approval', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    render(view(bundledSetup()))
    run()
    const box = screen.getByLabelText('I have reviewed the reconciliation')
    expect(box).not.toBeChecked()
    expect(box).toBeEnabled()
    expect(
      screen.getByText(/It is not migration approval, and nothing is stored/)
    ).toBeInTheDocument()
    fireEvent.click(box)
    expect(box).toBeChecked()
    expect(
      screen.getByText(
        'Review acknowledged in memory. No migration has been approved or performed.'
      )
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /approve|migrat|commit/i })).not.toBeInTheDocument()
    fireEvent.click(box)
    expect(screen.queryByText(/Review acknowledged/)).not.toBeInTheDocument()
    expect(setItem).not.toHaveBeenCalled()
  })

  it('is operable from the keyboard', async () => {
    const user = userEvent.setup()
    render(view(bundledSetup()))
    runBtn().focus()
    await user.keyboard('{Enter}')
    expect(screen.getByTestId('reconciliation-result')).toBeInTheDocument()
    const box = screen.getByLabelText('I have reviewed the reconciliation')
    box.focus()
    await user.keyboard(' ')
    expect(box).toBeChecked()
    const download = screen.getByRole('button', { name: /Download reconciliation report/ })
    await user.tab()
    expect(download).toHaveFocus()
  })
})

describe('withdrawal of stale results', () => {
  it('withdraws the result and review when a confirmed mapping changes, and does not restore it', () => {
    const s = bundledSetup()
    const { rerender } = render(view(s))
    run()
    fireEvent.click(screen.getByLabelText('I have reviewed the reconciliation'))
    expect(screen.getByText(/Review acknowledged/)).toBeInTheDocument()

    const [file, confirmed] = [...s.confirmations][3]
    const changed = new Map(s.confirmations)
    changed.set(file, { ...confirmed, signature: `${confirmed.signature}-edited` })
    rerender(<ReconciliationDashboard files={s.files} confirmations={changed} />)
    expect(screen.queryByTestId('reconciliation-result')).not.toBeInTheDocument()
    expect(screen.getByText(/previous reconciliation result was withdrawn/)).toBeInTheDocument()

    rerender(view(s)) // the original confirmation returns
    expect(screen.queryByTestId('reconciliation-result')).not.toBeInTheDocument()
    run()
    expect(screen.getByLabelText('I have reviewed the reconciliation')).not.toBeChecked()
    expect(
      screen.queryByText(/previous reconciliation result was withdrawn/)
    ).not.toBeInTheDocument()
  })

  it('withdraws the result when a confirmation is removed or a source file is replaced', () => {
    const s = bundledSetup()
    const { rerender } = render(view(s))
    run()
    const without = new Map(s.confirmations)
    without.delete(s.files[0])
    rerender(<ReconciliationDashboard files={s.files} confirmations={without} />)
    expect(screen.queryByTestId('reconciliation-result')).not.toBeInTheDocument()
    expect(runBtn()).toBeDisabled()

    rerender(view(s))
    run()
    const replaced: Setup = { files: s.files.map(f => ({ ...f })), confirmations: new Map() }
    replaced.files.forEach((f, i) =>
      replaced.confirmations.set(f, {
        ...(s.confirmations.get(s.files[i]) as ConfirmedMapping),
        file: f
      })
    )
    rerender(view(replaced))
    expect(screen.queryByTestId('reconciliation-result')).not.toBeInTheDocument()
  })
})

describe('report download', () => {
  it('never downloads automatically, and the user-triggered file matches the on-screen result', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-05-06T07:08:09.000Z'))
    const blobs: Blob[] = []
    const createObjectURL = vi.fn((b: Blob) => (blobs.push(b), 'blob:fake'))
    const revokeObjectURL = vi.fn()
    vi.stubGlobal('URL', { ...URL, createObjectURL, revokeObjectURL })
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
    const s = bundledSetup()
    render(view(s))
    run()
    expect(createObjectURL).not.toHaveBeenCalled()
    expect(click).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Download reconciliation report (JSON)' }))
    expect(createObjectURL).toHaveBeenCalledTimes(1)
    expect(click).toHaveBeenCalledTimes(1)
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:fake')
    const text = await new Promise<string>(resolve => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.readAsText(blobs[0])
    })
    const report = JSON.parse(text)
    const input = Object.fromEntries(
      RECON_TABLES.map(t => [
        t,
        [...s.confirmations.values()].find(c => c.file.fileName === `${t}.dbf`)
      ])
    )
    const expected = generateReconciliationReport(reconcile(input), '2026-05-06T07:08:09.000Z')
    expect(report).toEqual(JSON.parse(JSON.stringify(expected)))
    expect(report.aggregate).toMatchObject({
      totalPurchases: 316484240,
      totalPayments: 230671833,
      totalCredits: 9831690,
      outstandingBalance: 75980717
    })
    expect(report.supplierBalances).toHaveLength(24)
    expect(report.exceptions.map((e: { code: string }) => e.code).sort()).toEqual([
      'NEGATIVE_BALANCE',
      'PURCHASE_OVER_SETTLED'
    ])
    expect(report.tableAudits).toHaveLength(5)
    const link = click.mock.contexts[0] as HTMLAnchorElement
    expect(link.download).toBe('reconciliation-report.json')
  })

  it('is not offered before a result exists', () => {
    render(view(bundledSetup()))
    expect(
      screen.queryByRole('button', { name: /Download reconciliation report/ })
    ).not.toBeInTheDocument()
  })
})

describe('accessibility structure', () => {
  it('uses labelled regions, captions and headings', () => {
    render(view(bundledSetup()))
    run()
    expect(screen.getByRole('region', { name: 'Reconciliation Dashboard' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Reconciliation Dashboard' })).toBeInTheDocument()
    for (const name of [
      'Record counts per file',
      /Outstanding balance per supplier/,
      /audit metadata/
    ]) {
      expect(within(result()).getByRole('table', { name })).toBeInTheDocument()
    }
    for (const h of [
      'Totals',
      'Record counts',
      /Supplier accounts \(24\)/,
      /^Exceptions/,
      'Audit metadata'
    ]) {
      expect(within(result()).getByRole('heading', { name: h })).toBeInTheDocument()
    }
  })
})

describe('App integration', () => {
  const confirmBtn = () => screen.getByRole('button', { name: 'Confirm mapping' })
  const confirmTables = () => {
    for (const t of RECON_TABLES) {
      fireEvent.change(screen.getByLabelText('Select table to map'), {
        target: { value: `${t}.dbf` }
      })
      fireEvent.click(confirmBtn())
    }
  }
  const confirmAll = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Load Sample Data' }))
    await screen.findByText(/Confirmed automatically/)
    confirmTables()
  }

  it('requires confirming every table in the editor before reconciliation can run', async () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Load Sample Data' }))
    await screen.findByText(/Confirmed automatically/)
    expect(runBtn()).toBeDisabled()
    fireEvent.click(confirmBtn()) // only products
    expect(runBtn()).toBeDisabled()
    confirmTables()
    expect(runBtn()).toBeEnabled()
    run()
    expect(within(result()).getAllByRole('status')[0]).toHaveAttribute(
      'data-status',
      'passed-with-warnings'
    )
    expect(within(result()).getByLabelText('Reconciliation totals')).toHaveTextContent('316484240')
    // The earlier workflow is intact alongside the dashboard.
    expect(screen.getByText(/Total records: 347/)).toBeInTheDocument()
    expect(screen.getByTestId('source-pane')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Schema Inspector' })).toBeInTheDocument()
  })

  it('withdraws the result when a confirmed mapping is edited afterwards', async () => {
    render(<App />)
    await confirmAll()
    run()
    expect(screen.getByTestId('reconciliation-result')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Select table to map'), {
      target: { value: 'suppliers.dbf' }
    })
    fireEvent.change(screen.getByLabelText('Modern name for CITY'), { target: { value: 'town' } })
    expect(screen.queryByTestId('reconciliation-result')).not.toBeInTheDocument()
    expect(screen.getByText(/previous reconciliation result was withdrawn/)).toBeInTheDocument()
    expect(runBtn()).toBeDisabled()
  })

  it('withdraws the result when a table is replaced by a manual upload, which is untrusted', async () => {
    render(<App />)
    await confirmAll()
    run()
    const bytes = generateSyntheticDBFFiles().find(f => f.fileName === 'payments.dbf')!
    fireEvent.change(screen.getByLabelText('Choose DBF file'), {
      target: { files: [new File([bytes.bytes as BlobPart], 'payments.dbf')] }
    })
    await waitFor(() => expect(runBtn()).toBeDisabled())
    expect(screen.queryByTestId('reconciliation-result')).not.toBeInTheDocument()
    expect(runBtn()).toBeDisabled()
    expect(
      screen
        .getByRole('list', { name: 'Required confirmed mappings' })
        .querySelector('[data-table="payments"]')
    ).toHaveTextContent('mapping NOT confirmed')
  })

  it('makes no network, storage or IndexedDB calls through the whole reconciliation flow', async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const idbOpen = vi.fn()
    vi.stubGlobal('indexedDB', { open: idbOpen })
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    render(<App />)
    await confirmAll()
    run()
    fireEvent.click(screen.getByLabelText('I have reviewed the reconciliation'))
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(idbOpen).not.toHaveBeenCalled()
    expect(setItem).not.toHaveBeenCalled()
  })
})
