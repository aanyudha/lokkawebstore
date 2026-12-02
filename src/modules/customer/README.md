# Customer authentication

Registration creates an unverified customer. Its email code verifies the address and starts a session. Sign-in validates the Argon2id password before sending a code. If an existing customer has no verified timestamp, sign-in takes them through email verification using their existing account. The verification step preserves approved account and checkout return URLs in PostgreSQL.

The pending flow uses the separate `lokka_customer_verify` cookie with `HttpOnly`, `SameSite=Lax`, production `Secure`, and a lifetime of up to ten minutes. PostgreSQL stores the SHA-256 token digest and an HMAC-SHA-256 of the six-digit random code keyed by the 256-bit flow token. Verification and resend POSTs require flow-bound CSRF and pass through the application origin check.

Each code expires after ten minutes and allows five guesses. A resend rotates the pending token and supersedes the previous code. Sends have a 60-second cooldown per account and purpose, plus a combined account limit of five sends per 15 minutes and per-route IP limits. If the pending flow expires or the browser loses the cookie, the customer signs in again to request a fresh code. Old challenge rows are pruned for that customer during later sends.

Challenge issuance commits before email submission. A failed submission leaves the pending account and challenge intact and counts toward the send limits. The localized verification page shows the time remaining from the same server-side limits that enforce resend. An early POST returns 429 with the remaining wait and `Retry-After`. Verification, session creation and challenge consumption commit together.

Normal sessions require an active customer and a verified email. Migration 0016 creates the challenge table and leaves existing customer and session records intact. The application rejects unverified legacy sessions immediately and removes them when the customer verifies, so those sessions cannot become valid again. Verified sessions keep their existing 30-day lifetime. Password change retains email verification, rotates sessions and invalidates pending email challenges. The profile allows name changes.

## Email setup

Development defaults to `EMAIL_PROVIDER=console`. This prints a clearly marked development code. Automated auth tests inject an in-memory provider.

Production requires `EMAIL_PROVIDER=smtp` (the production default), a verified sender address and a reachable SMTP submission server. Set the following variables through the host or deployment secret store:

- `SMTP_HOST`, `SMTP_PORT` and `SMTP_SECURE`. Port 587 with `false` requires STARTTLS. Port 465 with `true` uses implicit TLS.
- `SMTP_USER`, `SMTP_PASSWORD` and `EMAIL_FROM_ADDRESS`.
- Optional `EMAIL_FROM_NAME`, which defaults to `LOKKA`.

Use an HTTPS public storefront origin so the browser can send secure authentication cookies. Startup validates SMTP settings. Delivery uses Nodemailer behind `EmailProvider` with certificate validation and bounded connection timeouts. [Nodemailer SMTP documentation](https://nodemailer.com/smtp)

After building, run `npm run email:verify-smtp` from the deployment host with its normal SMTP environment to test DNS, connection, TLS, and authentication. The diagnostic sends no email, accesses no database, and exits nonzero on failure. This is a separate readiness command so the storefront can stay available during a mail service outage.

The application sets `delivered_at` only after the relay accepts the intended recipient. Relay acceptance confirms submission responsibility. Inbox placement needs separate evidence from the mail infrastructure. An empty Roundcube Sent folder is expected when SMTP submission is not accompanied by an IMAP append. SMTP logs include a delivery stage, numeric reply code when available, and a generated Message-ID for tracing, without the raw reply, recipient list, OTP, or credentials.

Run `npm run build` followed by `node scripts/verify-isolated.mjs customer-email` to run automated verification against disposable PostgreSQL databases with read-only owner fingerprint checks.
