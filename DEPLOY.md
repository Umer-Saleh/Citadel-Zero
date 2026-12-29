# Deploying the public demo

This guide covers a standalone Ubuntu VPS and the separate hosted demo
reset. The hosted demo schedules deletion of all accounts and vault data
at 03:00 UTC daily. A run can be delayed or missed. Use invented credentials
only. Ending a demo session does not remove encrypted data from the server.

**Docker operators:** A full production Compose startup includes the
destructive nightly scheduler. For a fresh stack without scheduling, target
only caddy and its dependencies. Check for existing wipe services first.
The commands below that start all services assume a separately approved
nightly wipe. Update the banner, About panel and README to describe the
verified retention policy when changing scheduler state.

**Coordinate the API and web release.** KDF and recovery lookups now use
POST with a JSON email field. Older bundles send GET requests and will
fail against the new API. Use a maintenance window, release the matching
pair and refresh open tabs. Roll both components back together. The
migration service uses a separate image with a lockfile-installed CLI.
Rebuild it alongside the API when updating the stack.

Local development is unaffected by everything in this file — `docker-compose.yml`
still works exactly as the README describes.

---

## What runs

| Service | Image | Published | Notes |
|---|---|---|---|
| `caddy` | `caddy:2-alpine` | **80, 443** | TLS, Let's Encrypt, security headers |
| `web` | built from `Web/` | — | nginx serving the built frontend |
| `server` | built from `Server/` | — | API, connects as `citadel_app` |
| `db` | `postgres:17-alpine` | — | named volume `pgdata` |
| `redis` | `redis:7-alpine` | — | rate-limit counters, no persistence |
| `migrate` | built from `Server/` | — | one shot: migrations, then grants |
| `seed` | built from `Server/` | — | one shot: no-op, kept so compose still starts |
| `wipe` | built from `Server/` | — | sleeps until 03:00 UTC and wipes; no reseed |

Caddy is the only container that publishes a port. Postgres and Redis are
reachable only from inside the compose network.

---

## 1. Provision

2 GB / 2 vCPU is the floor, and anything smaller will not work — see
[capacity](#capacity-and-why-the-rate-limits-are-low). In practice 4 GB is what
you will end up with: the long-running containers' limits total 1,488 MB — 1,744 MB
while the one-shot `seed` runs beside them during a deploy — before the host and
the Docker daemon, and the build peak is higher still, since Vite and the
`argon2` native compile are the hungriest things that ever run on the box. As of
2026 the cheapest Hetzner shared-vCPU plan (CX23, €5.49/mo) ships 4 GB anyway,
so the headroom costs nothing. Add swap regardless.

```bash
ssh root@YOUR_SERVER_IP
```

Create a non-root user and give it Docker:

```bash
adduser --disabled-password --gecos "" deploy
usermod -aG sudo deploy
rsync --archive --chown=deploy:deploy ~/.ssh /home/deploy
```

Install Docker:

```bash
curl -fsSL https://get.docker.com | sh
usermod -aG docker deploy
```

Firewall — only SSH and the web ports:

```bash
ufw allow OpenSSH
ufw allow 80/tcp
ufw allow 443/tcp
ufw --force enable
```

**Add swap.** With Argon2id running at 64 MiB per login verification, a burst of
logins can push a small box into the OOM killer, and the process it picks is
usually Postgres. 2 GB of swap turns that into slowness instead of an outage:

```bash
fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
echo '/swapfile none swap sw 0 0' >> /etc/fstab
```

Swap is an emergency reserve here, not a working tier, so drop the desktop
default that swaps eagerly:

```bash
echo 'vm.swappiness=10' > /etc/sysctl.d/99-swappiness.conf
sysctl --system
```

**Confirm the host clock is UTC.** The wipe schedule is expressed in UTC, and a
host on local time will fire it at the wrong hour:

```bash
timedatectl   # Time zone should read Etc/UTC (UTC, +0000)
```

Disable password SSH once your key works — in a second session, while the first
one is still open:

```bash
sed -i 's/^#*PasswordAuthentication.*/PasswordAuthentication no/' /etc/ssh/sshd_config
systemctl restart ssh
```

---

## 2. DNS

Point an A record at the server. Either an apex record:

```
Type  Name              Value
A     @                 YOUR_SERVER_IP
```

or a subdomain, if you want the root free for something else:

```
Type  Name              Value
A     demo              YOUR_SERVER_IP
```

Whichever you choose, `DOMAIN` in `.env.prod` must match it exactly — the
Caddyfile has a single site block, so only that one hostname is served. A `www`
record pointing here would resolve to a host Caddy has no block for, and it
would burn ACME attempts failing to get a certificate for it.

**Do not add an AAAA record** unless you have confirmed Docker publishes
Caddy's ports on IPv6. Let's Encrypt prefers IPv6 when an AAAA exists; if the
v6 path does not work, validation fails while a perfectly good A record sits
unused.

**Wait for it to resolve before starting the stack.** Caddy asks Let's Encrypt
for a certificate on its first boot; if DNS is not live yet the challenge fails,
and repeated failures hit a rate limit that will lock you out of issuing for
that name for an hour.

```bash
dig +short demo.example.com
dig +trace demo.example.com | tail -5   # what the CA will actually see
dig CAA demo.example.com +short         # must be empty, or list letsencrypt.org
```

Only continue once the first prints your server's IP.

It is worth proving port 80 is reachable from outside before Caddy ever runs,
since that is the other half of the challenge:

```bash
cd /tmp && echo ok > ping.txt && python3 -m http.server 80
# from elsewhere: curl http://demo.example.com/ping.txt
```

---

## 3. First deploy

```bash
su - deploy
git clone https://github.com/Umer-Saleh/Citadel-Zero.git
cd Citadel-Zero
cp .env.prod.example .env.prod
chmod 600 .env.prod
```

Generate three separate secrets:

```bash
for n in POSTGRES_PASSWORD APP_DB_PASSWORD JWT_SECRET; do
  echo "$n=$(openssl rand -base64 48 | tr '+/' '-_' | tr -d '=')"
done
```

`openssl` rather than `node`, because the host runs Docker and nothing else —
there is no Node on it. Same 48 bytes, same base64url alphabet.

Edit `.env.prod` and set every value: the three secrets above, `DOMAIN` and
`ACME_EMAIL`.

- `ACME_EMAIL` **must not be blank.** An empty value is not "no contact
  address" — it makes Caddy's `email` directive argument-less, which fails to
  parse and crash-loops the container.
- The three secrets must be **three different values**. Different blast radius
  each: `POSTGRES_PASSWORD` is the superuser used only by migrations,
  `APP_DB_PASSWORD` is the least-privilege role the API runs as, `JWT_SECRET`
  signs access tokens.

Check the file parses and every variable resolved before spending a rate limit
on finding out:

```bash
docker compose -f docker-compose.prod.yml --env-file .env.prod config | grep -E 'DOMAIN|ACME_EMAIL'
```

Bring it up:

```bash
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build
```

The first build compiles `argon2` from source. Budget several minutes on 2 vCPU;
a faster box with a warm BuildKit cache does it in well under a minute.

Check it:

```bash
docker compose -f docker-compose.prod.yml --env-file .env.prod ps -a
curl -sS https://demo.example.com/api/health
```

`-a`, not plain `ps`: `migrate` and `seed` run once and exit, and plain `ps`
hides them, so it looks like they never ran. Expect this:

```
caddy     running   0
db        running   0
migrate   exited    0     <- correct, one-shot
redis     running   0
seed      exited    0     <- correct, one-shot
server    running   0
web       running   0
wipe      running   0
```

A non-zero exit code on `migrate` or `seed` is the thing to investigate; both
are `restart: "no"`, so they will not retry on their own.

---

## 4. Redeploying after a push

```bash
cd ~/Citadel-Zero
git pull
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build
```

Migrations run automatically as their own service, and the server waits for them
to *complete* rather than merely start. The grants re-apply on every deploy, so
an edit to `grant-app-role.sql` reaches the existing database. That file names
each table: a migration that adds a table must add it there too, or
`citadel_app` cannot touch it — and since local development and CI connect as
`postgres`, this instance is where the omission shows up. `seed` does nothing at
all now — visitors provision their own vaults — but it still runs and still
exits 0, because compose declares the service.

### Compose parses the whole file before it does anything

Every `${VAR:?message}` in `docker-compose.prod.yml` is checked each time any
compose command runs. A reference whose value is missing from `.env.prod` fails
interpolation, and that failure happens **before the Docker daemon is
contacted**. Nothing is stopped or restarted: the running containers keep
serving, and after a host reboot Docker brings the long-running services back by
itself (`restart: unless-stopped`), so from outside nothing looks wrong.

What breaks is compose. `up`, `ps`, `logs`, `down` — every command on the host
exits with the interpolation error and does nothing at all. So it surfaces at the
next deploy, the next look at the logs, or an attempt to stop the stack in an
incident, and not before.

That makes the order of a deploy matter whenever a push changes which variables
compose requires:

- **A push that adds a required `:?` variable:** put the value in `.env.prod`
  *before* running the deploy.
- **A push that removes one:** deploy *first*, and only then delete the value from
  `.env.prod`. Deleting it while the running checkout still references it breaks
  every compose command on the host.

New optional variables use `${VAR:-default}` instead, which resolves whether the
value is set, empty or absent and so cannot fail interpolation. To check the
file against `.env.prod` without touching anything:

```bash
docker compose -f docker-compose.prod.yml --env-file .env.prod config --quiet
```

Silence and exit 0 means it resolves. A missing value exits 1 and names it —
`required variable JWT_SECRET is missing a value`.

> **`up -d` on its own NEVER rebuilds anything.** It compares the compose file
> against what is running and starts whatever is missing or changed — always
> from the images already on the host. Source you have just pulled is invisible
> to it. The `--build` in the command above is the entire difference between a
> deploy and a restart.

The same trap has a second half: **naming a service on `build` rebuilds only
that service.** `build --no-cache web` followed by a bare `up -d` rebuilds the
frontend and leaves `server`, `migrate`, `seed` and `wipe` on whatever images
the host already had — which may be weeks old. That exact sequence shipped a
current frontend against a stale API for about a week; see *When a deploy half
lands* below.

So the full deploy, **with no service name**, is what you want in almost every
case:

```bash
docker compose -f docker-compose.prod.yml --env-file .env.prod build --no-cache
```

```bash
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d
```

`--no-cache` costs several minutes on 2 vCPU because `argon2` recompiles from
source. Pay it. A cached layer that silently keeps old source in the image is
the failure this section exists to prevent, and it does not announce itself.

### What Compose prints is not evidence

`Started`, `Recreated` and `Running` all mean **a container exists**, not that
the code inside it is the code you pulled. Compose will happily recreate a
container from a stale image and report success in exactly the same words it
uses for a correct deploy. There is no output that distinguishes the two.

Treat the deploy as unverified until you have looked inside the container.
See *Verify the deploy actually shipped*, immediately after the frontend note
below.

### When you must rebuild the frontend from scratch

> **Vite inlines `VITE_*` values into the bundle at build time.** They are baked
> into the JavaScript, not read at runtime. The `web` image is therefore specific
> to one domain.

If you change **`DOMAIN`**, a plain `up -d --build` may reuse a cached layer and
keep serving the old value — the site loads and every API call fails. Force it:

```bash
docker compose -f docker-compose.prod.yml --env-file .env.prod build --no-cache web
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d
```

> **This recipe rebuilds `web` and nothing else.** It is correct for a
> frontend-only change. If the same push also carried server-side work, run the
> full unnamed `build --no-cache` above instead — or you will ship exactly the
> split described below. Note the trailing `up -d` here has no `--build`: on its
> own it will not rebuild the services the line above did not name.

Changing `DOMAIN` also means a new certificate, so keep the `caddy_data` volume
and let Caddy request one for the new name.

### Verify the deploy actually shipped

Two checks, both cheap, both after every deploy that carried server-side work.

**1. Look inside the running container.** Grep for a string the change should
have added or removed. The concrete one that caught this incident:
`resolveDemoUserId` was deleted from `demoService.js` when the demo route moved
to ownership scoping, so a correct deploy has zero occurrences.

```bash
docker compose -f docker-compose.prod.yml --env-file .env.prod exec server sh -c "grep -c 'resolveDemoUserId' /app/src/services/demoService.js"
```

`0` is correct. On the broken production host this returned **`3`** — proving
the container was running pre-scoping code that the checkout no longer
contained, weeks after it was merged. Pick the equivalent string for whatever
you just shipped: a function you deleted, a route guard you added, a constant
you renamed. A `grep -c` against the running container is the only check that
cannot be satisfied by a stale image.

**2. Check image and container ages.**

```bash
docker compose -f docker-compose.prod.yml --env-file .env.prod ps -a
```

`-a`, not plain `ps`: `migrate` and `seed` run once and exit, so plain `ps`
hides them and a failed migration looks like it never ran. Any image older than
your last `git pull` did not get rebuilt. To see the timestamps directly:

```bash
docker inspect --format '{{.Created}} {{.Config.Image}}' $(docker compose -f docker-compose.prod.yml --env-file .env.prod ps -q server)
```

Where the change has an externally visible effect, assert on that too. For the
demo route, one unauthenticated request is a complete check — it must be
refused:

```bash
curl -s -w '\n%{http_code}\n' https://YOUR_DOMAIN/api/demo/stored-material
```

`401` with `{"error":"NO_TOKEN"}` is correct. A `200` carrying an account
payload means the pre-scoping build is still running.

### When a deploy half lands

Worth recognising by shape, because it is quiet and it persists.

**The symptom: a frontend change appears live while a server change does not,
and the two halves disagree about the state of the world.** Nothing errors.
Both sides are individually healthy — the site loads, the API answers 200, logs
are clean — and they are simply built against different versions of reality.

It surfaced here as the "what the server actually stores" panel showing every
`vault_items` row as *(not loaded in this session)*. The current frontend was
provisioning a per-visitor demo vault while the stale API was still answering
for the retired shared account, so the row ids on the two sides had no overlap
and the panel silently compared unrelated vaults. It went unnoticed for roughly
a week, because the deploy sequence in use rebuilt `web` on every push and
never rebuilt anything else.

If two parts of the app disagree about data that should be shared, check
whether they are running the same build **before** debugging the disagreement.
Run the `grep -c` above first; it takes a second and it removes the whole class
from consideration.

### The worst version: new code against an old schema

Everything above at least leaves two halves that visibly disagree. This one
leaves nothing to notice.

**`build server` does not rebuild `migrate`.** The `migrate` service has its own
`build: ./Server` entry, so Compose tracks it as a **separate image** that
happens to be built from the same context. Building one does not touch the
other. The pairing is what makes it dangerous: `migrate` is the service that
decides what shape the database is in, and it is the one most likely to be left
behind by a `build server` that felt like it covered the server-side change.

The sequence, which is entirely quiet:

1. A push adds a migration. You run `build server`, then `up -d`.
2. `server` gets the new image. `migrate` keeps the old one, whose
   `migrations/` directory does not contain the new file.
3. `migrate` finds nothing to apply, prints **`No migrations to run!`**, and
   **exits 0**.
4. `server` is gated on `migrate` completing *successfully* — which it did —
   so it starts.
5. New code is now running against the old schema. Every container is green,
   the API answers, the logs are clean, and nothing anywhere reports a problem.

There is no symptom until some request happens to touch the column or index
that was never created. That may be immediately, or days later, or only for one
user.

**The signal is `No migrations to run!` after a deploy that should have had
one.** Read it as a failure. Its exit code tells you nothing here: 0 is what a
correctly-skipped run and a stale image both produce, and Compose reports
`Exited` for both. If you know a migration was in the push, that line means the
image predates it.

Two checks, after any deploy carrying a migration:

```bash
docker compose -f docker-compose.prod.yml --env-file .env.prod logs migrate
```

The migration you expected must be named. A `pgmigrations` INSERT quoting its
filename is the confirmation; `No migrations to run!` is the refutation.

```bash
docker compose -f docker-compose.prod.yml --env-file .env.prod ps -a
```

`-a`, for the same reason as before: `migrate` has already exited. Look at the
image ages. **After a full build every service should be seconds old, not
days.** One row conspicuously older than its siblings is the stale image, and it
is usually the one nobody named on the `build` line.

This is the concrete reason the unnamed form is the only safe one:

```bash
docker compose -f docker-compose.prod.yml --env-file .env.prod build --no-cache
```

No service name means no service left behind. The minutes it costs buy the
guarantee that `server` and `migrate` are the same source — which is not a
detail, because when they are not, the failure is a database that is silently
the wrong shape underneath code that assumes otherwise.

---

## 5. Logs

```bash
# everything, following
docker compose -f docker-compose.prod.yml --env-file .env.prod logs -f

# one service
docker compose -f docker-compose.prod.yml --env-file .env.prod logs -f server
```

Worth knowing where to look:

| Question | Where |
|---|---|
| Did TLS work? | `logs caddy` — look for `certificate obtained successfully` |
| Did migrations apply? | `logs migrate` — ends `Migrations complete!` then `[grants] applied` |
| Is the least-privilege role in use? | `logs migrate` — `granted table privileges to citadel_app` |
| Did a visitor provision a vault? | `logs server` — `[server] registered user …` then five `[server] stored encrypted item …` lines |
| When is the next wipe? | `logs wipe` — `[wipe-cron] next run in …` |
| Did last night's wipe run? | `logs wipe \| grep '\[wipe\]'` |

The API logs user **ids**, never email addresses. If you see an address in a log
line, that is a regression.

Docker's json-file driver grows without bound, and Caddy writes an access line
per request. Cap it before it matters:

```bash
# /etc/docker/daemon.json
{ "log-driver": "json-file", "log-opts": { "max-size": "10m", "max-file": "3" } }
```

---

## 6. The nightly wipe

### GitHub Actions with Neon

Use one scheduler per database. For the hosted demo,
[`reset-demo.yml`](.github/workflows/reset-demo.yml) schedules the existing
wipe at 03:00 UTC. It deletes **every account** and the associated vault
data. It does not reseed. Keep the Docker scheduler below for a separate
Docker deployment.

The job runs only on `main` in `Umer-Saleh/Citadel-Zero`, on the first
attempt of a scheduled run. There is no manual trigger. Merging the file
alone leaves the reset disabled.

Before enabling it, verify the isolated demo branch in Neon and configure
the following under **Settings → Secrets and variables → Actions**:

| Name | Type | Value |
|---|---|---|
| `DEMO_RESET_HOST` | Variable | Direct hostname copied from the verified demo branch, without a port. |
| `DEMO_RESET_DATABASE_URL` | Secret | Direct connection for `citadel_app` on `neondb`. Use only `?sslmode=verify-full` after the database name. |
| `DEMO_RESET_PING_URL` | Secret | The Healthchecks.io check's HTTPS UUID ping URL, without a suffix or query string. |
| `DEMO_RESET_ENABLED` | Variable | Set to `true` last, after verifying the target. Set to `false` to skip future runs. |

Keep the API on its pooled connection. Neon's transaction pooler cannot
hold the session advisory lock used by the wipe. The preflight compares
the secret against the separately configured hostname before connecting.
It cannot tell whether the operator picked the right branch for both.

Check **Actions → Nightly demo reset** for a completed reset step and
`[wipe] complete` in the logs. A skipped job does not count. GitHub can
delay or drop scheduled events and can disable public repository schedules
after 60 days of inactivity. A failed-run notification cannot catch a run
that never started.

#### Missed resets

Create one [Healthchecks.io cron check](https://healthchecks.io/docs/configuring_checks/)
for `0 3 * * *` in UTC with a 60-minute grace period. Choose **Only POST**
and attach an email notification. Test delivery and confirm the check is
active before relying on it. Keep the ping URL private. Anyone with it
can report a successful run.

The last step sends an empty POST to the base URL after a successful
wipe, or to `/fail` if the wipe failed or an earlier step prevented it
from running. A missing or cancelled job sends nothing. If no success
arrives by 04:00 UTC, the active check should alert even if GitHub
never started the workflow. Pause the check during planned downtime.

If only reporting failed, the wipe may already have completed. Compare
the reset step with the check's ping history before doing anything else.
Only the ping is retried. Never rerun a wipe to clear a monitoring alert.

If a run is missing, check the schedule and the enable flag before
considering a late wipe. A late wipe would also delete new accounts.

### Docker Compose

The `wipe` container sleeps until `WIPE_HOUR_UTC` (default 03:00) and deletes
every account. A single `DELETE FROM users` clears everything because all three
child tables cascade — which also means it runs under the same least-privilege
role as the API, needing no elevation.

**It no longer reseeds anything, so a successful wipe ends with an empty
database.** That is the expected outcome, not a failure. The log says so in
as many words. If you are reading `logs wipe` in the morning, a healthy night
reads `deleted N of N accounts; vault_items now 0, refresh_tokens now 0` — N is
however many vaults visitors created, and 0 of 0 on a quiet night. The next visitor to click "Start a demo vault"
creates one.

The scheduler is a shell loop rather than crond, because BusyBox crond wants to
run as root and this image runs as the unprivileged `node` user. It recomputes
its target from the real clock on every cycle, so a restart lands on the next
slot rather than drifting, and a long wipe does not push the following night
later.

`ops/wipe/run.sh` also honours `WIPE_ON_START=true`, which runs a wipe
immediately at container start. Off by default, deliberately: a redeploy should
not destroy the instance's data as a side effect. **It cannot be switched on from
`.env.prod`:** the `wipe` service's `environment:` map does not name it and the
compose file has no `env_file:`, so a value there never reaches the container. To
catch up a missed night or to test, use the manual run below.

Run it by hand:

```bash
docker compose -f docker-compose.prod.yml --env-file .env.prod \
  run --rm wipe node scripts/wipe-demo.js
```

There is no reseed command any more. `seed` is a no-op kept only so the compose
service it belongs to still exits 0; running it by hand prints why and stops.

An advisory lock stops a manual run from interleaving with the scheduled one.

### If the wipe breaks something

The wipe is destructive by design, so the recovery path is a backup you took
first. Take one before any risky change:

```bash
docker compose -f docker-compose.prod.yml --env-file .env.prod \
  exec -T db pg_dump -U postgres password_manager | gzip > backup-$(date +%F).sql.gz
```

`-T` is not optional. Without it Docker allocates a TTY and writes terminal
control characters into the stream, and you find out at restore time.

Restore:

```bash
gunzip -c backup-2026-08-23.sql.gz | \
  docker compose -f docker-compose.prod.yml --env-file .env.prod \
  exec -T db psql -U postgres -d password_manager
```

Worth automating, an hour before the wipe, so there is always a pre-wipe
snapshot:

```
0 2 * * * /home/deploy/bin/backup-citadel.sh >> /home/deploy/backups/backup.log 2>&1
```

**If the site has no demo data**, that is not a fault to repair. After a wipe
the database is empty by design, and it stays that way until someone clicks
"Start a demo vault" on the unlock screen. Open the site and click it; if a
vault appears with five entries, the whole path is working.

**If the wipe container is crash-looping**, it will not take the site down — a
failed run logs and waits for the next slot rather than exiting. Stop it while
you investigate:

```bash
docker compose -f docker-compose.prod.yml --env-file .env.prod stop wipe
```

**If the wipe fails with a foreign-key violation** (`[wipe] failed: update or
delete on table "users" violates foreign key constraint …`), a migration added a
table with a foreign key to `users` that lacks `ON DELETE CASCADE`. Such a key
defaults to `NO ACTION`, so the `DELETE` is refused outright and **nothing is
deleted that night** — every account survives. Find the offender —
`confdeltype` should be `c` on every one of these:

```bash
docker compose -f docker-compose.prod.yml --env-file .env.prod \
  exec db psql -U postgres -d password_manager -c "
SELECT conrelid::regclass, conname, confdeltype
FROM pg_constraint
WHERE confrelid = 'users'::regclass AND contype = 'f';"
```

Then fix the migration, not production.

The script's own assertion, `cascade left rows behind — check foreign keys on new
tables`, is not what reports this case, whatever its wording suggests. It counts
only `vault_items` and `refresh_tokens` after the delete, both of which cascade
with `user_id NOT NULL`, so no foreign-key change on those tables leaves rows
behind without raising first. It is a backstop, not the detector.

---

## 7. Rotating secrets

`JWT_SECRET` — edit `.env.prod` and restart. Every existing access token becomes
invalid, so users are bounced to the unlock screen. Harmless here.

```bash
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d server
```

`APP_DB_PASSWORD` is different, and it catches people out. It is read **once**,
at database initialisation, by `create-app-role.sh`. Editing `.env.prod` alone
changes the connection string but not the role, and the API then fails to
authenticate. Change both:

```bash
docker compose -f docker-compose.prod.yml --env-file .env.prod \
  exec db psql -U postgres -c "ALTER ROLE citadel_app WITH PASSWORD 'NEW_PASSWORD';"
# then set APP_DB_PASSWORD=NEW_PASSWORD in .env.prod
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d server wipe
```

---

## Capacity, and why the rate limits are low

Every login costs **two** Argon2id derivations: 128 MiB in the browser, and 64 MiB
with 4 threads on the server, at the `argon2` library defaults. The server-side
one is the constraint — it is real RAM and real CPU per request, on a box with a
couple of gigabytes of each.

So `AUTH_RATE_LIMIT_MAX` defaults to 6 per IP per 15 minutes here. That is as
much a capacity control as a security one, and it is why the `server` container
gets a 640 MB limit while `web` gets 48 MB.

`SIGNUP_RATE_LIMIT_MAX` is a separate counter on a separate endpoint, defaulting
to 20 per IP per 15 minutes. Its unit is **accounts**, not requests — signup
spends exactly one from this bucket — so the number is how many vaults one
address may create per window. It is deliberately more generous than the auth
limit: the two defend against different things, and sharing one counter meant
the tighter of them governed both. Signup is still the most expensive request
the API serves, at two 64 MiB Argon2 operations, so it is bounded rather than
open.

In demo mode each API process admits a burst of 120 units and refills
eight per minute. Auth, account and user requests cost two units, other
requests one. Health reads bypass this budget. Expensive authentication
handlers share two slots. Capacity refusals include Retry-After. Watch
actual command, storage and transfer usage. Restarts refill the budget
and multiple instances multiply it.

If the demo feels sluggish under attention, raise the box before raising either
limit.

### Two other ceilings worth knowing

Neither is tunable from `.env.prod`; both are in the code, and both surface as a
rejected request rather than a slow one.

- **Request bodies are capped at 96 KB** (`express.json({ limit: '96kb' })` in
  `Server/src/app.js`). The figure is derived, not round: base64 costs four
  bytes for every three, so the largest padding bucket — 65,536 bytes — travels
  as 87,384 characters, or 87,465 bytes inside its JSON envelope. 96 KB
  (98,304) is the smallest round value that carries that. Do not lower it back
  to 64 KB: the top padding bucket would no longer fit through, and an entry
  would be refused with a 413 while looking far smaller than the limit. If you
  put another proxy in front of Caddy, its own body limit must be at least this.
- **A vault holds at most 1,000 items per user** (`MAX_ITEMS_PER_USER` in
  `Server/src/services/vaultService.js`). Creating the 1,001st is refused. This
  caps one vault. Accounts accumulate until a reset actually succeeds.

---

## What is still exposed

Stated plainly, because a runbook that implies everything is covered is worse
than one that does not.

- **Visitor rate limits are per IP.** Redis keeps the counters across API restarts and
  shares them across instances — not across a Redis restart, since it runs
  without persistence — and it does not help against a distributed source. Anyone
  with a proxy pool gets a multiple of the budget.
- **`/api/user/kdf-params` is an account-enumeration oracle.** It is rate
  limited, not fixed. See the README.
- **A recovery kit issued before this deploy stops working.** Recovery now
  requires proof of possession of the recovery key, and accounts created
  earlier have no stored verifier — one cannot be derived server-side, since
  that needs the key itself. `/api/account/recover` refuses them, and
  `/api/account/recovery-material` returns 409 `RECOVERY_UNAVAILABLE` so the
  user is told at the start of the flow rather than after typing a key that
  cannot work. The master password still opens those vaults; issuing a new kit
  from Settings restores recovery. New vaults include a verifier.
- **Anyone can create demo vaults within the shared and per-IP limits.** Each
  one costs two Argon2id derivations in the visitor's browser and three 64 MiB
  Argon2 operations on the API. Signup has its own counter — `signupLimiter`,
  not `authLimiter` — measured in accounts rather than requests, so
  `SIGNUP_RATE_LIMIT_MAX` is the number of vaults one address may create per
  window. Multiple addresses can consume the shared budget, leaving less
  capacity for other visitors. Per-visitor quotas are not implemented.
- **The CSP allows a WebAssembly compile and inline style attributes.**
  `'wasm-unsafe-eval'` is what lets hash-wasm derive an Argon2id key at all, and
  `style-src-attr 'unsafe-inline'` is what lets React's `style={{}}` props
  render. Both are the narrow token. Images also allow `data:`, because the TOTP
  QR code is generated in the browser and rendered as a `data:` URI. Every other
  fetch directive is `'self'`, and the page loads nothing from a third-party
  origin.
- **HSTS is sent without `preload`.** Adding it commits the domain to a
  browser-baked list that is slow to leave. Add it only when you are sure every
  present and future subdomain will be HTTPS.
- **A wipe is skipped if the container is down across the slot.** The scheduler
  recomputes its target from the real clock each cycle, so a restart lands on
  the next slot without drifting — but if the container is not running *at*
  `WIPE_HOUR_UTC:00`, because a host reboot or redeploy spanned that minute, the
  loop resolves to tomorrow and that night is skipped silently. The window is a
  minute wide and the consequence is that a day of visitor vaults survives an
  extra day, so this is accepted rather than fixed; persisting the last-run
  timestamp would be the fix. `logs wipe | grep '\[wipe\]'` shows whether last night's run
  happened, and a missed night can be caught up with the manual run above.
- **`TRUST_PROXY` is a hop count, not a list.** It is set to 1, meaning exactly
  one proxy — Caddy. Putting a CDN or another reverse proxy in front without
  raising it makes the rate limiter key on the wrong address, and every visitor
  shares one bucket.
- **Swap is unencrypted.** Anything that was in the server's memory can land on
  disk, including material the process had decrypted. `chmod 600` keeps it away
  from other local users, and for a demo holding invented data that is enough.
  A real deployment would use `dm-crypt` swap with a random key at boot, or no
  swap and more RAM.
- **There is no offsite backup.** The `pg_dump` above writes to the same disk.
  This disposable demo has no guaranteed recovery point.
