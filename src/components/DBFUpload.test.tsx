import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import '@testing-library/jest-dom/vitest'
import DBFUpload from './DBFUpload'
import { DBFTestHelper } from '@/test/fixtures/dbfTestHelpers'

describe('DBF upload UI', () => {
  it('shows the local-processing notice and input', () => {
    render(<DBFUpload />)

    expect(screen.getByLabelText('Choose DBF file')).toBeInTheDocument()
    expect(screen.getByText(/File contents are processed locally/)).toBeInTheDocument()
  })

  it('rejects a non-DBF extension', async () => {
    render(<DBFUpload />)

    fireEvent.change(screen.getByLabelText('Choose DBF file'), {
      target: { files: [new File(['invalid'], 'notes.txt')] }
    })

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Select a file with a .dbf extension.'
    )
  })

  it('rejects an empty DBF file', async () => {
    render(<DBFUpload />)

    fireEvent.change(screen.getByLabelText('Choose DBF file'), {
      target: { files: [new File([], 'empty.dbf')] }
    })

    expect(await screen.findByRole('alert')).toHaveTextContent('The selected file is empty.')
  })

  it('parses a valid synthetic DBF and displays metadata', async () => {
    render(<DBFUpload />)

    const file = DBFTestHelper.bufferToFile(DBFTestHelper.createSimpleDBF(), 'synthetic.DBF')

    fireEvent.change(screen.getByLabelText('Choose DBF file'), {
      target: { files: [file] }
    })

    expect(await screen.findByText('2 records declared')).toBeInTheDocument()

    expect(screen.getByText('5 fields')).toBeInTheDocument()
    expect(screen.getByText('AMOUNT')).toBeInTheDocument()
  })

  it('rejects malformed DBF data without displaying success', async () => {
    render(<DBFUpload />)

    fireEvent.change(screen.getByLabelText('Choose DBF file'), {
      target: {
        files: [new File([new Uint8Array([0x03])], 'bad.dbf')]
      }
    })

    expect(await screen.findByRole('alert')).toBeInTheDocument()

    expect(screen.queryByText('Validation successful')).not.toBeInTheDocument()
  })
})
