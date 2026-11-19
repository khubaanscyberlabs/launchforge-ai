/**
 * Regression tests for 06A-02-FIX-01: the approval transition must not trust caller-supplied
 * eligibility. Every forged submission below carries the correct phrase, the run's real id and a
 * binding key computed for the current snapshot, plus an extra `eligibility: { eligible: true }`
 * field that the reducer must ignore.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import {
  APPROVAL_PHRASE,
  approvalBindingKey,
  initialWorkflowState,
  workflowReducer
} from './approvalGate'
import type { WorkflowAction, WorkflowState } from './approvalGate'
import { RECON_TABLES, reconcile } from './reconciliation'
import type { ReconciliationInput } from './reconciliation'
import { parseSampleFiles } from '@/test/fixtures/parsedSample'
import { confirmFile } from '@/test/fixtures/previewFixtures'
import type { ReconciliationRun } from '@/types/approval'
import type { ConfirmedMapping } from '@/types/mapping'
import type { ReconciliationResult } from '@/types/reconciliation'
import type { ParsedFile } from '@/types/schema'

let sample: ParsedFile[]
beforeAll(async () => {
  sample = await parseSampleFiles()
})

interface Ctx {
  files: ParsedFile[]
  confirmations: Map<ParsedFile, ConfirmedMapping>
}
const setup = (): Ctx => {
  const files = RECON_TABLES.map(t => ({
    ...(sample.find(f => f.fileName === `${t}.dbf`) as ParsedFile),
    origin: 'bundled-synthetic' as const
  }))
  return { files, confirmations: new Map(files.map(f => [f, confirmFile(f)])) }
}
const snapshotOf = (ctx: Ctx): ReconciliationRun['snapshot'] =>
  Object.fromEntries(
    RECON_TABLES.map(t => {
      const f = ctx.files.find(x => x.fileName === `${t}.dbf`) as ParsedFile
      const c = ctx.confirmations.get(f) as ConfirmedMapping
      return [t, { file: f, signature: c.signature, mapping: c }]
    })
  )
const inputOf = (ctx: Ctx): ReconciliationInput =>
  Object.fromEntries(
    RECON_TABLES.map(t => [
      t,
      ctx.confirmations.get(ctx.files.find(f => f.fileName === `${t}.dbf`) as ParsedFile)
    ])
  )

const run = (
  ctx: Ctx,
  state: WorkflowState = initialWorkflowState,
  result?: ReconciliationResult
) =>
  workflowReducer(state, {
    type: 'run-completed',
    at: 'T1',
    result: result ?? reconcile(inputOf(ctx)),
    snapshot: snapshotOf(ctx)
  })
const review = (s: WorkflowState) =>
  workflowReducer(s, { type: 'review-set', at: 'T2', reviewed: true })

/** Correct phrase, real run id, key computed for the current snapshot, plus a forged flag. */
const forged = (
  ctx: Ctx,
  s: WorkflowState,
  over: Partial<Record<string, unknown>> = {}
): WorkflowAction =>
  ({
    type: 'approval-submitted',
    at: 'T3',
    phrase: APPROVAL_PHRASE,
    submittedRunId: s.run?.id ?? null,
    submittedBindingKey: s.run ? approvalBindingKey(s.run, ctx.files, ctx.confirmations) : null,
    context: { files: ctx.files, confirmations: ctx.confirmations },
    eligibility: { eligible: true, reasons: [], bindingKey: 'anything' },
    eligible: true,
    ...over
  }) as unknown as WorkflowAction

const refused = (before: WorkflowState, after: WorkflowState, reason: RegExp) => {
  expect(after.approval).toBe(before.approval)
  expect(after.audit).toHaveLength(before.audit.length + 1)
  expect(after.audit.at(-1)).toMatchObject({ type: 'approval-refused', outcome: 'refused' })
  expect(after.audit.at(-1)!.detail).toMatch(reason)
}

/** Replaces the reducer's run result with an invalid one, as if a bug or attacker produced it. */
const withResult = (s: WorkflowState, patch: Partial<ReconciliationResult>): WorkflowState => ({
  ...s,
  run: {
    ...(s.run as ReconciliationRun),
    result: { ...(s.run as ReconciliationRun).result, ...patch }
  }
})

describe('forged eligible:true submissions are refused', () => {
  it('on an unreviewed run', () => {
    const ctx = setup()
    const s = run(ctx)
    refused(
      s,
      workflowReducer(s, forged(ctx, s)),
      /Acknowledge "I have reviewed the reconciliation"/
    )
  })

  it('on a failed run', () => {
    const ctx = setup()
    const s = withResult(review(run(ctx)), { status: 'failed' })
    expect(s.run!.reviewed).toBe(true)
    refused(s, workflowReducer(s, forged(ctx, s)), /status is failed/)
  })

  it('on a blocked run with blockers', () => {
    const ctx = setup()
    const s = withResult(review(run(ctx)), {
      status: 'blocked',
      blockers: ['payments.dbf: forged blocker.']
    })
    refused(s, workflowReducer(s, forged(ctx, s)), /blockers/)
  })

  it('with blockers on an otherwise passing status', () => {
    const ctx = setup()
    const s = withResult(review(run(ctx)), { blockers: ['hidden blocker'] })
    refused(s, workflowReducer(s, forged(ctx, s)), /Reconciliation has blockers/)
  })

  it('with error-level exceptions', () => {
    const ctx = setup()
    const s = withResult(review(run(ctx)), {
      exceptions: [
        {
          code: 'DUPLICATE_ID',
          severity: 'error',
          table: 'payments',
          recordId: 'PAY00001',
          message: 'dup'
        }
      ]
    })
    refused(s, workflowReducer(s, forged(ctx, s)), /1 error-level exception/)
  })

  it('with a failed or unknown financial invariant', () => {
    const ctx = setup()
    for (const invariantHolds of [false, null]) {
      const s = withResult(review(run(ctx)), { invariantHolds })
      refused(s, workflowReducer(s, forged(ctx, s)), /invariant check did not pass/)
    }
  })

  it('with incomplete or missing financial totals', () => {
    const ctx = setup()
    const base = review(run(ctx))
    const incomplete = withResult(base, {
      aggregate: { ...base.run!.result.aggregate!, complete: false }
    })
    refused(
      incomplete,
      workflowReducer(incomplete, forged(ctx, incomplete)),
      /totals are incomplete/
    )
    const missing = withResult(base, { aggregate: null })
    refused(missing, workflowReducer(missing, forged(ctx, missing)), /totals are incomplete/)
  })
})

describe('identity and binding checks', () => {
  it('refuses a stale run id after a newer reconciliation run', () => {
    const ctx = setup()
    const first = review(run(ctx))
    const stale = forged(ctx, first)
    const second = review(run(ctx, first))
    expect(second.run!.id).toBe(2)
    refused(second, workflowReducer(second, stale), /different or withdrawn reconciliation run/)
  })

  it('refuses a binding key that does not match the current snapshot', () => {
    const ctx = setup()
    const s = review(run(ctx))
    const realKey = approvalBindingKey(s.run!, ctx.files, ctx.confirmations) as string
    const tampered = realKey.replace('bundled-synthetic', 'manual-upload')
    expect(tampered).not.toBe(realKey)
    refused(
      s,
      workflowReducer(s, forged(ctx, s, { submittedBindingKey: tampered })),
      /does not match the current reconciliation snapshot/
    )
  })

  it.each([
    ['unparseable JSON', '{'],
    ['empty string', ''],
    ['JSON null', 'null'],
    ['JSON array with only the run id', '[1]'],
    ['very long junk', 'x'.repeat(100_000)]
  ])('refuses a malformed binding key (%s) without throwing', (_label, key) => {
    const ctx = setup()
    const s = review(run(ctx))
    let out: WorkflowState | undefined
    expect(() => {
      out = workflowReducer(s, forged(ctx, s, { submittedBindingKey: key }))
    }).not.toThrow()
    refused(s, out as WorkflowState, /does not match/)
  })

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['a number', 42],
    ['an object', { bindingKey: 'x' }]
  ])('refuses a non-string binding key (%s) without throwing', (_label, key) => {
    const ctx = setup()
    const s = review(run(ctx))
    const out = workflowReducer(s, forged(ctx, s, { submittedBindingKey: key }))
    refused(s, out, /does not match/)
  })

  it('refuses a missing or malformed context without throwing', () => {
    const ctx = setup()
    const s = review(run(ctx))
    for (const context of [
      undefined,
      null,
      {},
      { files: 'x', confirmations: new Map() },
      { files: [], confirmations: {} }
    ]) {
      const out = workflowReducer(s, forged(ctx, s, { context }))
      refused(s, out, /context was missing or malformed/)
    }
  })

  it('refuses a context whose objects are not the run snapshot (replaced file)', () => {
    const ctx = setup()
    const s = review(run(ctx))
    const files = [...ctx.files]
    files[3] = { ...files[3] }
    const out = workflowReducer(
      s,
      forged(ctx, s, { context: { files, confirmations: ctx.confirmations } })
    )
    refused(s, out, /out of date/)
  })

  it('refuses a non-string or wrong-case phrase before anything else', () => {
    const ctx = setup()
    const s = review(run(ctx))
    for (const phrase of [
      undefined,
      null,
      1,
      'approve migration',
      'APPROVE MIGRATION ',
      ' APPROVE MIGRATION',
      'Approve Migration'
    ]) {
      refused(s, workflowReducer(s, forged(ctx, s, { phrase })), /phrase did not exactly match/)
    }
  })
})

describe('invalidation, delays and duplicates', () => {
  it('a delayed approval after invalidation is refused, even with a context rebuilt from the old snapshot', () => {
    const ctx = setup()
    const s = review(run(ctx))
    const delayed = forged(ctx, s) // captured before the change
    const invalidated = workflowReducer(s, {
      type: 'invalidate',
      at: 'T4',
      reason: 'mapping edited.',
      fileNames: ['suppliers.dbf']
    })
    expect(invalidated.run).toBeNull()
    refused(invalidated, workflowReducer(invalidated, delayed), /no current reconciliation run/)
    // The old context still contains exactly the old run's objects; it cannot revive the run.
    expect(workflowReducer(invalidated, delayed).approval).toBeNull()
  })

  it('a delayed approval after the review was withdrawn is refused', () => {
    const ctx = setup()
    const s = review(run(ctx))
    const delayed = forged(ctx, s)
    const unreviewed = workflowReducer(s, { type: 'review-set', at: 'T4', reviewed: false })
    refused(unreviewed, workflowReducer(unreviewed, delayed), /Acknowledge/)
  })

  it('an approval invalidated by a mapping change cannot be re-recorded by replaying the old submission', () => {
    const ctx = setup()
    const s = review(run(ctx))
    const submission = forged(ctx, s)
    const approved = workflowReducer(s, submission)
    expect(approved.approval).not.toBeNull()
    const invalidated = workflowReducer(approved, {
      type: 'invalidate',
      at: 'T5',
      reason: 'edited.',
      fileNames: ['payments.dbf']
    })
    expect(invalidated.approval).toBeNull()
    const replay = workflowReducer(invalidated, submission)
    expect(replay.approval).toBeNull()
    expect(replay.audit.at(-1)?.type).toBe('approval-refused')
    expect(replay.audit.filter(e => e.type === 'approval-recorded')).toHaveLength(1)
  })

  it('a repeated submission of the same approval records exactly one success', () => {
    const ctx = setup()
    const s = review(run(ctx))
    const once = workflowReducer(s, forged(ctx, s))
    const twice = workflowReducer(once, forged(ctx, s, { at: 'T9' }))
    expect(twice).toBe(once)
    expect(twice.approval!.recordedAt).toBe('T3')
    expect(twice.audit.filter(e => e.type === 'approval-recorded')).toHaveLength(1)
  })

  it('a valid, reviewed, eligible submission records approval-not-committed', () => {
    const ctx = setup()
    const s = review(run(ctx))
    const out = workflowReducer(s, forged(ctx, s))
    expect(out.approval).toMatchObject({
      runId: s.run!.id,
      bindingKey: approvalBindingKey(s.run!, ctx.files, ctx.confirmations),
      recordedAt: 'T3',
      status: 'approved-not-committed'
    })
    expect(out.audit.at(-1)).toMatchObject({
      type: 'approval-recorded',
      outcome: 'approved-not-committed'
    })
  })

  it('stays pure under StrictMode-style replay of a refused submission', () => {
    const ctx = setup()
    const s = run(ctx)
    const action = forged(ctx, s)
    expect(workflowReducer(s, action)).toEqual(workflowReducer(s, action))
    expect(s.audit).toHaveLength(1) // input state untouched
  })
})
