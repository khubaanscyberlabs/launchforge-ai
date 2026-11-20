import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import SampleDataLoader from './SampleDataLoader'
import DBFUpload from './DBFUpload'
import { generateSyntheticDBFFiles } from '@/services/syntheticData'
import type { ParsedFile } from '@/types/schema'

describe('byte retention at load time', () => {
  it('Load Sample Data hands over all five parsed files with their exact bytes, keyed by object', async () => {
    const onFilesParsed = vi.fn<(files: ParsedFile[], bytes: Map<ParsedFile, Uint8Array>) => void>()
    render(<SampleDataLoader onFilesParsed={onFilesParsed} />)
    fireEvent.click(screen.getByRole('button', { name: 'Load Sample Data' }))
    await waitFor(() => expect(onFilesParsed).toHaveBeenCalledTimes(1))
    const [parsed, bytes] = onFilesParsed.mock.calls[0]
    const generated = generateSyntheticDBFFiles()
    expect(parsed).toHaveLength(5)
    expect(bytes.size).toBe(5)
    for (const file of parsed) {
      const original = generated.find(g => g.fileName === file.fileName)!.bytes
      expect(bytes.get(file)).toEqual(original)
      expect(bytes.get(file)!.byteLength).toBe(original.byteLength)
      expect(file.header.recordCount).toBeGreaterThan(0)
      expect(file).not.toHaveProperty('origin') // provenance is assigned by the app, not the loader
    }
    expect(new Set([...bytes.values()].map(b => b.buffer)).size).toBe(5)
  })

  it('a manual upload hands over the parsed file with the exact uploaded bytes', async () => {
    const onFileParsed = vi.fn<(file: ParsedFile, bytes: Uint8Array) => void>()
    render(<DBFUpload onFileParsed={onFileParsed} />)
    const original = generateSyntheticDBFFiles().find(f => f.fileName === 'payments.dbf')!.bytes
    fireEvent.change(screen.getByLabelText('Choose DBF file'), {
      target: { files: [new File([original as BlobPart], 'payments.dbf')] }
    })
    await waitFor(() => expect(onFileParsed).toHaveBeenCalledTimes(1))
    const [file, bytes] = onFileParsed.mock.calls[0]
    expect(file.fileName).toBe('payments.dbf')
    expect(bytes).toEqual(original)
    expect(file).not.toHaveProperty('origin')
  })

  it('a rejected upload hands over nothing', async () => {
    const onFileParsed = vi.fn()
    render(<DBFUpload onFileParsed={onFileParsed} />)
    fireEvent.change(screen.getByLabelText('Choose DBF file'), {
      target: { files: [new File([new Uint8Array([0x03])], 'bad.dbf')] }
    })
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(onFileParsed).not.toHaveBeenCalled()
  })
})
