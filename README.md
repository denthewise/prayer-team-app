# Prayer Team App (prototype)

A small, secure web app for a church prayer team. It reads weekly prayer requests from Planning Center (read-only), lets an admin review and approve them, and lets the team record prayer and followup. It replaces a weekly shared spreadsheet.

**Status: working prototype, demo mode only.** It runs entirely against a *simulated* Planning Center with invented people and requests. The real Planning Center connection is not built yet (it needs the church's approval and credentials). **No real church data is in this repository, and none should ever be committed.**

License: to be chosen before the repository is made public.

## What it does

- **Sign in with Planning Center** (simulated in the prototype). The app stores no passwords.
- **Allow-list and roles.** A Planning Center login alone gets nobody in. The People admin adds people and gives them roles, and can turn anyone off instantly.
  - *People admin*: manage people, view the audit log.
  - *Content admin*: sync, review, approve or exclude requests, add requests by hand.
  - *Member*: read approved requests, record followup.
- **"Still active" check.** At sign-in and again on a schedule during a session, the app asks Planning Center whether the person is still active: status is not inactive, and membership is `Member`. If not, the session ends. If Planning Center cannot be reached, existing sessions get a short grace period, then end.
- **Review before anyone sees a request.** Synced requests arrive as drafts. A content admin edits out anything confidential (inline, under each request), then approves or excludes. One button, **Approve all drafts**, publishes every draft on the screen at once. Members see approved requests only.
- **Only one note category** is imported (`Prayer Requests (Gilbert)` by default). Everything else is ignored, even if the source returns it.
- **Audit log.** Sign-ins, denials, user and role changes, syncs, approvals, every view of a request, and followups. It records who and what, never prayer text, phone numbers or emails. The database refuses to edit or delete audit rows.
- **Read-only toward Planning Center.** The app never writes to it.

## Run the demo

Requires Node 22 or newer.

```bash
npm install
cp .env.example .env     # optional; defaults work for the demo
npm run dev              # http://localhost:3000
npm test                 # automated tests
npm run typecheck
```

Open http://localhost:3000 and use the simulated sign-in page to try each fake person:

| Person | What happens |
|---|---|
| Pat Leader | People admin + Member |
| Casey Coordinator | Content admin + Member (run the sync, review, approve) |
| Morgan Intercessor | Member |
| Riley Departed | Denied: Planning Center shows them as inactive |
| Sam Attender | Denied: membership is not `Member` |
| Taylor Unlisted | Denied: not on the allow-list |

Suggested walk-through: sign in as Casey, press **Sync from Planning Center**, approve a draft, sign out, sign in as Morgan, tick **Followed up** on a request and press Save (praying and contacting are one step, so it moves to *Prayed for & contacted* and *My contacts this week*), then sign in as Pat and read the audit log.

## Project layout

```
src/
  app.ts            Express app, security headers, middleware order
  auth.ts           sessions, CSRF, role guards, periodic Planning Center re-check
  audit.ts          audit-log writer
  sync.ts           read-only sync into draft requests
  db.ts             SQLite schema (audit table is append-only)
  pco/types.ts      the interfaces the real Planning Center client must implement
  pco/mock.ts       fake Planning Center and fake sign-in (demo and tests only)
  routes/           login, requests and followups, review, people admin and audit
test/               automated tests
```

## What is not built yet

- The real Planning Center client and "Sign in with Planning Center" (OAuth 2 / OpenID Connect). With `DEMO_MODE` off the app refuses to start rather than run half-wired.
- Exact Planning Center field names for status, membership and notes must be confirmed in their API Explorer.
- Who owns the Planning Center token and OAuth registration, and where the app is hosted, are open questions for the church.
- Backups, production hosting, retention rules, optional two-factor and rate limiting beyond sign-in.

## Safety rules for contributors

- Never commit `.env`, tokens, database files or exports (see `.gitignore`).
- Seed and test data must be invented.
- Never put prayer text, phone numbers or emails in logs or in the audit log.
- See `SECURITY.md` for reporting problems.
