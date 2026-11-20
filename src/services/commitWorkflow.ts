/**
 * Commit authorization and result presentation for the approved migration (06B-03).
 *
 * Commit is a separate, deliberate user action after explicit approval. Eligibility is always
 * recomputed from current application state; nothing here trusts a caller-supplied flag.
 */

import type {
  MigrationCommitResult,
  ReconciliationRun,
  RecordedApproval,
  SourceFileBytes
} from '@/types/approval'
import type { ReconTable } from '@/types/reconciliation'
import type { ParsedFile } from '@/types/schema'
import { evaluateApprovalEligibility, isApprovalCurrent } from './approvalGate'
import type { ApprovalContext, CommitState } from './approvalGate'
import { RECON_TABLES } from './reconciliation'
import { DEMO_STORE_NAME } from './storage/demoStoreSchema'

export const DEMO_STORE_DESTINATION = `Browser-local IndexedDB database "${DEMO_STORE_NAME}" in this browser profile only. No customer or production database is involved.`

/** Original bytes for exactly the ParsedFile objects the run was approved with. */
export function sourcesForRun(
  run: ReconciliationRun | null,
  sourceBytes: Map<ParsedFile, Uint8Array>
): { sources: Partial<Record<ReconTable, SourceFileBytes>>; missing: ReconTable[] } {
  const sources: Partial<Record<ReconTable, SourceFileBytes>> = {}
  const missing: ReconTable[] = []
  for (const table of RECON_TABLES) {
    const file = run?.snapshot[table]?.file
    // Looked up by object identity: a same-name replacement never inherits these bytes.
    const bytes = file ? sourceBytes.get(file) : undefined
    if (file && bytes && bytes.byteLength > 0) sources[table] = { fileName: file.fileName, bytes }
    else missing.push(table)
  }
  return { sources, missing }
}

export interface CommitEligibilityContext extends ApprovalContext {
  approval: RecordedApproval | null
  sourceBytes: Map<ParsedFile, Uint8Array>
  commit: CommitState
}

export interface CommitEligibility {
  canCommit: boolean
  reasons: string[]
  bindingKey: string | null
}

export function evaluateCommitEligibility(ctx: CommitEligibilityContext): CommitEligibility {
  const eligibility = evaluateApprovalEligibility(ctx)
  const reasons = [...eligibility.reasons]
  if (eligibility.eligible) {
    if (!ctx.approval) reasons.push('Record explicit approval first by typing APPROVE MIGRATION.')
    else if (!isApprovalCurrent(ctx.approval, eligibility)) {
      reasons.push(
        'The recorded approval does not match the current reconciliation. Approve again.'
      )
    }
  }
  const { missing } = sourcesForRun(ctx.run, ctx.sourceBytes)
  if (ctx.run && missing.length > 0) {
    reasons.push(
      `Original source bytes are not available for ${missing.map(t => `${t}.dbf`).join(', ')}. Load the files again.`
    )
  }
  if (ctx.commit.status === 'in-progress')
    reasons.push('A migration commit is already in progress.')
  const completed =
    ctx.commit.status === 'finished' &&
    ctx.commit.result?.ok === true &&
    ctx.commit.bindingKey !== null &&
    ctx.commit.bindingKey === eligibility.bindingKey
  if (completed) reasons.push('This approved snapshot has already been committed.')
  return { canCommit: reasons.length === 0, reasons, bindingKey: eligibility.bindingKey }
}

export type CommitResultKind =
  | 'committed'
  | 'duplicate'
  | 'failed-before-commit'
  | 'failed-during-transaction'
  | 'verification-failed-after-commit'
  | 'duplicate-verification-failed'
  | 'outcome-unknown'

export interface CommitResultView {
  kind: CommitResultKind
  title: string
  /** What happened to stored data, stated plainly. */
  dataStatement: string
  detail: string
  isError: boolean
}

/** Classifies an adapter result. `null` means the adapter threw: the outcome is unknown. */
export function describeCommitResult(result: MigrationCommitResult | null): CommitResultView {
  if (result === null) {
    return {
      kind: 'outcome-unknown',
      title: 'Commit outcome unknown',
      dataStatement:
        'The storage operation ended unexpectedly. It is not known whether the transaction committed. Do not assume success.',
      detail: '',
      isError: true
    }
  }
  if (result.ok && result.outcome === 'committed') {
    return {
      kind: 'committed',
      title: 'Migration committed',
      dataStatement:
        'The complete migration transaction committed and read-back verification succeeded.',
      detail: '',
      isError: false
    }
  }
  if (result.ok) {
    return {
      kind: 'duplicate',
      title: 'Duplicate import: no new records written',
      dataStatement:
        'An identical import already exists in the demo store. No new records were written.',
      detail: '',
      isError: false
    }
  }
  if (result.phase === 'after-commit') {
    const committed = result.transactionOutcome === 'committed'
    return {
      kind: committed ? 'verification-failed-after-commit' : 'duplicate-verification-failed',
      title: committed
        ? 'Committed, but read-back verification failed'
        : 'Existing import failed verification',
      dataStatement: committed
        ? 'The transaction committed and its records may remain stored, but read-back integrity verification failed. Nothing was rolled back.'
        : 'An identical import already existed. Nothing new was written, but the stored import failed read-back integrity verification.',
      detail: result.error,
      isError: true
    }
  }
  if (result.phase === 'transaction') {
    return {
      kind: 'failed-during-transaction',
      title: 'Commit failed during the transaction',
      dataStatement: 'The storage transaction was aborted and rolled back. Nothing was written.',
      detail: result.error,
      isError: true
    }
  }
  return {
    kind: 'failed-before-commit',
    title: 'Commit failed before any write',
    dataStatement: 'The commit did not reach the storage transaction. Nothing was written.',
    detail: result.error,
    isError: true
  }
}
