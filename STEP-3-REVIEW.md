# Citadel Zero release review

The findings below describe the original review of aea9d88 on feature/free-tier-hosting. Line numbers and test counts in that review refer to the original revision.

## Local remediation

- Demo notices now state that resets are disabled. Locking or refreshing ends access to a generated vault. Generated credentials are no longer stored. The demo discards any legacy session entry on load.
- Both Compose configurations use the dedicated migration build stage and its local locked CLI. The runtime remains production-only. A live rehearsal is still pending.
- API responses carry no-store. Email lookups use POST bodies. Deploy the API and frontend together. Unexpected API failures log a request ID, Caddy omits request URIs and headers, and background service failures omit driver details.
- Demo traffic shares a per-process budget of 120 units with eight units replenished per minute. Expensive authentication work shares two slots. These controls mitigate resource pressure. They cannot guarantee provider quotas or prevent every outage.
- The review is local only. Verify headers, provider logging, a matched browser and API release, and resource usage before relying on these changes. Database integration tests and image startup require separate approval.

### Offline verification after remediation

79 server unit tests and 263 web tests passed. The new suite covers POST-only email lookups, cache protection, sanitized errors, capacity limits, session preservation and credential storage. Tests for reopening a stored demo vault were retired with that feature. Web lint, the Pages build, generated header and notice checks, integration test syntax and both Compose configuration checks passed. Caddy filter syntax was checked against [Caddy documentation](https://caddyserver.com/docs/caddyfile/directives/log#filter). The migration stage follows [Docker multi-stage builds](https://docs.docker.com/build/building/multi-stage/). No images or services were started.

## Original review

## Checks performed

From a temporary copy of the tracked Server and Web trees with locally installed dependencies, 73 server unit tests and 266 web tests passed. Web lint and the Pages demo build passed. The build used the existing Render API origin as a string. Its 16 files totalled 2,459,980 bytes, with a largest file of 2,025,442 bytes. The generated headers passed checks for the API connect policy, script restrictions, frame denial and nosniff. Compose configuration parsed offline with dummy settings. No live HTTP headers were tested.

Database integration tests were excluded because they truncate tables. No database, external Redis, private dashboard, live ping, dependency advisory scan, image build or deployment was used. These results cover configuration and selected application controls. They do not certify the deployment or cryptographic design.

## High priority

**1. The retention promise is inaccurate.** Web/src/components/DemoBanner.jsx:135, Web/src/screens/Unlock.jsx:48–49 and 412, and Web/src/components/AboutPanel.jsx:154 promise daily deletion. The reset requires the enable flag at .github/workflows/reset-demo.yml:21 and removes demo accounts through cascades. It leaves the database itself in place. Visitors could rely on a deadline that passes with their data still stored.

Before widening access, describe the current disabled state and use invented data only. Once separately enabled and verified, describe 03:00 UTC as a scheduled account reset. Avoid promising exact timing or backup erasure. [GitHub schedules](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule) can be delayed or dropped, and public repositories can lose scheduled runs after 60 inactive days. [Neon history](https://neon.com/docs/introduction/plans) can retain earlier states. The email test proved notification delivery only. If the check is active, expect a possible missed-run alert after 04:00 UTC while disabled. Pause it only with approval and track reactivation.

**2. Docker migrations are not reproducible.** Server/Dockerfile:21 omits development dependencies, including the migration CLI in Server/package.json:37. The privileged job at docker-compose.prod.yml:105–122 invokes it through [npx](https://docs.npmjs.com/cli/v11/commands/npx/), which may fetch a missing package at runtime or fail. Prepare a dedicated migration image with the lockfile version installed during build and run its local executable directly. Require the isolated rehearsal in [the fallback plan](DOCKER-ROLLBACK.md) before relying on it.

## Medium priority

**3. Sensitive API responses lack an explicit cache policy in the app.** Server/src/app.js:46–85 and 135–244 install CORS and Helmet but set no explicit no-store directive for auth, recovery and vault responses. Live intermediary behavior is unknown. Apply Cache-Control no-store to sensitive API responses including errors. Test it on normal and rejected requests, keeping immutable caching for hashed frontend assets only. [OWASP REST guidance](https://cheatsheetseries.owasp.org/cheatsheets/REST_Security_Cheat_Sheet.html)

**4. Reduce log exposure.** Web/src/api/auth.js:111 and 250 put email addresses in query strings. The Docker access log at ops/caddy/Caddyfile:116 can capture request URIs. Server/src/app.js:374 logs complete unexpected error objects. Redact query strings at every logging layer, use a safe error code and request ID, and test with synthetic values. Review provider retention before launch. No actual leak was confirmed. [OWASP logging guidance](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html)

**5. Keep disposable credentials confined to the demo.** Web/src/lib/provisionDemo.js:111 stores generated demo credentials in tab storage to support reopening. Same-origin scripts can read them. Keep real credentials out, verify clearing on sign-out and reset detection, and consider memory-only demo access if reopening is expendable. The ordinary session tokens and vault key use memory. [Browser storage guidance](https://cheatsheetseries.owasp.org/cheatsheets/HTML5_Security_Cheat_Sheet.html)

**6. Availability depends on shared quotas.** Server/src/middleware/rateLimit.js:61–130 and Server/src/services/vaultService.js:66–87 bound individual clients and accounts. They cannot cap aggregate traffic, memory or storage. DEPLOY.md documents account discovery via KDF lookup. Keep the demo isolated, retain the three rate budgets and monitor resource usage. Test concurrent authentication only in an approved disposable environment. Server/src/server.js also runs an expired-token cleanup on startup and hourly. The health endpoint alone does not establish database or Redis readiness.

## Release checks

- The Pages build validates an HTTPS API origin, sets a restrictive script policy with WebAssembly support, and emits frame, referrer, permissions and transport headers (Web/build-pages.mjs). Confirm these on the live HTML and error pages later. HSTS includes subdomains, so establish HTTPS on all intended hosts before cutover.
- Keep one exact frontend origin on Render. Moving from preview to production Pages will interrupt preview API access. Coordinate the frontend API URL, CSP and CORS switch. Verify allowed and unrelated origins, browser login, encrypted item round trip, sign-out, revoked refresh and rate limits with disposable data only after approval.
- Keep Render's client-address handling specific to its verified proxy path. Docker uses one direct Caddy proxy. Preserve bearer validation, user-scoped vault queries (Server/src/repositories/vaultRepo.js:7,43,51), and the 96 KiB body limit.
- Keep the scheduler off pending separate approval. After eventual activation, verify the actual reset result independently of notification delivery. Never repeat a destructive job to fix a missing notification.

## Free-tier budget

These are published allowances. Actual remaining usage, plan variants, payment methods and spend controls were not inspected. Check them before launch and at 70% and 90% of any allowance. Include other services sharing the same workspace.

| Service | Published allowance and practical consequence |
| --- | --- |
| [Render Free](https://render.com/docs/free) | 750 running hours per workspace per calendar month. One continuously running service uses 744 in a 31-day month. Idle services sleep after 15 minutes. Avoid keep-alive traffic. High outbound traffic can cause suspension. |
| [Render Hobby transfer](https://render.com/docs/outbound-bandwidth), [builds](https://render.com/docs/build-pipeline), [domains](https://render.com/docs/custom-domains) | 5 GB outbound, 500 starter build minutes monthly and two custom domains. Public overage is $0.15/GB, extra domains $0.25/month each. With billing enabled extra builds can cost money. Without a payment method, transfer exhaustion can suspend free services and build exhaustion can stop builds. Check pipeline spend limits separately. |
| [Neon Free](https://neon.com/docs/introduction/plans) | 100 CU-hours and 5 GB public transfer monthly per project, 1 GB storage per project and 20 GB across the account. At 0.25 CU, 400 active hours consume the compute allowance. Continuous activity for 31 days would use 186 CU-hours. Compute or egress exhaustion can suspend access. Watch active time, database size and transfer independently. |
| [Upstash Redis](https://upstash.com/pricing/redis) | 500,000 commands and 10 GB bandwidth monthly. Budget conservatively for 250 MB data given the pricing table and FAQ differ. Unit tests saw one counter call for ordinary API traffic and two for login or signup, zero for health. At two calls each, 250,000 requests is an illustrative ceiling before overhead. Use the provider meter for actual billing. |
| [Cloudflare Pages](https://developers.cloudflare.com/pages/platform/limits/) | 500 builds monthly, 20,000 files and 25 MiB per asset. Current static output fits comfortably. Include preview builds in the budget. |
| [GitHub Actions](https://docs.github.com/en/billing/concepts/product-billing/github-actions) and [Healthchecks](https://healthchecks.io/pricing/) | Standard hosted runners are free in public repositories. Private usage draws on the account allowance. Hobbyist includes 20 monitored jobs and 100 log entries per job. One monitor is needed here. |

A low-traffic demo can fit the free allowances. Domain renewals, a replacement Docker host and any paid overages require a separate budget. Avoid promising zero cost.
