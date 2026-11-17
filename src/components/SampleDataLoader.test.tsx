import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import SampleDataLoader from './SampleDataLoader'
import DBFUpload from './DBFUpload'
import App from '../App'
import { DBFTestHelper } from '@/test/fixtures/dbfTestHelpers'

const EXPECTED: Record<string, [number, number]> = {
  'products.dbf': [7, 60],
  'suppliers.dbf': [7, 24],
  'purchases.dbf': [7, 120],
  'payments.dbf': [6, 120],
  'supplier_credits.dbf': [7, 23]
}

async function load() {
  fireEvent.click(screen.getByRole('button', { name: 'Load Sample Data' }))
  return screen.findByLabelText('Sample data validation results')
}

describe('Load Sample Data', () => {
  it('shows an accessible, enabled button', () => {
    render(<SampleDataLoader />)
    const button = screen.getByRole('button', { name: 'Load Sample Data' })
    expect(button).toBeEnabled()
    expect(button).toHaveAttribute('type', 'button')
  })

  it('validates all five files through DBFParser and shows the 347 total', async () => {
    render(<SampleDataLoader />)
    const results = await load()

    for (const [name, [fields, records]] of Object.entries(EXPECTED)) {
      const row = within(results).getByRole('rowheader', { name }).closest('tr') as HTMLElement
      const cells = within(row).getAllByRole('cell')
      expect(cells[0]).toHaveTextContent(String(fields))
      expect(cells[1]).toHaveTextContent(String(records))
      expect(cells[2]).toHaveTextContent('Valid')
      expect(cells[3]).toHaveTextContent('None')
    }
    expect(within(results).getByText(/5 of 5 files valid. Total records: 347/)).toBeInTheDocument()
  })

  it('exposes the schema reference with monetary units', () => {
    render(<SampleDataLoader />)
    fireEvent.click(screen.getByText('Sample data schema reference'))
    expect(screen.getByText(/integer minor units/)).toBeVisible()
    expect(screen.getByRole('heading', { name: 'supplier_credits.dbf' })).toBeInTheDocument()
    expect(screen.getByRole('table', { name: 'Fields of payments.dbf' })).toBeInTheDocument()
    expect(screen.getAllByText('PAY_AMT').length).toBeGreaterThan(0)
  })

  it('ignores rapid repeated clicks and loads the bundle once', async () => {
    const { createSyntheticBundleFiles } = await import('@/services/syntheticData')
    const loadBundle = vi.fn(() => createSyntheticBundleFiles())
    render(<SampleDataLoader loadBundle={loadBundle} />)
    const button = screen.getByRole('button', { name: 'Load Sample Data' })

    fireEvent.click(button)
    fireEvent.click(button)
    fireEvent.click(button)

    expect(button).toBeDisabled()
    await screen.findByLabelText('Sample data validation results')
    expect(loadBundle).toHaveBeenCalledTimes(1)
    expect(button).toBeEnabled()
  })

  it('reports a bundle loading failure and allows retry', async () => {
    const loadBundle = vi
      .fn<() => File[]>()
      .mockImplementationOnce(() => {
        throw new Error('boom')
      })
      .mockImplementation(() => [new File([DBFTestHelper.createSimpleDBF()], 'ok.dbf')])
    render(<SampleDataLoader loadBundle={loadBundle} />)

    fireEvent.click(screen.getByRole('button', { name: 'Load Sample Data' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Unable to load the sample data')
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Load Sample Data' })).toBeEnabled()
    )

    const results = await load()
    expect(within(results).getByText(/1 of 1 files valid. Total records: 2/)).toBeInTheDocument()
  })

  it('flags a corrupt file and excludes it from the total', async () => {
    const good = new File([DBFTestHelper.createSimpleDBF()], 'good.dbf')
    const bad = new File([new Uint8Array([0x03])], 'bad.dbf')
    render(<SampleDataLoader loadBundle={() => [good, bad]} />)
    const results = await load()

    expect(within(results).getByText(/1 of 2 files valid. Total records: 2/)).toBeInTheDocument()
    const row = within(results)
      .getByRole('rowheader', { name: 'bad.dbf' })
      .closest('tr') as HTMLElement
    expect(row).toHaveTextContent('Failed:')
  })
})

describe('integration with manual upload', () => {
  it('keeps manual upload working alongside sample loading', async () => {
    render(
      <>
        <SampleDataLoader />
        <DBFUpload />
      </>
    )
    await load()
    fireEvent.change(screen.getByLabelText('Choose DBF file'), {
      target: { files: [DBFTestHelper.bufferToFile(DBFTestHelper.createSimpleDBF(), 'm.dbf')] }
    })
    expect(await screen.findByText('2 records declared')).toBeInTheDocument()
    expect(screen.getByText(/Total records: 347/)).toBeInTheDocument()
  })

  it('renders the button in the app and makes no network or storage calls', async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    render(<App />)
    expect(screen.getByLabelText('Choose DBF file')).toBeInTheDocument()
    await load()
    expect(screen.getByText(/Total records: 347/)).toBeInTheDocument()
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(setItem).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
    setItem.mockRestore()
  })
})
