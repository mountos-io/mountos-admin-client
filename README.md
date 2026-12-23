# mountOS Admin Client

Open-source admin dashboard for [mountOS](https://mountos.io), a cross-platform, forkable, time-traveling distributed filesystem over object storage. Manage accounts, users, volumes, storages, regions, nodes, alerts, and audit logs from a SvelteKit web UI. Use it as is, or fork it to build a customer portal on the mountOS Admin SDK.

## Setup

```sh
npm install
make dev
```

Use `make dev-all` to start both the dev server and the proxy server.

## `build.tar.gz` is committed

The production SvelteKit build is committed as a single bundled archive, `build.tar.gz`
(`make export` = `make build` + tar), not as the raw `build/` tree — content-hashed
filenames rename on every build, so a tracked directory would make every commit's diff
enormous and unreviewable. One archive file is one reviewable blob instead.

This lets a quick check or a deploy (e.g. cloud-init on a small instance) skip the build
step entirely — `tar xzf build.tar.gz -C build && npm install --omit=dev && npm run proxy`
— which matters because the build itself (vite/esbuild's SSR bundling) needs more memory
than a small instance may have.

It's kept in sync automatically: the pre-commit hook (`scripts/pre-commit.sh`, installed
via `npm install`'s `prepare` script, or `make prepare`) runs `make export` on every commit
and blocks the commit if the build itself fails.

## Authentication

3-layer ML-DSA-44 (FIPS 204) JWT auth:

```
Provider ──[ephemeral JWT 30-60s]──► Dashboard ──[session JWT 24h]──► Browser
                                   Dashboard ──[service JWT]──► Appserv
```

### Required Environment Variables

| Variable | Description | How to obtain |
|----------|-------------|---------------|
| `PROVIDER2DASHBOARD_VERIFICATION_KEY` | ML-DSA-44 public key (standard base64 of 1312 raw bytes, 1752 characters) for verifying Provider ephemeral tokens | Provided by the Provider. The Provider generates an ML-DSA-44 key pair and shares the public key. |
| `DASHBOARD_SIGNING_KEY` | ML-DSA-44 private key text (`mldsa44:` followed by the standard base64 of the 32-byte seed, 52 characters) for signing session/refresh tokens | Generate a random 32-byte seed with `openssl rand -base64 32` and prefix it with `mldsa44:`. Store in vault. |
| `DASHBOARD_VERIFICATION_KEY` | ML-DSA-44 public key (standard base64 of 1312 raw bytes, 1752 characters) for verifying session/refresh tokens | Derive the public key from the signing key seed with an ML-DSA-44 library. Store in vault. |
| `MOUNTOS_APPSERV_URL` | Appserv base URL for API proxying and SDK calls | Deployment-specific (e.g., `https://appserv.example.com`) |
| `MOUNTOS_SDK_SIGNING_KEY` | ML-DSA-44 private key text (`mldsa44:` followed by the standard base64 of the 32-byte seed) the admin server signs its appserv-bound service JWT with. Any other key text stops startup with an error. | Register the public half with appserv. Store in vault. |
| `REDIS_URL` | Redis connection string for session/refresh token storage | Deployment-specific (e.g., `redis://localhost:6379`) |
| `DASHBOARD_USER_HMAC_KEY` | HMAC secret for signing the `X-MountOS-Dashboard-User` header sent to appserv | Must match appserv's own `DASHBOARD_USER_HMAC_KEY`. Store in vault. |

All 7 are required; the server exits on startup if any are missing (`DASHBOARD_USER_HMAC_KEY` is checked separately, at proxy module load).

Provider bootstrap (`src/provider/server/bootstrap.ts`) runs before env validation, allowing providers to load secrets from vault or other sources.

### Optional Environment Variables

| Variable | Description | Default |
|----------|-------------|---------|
| `PORT` | Port the admin server listens on | `3001` |
| `NODE_ENV` | When set to `development`, session/refresh cookies are issued without the `secure` flag | unset (cookies are `secure`) |
| `WEBAUTHN_RP_ID` | WebAuthn relying party ID | `local.mountos.io` if `.certs/cert.pem` exists, else `localhost` |
| `WEBAUTHN_RP_NAME` | WebAuthn relying party display name | `mountOS Dashboard` |
| `WEBAUTHN_ORIGIN` | Expected WebAuthn origin (trailing slashes stripped) | `https://<rpId>:5173` if local certs exist, else `http://localhost:5173` |
| `MOUNTOS_DIST_URL` | Base URL to check for available mountOS release builds | `https://mountos.sh/install` |
| `MOUNTOS_UPDATE_CHECK` | Set to `off` to disable the release update check | update check enabled |
| `PROVIDER2DASHBOARD_SIGNING_KEY` | ML-DSA-44 private key text (`mldsa44:` followed by the base64 seed) used only by `make generate-test-token` to mint a Provider ephemeral token for local testing | none; required for that script only |

### Native Login (optional extension)

Off by default. Setting `MOUNTOS_PORTAL_DATABASE_URL` enables a first-party
username+password login path — invite-based accounts, mandatory TOTP+backup
codes for admin roles (superadmin/l1admin/l2admin), optional TOTP for the
`user` role, email verification (the invite-accept step itself), and password
reset. It never changes appserv/mountos-servers: all of it lives in a new,
separate `mountos-portal` Postgres database holding credentials only.

| Variable | Description |
|----------|-------------|
| `MOUNTOS_PORTAL_DATABASE_URL` | Postgres connection string. Master switch — unset means this whole feature is inert. |
| `MOUNTOS_PORTAL_PASSWORD_PEPPER` | Server-side secret mixed into every password/backup-code hash. |
| `MOUNTOS_PORTAL_TOTP_ENC_KEY` | Base64, 32 bytes. Encrypts TOTP secrets at rest (AES-256-GCM). Generate with `openssl rand -base64 32`. |
| `MOUNTOS_PORTAL_APP_URL` | Base URL used to build invite/reset links in emails. |
| `EMAIL_PROVIDER` | Selects `server/localauth/email/providers/<name>.ts`. Currently: `ses`. Adding a provider is a new file in that folder, no other code changes. |
| `EMAIL_FROM` | Provider-agnostic sender identity — must be a verified identity with the chosen provider (e.g. a domain or address verified in SES). |
| `EMAIL_SES_REGION` | Read only when `EMAIL_PROVIDER=ses`. AWS credentials come from the SDK's standard chain (env/shared config/instance role), never a custom var. |

Setup:
```sh
createdb -h localhost -p 5432 -U <pg-user> mountos_portal
MOUNTOS_PORTAL_DATABASE_URL=... make portal-migrate   # never runs automatically
SEED_ADMIN_EMAIL=you@example.com SEED_ADMIN_NAME="You" SEED_ADMIN_PASSWORD=... MOUNTOS_PORTAL_DATABASE_URL=... MOUNTOS_PORTAL_PASSWORD_PEPPER=... make seed-admin
```
The seeded admin can log in with password alone and enable TOTP afterward
from settings — every other admin account, created via invite, must finish
TOTP setup before it gets a session.

### Lost Passkeys

An admin can have up to 4 passkeys. To add a further passkey or to remove one,
an admin needs a proof: an existing passkey, an authenticator or backup code
(native login), or a sign-in not older than 5 minutes.

After 5 wrong authenticator or backup codes in 15 minutes, no code of that user
is accepted until the 15 minutes end. The code step of a sign-in has its own
count of 5. A passkey and the open sessions continue to work. An authenticator
code works one time only.

A superadmin can remove the passkeys of another admin: for a native login in
Settings, Invite Admin, Remove Passkeys, and for a Provider admin on the user
page. This also ends the sessions of that admin, and the server writes a log
line that starts with `audit:`.

When the only superadmin has lost all passkeys, an operator removes them in
Redis. `REDIS_URL` is the value that the admin server uses.

1. Find the passkey id and the session name.
   - Native login: run the query below in the `mountos-portal` database. The
     passkey id is `<id>` and the session name is `local:<id>`.
     ```sh
     psql "$MOUNTOS_PORTAL_DATABASE_URL" -c "SELECT id FROM portal_users WHERE email = 'you@example.com'"
     ```
   - Provider sign-in: the session name is the `username` claim. The passkey id
     is the `sub` claim, which this command also gives:
     ```sh
     redis-cli -u "$REDIS_URL" GET "mountos:webauthn:owner:<username>"
     ```
     Each sign-in of an admin writes this record. When the command gives
     `(nil)`, sign out, sign in, and run the command again, or read the `sub`
     value of the admin at the Provider.
2. End the sessions. 604860 is the refresh token life of 7 days plus 60
   seconds. Use a larger value when the Provider sets a longer life.
   ```sh
   redis-cli -u "$REDIS_URL" SET "mountos:revoked:<session name>" "$(date +%s)" EX 604860
   ```
3. Remove the passkeys. The answer is 1 or 2. An answer of 0 means that the
   passkey id is not correct.
   ```sh
   redis-cli -u "$REDIS_URL" DEL "mountos:webauthn:creds:<passkey id>" "mountos:webauthn:register:<passkey id>"
   ```
4. Sign in again and add a new passkey. The first passkey needs no other proof.

### Test Token Generation

```sh
export PROVIDER2DASHBOARD_SIGNING_KEY=mldsa44:<base64-seed>
make generate-test-token
# Prints the login URL (origin?token=...). An ML-DSA-44 token is about 3.5 KB.
```

Pass custom user details: `bun run gen/test-token.ts <sub> <name> <email>`

A browser-based equivalent lives at `/tools/generate-login-token`. It signs the
same token client-side (paste the `PROVIDER2DASHBOARD_SIGNING_KEY` value into
the page; the key never leaves the tab) and builds a login URL for whichever
origin serves the page. Internal use only, not linked from the app.

## Code Generation

The browser API client (`src/lib/core/api/client.gen.ts`) is generated from the
`api.yaml` spec bundled in `@mountos-io/admin-sdk`.

```sh
make gen                      # default: bun
make gen TS_RUNTIME=node      # uses npx tsx
make gen TS_RUNTIME=deno      # uses deno run -A
```

## Available Targets

Run `make` to list all targets.
