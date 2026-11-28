# Static Security Headers (Cloudflare Pages)

Status: configured locally in `public/_headers`. **Not verified on the deployed site.** Vite copies `public/` into `dist/`, so `dist/_headers` is uploaded with the next Direct Upload. The headers apply to static assets only; the app has no Pages Functions or Workers.

## What the application actually loads

| Need | Evidence | Policy consequence |
| --- | --- | --- |
| One hashed JS module and one CSS file, same origin | `dist/index.html` | `script-src 'self'`, `style-src 'self'` |
| No inline scripts | Vite build output | no `unsafe-inline` for scripts, no `unsafe-eval` |
| Inline style attributes | none in `src/`; one in the `<noscript>` block of `index.html`; React sets styles through the CSSOM | enforced policy keeps `'unsafe-inline'` for styles (already production-verified); report-only drops it |
| Images and fonts | none bundled; `index.html` links `/vite.svg`, which is not in `public/` | `img-src 'self' data:`, `font-src 'self'` |
| Synthetic DBF files | same-origin `fetch` of `/synthetic-data/*.dbf` | `connect-src 'self'` |
| Optional local AI | `ollamaRecommender.ts` posts schema metadata to `http://localhost:11434`; `assertLocalEndpoint` allows loopback only | `connect-src` also lists `http://localhost:11434` and `http://127.0.0.1:11434` |
| Report download | `Blob` + `URL.createObjectURL` + `<a download>` | no CSP source needed for an anchor download; **verified in the enhanced local browser workflow; hosted check pending** |
| Workers, WebSockets, iframes, plugins | none | `object-src 'none'`, `frame-ancestors 'none'`; workers fall back to `default-src 'self'` |
| Browser storage | IndexedDB only | not governed by CSP |

## Headers and decisions

- **Content-Security-Policy (enforced).** Identical to the build-time meta CSP in `vite.config.ts`, which passed production acceptance, plus `font-src 'self'` and `frame-ancestors 'none'` (ignored in meta tags, honoured in headers). When a meta CSP and a header CSP both exist, the browser applies both, so neither can loosen the other. `src/securityHeaders.test.ts` fails if the header drops any meta directive.
- **Content-Security-Policy-Report-Only (staged).** Same as above with `style-src 'self'`, `base-uri 'none'`, `form-action 'none'`. It only logs violations to the browser console. No `report-uri`/`report-to`, so nothing is sent anywhere. Promote it after observing the deployed site with DevTools open and a full workflow run, including the report download.
- **Strict-Transport-Security: max-age=31536000.** One year, no `includeSubDomains` or `preload`: the project does not own `pages.dev`, and preload is a hard-to-reverse commitment. Cloudflare already serves the site over HTTPS only.
- **X-Content-Type-Options: nosniff**, **Referrer-Policy: strict-origin-when-cross-origin**. These were already present on the deployment; they are now in the repo so a future upload cannot silently drop them.
- **X-Frame-Options: DENY.** Redundant with `frame-ancestors 'none'` and kept for older browsers.
- **Permissions-Policy.** Denies accelerometer, bluetooth, camera, geolocation, gyroscope, magnetometer, microphone, payment, serial and usb. The application uses none of them.

Not added: `Cross-Origin-Opener-Policy`/`Cross-Origin-Embedder-Policy` (no isolation need, and COEP can break loads), `upgrade-insecure-requests` (could interfere with the loopback `http://` AI endpoint), `require-trusted-types-for` (React is not configured for it; untested).

## Optional AI trade-off

The AI endpoint is not user-editable in the UI today (only the model name is), and the adapter rejects non-loopback hosts. A strict `connect-src` therefore costs nothing for the default setup. Two consequences to document honestly:

1. An Ollama instance on another port needs a CSP edit and a rebuild. A broader source such as `http://localhost:*` was rejected as less least-privilege than the two listed origins.
2. A hosted (`https://`) page calling `http://localhost` relies on the browser treating loopback as potentially trustworthy. This is existing behaviour, not changed here. Ollama also needs `OLLAMA_ORIGINS` to allow the site origin; the CSP does not grant that.

If a future version lets users enter a remote endpoint, the proposed resolution is an explicit opt-in that shows the origin, with the origin added to `connect-src` at build time rather than a wildcard.

## Local verification only

Checked: file syntax and directive content (`src/securityHeaders.test.ts`), and that `dist/_headers` is produced by `npm run build`. Subsequent local browser testing at 06B-07-42 used the proposed response headers on an isolated loopback HTTP server. The deterministic migration, duplicate detection and JSON download succeeded, and no issues or errors were displayed in the inspected DevTools view. This does not establish actual Cloudflare header delivery, HTTPS-specific behaviour, hosted Ollama compatibility or exhaustive CSP coverage.
