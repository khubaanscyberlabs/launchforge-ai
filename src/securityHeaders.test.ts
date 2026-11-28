/**
 * 06B-07-40 (R4): static Cloudflare Pages headers. Local checks only. They prove the file is
 * well-formed, least-privilege and consistent with the build-time meta CSP; they do not prove what
 * Cloudflare serves.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = resolve(__dirname, '..')
const headersText = readFileSync(resolve(root, 'public/_headers'), 'utf8')

function headerMap(): Map<string, string> {
  const map = new Map<string, string>()
  for (const line of headersText.split('\n')) {
    const m = /^\s{2,}([A-Za-z-]+):\s*(.+)$/.exec(line)
    if (m) map.set(m[1], m[2].trim())
  }
  return map
}
function directives(policy: string): Map<string, string[]> {
  return new Map(
    policy
      .split(';')
      .map(d => d.trim().split(/\s+/))
      .filter(p => p[0])
      .map(p => [p[0], p.slice(1)] as [string, string[]])
  )
}

describe('public/_headers', () => {
  const h = headerMap()
  const csp = directives(h.get('Content-Security-Policy') ?? '')
  const report = directives(h.get('Content-Security-Policy-Report-Only') ?? '')

  it('applies one rule block to every path', () => {
    expect(headersText).toMatch(/^\/\*$/m)
    expect(headersText.match(/^\S/gm)?.filter(c => c !== '#')).toEqual(['/'])
  })

  it('sets the expected baseline headers', () => {
    expect(h.get('X-Content-Type-Options')).toBe('nosniff')
    expect(h.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin')
    expect(h.get('X-Frame-Options')).toBe('DENY')
    expect(h.get('Strict-Transport-Security')).toMatch(/^max-age=\d{8,}$/)
    // No preload or includeSubDomains: this project does not own the parent domain.
    expect(h.get('Strict-Transport-Security')).not.toMatch(/preload|includeSubDomains/)
  })

  it('denies powerful browser features the application never uses', () => {
    const policy = h.get('Permissions-Policy') ?? ''
    for (const f of ['camera', 'microphone', 'geolocation', 'payment', 'usb', 'serial'])
      expect(policy).toContain(`${f}=()`)
  })

  it('enforced CSP forbids eval, wildcards, remote scripts and framing', () => {
    for (const policy of [csp, report]) {
      expect(policy.get('script-src')).toEqual(["'self'"])
      expect(policy.get('object-src')).toEqual(["'none'"])
      expect(policy.get('frame-ancestors')).toEqual(["'none'"])
      for (const sources of policy.values()) {
        expect(sources).not.toContain("'unsafe-eval'")
        expect(sources).not.toContain('*')
        expect(sources).not.toContain('https:')
        expect(sources).not.toContain('http:')
      }
    }
    expect(h.get('Content-Security-Policy')).not.toMatch(/report-uri|report-to/)
    expect(h.get('Content-Security-Policy-Report-Only')).not.toMatch(/report-uri|report-to/)
  })

  it('limits network access to this origin and the two loopback Ollama origins', () => {
    const allowed = ["'self'", 'http://localhost:11434', 'http://127.0.0.1:11434']
    expect(csp.get('connect-src')).toEqual(allowed)
    expect(report.get('connect-src')).toEqual(allowed)
  })

  it('enforces the same policy as the build-time meta CSP, plus frame-ancestors', () => {
    const vite = readFileSync(resolve(root, 'vite.config.ts'), 'utf8')
    const block = /const CSP = \[([\s\S]*?)\]\.join/.exec(vite)?.[1] ?? ''
    const meta = [...block.matchAll(/"([^"]+)"/g)].map(m => m[1])
    const header = (h.get('Content-Security-Policy') ?? '').split('; ')
    expect(meta.length).toBeGreaterThan(5)
    for (const d of meta) {
      // The header adds font-src and frame-ancestors; every meta directive must appear unchanged.
      expect(header).toContain(d)
    }
  })

  it('the stricter report-only policy only tightens the enforced one', () => {
    expect(csp.get('style-src')).toEqual(["'self'", "'unsafe-inline'"])
    expect(report.get('style-src')).toEqual(["'self'"])
  })
})
