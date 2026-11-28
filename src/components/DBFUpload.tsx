import { useId, useRef, useState } from 'react'
import type { ChangeEvent, DragEvent } from 'react'
import { parseSourceSnapshot, readSourceSnapshot } from '@/services/sourceBytes'
import type { ParseResult } from '@/types/dbf'
import type { ParsedFile } from '@/types/schema'

const MAX_BYTES = 50 * 1024 * 1024

interface UploadState {
  filename: string
  result: ParseResult | null
  error: string | null
  parsing: boolean
}

const initialState: UploadState = {
  filename: '',
  result: null,
  error: null,
  parsing: false
}

interface DBFUploadProps {
  /** Receives each successfully validated file so other panels can inspect it. */
  /** Also receives the exact original byte snapshot the file was parsed from. */
  onFileParsed?: (file: ParsedFile, sourceBytes: Uint8Array) => void
}

export default function DBFUpload({ onFileParsed }: DBFUploadProps = {}) {
  const uid = useId()
  const [state, setState] = useState<UploadState>(initialState)
  const [dragging, setDragging] = useState(false)
  const requestId = useRef(0)

  async function processFile(file: File | undefined) {
    if (!file) return

    const currentRequest = ++requestId.current

    setState({
      filename: file.name,
      result: null,
      error: null,
      parsing: true
    })

    let rejection: string | null = null

    if (!file.name.toLowerCase().endsWith('.dbf')) {
      rejection = 'Select a file with a .dbf extension.'
    } else if (file.size === 0) {
      rejection = 'The selected file is empty.'
    } else if (file.size > MAX_BYTES) {
      rejection = 'The file exceeds the 50 MB maximum.'
    }

    if (rejection !== null) {
      setState({
        filename: file.name,
        result: null,
        error: rejection,
        parsing: false
      })
      return
    }

    try {
      // Read once; parse and retain that exact snapshot.
      const snapshot = await readSourceSnapshot(file)
      const result = parseSourceSnapshot(snapshot)

      if (requestId.current !== currentRequest) return

      if (!result.success || result.validationReport.hasErrors) {
        const fatalFinding = result.validationReport.findings.find(
          finding => finding.severity === 'ERROR'
        )

        setState({
          filename: file.name,
          result: null,
          error: result.error ?? fatalFinding?.message ?? 'DBF validation failed.',
          parsing: false
        })
        return
      }

      setState({
        filename: file.name,
        result,
        error: null,
        parsing: false
      })

      if (result.header && result.descriptors && result.records) {
        onFileParsed?.(
          {
            fileName: file.name,
            header: result.header,
            descriptors: result.descriptors,
            records: result.records,
            warnings: result.validationReport.findings
              .filter(finding => finding.severity === 'WARNING')
              .map(finding => finding.message)
          },
          snapshot
        )
      }
    } catch {
      if (requestId.current !== currentRequest) return

      setState({
        filename: file.name,
        result: null,
        error: 'Unable to read or validate the selected DBF file.',
        parsing: false
      })
    }
  }

  function handleSelection(event: ChangeEvent<HTMLInputElement>) {
    const selected = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    void processFile(selected)
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault()
    setDragging(false)
    void processFile(event.dataTransfer.files[0])
  }

  const header = state.result?.header
  const descriptors = state.result?.descriptors ?? []
  const warnings =
    state.result?.validationReport.findings.filter(finding => finding.severity === 'WARNING') ?? []

  return (
    <section
      aria-labelledby="dbf-upload-title"
      className="mb-10 rounded-xl border border-slate-200 bg-slate-50 p-5 md:p-7"
    >
      <h2 id="dbf-upload-title" className="mb-2 text-2xl font-semibold text-slate-900">
        Load a legacy DBF file
      </h2>

      <p className="mb-4 text-sm text-slate-600">
        Select a .dbf file up to 50 MB. File contents are processed locally in your browser and are
        not uploaded.
      </p>

      <div
        onDragOver={event => {
          event.preventDefault()
          setDragging(true)
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
        className={
          'rounded-lg border-2 border-dashed p-6 ' +
          (dragging ? 'border-blue-500 bg-blue-50' : 'border-slate-300 bg-white')
        }
      >
        <p className="mb-3 font-medium text-slate-800">
          Drag and drop a DBF file here, or choose one below.
        </p>

        <input
          id={`${uid}-file`}
          name="dbf-file"
          type="file"
          accept=".dbf,.DBF"
          aria-label="Choose DBF file"
          onChange={handleSelection}
          className="block w-full text-sm text-slate-700"
        />
      </div>

      <p className="mt-3 text-sm text-emerald-800">
        No data leaves your browser. Full dBASE IV compatibility has not yet been verified.
      </p>

      <p className="mt-2 text-xs text-slate-500">
        Background parsing for larger files is still pending.
      </p>

      {state.parsing && (
        <p role="status" className="mt-4 text-blue-800">
          Validating {state.filename}…
        </p>
      )}

      {state.error && (
        <p
          role="alert"
          className="mt-4 rounded-md border border-red-200 bg-red-50 p-3 text-red-800"
        >
          {state.error}
        </p>
      )}

      {header && (
        <div className="mt-6" aria-label="DBF validation summary">
          <h3 className="text-lg font-semibold text-slate-900">Validation successful</h3>

          <p className="mt-2 text-sm text-slate-700">File: {state.filename}</p>

          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="rounded-md bg-white p-3">
              <p className="text-xs text-slate-500">Version byte</p>
              <p className="font-semibold">0x{header.version.toString(16).padStart(2, '0')}</p>
            </div>

            <div className="rounded-md bg-white p-3">
              <p className="text-xs text-slate-500">Fields</p>
              <p className="font-semibold">{descriptors.length} fields</p>
            </div>

            <div className="rounded-md bg-white p-3">
              <p className="text-xs text-slate-500">Records</p>
              <p className="font-semibold">{header.recordCount} records declared</p>
            </div>
          </div>

          <h4 className="mt-6 mb-2 font-semibold text-slate-800">Field descriptors</h4>

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-slate-300">
                  <th scope="col" className="p-2">
                    Field
                  </th>
                  <th scope="col" className="p-2">
                    Type
                  </th>
                  <th scope="col" className="p-2">
                    Length
                  </th>
                  <th scope="col" className="p-2">
                    Decimals
                  </th>
                </tr>
              </thead>

              <tbody>
                {descriptors.map((field, index) => (
                  <tr key={index} className="border-b border-slate-200">
                    <td className="p-2">{field.name}</td>
                    <td className="p-2">{field.type}</td>
                    <td className="p-2">{field.length}</td>
                    <td className="p-2">{field.decimalCount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {warnings.length > 0 && (
            <div
              aria-label="DBF validation warnings"
              className="mt-4 rounded-md border border-amber-200 bg-amber-50 p-4"
            >
              <h4 className="font-semibold text-amber-900">Validation warnings</h4>

              <ul className="mt-2 list-disc pl-5 text-sm text-amber-900">
                {warnings.map((warning, index) => (
                  <li key={index}>{warning.message}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </section>
  )
}
