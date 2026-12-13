import { Router } from 'express';
import { audit } from '../audit.js';
import { requireRole } from '../auth.js';
import type { Deps } from '../deps.js';
import type { RequestRow } from '../db.js';
import { csrfField, esc, layout, telHref } from '../views.js';
import { clean, isIsoDate, localStamp, weekLabel, weekStart } from '../util.js';

export const METHODS = ['Text', 'Phone call', 'Email', 'In person', 'Other'];
// Praying for someone and contacting them are one action: ticking "Followed up" completes the request.
const VIEWS = ['topray', 'prayed', 'mine'] as const;
type View = (typeof VIEWS)[number];
const VIEW_LABEL: Record<View, string> = { topray: 'To pray for', prayed: 'Prayed for & contacted', mine: 'My contacts' };

interface FollowupView {
  request_id: number;
  user_id: number;
  user_name: string;
  method: string;
  notes: string;
  contacted: number;
  created_at: string;
}
type CardRow = RequestRow & { prayed_by_name: string | null };

export function requestRoutes(deps: Deps): Router {
  const r = Router();
  const canView = requireRole(deps, 'member', 'content_admin');
  const tz = deps.config.tzOffsetMinutes;

  r.get('/', (req, res, next) => {
    const ctx = req.ctx;
    if (!ctx) return res.redirect('/login');
    // People admins who hold no content role land on the admin page; they cannot see request content.
    if (!ctx.roles.includes('member') && !ctx.roles.includes('content_admin')) return res.redirect('/admin/users');
    next();
  }, (req, res) => {
    const ctx = req.ctx!;
    const view: View = (VIEWS as readonly string[]).includes(String(req.query.view)) ? (String(req.query.view) as View) : 'topray';
    const base = `SELECT q.*, p.display_name AS prayed_by_name FROM requests q LEFT JOIN users p ON p.id = q.prayed_by WHERE q.status = 'approved'`;
    const sqlFor: Record<View, { sql: string; args: number[] }> = {
      topray: { sql: `${base} AND q.prayed_at IS NULL`, args: [] },
      prayed: { sql: `${base} AND q.prayed_at IS NOT NULL`, args: [] },
      // Requests in the chosen week that this person marked as followed up.
      mine: { sql: `${base} AND EXISTS (SELECT 1 FROM followups f WHERE f.request_id = q.id AND f.contacted = 1 AND f.user_id = ?)`, args: [ctx.user.id] },
    };
    const thisWeekIso = weekStart(deps.now(), tz);

    // Everything on this page is bounded by the chosen week (or "all weeks").
    const perWeek = {} as Record<View, Map<string, number>>;
    for (const v of VIEWS) {
      const rowsPerWeek = deps.db.prepare(`SELECT week_start, COUNT(*) AS n FROM (${sqlFor[v].sql}) GROUP BY week_start`).all(...sqlFor[v].args) as { week_start: string; n: number }[];
      perWeek[v] = new Map(rowsPerWeek.map((w) => [w.week_start, w.n]));
    }
    const knownWeeks = (deps.db.prepare(`SELECT DISTINCT week_start FROM requests WHERE status = 'approved'`).all() as { week_start: string }[]).map((w) => w.week_start);
    const asked = String(req.query.week ?? '');
    const wanted = asked === 'all' ? 'all' : isIsoDate(asked) && (knownWeeks.includes(asked) || asked === thisWeekIso) ? asked : thisWeekIso; // an ISO week start, or 'all'
    const countFor = (v: View) => (wanted === 'all' ? [...perWeek[v].values()].reduce((a, b) => a + b, 0) : (perWeek[v].get(wanted) ?? 0));
    const counts = { topray: countFor('topray'), prayed: countFor('prayed'), mine: countFor('mine') } as Record<View, number>;
    const weekCounts = [...perWeek[view].entries()].map(([week_start, n]) => ({ week_start, n }));

    const cur = sqlFor[view];
    const rows = (wanted === 'all'
      ? deps.db.prepare(`SELECT * FROM (${cur.sql}) ORDER BY week_start DESC, ${view === 'prayed' ? 'prayed_at DESC,' : ''} id`).all(...cur.args)
      : deps.db.prepare(`SELECT * FROM (${cur.sql}) WHERE week_start = ? ORDER BY ${view === 'prayed' ? 'prayed_at DESC,' : ''} id`).all(...cur.args, wanted)) as CardRow[];

    // Followups for everything on the page, loaded in one query.
    const byRequest = new Map<number, FollowupView[]>();
    if (rows.length) {
      const all = deps.db
        .prepare(
          `SELECT f.request_id, f.user_id, u.display_name AS user_name, f.method, f.notes, f.contacted, f.created_at
           FROM followups f JOIN users u ON u.id = f.user_id WHERE f.request_id IN (${rows.map(() => '?').join(',')}) ORDER BY f.id`,
        )
        .all(...rows.map((q) => q.id)) as FollowupView[];
      for (const f of all) byRequest.set(f.request_id, [...(byRequest.get(f.request_id) ?? []), f]);
    }

    // Contact details are on this page, so record exactly which requests were shown.
    audit(deps.db, req, { action: 'request_list_view', user: ctx.user, detail: { view, week: wanted, count: rows.length, ids: rows.map((q) => q.id).join(',') } }, deps.now());

    const openId = Number(req.query.open);
    const tabs = VIEWS.map((v) =>
      v === view ? `<strong class="active">${VIEW_LABEL[v]} (${counts[v]})</strong>` : `<a href="/?view=${v}&amp;week=${esc(wanted)}">${VIEW_LABEL[v]} (${counts[v]})</a>`,
    ).join('');
    // Week picker, modeled on Planning Center's plan header: older/newer arrows and a dropdown pill.
    const href = (w: string) => `/?view=${view}&amp;week=${esc(w)}`;
    let weekTabs = '';
    {
      const addDays = (iso: string, n: number) => new Date(new Date(`${iso}T00:00:00Z`).getTime() + n * 86_400_000).toISOString().slice(0, 10);
      const earliest = (deps.db.prepare(`SELECT MIN(week_start) AS w FROM requests WHERE status = 'approved'`).get() as { w: string | null }).w ?? thisWeekIso;
      const prev = wanted === 'all' ? '' : addDays(wanted, -7);
      const next = wanted === 'all' ? '' : addDays(wanted, 7);
      const arrow = (target: string, ok: boolean, glyph: string, label: string) =>
        target && ok ? `<a class="sq" href="${href(target)}" title="${label}" aria-label="${label}">${glyph}</a>` : `<span class="sq off" aria-hidden="true">${glyph}</span>`;
      const counts2 = new Map(weekCounts.map((w) => [w.week_start, w.n]));
      // The ten most recent weeks, counting the current week even when it is empty.
      const recent = [...new Set([thisWeekIso, ...weekCounts.map((w) => w.week_start)])].sort().reverse().slice(0, 10);
      const total = weekCounts.reduce((n, w) => n + w.n, 0);
      const menu = recent
        .map((w) => `<a href="${href(w)}" class="${w === wanted ? 'cur' : ''}">${esc(weekLabel(w))}${w === thisWeekIso ? ' · this week' : ''} <span class="muted">(${counts2.get(w) ?? 0})</span></a>`)
        .concat([`<div class="sep"></div>`, `<a href="${href('all')}" class="${wanted === 'all' ? 'cur' : ''}">All weeks <span class="muted">(${total})</span></a>`, `<a href="/weeks">Browse all weeks…</a>`])
        .join('');
            weekTabs = `<div class="weekpick"><span class="btngroup">${arrow(prev, prev >= earliest, '‹', 'Previous week')}${arrow(next, next <= thisWeekIso, '›', 'Next week')}</span>
        <details class="dd chipdd"><summary class="pillbtn chip-btn" aria-label="Choose a week" title="Choose a week">${wanted === 'all' ? 'All weeks' : esc(weekLabel(wanted))}</summary><div class="menu">${menu}</div></details></div>`;
    }

    const methodOpts = METHODS.map((m) => `<option>${esc(m)}</option>`).join('');
    // One dense row per request, like the spreadsheet: name, phone, email, request, followup controls.
    const tableRows = rows
      .map((q) => {
        const fus = byRequest.get(q.id) ?? [];
        const completedBy = [...new Set(fus.filter((f) => f.contacted).map((f) => f.user_name))];
        const history = fus.length
          ? `<table class="hist"><tr><th>When</th><th>Who</th><th>How</th><th></th><th>Notes</th></tr>${fus
              .map((f) => `<tr><td>${esc(localStamp(f.created_at, tz))}</td><td>${esc(f.user_name)}</td><td>${esc(f.method)}</td><td>${f.contacted ? '<span class="pill">Followed up</span>' : ''}</td><td>${esc(f.notes)}</td></tr>`)
              .join('')}</table>`
          : '';
        const done = q.prayed_at
          ? `<div class="muted small">Completed by: ${esc(completedBy.length ? completedBy.join(', ') : (q.prayed_by_name ?? 'someone'))} · ${esc(localStamp(q.prayed_at, tz))}</div>`
          : '';
        const noteCount = fus.filter((f) => f.notes).length;
        return `<tr id="r-${q.id}" class="${q.prayed_at ? 'done' : ''}">
          <td class="nm">${esc(q.first_name)} ${esc(q.last_name)}<div class="muted small">${esc(weekLabel(q.week_start))}</div></td>
          <td class="nw">${q.phone ? `<a href="${esc(telHref(q.phone))}">${esc(q.phone)}</a>` : '<span class="muted">–</span>'}</td>
          <td class="em">${q.email ? `<a href="mailto:${esc(q.email)}">${esc(q.email)}</a>` : '<span class="muted">–</span>'}</td>
          <td class="rq">${esc(q.text).replace(/\n/g, '<br>')}</td>
          <td class="fu"><form method="post" action="/requests/${q.id}/followups" class="followup">${csrfField(ctx)}
            <input type="hidden" name="view" value="${view}"><input type="hidden" name="week" value="${esc(wanted)}">
            <div class="row"><label class="check"><input type="checkbox" name="contacted" value="1"> Followed up</label>
              <select name="method" aria-label="How">${methodOpts}</select><button>Save</button></div>
            <details ${openId === q.id ? 'open' : ''}><summary>Notes${noteCount ? ` (${noteCount})` : ''}</summary>
              ${history}<textarea name="notes" maxlength="2000" aria-label="Notes" placeholder="Add a note"></textarea>
              <p class="muted small">Recorded under your name, ${esc(ctx.user.display_name)}.</p>
              ${q.prayed_at ? `<button class="small" formaction="/requests/${q.id}/unprayed" formnovalidate>Move back to "To pray for"</button>` : ''}
            </details></form>${done}</td></tr>`;
      })
      .join('');
    const cards = rows.length
      ? `<table class="sheet"><thead><tr><th>Name</th><th>Phone</th><th>Email</th><th>Prayer request</th><th>Followup</th></tr></thead><tbody>${tableRows}</tbody></table>`
      : '';

    const empty: Record<View, string> = {
      topray: 'Nothing left to pray for right now.',
      prayed: 'No one has been prayed for and contacted yet.',
      mine: 'You have not marked anyone as followed up for this week.',
    };
    res.send(
      layout({
        title: 'Requests', active: 'requests', ctx, demo: deps.config.demo,
        flash: req.query.saved ? 'Saved.' : req.query.done ? 'Done: moved to "Prayed for & contacted".' : req.query.back ? 'Moved back to "To pray for".' : '',
        body: `<div class="crumb">Christ Church Gilbert · Prayer team</div><h1>Prayer requests</h1>${weekTabs}<div class="tabbar">${tabs}</div>${cards || `<p class="muted">${empty[view]}</p>`}`,
      }),
    );
  });

  r.get('/weeks', canView, (req, res) => {
    const ctx = req.ctx!;
    const thisWeekIso = weekStart(deps.now(), tz);
    const all = deps.db
      .prepare(
        `SELECT q.week_start AS week_start, COUNT(*) AS requests,
           SUM(CASE WHEN EXISTS (SELECT 1 FROM followups f WHERE f.request_id = q.id AND f.contacted = 1) THEN 1 ELSE 0 END) AS contacted,
           SUM(CASE WHEN q.prayed_at IS NULL THEN 1 ELSE 0 END) AS to_pray
         FROM requests q WHERE q.status = 'approved' GROUP BY q.week_start ORDER BY q.week_start DESC`,
      )
      .all() as { week_start: string; requests: number; contacted: number; to_pray: number }[];
    const list = all.some((w) => w.week_start === thisWeekIso) ? all : [{ week_start: thisWeekIso, requests: 0, contacted: 0, to_pray: 0 }, ...all];
    const PAGE = 12;
    const pages = Math.max(1, Math.ceil(list.length / PAGE));
    const page = Math.min(pages, Math.max(1, Number.parseInt(String(req.query.page ?? '1'), 10) || 1));
    const slice = list.slice((page - 1) * PAGE, page * PAGE);
    audit(deps.db, req, { action: 'weeks_view', user: ctx.user, detail: { page } }, deps.now());
    const rowsHtml = slice
      .map((w) => `<tr><td><a href="/?view=topray&amp;week=${esc(w.week_start)}">${esc(weekLabel(w.week_start))}</a>${w.week_start === thisWeekIso ? ' <span class="pill">this week</span>' : ''}</td><td class="num">${w.requests}</td><td class="num">${w.contacted}</td><td class="num">${w.to_pray}</td></tr>`)
      .join('');
    const pager = pages > 1
      ? `<div class="pager">${page > 1 ? `<a href="/weeks?page=${page - 1}">‹ Newer</a>` : '<span class="muted">‹ Newer</span>'}<span>Page ${page} of ${pages}</span>${page < pages ? `<a href="/weeks?page=${page + 1}">Older ›</a>` : '<span class="muted">Older ›</span>'}</div>`
      : '';
    res.send(
      layout({
        title: 'Weeks', active: 'weeks', ctx, demo: deps.config.demo,
        body: `<div class="crumb">Christ Church Gilbert · Prayer team</div><h1>Weeks</h1>
          <table class="sheet"><thead><tr><th>Week</th><th class="num">Requests</th><th class="num">Contacted</th><th class="num">Still to pray</th></tr></thead><tbody>${rowsHtml}</tbody></table>${pager}`,
      }),
    );
  });

  const loadApproved = (id: number) =>
    Number.isInteger(id) ? (deps.db.prepare(`SELECT id, week_start, prayed_at FROM requests WHERE id = ? AND status = 'approved'`).get(id) as { id: number; week_start: string; prayed_at: string | null } | undefined) : undefined;
  const safeView = (v: unknown): View => ((VIEWS as readonly string[]).includes(String(v)) ? (String(v) as View) : 'topray');

  r.post('/requests/:id/unprayed', canView, (req, res) => {
    const q = loadApproved(Number(req.params.id));
    if (!q) return res.status(404).send('Not found');
    if (q.prayed_at) {
      deps.db.prepare('UPDATE requests SET prayed_at = NULL, prayed_by = NULL WHERE id = ?').run(q.id);
      audit(deps.db, req, { action: 'request_unprayed', user: req.ctx!.user, targetType: 'request', targetId: q.id }, deps.now());
    }
    res.redirect(`/?view=topray&back=1`);
  });

  r.post('/requests/:id/followups', canView, (req, res) => {
    const ctx = req.ctx!;
    const q = loadApproved(Number(req.params.id));
    if (!q) return res.status(404).send('Not found');
    const contacted = req.body.contacted === '1' ? 1 : 0;
    const notes = clean(req.body.notes, 2000);
    const view = safeView(req.body.view);
    const week = isIsoDate(req.body.week) || req.body.week === 'all' ? `&week=${req.body.week}` : '';
    // An entry needs either the "Followed up" box or a note.
    if (!contacted && !notes) return res.redirect(`/?view=${view}${week}&open=${q.id}#r-${q.id}`);
    const method = METHODS.includes(String(req.body.method)) ? String(req.body.method) : 'Other';
    const info = deps.db
      .prepare("INSERT INTO followups (request_id, user_id, method, notes, status, contacted, created_at) VALUES (?, ?, ?, ?, '', ?, ?)")
      .run(q.id, ctx.user.id, method, notes, contacted, deps.now().toISOString());
    audit(deps.db, req, { action: 'followup_add', user: ctx.user, targetType: 'request', targetId: q.id, detail: { followupId: Number(info.lastInsertRowid), method, contacted: !!contacted } }, deps.now());
    // "Followed up" means prayed for and contacted: the request leaves the "To pray for" list.
    if (contacted && !q.prayed_at) {
      deps.db.prepare('UPDATE requests SET prayed_at = ?, prayed_by = ? WHERE id = ?').run(deps.now().toISOString(), ctx.user.id, q.id);
      audit(deps.db, req, { action: 'request_completed', user: ctx.user, targetType: 'request', targetId: q.id }, deps.now());
      return res.redirect(`/?view=${view}${week}&done=1`);
    }
    res.redirect(`/?view=${view}${week}&open=${q.id}&saved=1#r-${q.id}`);
  });

  return r;
}
