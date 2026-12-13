import { Router } from 'express';
import { audit } from '../audit.js';
import { requireRole } from '../auth.js';
import type { Deps } from '../deps.js';
import type { RequestRow } from '../db.js';
import { runSync } from '../sync.js';
import { csrfField, esc, layout } from '../views.js';
import { asArray, clean, isIsoDate, weekLabel, weekStart } from '../util.js';

const STATUSES = ['draft', 'approved', 'excluded'] as const;
type Status = (typeof STATUSES)[number];

export function reviewRoutes(deps: Deps): Router {
  const r = Router();
  r.use('/review', requireRole(deps, 'content_admin'));

  r.get('/review', (req, res) => {
    const ctx = req.ctx!;
    const status: Status = (STATUSES as readonly string[]).includes(String(req.query.status)) ? (String(req.query.status) as Status) : 'draft';
    const counts = Object.fromEntries(
      STATUSES.map((s) => [s, (deps.db.prepare('SELECT COUNT(*) AS n FROM requests WHERE status = ?').get(s) as { n: number }).n]),
    ) as Record<Status, number>;
    const rows = deps.db.prepare('SELECT * FROM requests WHERE status = ? ORDER BY week_start DESC, id').all(status) as RequestRow[];
    const lastSync = deps.db.prepare(`SELECT * FROM sync_runs ORDER BY id DESC LIMIT 1`).get() as
      | { started_at: string; fetched: number; added: number; changed: number; ignored_other_category: number; result: string }
      | undefined;
    audit(deps.db, req, { action: 'review_list_view', user: ctx.user, detail: { status, count: rows.length } }, deps.now());

    const cap = (x: string) => x.charAt(0).toUpperCase() + x.slice(1);
    const tabs = STATUSES.map((s) => (s === status ? `<strong class="active">${cap(s)} (${counts[s]})</strong>` : `<a href="/review?status=${s}">${cap(s)} (${counts[s]})</a>`)).join('');
    const action = (q: RequestRow, to: string, label: string, cls = 'secondary') =>
      `<form method="post" action="/review/${q.id}/${to}" class="inline">${csrfField(ctx)}<button class="${cls}">${label}</button></form>`;

    const bulk =
      status === 'draft' && rows.length
        ? `<form method="post" action="/review/approve-all" class="card">${csrfField(ctx)}
            ${rows.map((q) => `<input type="hidden" name="ids" value="${q.id}">`).join('')}
            <div class="row"><button>Approve all ${rows.length} draft${rows.length === 1 ? '' : 's'}</button>
            <span class="muted">Publishes exactly the drafts listed below to the whole prayer team. Exclude or edit anything confidential first.</span></div></form>`
        : '';

    const items = rows
      .map(
        (q) => `<div class="card" id="r-${q.id}"><div class="row"><strong>${esc(q.first_name)} ${esc(q.last_name)}</strong>
          <span class="pill">${esc(weekLabel(q.week_start))}</span><span class="pill">${q.source === 'manual' ? 'added manually' : 'from Planning Center'}</span>
          ${q.edited ? '<span class="pill">edited</span>' : ''}${q.changed_in_pco ? '<span class="flag">Changed in Planning Center since you reviewed it</span>' : ''}</div>
          <p>${esc(q.text).replace(/\n/g, '<br>')}</p>
          <p class="muted">${q.phone ? esc(q.phone) : 'no phone'} · ${q.email ? esc(q.email) : 'no email'}</p>
          <div class="row">
            ${q.status !== 'approved' ? action(q, 'approve', 'Approve', '') : ''}
            ${q.status !== 'excluded' ? action(q, 'exclude', 'Exclude (confidential / not for distribution)', 'danger') : ''}
            ${q.status !== 'draft' ? action(q, 'restore', 'Move back to draft') : ''}</div>
          <details><summary>Edit text</summary><div class="inner">
            <form method="post" action="/review/${q.id}/edit">${csrfField(ctx)}
              <p class="muted">Remove anything confidential. The original Planning Center text is kept separately.</p>
              <textarea name="text" maxlength="4000" required>${esc(q.text)}</textarea>
              <p><button>Save text</button></p></form></div></details></div>`,
      )
      .join('');

    res.send(
      layout({
        title: 'Review', active: 'review', ctx, demo: deps.config.demo, flash: String(req.query.msg ?? ''),
        body: `<h1>Review &amp; sync</h1>
          <div class="card"><div class="row">
            <form method="post" action="/review/sync">${csrfField(ctx)}<button>Sync from Planning Center</button></form></div>
            <p class="muted">${lastSync ? `Last sync ${esc(lastSync.started_at.slice(0, 16).replace('T', ' '))} UTC: ${lastSync.fetched} fetched, ${lastSync.added} new, ${lastSync.changed} changed, ${lastSync.ignored_other_category} ignored (other categories). Result: ${esc(lastSync.result)}.` : 'No sync has been run yet.'}</p>
            <p class="muted">Synced requests arrive as drafts. Members see only requests you approve.</p>
            <details><summary>Add a request manually</summary><div class="inner">
              <p class="muted">For late-week requests or anything not in Planning Center. It starts as a draft like the others.</p>
              <form method="post" action="/review/new">${csrfField(ctx)}
                <div class="grid2"><div><label>First name</label><input type="text" name="first_name" maxlength="80" required></div>
                <div><label>Last name</label><input type="text" name="last_name" maxlength="80"></div>
                <div><label>Phone</label><input type="text" name="phone" maxlength="40"></div>
                <div><label>Email</label><input type="text" name="email" maxlength="120"></div></div>
                <label>Week of (any day in that week)</label><input type="date" name="date" value="${esc(deps.now().toISOString().slice(0, 10))}">
                <label>Prayer request</label><textarea name="text" maxlength="4000" required></textarea>
                <p><button>Save as draft</button></p></form></div></details></div>
          <div class="tabbar">${tabs}</div>${bulk}${items || '<p class="muted">Nothing here.</p>'}`,
      }),
    );
  });

  r.post('/review/sync', async (req, res, next) => {
    try {
      const ctx = req.ctx!;
      audit(deps.db, req, { action: 'sync_start', user: ctx.user }, deps.now());
      try {
        const result = await runSync(deps, ctx.user);
        audit(deps.db, req, { action: 'sync_finish', user: ctx.user, detail: { ...result } }, deps.now());
        res.redirect(`/review?msg=${encodeURIComponent(`Sync finished: ${result.added} new draft(s), ${result.changed} changed, ${result.ignoredOtherCategory} ignored from other categories.`)}`);
      } catch {
        audit(deps.db, req, { action: 'sync_failed', user: ctx.user }, deps.now());
        res.redirect(`/review?msg=${encodeURIComponent('Sync failed: Planning Center could not be reached. Nothing was changed.')}`);
      }
    } catch (err) {
      next(err);
    }
  });

  // Approves exactly the drafts the admin was looking at (the ids in the form), and only if they are still drafts.
  r.post('/review/approve-all', (req, res) => {
    const ctx = req.ctx!;
    const ids = asArray(req.body.ids).map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 1000);
    const stmt = deps.db.prepare(`UPDATE requests SET status = 'approved', reviewed_by = ?, reviewed_at = ?, changed_in_pco = 0 WHERE id = ? AND status = 'draft'`);
    const stamp = deps.now().toISOString();
    let approved = 0;
    deps.db.transaction(() => {
      for (const id of ids) approved += stmt.run(ctx.user.id, stamp, id).changes;
    })();
    audit(deps.db, req, { action: 'request_approve_bulk', user: ctx.user, targetType: 'request', targetId: ids.join(','), detail: { count: approved } }, deps.now());
    res.redirect(`/review?status=draft&msg=${encodeURIComponent(`Approved ${approved} request${approved === 1 ? '' : 's'}.`)}`);
  });

  const change = (to: Status, action: string) =>
    r.post(`/review/:id/${{ approved: 'approve', excluded: 'exclude', draft: 'restore' }[to]}`, (req, res) => {
      const ctx = req.ctx!;
      const id = Number(req.params.id);
      const q = Number.isInteger(id) ? (deps.db.prepare('SELECT id, status FROM requests WHERE id = ?').get(id) as { id: number; status: string } | undefined) : undefined;
      if (!q) return res.status(404).send('Not found');
      deps.db
        .prepare('UPDATE requests SET status = ?, reviewed_by = ?, reviewed_at = ?, changed_in_pco = 0 WHERE id = ?')
        .run(to, ctx.user.id, deps.now().toISOString(), id);
      audit(deps.db, req, { action, user: ctx.user, targetType: 'request', targetId: id, detail: { from: q.status, to } }, deps.now());
      res.redirect(`/review?status=${q.status}`);
    });
  change('approved', 'request_approve');
  change('excluded', 'request_exclude');
  change('draft', 'request_restore');

  r.post('/review/new', (req, res) => {
    const ctx = req.ctx!;
    const text = clean(req.body.text, 4000);
    const first = clean(req.body.first_name, 80);
    if (!text || !first) return res.status(400).send('A first name and request text are required.');
    const day = isIsoDate(req.body.date) ? new Date(`${req.body.date}T12:00:00Z`) : deps.now();
    const info = deps.db
      .prepare(
        `INSERT INTO requests (source, week_start, first_name, last_name, text, phone, email, status, created_by, created_at)
         VALUES ('manual', ?, ?, ?, ?, ?, ?, 'draft', ?, ?)`,
      )
      .run(weekStart(day, deps.config.tzOffsetMinutes), first, clean(req.body.last_name, 80), text, clean(req.body.phone, 40) || null, clean(req.body.email, 120) || null, ctx.user.id, deps.now().toISOString());
    audit(deps.db, req, { action: 'request_add_manual', user: ctx.user, targetType: 'request', targetId: Number(info.lastInsertRowid) }, deps.now());
    res.redirect(`/review?status=draft&msg=${encodeURIComponent('Saved as a draft.')}#r-${info.lastInsertRowid}`);
  });

  r.post('/review/:id/edit', (req, res) => {
    const ctx = req.ctx!;
    const id = Number(req.params.id);
    const text = clean(req.body.text, 4000);
    const q = deps.db.prepare('SELECT id, status FROM requests WHERE id = ?').get(id) as { id: number; status: string } | undefined;
    if (!q || !text) return res.status(400).send('Request not found or text empty.');
    deps.db.prepare('UPDATE requests SET text = ?, edited = 1 WHERE id = ?').run(text, id);
    audit(deps.db, req, { action: 'request_edit', user: ctx.user, targetType: 'request', targetId: id, detail: { fields: ['text'] } }, deps.now());
    res.redirect(`/review?status=${q.status}&msg=${encodeURIComponent('Text saved.')}#r-${id}`);
  });

  return r;
}
