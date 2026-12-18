# Authentication and authorization

> Design specification for a future release. Implementation is tracked in the [project milestones](https://github.com/statusrook/statusrook/milestones).

## Access matrix

|Operation|Viewer|Operator|Admin|
|---|:---:|:---:|:---:|
|Overview, catalog, scoped history, reports, export, SSE|Yes|Yes|Yes|
|Own password, sessions and expiring read tokens|Yes|Yes|Yes|
|Monitor CRUD and rule changes|—|Yes|Yes|
|Channel names, tests, redacted history, replay and health|—|Yes|Yes|
|Configure destinations, users, identity grants, retention and audit|—|—|Yes|
|Change deployment secrets, trusted proxies or mounted providers|—|—|Host only|

Deny by default, centralize route policy and enforce object access on each service call. Never trust roles from form fields or identity-provider claims. One shared organization. All viewers can see monitored services. Read tokens cannot administer or use SSE. Treat operators as trusted to route incident metadata to any previously approved destination.

## Bootstrap, login and recovery

1. Deployment initializes high-entropy secrets locally. A console command creates a random 32-byte claim token, stores only its digest with 15-minute expiry and prints once to the requesting terminal. Never print to container logs or URLs. Limit attempts to five per 15 minutes per trusted client address and a global budget. Allow regeneration only before setup.
2. Accept the token and first local password over HTTPS or a loopback-only development exception. Use constant-time verification and a locked singleton transaction. Commit the user, credential account, administrator role and consumed marker together. Race loser receives 409. If the auth adapter cannot share a transaction, use a persisted exclusive claim state and idempotent recovery through the console. Never leave public signup reachable. Remaining wizard steps are authenticated and resumable.
3. Provision users by admin request with single-use setup credential shown once or optional approved SMTP. Reset links expire in 15 minutes, are stored hashed, consumed once, clear other sessions and never land in access logs. Return generic login and reset results. Rate-limit by canonical account and trusted IP, five failures in 15 minutes then increasing delays. Avoid permanent lockout. No third-party password checks.
4. Local passphrases 15–128 characters, Unicode and paste permitted. Reject common compromised values using an offline list. Configure Better Auth hash/verify callbacks for Argon2id starting at 19 MiB, two passes and parallelism one, random salt per password. Benchmark under container limits, cap two concurrent hashes, rehash on success as policy increases. Validate binaries on both CPU architectures. [OWASP password guidance](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html) and [Better Auth email and password](https://better-auth.com/docs/authentication/email-password)
5. Use server-backed sessions with opaque random cookies. Production cookie `__Host-statusrook`, Path=/, Secure, HttpOnly, SameSite=Lax and no Domain. Configure the actual adapter name explicitly. Set 30-minute idle and 12-hour absolute limits, rotate on login and privilege changes. Background stream activity cannot extend idle time. Disable stale cookie caches. Revoke on disable, reset, role change and logout. Recheck enabled status on every request and periodically on streams.
6. For writes require exact configured Origin plus CSRF token bound to the session. Limit callback exemptions to the pinned OIDC flow and verify state. Require authentication within five minutes for user, token, channel, issuer mapping and credential changes. Disable credentialed cross-origin requests. [Session controls](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)
7. Protect at least one active local admin with a serialized last-admin check. A documented host console recovery command issues a one-use reset for an existing local admin, revokes sessions, records the event and never prints credentials to logs. Rehearse loss of SMTP and IdP together.

## Optional generic OIDC

Use one deployment-configured HTTPS issuer, explicit client ID, encrypted or mounted secret, exact registered callback and fixed application origin. Follow [OIDC Core](https://openid.net/specs/openid-connect-core-1_0.html) and [OAuth Security BCP](https://www.rfc-editor.org/rfc/rfc9700.html). Require authorization code with PKCE S256, one-use state and nonce, short-lived transaction binding, signature verification against approved issuer JWKS and allowlisted algorithms. Verify issuer exact match, subject, audience, authorized party when required, expiry, issued-at, nonce and userinfo subject consistency. Allow small bounded clock skew. Refresh JWKS once on rotation, fail closed on invalid keys. No implicit flow or arbitrary return URLs.

Admin pre-provisions a unique issuer and subject against an existing local principal. Deny unknown users, auto-registration and email-based linking even with verified email. Provide an audited admin flow for subject replacement and forced logout. Request only openid, profile and email as needed. Do not request offline access. Avoid storing provider tokens and encrypt any unavoidable token fields. Local sign-out always invalidates the app session before optional provider logout. Local login remains available if discovery fails.

**Integration gate** — [Better Auth generic OAuth](https://better-auth.com/docs/plugins/generic-oauth), [Fastify integration](https://better-auth.com/docs/integrations/fastify) and [Drizzle](https://better-auth.com/docs/adapters/drizzle) provide integration paths. Verify ID-token signature, nonce, PKCE, registration hooks and multi-cookie forwarding against the pinned version. If the generic plugin cannot enforce these checks, use a dedicated conformant OIDC client and a reviewed server-side session bridge. Never substitute unverified token decoding.

## Machine tokens

Generate 32 random bytes, show once, save digest and prefix. Restrict to selected read scopes with maximum 90 days and default 30. Revoke on owner disable or role downgrade. Never list another user's tokens. Audit issue, last use and revoke. Require TLS, use Authorization Bearer and exclude tokens from URLs and logs.

## Feasibility evidence

The [PostgreSQL probes](../../tests/feasibility/README.md) verify the Better Auth and Drizzle adapter against PostgreSQL 17. An explicit Fastify bridge puts each Fetch `getSetCookie()` result in its own response header and uses the configured origin. The login fixture receives both the session and non-persistent-login cookies, then uses the session to load the authenticated user. To obtain the exact `__Host-statusrook` cookie, the probe sets the full name, disables Better Auth's automatic `__Secure-` prefix and explicitly marks all cookies Secure. The response checks Path=/, HttpOnly, SameSite=Lax and absence of a Domain.

For first-admin claim, acquire the singleton row lock in a Drizzle transaction, validate its digest and expiry, and build the auth adapter over that same transaction. Write the user and credential through the adapter and record the administrator and consumption before committing. The probe rolls back all four writes on a synthetic failure and rejects a second concurrent claim or replay. Keep Argon2id work off the locked section and apply attempt limits before starting a production claim. The native hash probe uses the parameters above and the same verify callback as login.

Retest the transaction and cookie behavior after changing the pinned Better Auth or Drizzle versions. The code flow and remaining binding work are described below.

## Local identity in the foundation

Versioned API sessions expose the application's effective role, permissions and a session-bound CSRF token. Each guarded request rechecks enabled status and both expiry limits. Updates check the configured Origin and CSRF token. Sensitive admin writes additionally require a session less than five minutes old. The foundation ignores forwarded IP and origin headers and uses the direct peer for its per-process attempt limits. A multi-instance deployment would need a shared budget. The local development cookie is scoped to the generated loopback origin. HTTPS uses the host-prefixed secure session cookie.

Reset and setup commands return the one-use token to the invoking console. Password setup accepts it in a same-origin request body. Issuing a reset and changing privileges revoke sessions. Password changes consume the token and revoke sessions atomically. A serialized check protects the last enabled local administrator. Settings audit stores changed field names, and access audit stores role and enabled state. Neither stores passwords, setup tokens or channel secrets.

Channel encryption uses AES-256-GCM with a versioned payload, a random 96-bit nonce and authenticated channel and key IDs. To rotate, install a keyring with the old and new keys, marking the new key active. Invoke the host command `rotate-keys` with that mounted keyring. It rewrites stale ciphertext under transaction and row locks, leaving the logical channel version intact. Retire the old key after checking stored key IDs and retain any key needed to restore backups. Runtime errors expose only a generic failure when ciphertext verification fails.

## Onboarding and stream permissions

Public setup state reveals only whether the instance is claimed. The initial claim stores the timezone atomically. Only authenticated administrators can record a skipped SMTP step. The write requires the same Origin and CSRF controls as monitor edits. Repetition preserves the original timestamp and produces no extra audit record.

The event endpoint accepts session cookies and decimal cursors only. It limits each account to three streams per app process and checks access again before each three-second poll without advancing idle activity. A revoked session ends the stream. Viewers receive no health details. Hidden changes advance only the cursor. Event payloads omit revisions, upstream text, credentials and channel settings. A missing sequence, future cursor or backlog above 1,000 events requires a fresh snapshot.

## Configuring the OIDC code flow

The app enables the sign-in link only when `OIDC_CONFIG_FILE` points to a deployment-supplied JSON file. Mount it read-only for UID 65532 under `/run/secrets`. Use a registered confidential client and set these six fields in the private file.

|Field|Value|
|---|---|
|issuer|Exact HTTPS issuer identifier, including any path|
|authorization|Pinned HTTPS authorization endpoint|
|token|Pinned HTTPS endpoint supporting client_secret_basic|
|jwks|Pinned HTTPS public key set URL|
|clientId|Registered client ID|
|secret|Client secret, never committed|

Register exactly `PUBLIC_URL/api/auth/oidc/callback` with the actual HTTPS origin. Start at `/api/auth/oidc/start`. The code flow requests openid and email. It uses S256, a five-minute single-use state bound to a Secure HttpOnly cookie, and a nonce. Transactions are process-local, so route the callback to the same app process. A restart requires a new sign-in. Protect endpoint configuration as trusted deployment input, restrict app egress and suppress query strings in proxy logs.

The app pins endpoints instead of performing discovery. It accepts RS256 with the configured issuer and sole audience, checks authorized party when supplied, verifies time claims and refreshes cached JWKS once on key mismatch. No userinfo or offline access is requested. Neither access tokens nor ID tokens are persisted. Only an explicit issuer and subject grant for an enabled principal can obtain a session. A supplied email must match that principal. A private Better Auth endpoint creates and signs the ordinary local session inside the grant check transaction. Local logout revokes that session.

Keep a tested local administrator available. Missing or invalid configuration and issuer outages leave password login independent. Without a pre-existing grant the callback denies access.

### Administer a binding

In Settings, open Users and choose **Manage single sign-on** on the intended account. Verify the pinned issuer and the exact, case-sensitive subject independently with the identity provider. Do not infer a subject from an email address. Sign in again if the last authentication was more than five minutes ago.

Bind, replace or remove the subject. Each change ends the target user's browser sessions, including the current session for a self-change. A transaction updates the version and records actor, target and action in the audit log without storing subjects or credentials there. Duplicate assignments and stale edits fail. Local passwords remain available. Only the configured issuer is managed. The application role can delete bindings after migration 011.

During an issuer outage use local sign-in. If the passphrase is unavailable, follow the [host reset procedure](../installation/README.md) for an existing local administrator. Keep the one-use token private. After setting the new passphrase, verify login and review the audit trail. If the issuer configuration itself is invalid, correct the mounted file and restart the app before editing bindings.
