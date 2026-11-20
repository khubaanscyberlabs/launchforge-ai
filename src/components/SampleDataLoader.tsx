import { useEffect, useRef, useState } from 'react'
import { parseSourceSnapshot, readSourceSnapshot } from '@/services/sourceBytes'
import type { ParsedFile } from '@/types/schema'
import {
  SYNTHETIC_CURRENCY,
  SYNTHETIC_TABLE_SPECS,
  createSyntheticBundleFiles
} from '@/services/syntheticData'

interface SampleFileResult {
  fileName: string
  ok: boolean
  fieldCount: number
  recordCount: number
  warnings: string[]
  error: string | null
  parsed?: ParsedFile
  /** The exact bytes `parsed` was produced from. */
  bytes?: Uint8Array
}

interface SampleDataLoaderProps {
  /** Supplies the sample files. Defaults to the bundled synthetic generator. */
  loadBundle?: () => File[]
  /**
   * Receives the validated parsed files, plus the exact original byte snapshot each one was parsed
   * from, keyed by that ParsedFile object.
   */
  onFilesParsed?: (files: ParsedFile[], sourceBytes: Map<ParsedFile, Uint8Array>) => void
}

async function validateFile(file: File): Promise<SampleFileResult> {
  try {
    const snapshot = await readSourceSnapshot(file)
    const result = parseSourceSnapshot(snapshot)
    const findings = result.validationReport.findings
    if (!result.success || result.validationReport.hasErrors) {
      const fatal = findings.find(finding => finding.severity === 'ERROR')
      return {
        fileName: file.name,
        ok: false,
        fieldCount: result.descriptors?.length ?? 0,
        recordCount: 0,
        warnings: [],
        error: result.error ?? fatal?.message ?? 'DBF validation failed.'
      }
    }
    const warnings = findings.filter(f => f.severity === 'WARNING').map(f => f.message)
    return {
      fileName: file.name,
      ok: true,
      fieldCount: result.descriptors?.length ?? 0,
      recordCount: result.header?.recordCount ?? 0,
      warnings,
      error: null,
      bytes: snapshot,
      parsed:
        result.header && result.descriptors && result.records
          ? {
              fileName: file.name,
              header: result.header,
              descriptors: result.descriptors,
              records: result.records,
              warnings
            }
          : undefined
    }
  } catch {
    return {
      fileName: file.name,
      ok: false,
      fieldCount: 0,
      recordCount: 0,
      warnings: [],
      error: 'Unable to read or validate this file.'
    }
  }
}

export default function SampleDataLoader({
  loadBundle = createSyntheticBundleFiles,
  onFilesParsed
}: SampleDataLoaderProps) {
  const [loading, setLoading] = useState(false)
  const [results, setResults] = useState<SampleFileResult[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const busy = useRef(false)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  async function handleLoad() {
    if (busy.current) return // ignore rapid repeated clicks
    busy.current = true
    setLoading(true)
    setError(null)
    setResults(null)

    try {
      const files = loadBundle()
      if (files.length === 0) throw new Error('empty bundle')
      const validated: SampleFileResult[] = []
      for (const file of files) validated.push(await validateFile(file))
      if (mounted.current) {
        setResults(validated)
        const parsed = validated.flatMap(r => (r.parsed && r.bytes ? [r.parsed] : []))
        const sourceBytes = new Map(
          validated.flatMap(r => (r.parsed && r.bytes ? [[r.parsed, r.bytes] as const] : []))
        )
        if (parsed.length > 0) onFilesParsed?.(parsed, sourceBytes)
      }
    } catch {
      if (mounted.current) setError('Unable to load the sample data bundle.')
    } finally {
      busy.current = false
      if (mounted.current) setLoading(false)
    }
  }

  const loaded = results?.filter(r => r.ok) ?? []
  const totalRecords = loaded.reduce((sum, r) => sum + r.recordCount, 0)

  return (
    <section
      aria-labelledby="sample-data-title"
      className="mb-10 rounded-xl border border-slate-200 bg-slate-50 p-5 md:p-7"
    >
      <h2 id="sample-data-title" className="mb-2 text-2xl font-semibold text-slate-900">
        Try the synthetic sample data
      </h2>
      <p className="mb-4 text-sm text-slate-600">
        Loads five fictional dBase III files (products, suppliers, purchases, payments, supplier
        credits). They are generated and validated in your browser. Nothing is uploaded or stored.
      </p>

      <button
        type="button"
        onClick={() => void handleLoad()}
        disabled={loading}
        aria-busy={loading}
        className="rounded-md bg-blue-700 px-4 py-2 font-medium text-white hover:bg-blue-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:bg-slate-400"
      >
        {loading ? 'Loading sample data…' : 'Load Sample Data'}
      </button>

      {loading && (
        <p role="status" className="mt-4 text-blue-800">
          Validating sample files…
        </p>
      )}

      {error && (
        <p
          role="alert"
          className="mt-4 rounded-md border border-red-200 bg-red-50 p-3 text-red-800"
        >
          {error}
        </p>
      )}

      {results && (
        <div className="mt-6" aria-label="Sample data validation results">
          <p role="status" className="mb-3 font-semibold text-slate-900">
            {loaded.length} of {results.length} files valid. Total records: {totalRecords}
          </p>

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <caption className="sr-only">Sample file validation results</caption>
              <thead>
                <tr className="border-b border-slate-300">
                  <th scope="col" className="p-2">
                    File
                  </th>
                  <th scope="col" className="p-2">
                    Fields
                  </th>
                  <th scope="col" className="p-2">
                    Records
                  </th>
                  <th scope="col" className="p-2">
                    Status
                  </th>
                  <th scope="col" className="p-2">
                    Warnings
                  </th>
                </tr>
              </thead>
              <tbody>
                {results.map(r => (
                  <tr key={r.fileName} className="border-b border-slate-200">
                    <th scope="row" className="p-2 font-medium">
                      {r.fileName}
                    </th>
                    <td className="p-2">{r.fieldCount}</td>
                    <td className="p-2">{r.recordCount}</td>
                    <td className="p-2">{r.ok ? 'Valid' : `Failed: ${r.error}`}</td>
                    <td className="p-2">
                      {r.warnings.length === 0 ? 'None' : r.warnings.join('; ')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <details className="mt-6 rounded-md bg-white p-4">
        <summary className="cursor-pointer font-semibold text-slate-900">
          Sample data schema reference
        </summary>
        <p className="mt-3 text-sm text-slate-700">
          Monetary fields are integer minor units (1/{SYNTHETIC_CURRENCY.minorUnitsPerUnit} of the
          base unit; 1250 means 12.50). Currency: fictional {SYNTHETIC_CURRENCY.code} demo ledger.
        </p>
        {SYNTHETIC_TABLE_SPECS.map(spec => (
          <div key={spec.fileName} className="mt-4">
            <h3 className="font-semibold text-slate-800">{spec.fileName}</h3>
            <p className="text-sm text-slate-600">{spec.purpose}</p>
            <div className="overflow-x-auto">
              <table className="mt-2 w-full border-collapse text-left text-sm">
                <caption className="sr-only">Fields of {spec.fileName}</caption>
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
                      Unit
                    </th>
                    <th scope="col" className="p-2">
                      Description
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {spec.fields.map(field => (
                    <tr key={field.name} className="border-b border-slate-200">
                      <td className="p-2 font-mono">{field.name}</td>
                      <td className="p-2">{field.type}</td>
                      <td className="p-2">{field.length}</td>
                      <td className="p-2">{field.monetary ? 'minor units' : ''}</td>
                      <td className="p-2">{field.description}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {spec.references.length > 0 && (
              <p className="mt-1 text-sm text-slate-600">
                References:{' '}
                {spec.references.map(r => `${r.field} → ${r.table}.${r.targetField}`).join(', ')}
              </p>
            )}
          </div>
        ))}
      </details>
    </section>
  )
}
