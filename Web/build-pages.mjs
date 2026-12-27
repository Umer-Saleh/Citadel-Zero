import { writeFile } from 'node:fs/promises'
import process from 'node:process'
import { build } from 'vite'

// Pages serves the preview and the public site from different origins.
// Use the same API origin for fetch and connect-src on each build.
const api = process.env.VITE_API_URL
if (!api || new URL(api).protocol !== 'https:' || new URL(api).origin !== api) {
  throw new Error('VITE_API_URL must be an HTTPS origin without a trailing slash')
}
if (process.env.VITE_DEMO_MODE !== 'true') {
  throw new Error('Set VITE_DEMO_MODE=true for the public demo')
}

await build()

// Keep in step with ops/caddy/Caddyfile. hash-wasm needs wasm-unsafe-eval.
await writeFile('dist/_headers', `/*
  Strict-Transport-Security: max-age=63072000; includeSubDomains
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  X-Frame-Options: DENY
  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()
  Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src-elem 'self'; style-src-attr 'unsafe-inline'; font-src 'self'; img-src 'self' data:; connect-src 'self' ${api}; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'

/assets/*
  Cache-Control: public, max-age=31536000, immutable
`)
