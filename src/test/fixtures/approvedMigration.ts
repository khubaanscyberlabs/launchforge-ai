/**
 * Builds a genuinely approved five-table workflow from synthetic DBF bytes: parse the bytes,
 * confirm mappings, reconcile, review and approve through the real reducer. Synthetic data only.
 */
import { DBFParser } from '@/services/dbfParser'
import {
  APPROVAL_PHRASE,
  approvalBindingKey,
  initialWorkflowState,
  workflowReducer
} from '@/services/approvalGate'
import type { WorkflowState } from '@/services/approvalGate'
import { RECON_TABLES, reconcile } from '@/services/reconciliation'
import { buildAtomicMigrationRequest } from '@/services/storage/migrationCommit'
import { generateSyntheticDBFFiles } from '@/services/syntheticData'
import { confirmFile } from '@/test/fixtures/previewFixtures'
import type { AtomicMigrationRequest, ReconciliationRun, SourceFileBytes } from '@/types/approval'
import type { ConfirmedMapping, TableEditState } from '@/types/mapping'
import type { ReconTable } from '@/types/reconciliation'
import type { ParsedFile } from '@/types/schema'

export interface ApprovedWorkflow {
  state: WorkflowState
  files: ParsedFile[]
  confirmations: Map<ParsedFile, ConfirmedMapping>
  sources: Record<ReconTable, SourceFileBytes>
  request: AtomicMigrationRequest
}

export interface WorkflowOptions {
  /** Return replacement bytes for a table (for example a changed header byte). */
  mutateBytes?: (table: ReconTable, bytes: Uint8Array) => Uint8Array
  edits?: Partial<Record<ReconTable, TableEditState['edits']>>
  committedAt?: string
  approve?: boolean
  review?: boolean
  /** Source origin assigned to every parsed file (default: the trusted bundled path). */
  origin?: 'bundled-synthetic' | 'manual-upload'
}

export const syntheticBytes = (): Record<ReconTable, Uint8Array> =>
  Object.fromEntries(
    generateSyntheticDBFFiles().map(f => [f.fileName.replace('.dbf', ''), f.bytes])
  ) as Record<ReconTable, Uint8Array>

export async function parseBytes(
  fileName: string,
  bytes: Uint8Array,
  origin: ParsedFile['origin'] = 'bundled-synthetic'
): Promise<ParsedFile> {
  const result = await new DBFParser().parseFile(new File([bytes as BlobPart], fileName))
  if (!result.success || !result.header || !result.descriptors || !result.records) {
    throw new Error(`fixture parse failed for ${fileName}`)
  }
  return {
    fileName,
    origin,
    header: result.header,
    descriptors: result.descriptors,
    records: result.records,
    warnings: []
  }
}

export async function buildApprovedWorkflow(
  options: WorkflowOptions = {}
): Promise<ApprovedWorkflow> {
  const base = syntheticBytes()
  const files: ParsedFile[] = []
  const sources = {} as Record<ReconTable, SourceFileBytes>
  for (const table of RECON_TABLES) {
    const bytes = options.mutateBytes
      ? options.mutateBytes(table, base[table].slice())
      : base[table]
    const fileName = `${table}.dbf`
    files.push(await parseBytes(fileName, bytes, options.origin ?? 'bundled-synthetic'))
    sources[table] = { fileName, bytes }
  }
  const confirmations = new Map(
    files.map(f => [
      f,
      confirmFile(f, 'minor-units', options.edits?.[f.fileName.replace('.dbf', '') as ReconTable])
    ])
  )
  const snapshot: ReconciliationRun['snapshot'] = {}
  const input: Partial<Record<ReconTable, ConfirmedMapping>> = {}
  for (const table of RECON_TABLES) {
    const f = files.find(x => x.fileName === `${table}.dbf`) as ParsedFile
    const c = confirmations.get(f) as ConfirmedMapping
    snapshot[table] = { file: f, signature: c.signature, mapping: c }
    input[table] = c
  }
  let state = workflowReducer(initialWorkflowState, {
    type: 'run-completed',
    at: '2026-01-02T03:04:05.000Z',
    result: reconcile(input),
    snapshot
  })
  if (options.review !== false)
    state = workflowReducer(state, {
      type: 'review-set',
      at: '2026-01-02T03:04:06.000Z',
      reviewed: true
    })
  if (options.approve !== false && options.review !== false) {
    state = workflowReducer(state, {
      type: 'approval-submitted',
      at: '2026-01-02T03:04:07.000Z',
      phrase: APPROVAL_PHRASE,
      submittedRunId: state.run!.id,
      submittedBindingKey: approvalBindingKey(state.run!, files, confirmations),
      context: { files, confirmations }
    })
    if (!state.approval) throw new Error('fixture approval was refused')
  }
  const committedAt = options.committedAt ?? '2026-01-02T03:05:00.000Z'
  const request: AtomicMigrationRequest = state.approval
    ? buildAtomicMigrationRequest(
        state.approval,
        { files, confirmations, run: state.run },
        sources,
        committedAt
      )
    : ({
        approval: null,
        runId: state.run!.id,
        tables: [],
        report: null,
        run: state.run!,
        context: { files, confirmations },
        sources,
        committedAt
      } as unknown as AtomicMigrationRequest)
  return { state, files, confirmations, sources, request }
}
