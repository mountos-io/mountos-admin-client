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
| `MOUNTOS_SDK_SIGNING_KEY` | Private key the admin server signs its appserv-bound service JWT with. The installed admin SDK accepts a deprecated Ed25519 key only (base64 of a 32-byte or 64-byte key). An `mldsa44:` key stops startup with an error until the SDK supports it. | Register the public half with appserv. Store in vault. |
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
