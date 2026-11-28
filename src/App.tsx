import { useCallback, useMemo, useReducer, useRef, useState } from 'react'
import type { SetStateAction } from 'react'
import DBFUpload from './components/DBFUpload'
import MappingEditor from './components/MappingEditor'
import PreviewPanel from './components/PreviewPanel'
import ReconciliationDashboard from './components/ReconciliationDashboard'
import ApprovalGate from './components/ApprovalGate'
import AuditTrailPanel from './components/AuditTrailPanel'
import {
  evaluateApprovalEligibility,
  initialWorkflowState,
  isApprovalCurrent,
  workflowReducer
} from './services/approvalGate'
import type {
  MigrationCommitAdapter,
  MigrationCommitResult,
  ReconciliationRun
} from './types/approval'
import {
  describeCommitResult,
  deriveWorkflowStage,
  evaluateCommitEligibility,
  sourcesForRun
} from './services/commitWorkflow'
import {
  buildAtomicMigrationRequest,
  createIndexedDbMigrationAdapter
} from './services/storage/migrationCommit'
import type { ReconciliationResult } from './types/reconciliation'
import SchemaInspector from './components/SchemaInspector'
import type { ConfirmedMapping, TableEditState } from './types/mapping'
import type { ParsedFile } from './types/schema'
import SampleDataLoader from './components/SampleDataLoader'
import './App.css'

const now = () => new Date().toISOString()

interface AppProps {
  /**
   * Storage adapter used only when the user clicks Commit. Defaults to the atomic browser-local
   * IndexedDB adapter; tests inject one backed by an isolated in-memory IndexedDB.
   */
  commitAdapter?: MigrationCommitAdapter
}

function App({ commitAdapter }: AppProps = {}) {
  // Reconciliation run, review acknowledgment, explicit approval, commit state and the audit
  // trail. One pure reducer owns them, so they survive remounts and invalidation is applied
  // atomically. Memory only.
  const [workflow, dispatch] = useReducer(workflowReducer, initialWorkflowState)
  const adapter = useMemo(() => commitAdapter ?? createIndexedDbMigrationAdapter(), [commitAdapter])

  // Set synchronously when a commit starts, so a second click or any queued change in the same
  // tick sees it before React re-renders. Every mutation handler below checks it.
  const commitLock = useRef(false)
  const attemptCounter = useRef(0)
  const blockIfCommitting = useCallback((what: string): boolean => {
    if (!commitLock.current) return false
    dispatch({ type: 'change-blocked', at: now(), what })
    return true
  }, [])

  // Parsed files live in React memory only; nothing is written to storage.
  const [parsedFiles, setParsedFiles] = useState<ParsedFile[]>([])
  // The exact original bytes each loaded ParsedFile was parsed from, keyed by that object.
  // Browser memory only: never persisted, transmitted or logged.
  const [sourceBytes, setSourceBytes] = useState<Map<ParsedFile, Uint8Array>>(new Map())

  const addParsedFiles = useCallback(
    (incoming: { file: ParsedFile; bytes: Uint8Array }[]) => {
      if (blockIfCommitting('loading or replacing a source file.')) return
      const names = new Set(incoming.map(i => i.file.fileName.toLowerCase()))
      // Bytes are attached to the final ParsedFile object in the same update, so a file and its
      // bytes can never be paired with another object. A replaced same-name file loses its bytes.
      setSourceBytes(previous => {
        const next = new Map([...previous].filter(([f]) => !names.has(f.fileName.toLowerCase())))
        for (const { file, bytes } of incoming) next.set(file, bytes)
        return next
      })
      dispatch({
        type: 'invalidate',
        at: now(),
        reason: 'a source file was loaded or replaced.',
        fileNames: incoming.map(i => i.file.fileName)
      })
      setParsedFiles(previous => {
        const next = [...previous]
        for (const { file } of incoming) {
          const index = next.findIndex(
            f => f.fileName.toLowerCase() === file.fileName.toLowerCase()
          )
          if (index >= 0) next[index] = file
          else next.push(file)
        }
        return next
      })
    },
    [blockIfCommitting]
  )

  // Trust is assigned here, by which loading action produced the file, never from its contents.
  const addSampleFiles = useCallback(
    (incoming: ParsedFile[], bytes?: Map<ParsedFile, Uint8Array>) =>
      addParsedFiles(
        incoming.flatMap(f => {
          const b = bytes?.get(f)
          return b ? [{ file: { ...f, origin: 'bundled-synthetic' as const }, bytes: b }] : []
        })
      ),
    [addParsedFiles]
  )
  const addParsedFile = useCallback(
    (file: ParsedFile, bytes?: Uint8Array) => {
      if (bytes) addParsedFiles([{ file: { ...file, origin: 'manual-upload' as const }, bytes }])
    },
    [addParsedFiles]
  )
  const clearParsedFiles = useCallback(() => {
    if (blockIfCommitting('clearing the loaded files.')) return
    setSourceBytes(new Map())
    dispatch({
      type: 'invalidate',
      at: now(),
      reason: 'all loaded files were cleared.',
      fileNames: 'all'
    })
    setParsedFiles([])
  }, [blockIfCommitting])

  // Single source of truth for every table's mapping edits and exact confirmed snapshot, keyed by
  // the loaded ParsedFile object. Selecting a different table in any panel never touches these.
  // A replaced or reloaded file is a new object, so its old edits and confirmation no longer apply.
  // Memory only.
  const [editStates, setEditStatesRaw] = useState<Map<ParsedFile, TableEditState>>(new Map())
  const setEditStates = useCallback(
    (action: SetStateAction<Map<ParsedFile, TableEditState>>) => {
      if (blockIfCommitting('editing a mapping.')) return
      setEditStatesRaw(action)
    },
    [blockIfCommitting]
  )
  const [confirmations, setConfirmations] = useState<Map<ParsedFile, ConfirmedMapping>>(new Map())
  const confirmMapping = useCallback(
    (file: ParsedFile, confirmed: ConfirmedMapping) => {
      if (blockIfCommitting('confirming a mapping.')) return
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
    [confirmations, blockIfCommitting]
  )
  const withdrawMapping = useCallback(
    (file: ParsedFile) => {
      if (blockIfCommitting('editing a confirmed mapping.')) return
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
    [confirmations, blockIfCommitting]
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
  const liveSourceBytes = new Map([...sourceBytes].filter(([file]) => parsedFiles.includes(file)))
  const commitEligibility = evaluateCommitEligibility({
    files: parsedFiles,
    confirmations: liveConfirmations,
    run: workflow.run,
    approval: workflow.approval,
    sourceBytes: liveSourceBytes,
    commit: workflow.commit
  })
  const approvalEligibility = evaluateApprovalEligibility({
    files: parsedFiles,
    confirmations: liveConfirmations,
    run: workflow.run
  })
  const workflowStage = deriveWorkflowStage({
    reviewed: workflow.run?.reviewed ?? false,
    approved: isApprovalCurrent(workflow.approval, approvalEligibility),
    commit: workflow.commit,
    commitForCurrent:
      workflow.commit.status !== 'idle' &&
      workflow.commit.bindingKey !== null &&
      workflow.commit.bindingKey === approvalEligibility.bindingKey
  })

  /**
   * The only migration write path: a deliberate user click. Authorization is recomputed from this
   * render's state immediately before the request is built, the lock is taken synchronously, and
   * the existing atomic adapter re-validates the whole request on its own.
   */
  const onCommit = async () => {
    if (commitLock.current) return
    const check = evaluateCommitEligibility({
      files: parsedFiles,
      confirmations: liveConfirmations,
      run: workflow.run,
      approval: workflow.approval,
      sourceBytes: liveSourceBytes,
      commit: workflow.commit
    })
    const run = workflow.run
    const approval = workflow.approval
    if (!check.canCommit || !run || !approval || check.bindingKey === null) return
    commitLock.current = true
    const attemptId = ++attemptCounter.current
    const committedAt = now()
    let request
    try {
      const { sources } = sourcesForRun(run, liveSourceBytes)
      request = buildAtomicMigrationRequest(
        approval,
        { files: parsedFiles, confirmations: liveConfirmations, run },
        sources,
        committedAt
      )
    } catch {
      commitLock.current = false
      dispatch({
        type: 'commit-refused',
        at: now(),
        reason: 'the approval is not current for this exact snapshot.'
      })
      return
    }
    const start = {
      type: 'commit-started' as const,
      at: committedAt,
      attemptId,
      runId: run.id,
      bindingKey: check.bindingKey
    }
    // The reducer is pure: confirm it accepts this start before any write is attempted.
    const predicted = workflowReducer(workflow, start)
    if (predicted.commit.status !== 'in-progress' || predicted.commit.attemptId !== attemptId) {
      commitLock.current = false
      dispatch({
        type: 'commit-refused',
        at: now(),
        reason: 'the workflow did not accept the commit start.'
      })
      return
    }
    dispatch(start)
    let result: MigrationCommitResult | null
    try {
      result = await adapter.commit(request)
    } catch {
      result = null // the adapter should never throw; if it does, the outcome is unknown
    }
    dispatch({ type: 'commit-finished', at: now(), attemptId, result })
    commitLock.current = false
  }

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
    <div className="launchforge-shell min-h-screen p-4 md:p-8">
      <div className="max-w-6xl mx-auto">
        <header className="launchforge-hero mb-8 md:mb-12">
          <div className="launchforge-hero-topline">
            <span className="launchforge-logo" aria-hidden="true">
              <svg viewBox="0 0 64 64" className="launchforge-logo-icon" fill="none">
                <path d="M37 5 12 36h19l-5 23 30-38H37l8-16h-8Z" fill="currentColor" />
              </svg>
            </span>
            <span className="launchforge-eyebrow">KIROWEEN 2026 / RESURRECTION</span>
            <span className="launchforge-hero-trust">LOCAL-FIRST · HUMAN-APPROVED</span>
          </div>
          <h1 className="text-3xl md:text-4xl font-bold text-slate-900 mb-2">
            LaunchForge AI — Legacy Revival Studio
          </h1>
          <p className="launchforge-hero-tagline">
            Resurrect legacy data. <strong>Preserve every record.</strong>
          </p>
          <p className="text-lg text-slate-600">
            Kiroween 2026 Resurrection Category — Secure browser-based legacy data modernization
          </p>
          <div className="launchforge-hero-facts mt-4 text-sm">
            Version 0.1.0 • Synthetic migration verified in Chrome • Browser-local IndexedDB
          </div>
        </header>

        {/* LAUNCHFORGE_HOW_START */}
        <section
          aria-labelledby="launchforge-how-title"
          className="mb-8 rounded-2xl border border-amber-400/70 bg-gradient-to-br from-[#09232f] via-[#103744] to-[#0e2938] p-5 text-white shadow-2xl md:p-8"
        >
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-extrabold tracking-widest text-amber-300">
              HOW LAUNCHFORGE WORKS
            </p>
            <span className="rounded-full border border-cyan-300/40 px-3 py-1 text-xs font-bold text-cyan-200">
              FOUR CONTROLLED PHASES
            </span>
          </div>
          <h2 id="launchforge-how-title" className="text-2xl font-extrabold text-white md:text-3xl">
            The method behind the migration.
          </h2>
          <p className="mb-6 mt-3 max-w-3xl text-sm leading-6 text-cyan-50">
            Understand the process before navigating the seven interactive stages below.
          </p>
          <ol className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <li className="rounded-xl border border-cyan-200/25 border-t-2 border-t-amber-400 bg-[#153746] p-3 md:p-4">
              <div className="mb-3 text-2xl font-black text-amber-300">01</div>
              <h3 className="mb-2 text-base font-bold text-white">Discover</h3>
              <p className="text-sm leading-5 text-cyan-50">
                Load DBF files and inspect their fields.
              </p>
            </li>
            <li className="rounded-xl border border-cyan-200/25 border-t-2 border-t-cyan-300 bg-[#153746] p-3 md:p-4">
              <div className="mb-3 text-2xl font-black text-cyan-200">02</div>
              <h3 className="mb-2 text-base font-bold text-white">Transform</h3>
              <p className="text-sm leading-5 text-cyan-50">
                Confirm field mappings and preview results.
              </p>
            </li>
            <li className="rounded-xl border border-cyan-200/25 border-t-2 border-t-pink-300 bg-[#153746] p-3 md:p-4">
              <div className="mb-3 text-2xl font-black text-pink-200">03</div>
              <h3 className="mb-2 text-base font-bold text-white">Verify</h3>
              <p className="text-sm leading-5 text-cyan-50">
                Reconcile finances and review exceptions.
              </p>
            </li>
            <li className="rounded-xl border border-cyan-200/25 border-t-2 border-t-amber-400 bg-[#153746] p-3 md:p-4">
              <div className="mb-3 text-2xl font-black text-amber-300">04</div>
              <h3 className="mb-2 text-base font-bold text-white">Authorize</h3>
              <p className="text-sm leading-5 text-cyan-50">
                Approve explicitly, then commit to browser-local IndexedDB.
              </p>
            </li>
          </ol>
          <p className="mt-5 rounded-lg border-l-4 border-amber-300 bg-amber-300/10 p-3 text-sm leading-6 text-amber-100">
            Migration commits require explicit approval and a separate, deliberate Commit action.
          </p>
        </section>
        {/* LAUNCHFORGE_HOW_END */}
        <section className="launchforge-journey mb-8" aria-labelledby="launchforge-journey-title">
          <p className="launchforge-journey-eyebrow">THE RESURRECTION JOURNEY</p>
          <h2 id="launchforge-journey-title">Legacy in. Verified out.</h2>
          <p className="launchforge-journey-help">
            Seven controlled stages. Select a stage to navigate; completion is not implied.
          </p>
          <ol className="launchforge-journey-steps">
            <li>
              <a href="#launchforge-nav-load">Load</a>
            </li>
            <li>
              <a href="#launchforge-nav-inspect">Inspect</a>
            </li>
            <li>
              <a href="#launchforge-nav-map">Map</a>
            </li>
            <li>
              <a href="#launchforge-nav-preview">Preview</a>
            </li>
            <li>
              <a href="#launchforge-nav-reconcile">Reconcile</a>
            </li>
            <li>
              <a href="#launchforge-nav-approve">Approve</a>
            </li>
            <li>
              <a href="#launchforge-nav-commit">Commit</a>
            </li>
          </ol>
        </section>

        <main className="launchforge-workbench rounded-xl shadow-lg p-6 md:p-8">
          <div
            id="launchforge-nav-load"
            className="launchforge-nav-target"
            tabIndex={-1}
            aria-label="Source loading"
          />
          <SampleDataLoader onFilesParsed={addSampleFiles} />
          <DBFUpload onFileParsed={addParsedFile} />
          <div
            id="launchforge-nav-inspect"
            className="launchforge-nav-target"
            tabIndex={-1}
            aria-label="Schema inspection"
          />
          <SchemaInspector files={parsedFiles} onClear={clearParsedFiles} />
          <div
            id="launchforge-nav-map"
            className="launchforge-nav-target"
            tabIndex={-1}
            aria-label="Mapping editor"
          />
          <MappingEditor
            files={parsedFiles}
            confirmations={liveConfirmations}
            onConfirm={confirmMapping}
            onWithdraw={withdrawMapping}
            editStates={editStates}
            setEditStates={setEditStates}
          />
          <div
            id="launchforge-nav-preview"
            className="launchforge-nav-target"
            tabIndex={-1}
            aria-label="Transformation preview"
          />
          <PreviewPanel files={parsedFiles} confirmations={liveConfirmations} />
          <div
            id="launchforge-nav-reconcile"
            className="launchforge-nav-target"
            tabIndex={-1}
            aria-label="Financial reconciliation"
          />
          <ReconciliationDashboard
            files={parsedFiles}
            confirmations={liveConfirmations}
            run={workflow.run}
            withdrawn={workflow.runWithdrawn}
            onRunCompleted={onRunCompleted}
            onReviewChange={onReviewChange}
            stage={workflowStage}
          />
          <div
            id="launchforge-nav-approve"
            className="launchforge-nav-target"
            tabIndex={-1}
            aria-label="Migration approval"
          />
          <div
            id="launchforge-nav-commit"
            className="launchforge-nav-target"
            tabIndex={-1}
            aria-label="Commit controls inside migration approval"
          />
          <ApprovalGate
            files={parsedFiles}
            confirmations={liveConfirmations}
            run={workflow.run}
            approval={workflow.approval}
            onOpened={onApprovalOpened}
            onCancelled={onApprovalCancelled}
            onSubmit={onApprovalSubmit}
            commit={workflow.commit}
            commitEligibility={commitEligibility}
            commitResult={
              workflow.commit.status === 'finished'
                ? describeCommitResult(workflow.commit.result)
                : null
            }
            onCommit={() => void onCommit()}
          />
          <AuditTrailPanel events={workflow.audit} />
          <div className="mb-8">
            <h2 className="launchforge-support-heading text-2xl font-semibold mb-4">
              Project Status
            </h2>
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
                  <span className="font-medium text-blue-800">Implementation Status</span>
                </div>
                <ul className="mt-2 space-y-1 text-blue-700">
                  <li>
                    • Task 1.2: DBF parser foundation implemented; compatibility checks pending
                  </li>
                  <li>• Task 1.3: Upload and validation UI implemented</li>
                  <li>• Task 1.4: Synthetic sample data and Load Sample Data implemented</li>
                  <li>
                    • Task 1.5: Schema Inspector implemented; synthetic browser acceptance completed
                  </li>
                  <li>
                    • Implemented and browser-verified with synthetic data: mappings,
                    reconciliation, explicit approval, atomic IndexedDB migration, persistence and
                    duplicate detection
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
            <h3 className="launchforge-support-heading text-xl font-semibold mb-4">
              Available Commands
            </h3>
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
            <span className="font-medium">
              Core migration stays in this browser; optional AI may contact a configured model
              service
            </span>
          </p>
        </footer>
      </div>
    </div>
  )
}

export default App
