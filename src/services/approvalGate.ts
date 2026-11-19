/**
 * Human approval gate: pure eligibility, binding, summary and workflow logic.
 *
 * Nothing here persists data, performs I/O or commits a migration. Approval is recorded in
 * session memory only and is bound to one exact reconciliation snapshot; any change to the
 * loaded files, confirmed mappings, denomination provenance or reconciliation invalidates it.
 */

import type {
  ApprovalEligibility,
  AuditEvent,
  MigrationCommitRequest,
  MigrationSummary,
  MigrationSummaryTable,
  ProvenanceGroup,
  ReconciliationRun,
  RecordedApproval,
  RunTableSnapshot
} from '@/types/approval'
import type { ConfirmedMapping } from '@/types/mapping'
import type { ReconTable, ReconciliationResult } from '@/types/reconciliation'
import type { ParsedFile } from '@/types/schema'
import { RECON_TABLES, generateReconciliationReport } from './reconciliation'

export const APPROVAL_PHRASE = 'APPROVE MIGRATION'

/** Exact, case-sensitive match. No trimming, no normalisation. */
export function validateConfirmationPhrase(input: string): boolean {
  return input === APPROVAL_PHRASE
}

export const COMMIT_UNAVAILABLE_REASON =
  'Commit is not available yet: the atomic browser-local IndexedDB storage adapter is pending the next milestone. No data will be written.'

export const DEMO_STORE_DESCRIPTION =
  'Isolated browser-local IndexedDB demo store in this browser profile only. No customer or production database is involved.'

// ---------------------------------------------------------------------------------------------
// Identity and currency
// ---------------------------------------------------------------------------------------------

const identities = new WeakMap<object, number>()
let nextIdentity = 1

/** Stable per-object token for this session. Different objects always get different tokens. */
export function identityToken(value: object): number {
  let token = identities.get(value)
  if (token === undefined) {
    token = nextIdentity++
    identities.set(value, token)
  }
  return token
}

export function loadedFileFor(table: ReconTable, files: ParsedFile[]): ParsedFile | undefined {
  return files.find(f => f.fileName.toLowerCase() === `${table}.dbf`)
}

/**
 * True only if every table still has the exact loaded file object and the exact confirmed
 * mapping object (same signature) that the run used.
 */
export function isRunCurrent(
  run: ReconciliationRun,
  files: ParsedFile[],
  confirmations: Map<ParsedFile, ConfirmedMapping>
): boolean {
  return RECON_TABLES.every(table => {
    const used = run.snapshot[table]
    const loaded = loadedFileFor(table, files)
    const confirmed = loaded ? confirmations.get(loaded) : undefined
    return (
      !!used &&
      !!loaded &&
      !!confirmed &&
      used.file === loaded &&
      used.mapping === confirmed &&
      used.signature === confirmed.signature
    )
  })
}

/** Binding of an approval to the exact run, file identities, signatures and provenance. */
export function approvalBindingKey(
  run: ReconciliationRun,
  files: ParsedFile[],
  confirmations: Map<ParsedFile, ConfirmedMapping>
): string | null {
  if (!isRunCurrent(run, files, confirmations)) return null
  const parts = RECON_TABLES.map(table => {
    const s = run.snapshot[table] as RunTableSnapshot
    const claim = s.mapping.table.confirmation
    return [
      table,
      identityToken(s.file),
      identityToken(s.mapping),
      s.signature,
      s.file.origin ?? 'unknown',
      claim?.denomination ?? 'none',
      claim?.denominationSource ?? 'none',
      claim?.confirmedAt ?? 'automatic'
    ]
  })
  return JSON.stringify([run.id, identityToken(run.result), run.result.status, parts])
}

// ---------------------------------------------------------------------------------------------
// Eligibility
// ---------------------------------------------------------------------------------------------

/** Raw loaded-file and confirmed-mapping state. Contains no decisions. */
export interface ApprovalSourceContext {
  files: ParsedFile[]
  confirmations: Map<ParsedFile, ConfirmedMapping>
}

export interface ApprovalContext extends ApprovalSourceContext {
  run: ReconciliationRun | null
}

export function evaluateApprovalEligibility(ctx: ApprovalContext): ApprovalEligibility {
  const reasons: string[] = []
  const missing = RECON_TABLES.filter(t => {
    const f = loadedFileFor(t, ctx.files)
    return !f || !ctx.confirmations.has(f)
  })
  if (missing.length > 0) {
    reasons.push(`Mappings not confirmed: ${missing.map(t => `${t}.dbf`).join(', ')}.`)
  }
  const run = ctx.run
  if (!run) {
    reasons.push('No current reconciliation result. Run reconciliation first.')
    return { eligible: false, reasons, bindingKey: null }
  }
  const bindingKey = approvalBindingKey(run, ctx.files, ctx.confirmations)
  if (bindingKey === null) {
    reasons.push('The reconciliation result is out of date. Run reconciliation again.')
  }
  const r = run.result
  if (r.status !== 'passed' && r.status !== 'passed-with-warnings') {
    reasons.push(`Reconciliation status is ${r.status}. Only passed results can be approved.`)
  }
  if (r.blockers.length > 0) reasons.push('Reconciliation has blockers.')
  const errorCount = r.exceptions.filter(e => e.severity === 'error').length
  if (errorCount > 0) reasons.push(`Reconciliation has ${errorCount} error-level exception(s).`)
  if (r.invariantHolds !== true) reasons.push('Financial invariant check did not pass.')
  if (!r.aggregate || !r.aggregate.complete) reasons.push('Financial totals are incomplete.')
  if (!run.reviewed) {
    reasons.push('Acknowledge "I have reviewed the reconciliation" first. This is not approval.')
  }
  return { eligible: reasons.length === 0, reasons, bindingKey }
}

export function isApprovalCurrent(
  approval: RecordedApproval | null,
  eligibility: ApprovalEligibility
): boolean {
  return (
    approval !== null &&
    eligibility.eligible &&
    eligibility.bindingKey !== null &&
    approval.bindingKey === eligibility.bindingKey
  )
}

// ---------------------------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------------------------

const PRIMARY_KEY: Record<ReconTable, string> = {
  suppliers: 'SUPP_ID',
  products: 'PROD_ID',
  purchases: 'PURCH_ID',
  payments: 'PAY_ID',
  supplier_credits: 'CREDIT_ID'
}

function provenanceGroups(mapping: ConfirmedMapping): ProvenanceGroup[] {
  const groups: ProvenanceGroup[] = []
  for (const group of ['identifier', 'monetary', 'general'] as const) {
    const fields = mapping.table.fields.filter(f => f.mapping.role === group)
    if (fields.length === 0) continue
    const ai = fields.filter(f => f.mapping.provenance === 'ai-assisted').length
    const det = fields.length - ai
    groups.push({
      group,
      fields: fields.map(f => f.mapping.legacyField.name),
      deterministic: det,
      aiAssisted: ai,
      label:
        ai === 0
          ? 'Deterministic'
          : det === 0
            ? 'AI-assisted'
            : 'Mixed (AI-assisted and Deterministic)'
    })
  }
  return groups
}

/** Rejected = distinct active records with an error-level exception, from the actual result. */
function rejectedRows(result: ReconciliationResult, table: ReconTable): number {
  const keys = new Set<string>()
  for (const e of result.exceptions) {
    if (e.severity !== 'error' || e.table !== table) continue
    if (e.row !== undefined) keys.add(`row:${e.row}`)
    else if (e.recordId !== undefined && e.field === PRIMARY_KEY[table])
      keys.add(`id:${e.recordId}`)
  }
  return keys.size
}

export function buildMigrationSummary(run: ReconciliationRun): MigrationSummary {
  const r = run.result
  const tables: MigrationSummaryTable[] = RECON_TABLES.flatMap(table => {
    const s = run.snapshot[table]
    const file = r.fileSummaries.find(f => f.table === table)
    const audit = r.tableAudits.find(a => a.table === table)
    if (!s || !file || !audit) return []
    const rejected = rejectedRows(r, table)
    return [
      {
        table,
        fileName: file.fileName,
        fileOrigin: audit.fileOrigin,
        denomination: audit.denomination,
        denominationSource: audit.denominationSource,
        confirmedAt: audit.confirmedAt,
        parsedRecords: file.parsedRecords,
        acceptedRecords: file.activeRecords - rejected,
        excludedRecords: file.deletedExcluded,
        rejectedRecords: rejected,
        provenance: provenanceGroups(s.mapping)
      }
    ]
  })
  return {
    runId: run.id,
    reconciliationCompletedAt: run.completedAt,
    status: r.status,
    tables,
    totals: {
      totalPurchases: r.aggregate?.totalPurchases ?? null,
      totalPayments: r.aggregate?.totalPayments ?? null,
      totalCredits: r.aggregate?.totalCredits ?? null,
      outstandingBalance: r.aggregate?.outstandingBalance ?? null
    },
    supplierCount: r.suppliers.length,
    warnings: r.exceptions
      .filter(e => e.severity === 'warning')
      .map(e => `${e.code}${e.recordId ? ` (${e.recordId})` : ''}: ${e.message}`),
    errors: r.exceptions
      .filter(e => e.severity === 'error')
      .map(e => `${e.code}${e.recordId ? ` (${e.recordId})` : ''}: ${e.message}`),
    target: { kind: 'browser-indexeddb', description: DEMO_STORE_DESCRIPTION, available: false }
  }
}

/**
 * Builds the request the future atomic storage adapter will receive. Throws unless the approval
 * is current for this exact state. Not called by the UI in this milestone.
 */
export function buildCommitRequest(
  approval: RecordedApproval | null,
  ctx: ApprovalContext,
  timestamp: string
): MigrationCommitRequest {
  const eligibility = evaluateApprovalEligibility(ctx)
  if (!ctx.run || !isApprovalCurrent(approval, eligibility)) {
    throw new Error('No current explicit approval for this exact reconciliation snapshot.')
  }
  const run = ctx.run
  return {
    approval: approval as RecordedApproval,
    runId: run.id,
    tables: RECON_TABLES.map(table => {
      const s = run.snapshot[table] as RunTableSnapshot
      return { table, fileName: s.file.fileName, mapping: s.mapping }
    }),
    report: generateReconciliationReport(run.result, timestamp)
  }
}

// ---------------------------------------------------------------------------------------------
// Workflow reducer (pure: timestamps arrive in actions, so StrictMode replays are harmless)
// ---------------------------------------------------------------------------------------------

export interface WorkflowState {
  run: ReconciliationRun | null
  /** A previous run was withdrawn because its inputs changed. */
  runWithdrawn: boolean
  approval: RecordedApproval | null
  audit: AuditEvent[]
  nextRunId: number
}

export type WorkflowAction =
  | {
      type: 'run-completed'
      at: string
      result: ReconciliationResult
      snapshot: ReconciliationRun['snapshot']
    }
  | { type: 'review-set'; at: string; reviewed: boolean }
  | { type: 'invalidate'; at: string; reason: string; fileNames: string[] | 'all' }
  | { type: 'approval-dialog-opened'; at: string }
  | { type: 'approval-cancelled'; at: string }
  | {
      type: 'approval-submitted'
      at: string
      /** Exactly what the user typed. Validated here, never trusted. */
      phrase: string
      /** Run id shown in the dialog when the user reviewed it. A claim, not a decision. */
      submittedRunId: number | null
      /** Binding key captured when the dialog opened. A claim, compared by string equality. */
      submittedBindingKey: string | null
      /**
       * TRUST BOUNDARY: raw, unevaluated application state (loaded files and confirmed mappings).
       * It carries no eligibility decision. The reducer uses it only to check that ITS OWN
       * authoritative run still matches the loaded objects. A context that does not contain the
       * run's exact file and mapping objects can only cause a refusal. Currency is primarily
       * enforced by the reducer itself: every source or mapping change dispatches 'invalidate',
       * which removes the run, so no context can revive a withdrawn run.
       */
      context: ApprovalSourceContext
    }

export const initialWorkflowState: WorkflowState = {
  run: null,
  runWithdrawn: false,
  approval: null,
  audit: [],
  nextRunId: 1
}

function append(state: WorkflowState, event: Omit<AuditEvent, 'id'>): AuditEvent[] {
  return [...state.audit, { ...event, id: state.audit.length + 1 }]
}

const runFileNames = (run: ReconciliationRun): string[] =>
  RECON_TABLES.flatMap(t => (run.snapshot[t] ? [run.snapshot[t]!.file.fileName] : []))

export function workflowReducer(state: WorkflowState, action: WorkflowAction): WorkflowState {
  switch (action.type) {
    case 'run-completed': {
      const run: ReconciliationRun = {
        id: state.nextRunId,
        completedAt: action.at,
        result: action.result,
        snapshot: action.snapshot,
        reviewed: false
      }
      let next: WorkflowState = {
        ...state,
        run,
        runWithdrawn: false,
        nextRunId: state.nextRunId + 1
      }
      if (state.approval) {
        next = {
          ...next,
          approval: null,
          audit: append(next, {
            timestamp: action.at,
            type: 'approval-invalidated',
            outcome: 'invalidated',
            detail: 'A new reconciliation run superseded the approved snapshot.',
            runId: state.approval.runId
          })
        }
      }
      return {
        ...next,
        audit: append(next, {
          timestamp: action.at,
          type: 'reconciliation-run',
          outcome: action.result.status,
          detail: `Reconciliation run ${run.id} completed with status ${action.result.status}.`,
          runId: run.id,
          fileNames: runFileNames(run)
        })
      }
    }
    case 'review-set': {
      const run = state.run
      if (!run || run.reviewed === action.reviewed) return state
      const reviewable =
        run.result.status === 'passed' || run.result.status === 'passed-with-warnings'
      if (action.reviewed && !reviewable) return state
      let next: WorkflowState = { ...state, run: { ...run, reviewed: action.reviewed } }
      next = {
        ...next,
        audit: append(next, {
          timestamp: action.at,
          type: action.reviewed ? 'review-acknowledged' : 'review-withdrawn',
          outcome: action.reviewed ? 'acknowledged' : 'withdrawn',
          detail: action.reviewed
            ? `Reconciliation run ${run.id} reviewed. This is not migration approval.`
            : `Review of reconciliation run ${run.id} was withdrawn.`,
          runId: run.id
        })
      }
      if (!action.reviewed && state.approval) {
        next = {
          ...next,
          approval: null,
          audit: append(next, {
            timestamp: action.at,
            type: 'approval-invalidated',
            outcome: 'invalidated',
            detail: 'Approval invalidated because the reconciliation review was withdrawn.',
            runId: run.id
          })
        }
      }
      return next
    }
    case 'invalidate': {
      const run = state.run
      if (!run) return state
      const names = runFileNames(run).map(n => n.toLowerCase())
      const affected =
        action.fileNames === 'all' || action.fileNames.some(n => names.includes(n.toLowerCase()))
      if (!affected) return state
      let next: WorkflowState = { ...state, run: null, runWithdrawn: true }
      next = {
        ...next,
        audit: append(next, {
          timestamp: action.at,
          type: 'reconciliation-withdrawn',
          outcome: 'withdrawn',
          detail: `Reconciliation run ${run.id} withdrawn: ${action.reason}`,
          runId: run.id,
          fileNames: action.fileNames === 'all' ? undefined : action.fileNames
        })
      }
      if (state.approval) {
        next = {
          ...next,
          approval: null,
          audit: append(next, {
            timestamp: action.at,
            type: 'approval-invalidated',
            outcome: 'invalidated',
            detail: `Approval invalidated: ${action.reason}`,
            runId: state.approval.runId
          })
        }
      }
      return next
    }
    case 'approval-dialog-opened':
      return {
        ...state,
        audit: append(state, {
          timestamp: action.at,
          type: 'approval-dialog-opened',
          outcome: 'opened',
          detail: 'Approval summary opened.',
          runId: state.run?.id
        })
      }
    case 'approval-cancelled':
      return {
        ...state,
        audit: append(state, {
          timestamp: action.at,
          type: 'approval-cancelled',
          outcome: 'cancelled',
          detail: 'Approval dialog closed without approving. Nothing was written.',
          runId: state.run?.id
        })
      }
    case 'approval-submitted': {
      // Every prerequisite is recomputed here from the reducer's own run. Nothing the caller
      // supplies is treated as a decision. Refusals never throw and never change approval state.
      const run = state.run
      const refuse = (why: string): WorkflowState => ({
        ...state,
        audit: append(state, {
          timestamp: action.at,
          type: 'approval-refused',
          outcome: 'refused',
          detail: `Approval refused: ${why}`,
          runId: run?.id
        })
      })
      if (typeof action.phrase !== 'string' || !validateConfirmationPhrase(action.phrase)) {
        return refuse('the confirmation phrase did not exactly match.')
      }
      if (!run) {
        return refuse('there is no current reconciliation run. It may have been withdrawn.')
      }
      if (action.submittedRunId !== run.id) {
        return refuse('the submission was for a different or withdrawn reconciliation run.')
      }
      const ctx = action.context
      const contextOk = !!ctx && Array.isArray(ctx.files) && ctx.confirmations instanceof Map
      if (!contextOk) return refuse('the source and mapping context was missing or malformed.')
      const eligibility = evaluateApprovalEligibility({
        files: ctx.files,
        confirmations: ctx.confirmations,
        run
      })
      if (!eligibility.eligible || eligibility.bindingKey === null) {
        return refuse(`prerequisites are not met. ${eligibility.reasons.join(' ')}`)
      }
      if (
        typeof action.submittedBindingKey !== 'string' ||
        action.submittedBindingKey !== eligibility.bindingKey
      ) {
        return refuse('the reviewed summary does not match the current reconciliation snapshot.')
      }
      // Repeated submission of an approval that is already recorded: no second event.
      if (state.approval && state.approval.bindingKey === eligibility.bindingKey) return state
      const approval: RecordedApproval = {
        runId: run.id,
        bindingKey: eligibility.bindingKey,
        recordedAt: action.at,
        status: 'approved-not-committed'
      }
      return {
        ...state,
        approval,
        audit: append(state, {
          timestamp: action.at,
          type: 'approval-recorded',
          outcome: 'approved-not-committed',
          detail: `Explicit approval recorded in session memory for reconciliation run ${run.id}. Not persisted. No migration commit was performed.`,
          runId: run.id,
          fileNames: runFileNames(run)
        })
      }
    }
  }
}
