import { Router } from 'express';
import { audit } from '../audit.js';
import { requireRole } from '../auth.js';
import type { Deps } from '../deps.js';
import { ALL_ROLES, ROLE_LABELS, rolesOf, type Role, type UserRow } from '../db.js';
import { csrfField, esc, layout } from '../views.js';
import { asArray, isIsoDate } from '../util.js';

const parseRoles = (v: unknown): Role[] => asArray(v).filter((r): r is Role => (ALL_ROLES as string[]).includes(r));

export function adminRoutes(deps: Deps): Router {
  const r = Router();
  r.use('/admin', requireRole(deps, 'people_admin'));

  r.get('/admin/users', (req, res) => {
    const ctx = req.ctx!;
    const users = deps.db.prepare('SELECT * FROM users ORDER BY display_name').all() as UserRow[];
    const roleBoxes = (u: UserRow) =>
      ALL_ROLES.map((role) => `<label style="display:inline-block;margin-right:.5rem;font-weight:400"><input type="checkbox" name="roles" value="${role}" ${rolesOf(u).includes(role) ? 'checked' : ''}> ${esc(ROLE_LABELS[role])}</label>`).join('');
    const rows = users
      .map(
        (u) => `<tr><td><strong>${esc(u.display_name)}</strong><br><span class="muted">PCO #${esc(u.pco_person_id)} · ${esc(u.email)}</span></td>
          <td><form method="post" action="/admin/users/${u.id}/roles">${csrfField(ctx)}${roleBoxes(u)}<br><button class="small">Save roles</button></form></td>
          <td>${u.enabled ? '<span class="pill">on</span>' : '<span class="pill flag">off</span>'}<br>
            <span class="muted">${u.last_login_at ? `last login ${esc(u.last_login_at.slice(0, 10))}` : 'never signed in'}<br>PCO check: ${esc(u.last_pco_check_result ?? 'not yet')}</span></td>
          <td><form method="post" action="/admin/users/${u.id}/${u.enabled ? 'disable' : 'enable'}" class="inline">${csrfField(ctx)}
            <button class="${u.enabled ? 'danger' : ''}">${u.enabled ? 'Turn off' : 'Turn on'}</button></form><br>
            <a href="/admin/audit?user=${u.id}">Activity</a></td></tr>`,
      )
      .join('');
    res.send(
      layout({
        title: 'People', active: 'people', ctx, demo: deps.config.demo, flash: String(req.query.msg ?? ''),
        body: `<h1>People</h1><table><tr><th>Person</th><th>Roles</th><th>Status</th><th></th></tr>${rows}</table>
          <div class="card"><h2>Add a person</h2>
            <p class="muted">Enter their Planning Center person ID. The app looks them up in Planning Center and uses their name and email from there.</p>
            <form method="post" action="/admin/users">${csrfField(ctx)}
              <label>Planning Center person ID</label><input type="text" name="pco_person_id" maxlength="20" required pattern="[0-9]+">
              <label>Roles</label><div>${ALL_ROLES.map((role) => `<label style="display:inline-block;margin-right:.75rem;font-weight:400"><input type="checkbox" name="roles" value="${role}" ${role === 'member' ? 'checked' : ''}> ${esc(ROLE_LABELS[role])}</label>`).join('')}</div>
              <p><button>Add person</button></p></form></div>`,
      }),
    );
  });

  r.post('/admin/users', async (req, res, next) => {
    try {
      const ctx = req.ctx!;
      const pcoId = String(req.body.pco_person_id ?? '').trim();
      const roles = parseRoles(req.body.roles);
      if (!/^\d{1,20}$/.test(pcoId) || roles.length === 0) return res.redirect('/admin/users?msg=Enter+a+numeric+person+ID+and+choose+at+least+one+role.');
      if (deps.db.prepare('SELECT 1 FROM users WHERE pco_person_id = ?').get(pcoId)) return res.redirect('/admin/users?msg=That+person+is+already+on+the+list.');
      let person;
      try {
        person = await deps.pco.getPerson(pcoId);
      } catch {
        return res.redirect('/admin/users?msg=Planning+Center+could+not+be+reached.');
      }
      if (!person) return res.redirect('/admin/users?msg=No+person+with+that+ID+was+found+in+Planning+Center.');
      const info = deps.db
        .prepare('INSERT INTO users (pco_person_id, email, display_name, roles, enabled, created_at) VALUES (?, ?, ?, ?, 1, ?)')
        .run(person.id, person.email, person.name, roles.join(','), deps.now().toISOString());
      audit(deps.db, req, { action: 'user_add', user: ctx.user, targetType: 'user', targetId: Number(info.lastInsertRowid), detail: { roles } }, deps.now());
      res.redirect(`/admin/users?msg=${encodeURIComponent(`Added ${person.name}.`)}`);
    } catch (err) {
      next(err);
    }
  });

  r.post('/admin/users/:id/roles', (req, res) => {
    const ctx = req.ctx!;
    const target = deps.db.prepare('SELECT * FROM users WHERE id = ?').get(Number(req.params.id)) as UserRow | undefined;
    if (!target) return res.status(404).send('Not found');
    const roles = parseRoles(req.body.roles);
    if (roles.length === 0) return res.redirect('/admin/users?msg=A+person+needs+at+least+one+role.+Turn+them+off+instead.');
    if (target.id === ctx.user.id && !roles.includes('people_admin')) return res.redirect('/admin/users?msg=You+cannot+remove+your+own+People+admin+role.');
    deps.db.prepare('UPDATE users SET roles = ? WHERE id = ?').run(roles.join(','), target.id);
    audit(deps.db, req, { action: 'user_roles_change', user: ctx.user, targetType: 'user', targetId: target.id, detail: { from: rolesOf(target), to: roles } }, deps.now());
    res.redirect('/admin/users?msg=Roles+saved.');
  });

  r.post('/admin/users/:id/disable', (req, res) => {
    const ctx = req.ctx!;
    const target = deps.db.prepare('SELECT * FROM users WHERE id = ?').get(Number(req.params.id)) as UserRow | undefined;
    if (!target) return res.status(404).send('Not found');
    if (target.id === ctx.user.id) return res.redirect('/admin/users?msg=You+cannot+turn+off+your+own+account.');
    deps.db.prepare('UPDATE users SET enabled = 0, disabled_at = ? WHERE id = ?').run(deps.now().toISOString(), target.id);
    deps.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(target.id); // sign them out right now
    audit(deps.db, req, { action: 'user_disable', user: ctx.user, targetType: 'user', targetId: target.id }, deps.now());
    res.redirect('/admin/users?msg=Turned+off+and+signed+out.');
  });

  r.post('/admin/users/:id/enable', (req, res) => {
    const ctx = req.ctx!;
    const target = deps.db.prepare('SELECT id FROM users WHERE id = ?').get(Number(req.params.id)) as { id: number } | undefined;
    if (!target) return res.status(404).send('Not found');
    deps.db.prepare('UPDATE users SET enabled = 1, disabled_at = NULL WHERE id = ?').run(target.id);
    audit(deps.db, req, { action: 'user_enable', user: ctx.user, targetType: 'user', targetId: target.id }, deps.now());
    res.redirect('/admin/users?msg=Turned+on.');
  });

  interface AuditRow { id: number; at: string; user_id: number | null; user_label: string; action: string; target_type: string; target_id: string; ip: string; detail: string }

  const queryAudit = (q: Record<string, unknown>, limit: number): AuditRow[] => {
    const where: string[] = [];
    const args: (string | number)[] = [];
    const userId = Number(q.user);
    if (q.user && Number.isInteger(userId)) { where.push('user_id = ?'); args.push(userId); }
    if (typeof q.action === 'string' && q.action) { where.push('action = ?'); args.push(q.action); }
    if (isIsoDate(q.from)) { where.push('at >= ?'); args.push(`${q.from}T00:00:00.000Z`); }
    return deps.db
      .prepare(`SELECT id, at, user_id, user_label, action, target_type, target_id, ip, detail FROM audit_log ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT ${limit}`)
      .all(...args) as AuditRow[];
  };

  r.get('/admin/audit', (req, res) => {
    const ctx = req.ctx!;
    const rows = queryAudit(req.query, 300);
    audit(deps.db, req, { action: 'audit_view', user: ctx.user, detail: { rows: rows.length } }, deps.now());
    const users = deps.db.prepare('SELECT id, display_name FROM users ORDER BY display_name').all() as { id: number; display_name: string }[];
    const actions = (deps.db.prepare('SELECT DISTINCT action FROM audit_log ORDER BY action').all() as { action: string }[]).map((a) => a.action);
    const sel = (name: string) => String(req.query[name] ?? '');
    const qs = new URLSearchParams(Object.entries({ user: sel('user'), action: sel('action'), from: sel('from') }).filter(([, v]) => v)).toString();
    res.send(
      layout({
        title: 'Audit log', active: 'audit', ctx, demo: deps.config.demo,
        body: `<h1>Audit log</h1>
          <form method="get" class="card"><div class="grid2">
            <div><label>Person</label><select name="user"><option value="">Everyone</option>${users.map((u) => `<option value="${u.id}" ${sel('user') === String(u.id) ? 'selected' : ''}>${esc(u.display_name)}</option>`).join('')}</select></div>
            <div><label>Action</label><select name="action"><option value="">All actions</option>${actions.map((a) => `<option ${sel('action') === a ? 'selected' : ''}>${esc(a)}</option>`).join('')}</select></div>
            <div><label>From date</label><input type="date" name="from" value="${esc(sel('from'))}"></div></div>
            <p><button>Filter</button> <a href="/admin/audit.csv${qs ? `?${esc(qs)}` : ''}">Download CSV</a></p></form>
          <p class="muted">Newest first, up to 300 rows. The log records who did what and when, never the prayer text, phone numbers or emails. It cannot be edited from the app.</p>
          <table><tr><th>When (UTC)</th><th>Who</th><th>Action</th><th>Target</th><th>IP</th><th>Details</th></tr>${rows
            .map((a) => `<tr><td>${esc(a.at.slice(0, 19).replace('T', ' '))}</td><td>${esc(a.user_label)}</td><td>${esc(a.action)}</td><td>${esc(a.target_type)} ${esc(a.target_id)}</td><td>${esc(a.ip)}</td><td class="muted">${esc(a.detail)}</td></tr>`)
            .join('')}</table>`,
      }),
    );
  });

  r.get('/admin/audit.csv', (req, res) => {
    const ctx = req.ctx!;
    const rows = queryAudit(req.query, 5000);
    audit(deps.db, req, { action: 'audit_export', user: ctx.user, detail: { rows: rows.length } }, deps.now());
    // Cells starting with = + - @ are prefixed so spreadsheet programs do not run them as formulas.
    const cell = (v: unknown) => {
      let s = String(v ?? '');
      if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
      return `"${s.replace(/"/g, '""')}"`;
    };
    const lines = [['id', 'at', 'user', 'action', 'target_type', 'target_id', 'ip', 'detail'].join(',')];
    for (const a of rows) lines.push([a.id, a.at, a.user_label, a.action, a.target_type, a.target_id, a.ip, a.detail].map(cell).join(','));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="audit-log.csv"');
    res.send(lines.join('\n'));
  });

  return r;
}
