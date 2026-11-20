import { useId } from 'react'
import type { AuditEvent } from '@/types/approval'

interface AuditTrailPanelProps {
  events: AuditEvent[]
}

/** Session-local audit trail. Memory only: cleared on page reload, never stored or sent. */
export default function AuditTrailPanel({ events }: AuditTrailPanelProps) {
  const uid = useId()
  return (
    <section
      aria-labelledby={`${uid}-title`}
      className="mb-10 rounded-xl border border-slate-200 bg-slate-50 p-5 md:p-7"
    >
      <h2 id={`${uid}-title`} className="text-2xl font-semibold text-slate-900">
        Audit Trail
      </h2>
      <p className="mt-1 text-sm text-slate-700">
        Review and approval events in this browser session. Kept in memory only and cleared when the
        page is reloaded.{' '}
        {events.some(e => e.type === 'commit-started')
          ? 'Commit events show the outcome the storage engine actually reported.'
          : 'No migration commit has been performed in this session.'}
      </p>
      {events.length === 0 ? (
        <p className="mt-3 text-sm text-slate-800">No events yet.</p>
      ) : (
        <div
          role="region"
          aria-label="Audit trail entries (scrollable)"
          tabIndex={0}
          className="mt-3 max-h-72 overflow-auto rounded-md border border-slate-300 bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
        >
          <table className="w-full min-w-[40rem] border-collapse text-left text-sm">
            <caption className="sr-only">Audit trail entries, oldest first</caption>
            <thead className="sticky top-0 bg-slate-100">
              <tr>
                {['#', 'Time (ISO 8601)', 'Event', 'Outcome', 'Details'].map(h => (
                  <th key={h} scope="col" className="p-2">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {events.map(e => (
                <tr key={e.id} data-event={e.type} className="border-b border-slate-200 align-top">
                  <td className="p-2">{e.id}</td>
                  <td className="p-2 font-mono">{e.timestamp}</td>
                  <th scope="row" className="p-2 font-mono font-medium">
                    {e.type}
                  </th>
                  <td className="p-2">{e.outcome}</td>
                  <td className="p-2">
                    {e.detail}
                    {e.importIdentity && (
                      <span className="mt-1 block break-all font-mono text-xs">
                        Import identity: {e.importIdentity}
                      </span>
                    )}
                    {e.sourceSha256 && Object.keys(e.sourceSha256).length > 0 && (
                      <ul
                        aria-label={`Source SHA-256 digests for event ${e.id}`}
                        className="mt-1 font-mono text-xs"
                      >
                        {Object.entries(e.sourceSha256).map(([table, sha]) => (
                          <li key={table} className="break-all">
                            {table}.dbf SHA-256 {sha}
                          </li>
                        ))}
                      </ul>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
