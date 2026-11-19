import { useCallback, useReducer, useState } from 'react'
import DBFUpload from './components/DBFUpload'
import MappingEditor from './components/MappingEditor'
import PreviewPanel from './components/PreviewPanel'
import ReconciliationDashboard from './components/ReconciliationDashboard'
import ApprovalGate from './components/ApprovalGate'
import AuditTrailPanel from './components/AuditTrailPanel'
import { initialWorkflowState, workflowReducer } from './services/approvalGate'
import type { ReconciliationRun } from './types/approval'
import type { ReconciliationResult } from './types/reconciliation'
import SchemaInspector from './components/SchemaInspector'
import type { ConfirmedMapping, TableEditState } from './types/mapping'
import type { ParsedFile } from './types/schema'
import SampleDataLoader from './components/SampleDataLoader'
import './App.css'

const now = () => new Date().toISOString()

function App() {
  // Reconciliation run, review acknowledgment, explicit approval and the audit trail. One pure
  // reducer owns them, so they survive remounts and invalidation is applied atomically. Memory only.
  const [workflow, dispatch] = useReducer(workflowReducer, initialWorkflowState)

  // Parsed files live in React memory only; nothing is written to storage.
  const [parsedFiles, setParsedFiles] = useState<ParsedFile[]>([])

  const addParsedFiles = useCallback((incoming: ParsedFile[]) => {
    dispatch({
      type: 'invalidate',
      at: now(),
      reason: 'a source file was loaded or replaced.',
      fileNames: incoming.map(f => f.fileName)
    })
    setParsedFiles(previous => {
      const next = [...previous]
      for (const file of incoming) {
        const index = next.findIndex(f => f.fileName.toLowerCase() === file.fileName.toLowerCase())
        if (index >= 0) next[index] = file
        else next.push(file)
      }
      return next
    })
  }, [])

  // Trust is assigned here, by which loading action produced the file, never from its contents.
  const addSampleFiles = useCallback(
    (incoming: ParsedFile[]) =>
      addParsedFiles(incoming.map(f => ({ ...f, origin: 'bundled-synthetic' as const }))),
    [addParsedFiles]
  )
  const addParsedFile = useCallback(
    (file: ParsedFile) => addParsedFiles([{ ...file, origin: 'manual-upload' as const }]),
    [addParsedFiles]
  )
  const clearParsedFiles = useCallback(() => {
    dispatch({
      type: 'invalidate',
      at: now(),
      reason: 'all loaded files were cleared.',
      fileNames: 'all'
    })
    setParsedFiles([])
  }, [])

  // Single source of truth for every table's mapping edits and exact confirmed snapshot, keyed by
  // the loaded ParsedFile object. Selecting a different table in any panel never touches these.
  // A replaced or reloaded file is a new object, so its old edits and confirmation no longer apply.
  // Memory only.
  const [editStates, setEditStates] = useState<Map<ParsedFile, TableEditState>>(new Map())
  const [confirmations, setConfirmations] = useState<Map<ParsedFile, ConfirmedMapping>>(new Map())
  const confirmMapping = useCallback(
    (file: ParsedFile, confirmed: ConfirmedMapping) => {
      // Re-confirming an unchanged mapping keeps the existing snapshot, so nothing downstream moves.
      if (confirmations.get(file)?.signature === confirmed.signature) return
      dispatch({
        type: 'invalidate',
        at: now(),
        reason: `the confirmed mapping for ${file.fileName} changed.`,
        fileNames: [file.fileName]
      })
      setConfirmations(previous => new Map(previous).set(file, confirmed))
    },
    [confirmations]
  )
  const withdrawMapping = useCallback(
    (file: ParsedFile) => {
      if (!confirmations.has(file)) return
      dispatch({
        type: 'invalidate',
        at: now(),
        reason: `the mapping for ${file.fileName} was edited after confirmation.`,
        fileNames: [file.fileName]
      })
      setConfirmations(previous => {
        if (!previous.has(file)) return previous
        const next = new Map(previous)
        next.delete(file)
        return next
      })
    },
    [confirmations]
  )

  const onRunCompleted = useCallback(
    (result: ReconciliationResult, snapshot: ReconciliationRun['snapshot']) =>
      dispatch({ type: 'run-completed', at: now(), result, snapshot }),
    []
  )
  const onReviewChange = useCallback(
    (reviewed: boolean) => dispatch({ type: 'review-set', at: now(), reviewed }),
    []
  )
  const onApprovalOpened = useCallback(
    () => dispatch({ type: 'approval-dialog-opened', at: now() }),
    []
  )
  const onApprovalCancelled = useCallback(
    () => dispatch({ type: 'approval-cancelled', at: now() }),
    []
  )
  const liveConfirmations = new Map(
    [...confirmations].filter(([file]) => parsedFiles.includes(file))
  )
  // Passes raw state from this render only. The reducer decides; nothing here is a decision.
  const onApprovalSubmit = (phrase: string, runId: number | null, bindingKey: string | null) =>
    dispatch({
      type: 'approval-submitted',
      at: now(),
      phrase,
      submittedRunId: runId,
      submittedBindingKey: bindingKey,
      context: { files: parsedFiles, confirmations: liveConfirmations }
    })

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 to-blue-50 p-4 md:p-8">
      <div className="max-w-6xl mx-auto">
        <header className="mb-8 md:mb-12">
          <h1 className="text-3xl md:text-4xl font-bold text-slate-900 mb-2">
            LaunchForge AI — Legacy Revival Studio
          </h1>
          <p className="text-lg text-slate-600">
            Kiroween 2026 Resurrection Category — Secure browser-based legacy data modernization
          </p>
          <div className="mt-4 text-sm text-slate-500">
            Version 0.1.0 • DBF parser foundation verified • No data leaves your browser
          </div>
        </header>

        <main className="bg-white rounded-xl shadow-lg p-6 md:p-8">
          <SampleDataLoader onFilesParsed={addSampleFiles} />
          <DBFUpload onFileParsed={addParsedFile} />
          <SchemaInspector files={parsedFiles} onClear={clearParsedFiles} />
          <MappingEditor
            files={parsedFiles}
            confirmations={liveConfirmations}
            onConfirm={confirmMapping}
            onWithdraw={withdrawMapping}
            editStates={editStates}
            setEditStates={setEditStates}
          />
          <PreviewPanel files={parsedFiles} confirmations={liveConfirmations} />
          <ReconciliationDashboard
            files={parsedFiles}
            confirmations={liveConfirmations}
            run={workflow.run}
            withdrawn={workflow.runWithdrawn}
            onRunCompleted={onRunCompleted}
            onReviewChange={onReviewChange}
          />
          <ApprovalGate
            files={parsedFiles}
            confirmations={liveConfirmations}
            run={workflow.run}
            approval={workflow.approval}
            onOpened={onApprovalOpened}
            onCancelled={onApprovalCancelled}
            onSubmit={onApprovalSubmit}
          />
          <AuditTrailPanel events={workflow.audit} />
          <div className="mb-8">
            <h2 className="text-2xl font-semibold text-slate-800 mb-4">Project Status</h2>
            <div className="space-y-4">
              <div className="p-4 bg-green-50 border border-green-200 rounded-lg">
                <div className="flex items-center">
                  <div className="w-3 h-3 bg-green-500 rounded-full mr-3"></div>
                  <span className="font-medium text-green-800">Task 1.1 Complete</span>
                </div>
                <p className="mt-2 text-green-700">
                  React + TypeScript + Vite foundation established with strict TypeScript checking.
                </p>
              </div>

              <div className="p-4 bg-blue-50 border border-blue-200 rounded-lg">
                <div className="flex items-center">
                  <div className="w-3 h-3 bg-blue-500 rounded-full mr-3"></div>
                  <span className="font-medium text-blue-800">Next Steps</span>
                </div>
                <ul className="mt-2 space-y-1 text-blue-700">
                  <li>
                    • Task 1.2: DBF parser foundation implemented; compatibility checks pending
                  </li>
                  <li>• Task 1.3: Upload and validation UI implemented</li>
                  <li>• Task 1.4: Synthetic sample data and Load Sample Data implemented</li>
                  <li>
                    • Task 1.5: Schema Inspector implemented; pending independent browser acceptance
                  </li>
                  <li>
                    • Not started: mapping, reconciliation, approval, migration and IndexedDB
                    persistence
                  </li>
                </ul>
              </div>

              <div className="p-4 bg-yellow-50 border border-yellow-200 rounded-lg">
                <div className="flex items-center">
                  <div className="w-3 h-3 bg-yellow-500 rounded-full mr-3"></div>
                  <span className="font-medium text-yellow-800">Security Notice</span>
                </div>
                <p className="mt-2 text-yellow-700">
                  All processing occurs in-browser. No source data is transmitted externally.
                  Current parser coverage is limited to tested 32-byte-descriptor DBF layouts. Full
                  dBASE IV compatibility is not yet verified.
                </p>
              </div>
            </div>
          </div>

          <div className="border-t pt-6">
            <h3 className="text-xl font-semibold text-slate-800 mb-4">Available Commands</h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="bg-slate-50 p-4 rounded-lg">
                <code className="text-sm font-mono bg-slate-100 px-2 py-1 rounded">
                  npm run dev
                </code>
                <p className="mt-2 text-slate-600">Start development server</p>
              </div>
              <div className="bg-slate-50 p-4 rounded-lg">
                <code className="text-sm font-mono bg-slate-100 px-2 py-1 rounded">
                  npm run build
                </code>
                <p className="mt-2 text-slate-600">Create production build</p>
              </div>
              <div className="bg-slate-50 p-4 rounded-lg">
                <code className="text-sm font-mono bg-slate-100 px-2 py-1 rounded">
                  npm run test
                </code>
                <p className="mt-2 text-slate-600">Run test suite</p>
              </div>
              <div className="bg-slate-50 p-4 rounded-lg">
                <code className="text-sm font-mono bg-slate-100 px-2 py-1 rounded">
                  npm run lint
                </code>
                <p className="mt-2 text-slate-600">Check code quality</p>
              </div>
            </div>
          </div>
        </main>

        <footer className="mt-8 text-center text-slate-500 text-sm">
          <p>
            LaunchForge AI — Legacy Revival Studio • Kiro-Assisted Implementation •{' '}
            <span className="font-medium">No data leaves your browser</span>
          </p>
        </footer>
      </div>
    </div>
  )
}

export default App
