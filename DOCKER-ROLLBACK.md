# Citadel Zero Docker fallback

**Status — migration packaging updated locally, runtime rehearsal pending.** The previous Hetzner host was deleted. Docker recovery requires a new host. No live standby or tested recovery time exists. This plan assumes an isolated disposable demo. A new stack starts empty and cannot recover existing accounts. Stop for a separate data-preservation decision if continuity matters.

## Choose the smallest recovery

1. For a release regression, record the current Pages build, Render release, exact allowed origin and DNS settings before changing anything. Prefer reverting the affected application release to a known compatible pair on the same database. The last reported preview used Render eb093e3 and the feature Pages origin. Keep old GET clients paired with the old API and new POST clients paired with the new API. Verify the actual Pages revision and schema compatibility before using it. The old main build lacked the Pages script. Do not assume it is a working release.
2. For a provider outage, exhausted quota or an incompatible schema, show maintenance while deciding whether to wait or rebuild. Keep the existing services intact. A public Pages hostname cannot be redirected by changing Hostinger records. Before domain cutover a separate approved hostname and link change would be needed.
3. Get separate approvals for provisioning and cost, database work, deployment, testing against live services, DNS changes and any scheduling. Never run both reset systems. If a scheduler has since been enabled, arrange an approved pause and confirm no run is in progress before changing targets.

## Prepare and rehearse

- Use the dedicated migration stage from the updated Compose files. Pin the source revision and record exact image digests for the rehearsal and cutover. Build from a clean tracked checkout without local environment files. Verify that the migration CLI runs with package downloads disabled.
- Use a fresh Linux host with Docker Compose v2, enough capacity for the declared memory limits plus OS and build headroom, restricted administration and persistent encrypted storage. Budget at least 4 GiB RAM for initial rehearsal and measure peak use. Publish only Caddy on ports 80 and 443. Keep PostgreSQL, Redis, nginx and Node private.
- Use only docker-compose.prod.yml. Do not merge the development file. Create a private, owner-readable .env.prod from the example with a dedicated hostname, certificate contact and fresh independent database and signing credentials. Never copy cloud secrets or print expanded configuration. Use fresh project volumes for PostgreSQL 17 and Caddy. Never mount PostgreSQL 18 data files into 17.
- Use a dedicated approved test hostname first. Serve frontend and /api on the same HTTPS origin. Set DOMAIN to the hostname only. Use demo mode, one trusted Caddy hop, no Render-specific forwarding flag, and the existing API, auth and signup limits. Validate with Compose config --quiet. Rebuild web without cache whenever the hostname changes.
- On a fresh, isolated project, use the explicit target **caddy** with dependencies. Verify the resolved graph before starting. The reviewed graph starts db, redis, migrate, server, web and caddy. It excludes seed and wipe. **Never start the entire project by default.** An already running wipe service would require separate intervention. [Compose dependency behavior](https://docs.docker.com/compose/how-tos/startup-order/)
- The following is a future Linux rehearsal sequence only. It provisions a database and runs migrations and the startup token sweep. It must wait for authorization and a verified image build. Use a unique project name per environment and keep the same name for its persistent volumes.

```sh
dc() {
  docker compose -p citadel-rehearsal -f docker-compose.prod.yml --env-file .env.prod "$@"
}
dc config --quiet &&
dc build --no-cache web &&
dc build migrate server &&
dc up -d caddy &&
dc ps -a
```

- Require successful migration and grant completion, healthy long-running services, a restricted application role, private internal ports, persistent TLS state, and no scheduler. Confirm the served bundle points to the intended origin. Verify HTTPS, headers, health, anonymous rejection, disposable signup, encrypted create/read/update/delete, lock and reopen, logout, revoked refresh and rate limits. Verify fresh data persists through a controlled restart. Record timings. A failed gate means stay on maintenance or the previous working pair.

## Cut over and reverse

1. Save the old demo records and TTLs privately. Confirm authoritative nameservers and domain ownership. Limit changes to approved Citadel Zero records. Leave umersaleh.site, mail records and unrelated zones untouched. Keep HTTPS available throughout because browsers may enforce HSTS. Arrange certificate validation in advance or plan a maintenance window.
2. Freeze public writes to the old demo with approval. Rebuild the web bundle for citadelzero.site and use a separate production project with clean volumes. The fallback serves /api on the apex. It does not use api.citadelzero.site. Retain the old API record for reversal and prevent stale clients from writing to a second backend. Check both IPv4 and IPv6 routing before reopening.
3. After DNS approval, route only the intended hostname to Caddy and repeat browser and service checks. If TLS, routing, migrations, access boundaries or the vault round trip fail, stop new writes, restore the saved routes, Pages build and Render CORS pairing, then verify again. DNS caches may delay recovery. Never merge divergent demo vaults automatically.
4. Keep old services and volumes until acceptance. Never remove volumes or run destructive schema reversals as part of routing recovery. If data preservation was requested, require an approved, tested restore into a separate target before switching.
5. Keep scheduling off until separately approved. The Docker wipe service does not automatically report to the GitHub monitor. Confirm retention wording and arrange independent monitoring for the selected backend before promising nightly resets.
