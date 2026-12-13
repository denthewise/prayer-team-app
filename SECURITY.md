# Security

This project handles sensitive information (prayer requests and contact details) once connected to real data.

## Reporting a problem

Please do not open a public issue for a security problem. Use GitHub's private vulnerability reporting: open the repository's **Security** tab and choose **Report a vulnerability**. That reaches the maintainer privately. Include what you found and how to reproduce it, using fake data only.

## What this prototype already does

- No passwords stored; sign-in is delegated to Planning Center.
- Allow-list plus roles, enforced on the server for every page and action.
- Session cookies are HttpOnly and SameSite=Lax (Secure over HTTPS), with idle and absolute time limits. Only a hash of the session id is stored.
- CSRF token required on every state-changing request.
- Strict Content-Security-Policy (no scripts at all), `Cache-Control: no-store`, `X-Content-Type-Options`, `Referrer-Policy: no-referrer`.
- All output is HTML-escaped. All database access uses parameterized queries.
- Sign-in state parameter is checked; sign-in endpoints are rate limited.
- Append-only audit log that never stores prayer text or contact details.
- CSV exports neutralize spreadsheet formulas.

## Known gaps (prototype)

- The real Planning Center sign-in is not implemented yet; the demo sign-in page is for demonstration only and must never be enabled in production.
- No automatic purge of old requests or old audit entries.
- No encrypted backups or field-level encryption yet.
- No two-factor of its own (relies on Planning Center's).
- No dependency or secret scanning in CI yet.
