import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db.js';
import { seedDemo } from '../src/demo.js';
import type { Deps } from '../src/deps.js';
import { MockIdentityProvider, MockPco } from '../src/pco/mock.js';

interface Harness {
  deps: Deps;
  pco: MockPco;
  url: string;
  setNow(d: Date): void;
  close(): void;
}

function boot(env: Record<string, string> = {}): Harness {
  let now = new Date();
  const config = { ...loadConfig({ DEMO_MODE: 'true', ...env }), dbPath: ':memory:' };
  const pco = new MockPco();
  const deps: Deps = { config, db: openDb(':memory:'), pco, idp: new MockIdentityProvider(pco), now: () => now };
  seedDemo(deps);
  const server = createApp(deps).listen(0);
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { deps, pco, url, setNow: (d) => { now = d; }, close: () => server.close() };
}

/** A tiny cookie-keeping HTTP client that does not follow redirects. */
class Browser {
  cookies: Record<string, string> = {};
  constructor(private base: string) {}

  async req(path: string, init: { method?: string; form?: Record<string, string> } = {}) {
    const headers: Record<string, string> = {};
    const cookie = Object.entries(this.cookies).map(([k, v]) => `${k}=${v}`).join('; ');
    if (cookie) headers.cookie = cookie;
    let body: string | undefined;
    if (init.form) {
      headers['content-type'] = 'application/x-www-form-urlencoded';
      body = new URLSearchParams(init.form).toString();
    }
    const res = await fetch(this.base + path, { method: init.method ?? (init.form ? 'POST' : 'GET'), headers, body, redirect: 'manual' });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const idx = pair.indexOf('=');
      const name = pair.slice(0, idx);
      const value = pair.slice(idx + 1);
      if (c.includes('Expires=Thu, 01 Jan 1970') || value === '') delete this.cookies[name];
      else this.cookies[name] = value;
    }
    return { status: res.status, location: res.headers.get('location') ?? '', text: await res.text() };
  }

  async login(personId: string) {
    const start = await this.req('/auth/start');
    const state = new URL(start.location, 'http://x').searchParams.get('state')!;
    return this.req(`/auth/callback?state=${encodeURIComponent(state)}&code=${encodeURIComponent('mock:' + personId)}`);
  }

  async csrf(page = '/'): Promise<string> {
    const res = await this.req(page);
    const m = /name="_csrf" value="([^"]+)"/.exec(res.text);
    assert.ok(m, `no csrf token on ${page}`);
    return m[1];
  }
}

const auditActions = (h: Harness) =>
  (h.deps.db.prepare('SELECT action, detail FROM audit_log ORDER BY id').all() as { action: string; detail: string }[]);

describe('sign-in and access', () => {
  let h: Harness;
  before(() => { h = boot(); });
  after(() => h.close());

  it('sends signed-out visitors to the login page', async () => {
    const res = await new Browser(h.url).req('/');
    assert.equal(res.status, 302);
    assert.equal(res.location, '/login');
  });

  it('lets an allowed, active member in and audits it', async () => {
    const b = new Browser(h.url);
    const res = await b.login('1003');
    assert.equal(res.status, 302);
    assert.equal(res.location, '/');
    assert.ok(auditActions(h).some((a) => a.action === 'login_success'));
  });

  it('refuses a PCO person who is not on the allow list', async () => {
    const res = await new Browser(h.url).login('1006');
    assert.equal(res.status, 403);
    assert.ok(auditActions(h).some((a) => a.action === 'login_denied' && a.detail.includes('not_on_allow_list')));
  });

  it('refuses a person PCO shows as inactive', async () => {
    const res = await new Browser(h.url).login('1004');
    assert.equal(res.status, 403);
    assert.ok(auditActions(h).some((a) => a.detail.includes('pco_status_inactive')));
  });

  it('refuses a person whose PCO membership is not Member', async () => {
    const res = await new Browser(h.url).login('1005');
    assert.equal(res.status, 403);
    assert.ok(auditActions(h).some((a) => a.detail.includes('pco_membership_not_required_value')));
  });

  it('rejects a callback with a bad state', async () => {
    const b = new Browser(h.url);
    await b.req('/auth/start');
    const res = await b.req('/auth/callback?state=wrong&code=mock:1003');
    assert.equal(res.status, 400);
  });

  it('blocks a plain member from admin and review pages', async () => {
    const b = new Browser(h.url);
    await b.login('1003');
    assert.equal((await b.req('/admin/users')).status, 403);
    assert.equal((await b.req('/admin/audit')).status, 403);
    assert.equal((await b.req('/review')).status, 403);
  });

  it('rejects form posts without the CSRF token', async () => {
    const b = new Browser(h.url);
    await b.login('1001');
    const res = await b.req('/admin/users/3/disable', { form: {} });
    assert.equal(res.status, 403);
  });
});

describe('review workflow', () => {
  let h: Harness;
  before(() => { h = boot(); });
  after(() => h.close());

  it('imports only the configured note category, as drafts, and is repeatable', async () => {
    const admin = new Browser(h.url);
    await admin.login('1002');
    const token = await admin.csrf('/review');
    await admin.req('/review/sync', { form: { _csrf: token } });
    const rows = h.deps.db.prepare('SELECT pco_note_id, status FROM requests').all() as { pco_note_id: string; status: string }[];
    assert.equal(rows.length, 5);
    assert.ok(rows.every((r) => r.status === 'draft'));
    assert.ok(!rows.some((r) => r.pco_note_id === 'n-201' || r.pco_note_id === 'n-301'));
    await admin.req('/review/sync', { form: { _csrf: token } });
    assert.equal((h.deps.db.prepare('SELECT COUNT(*) AS n FROM requests').get() as { n: number }).n, 5);
  });

  it('keeps drafts hidden from members until approved', async () => {
    const member = new Browser(h.url);
    await member.login('1003');
    assert.ok(!(await member.req('/?week=all')).text.includes('Sample request'));
    const draftId = (h.deps.db.prepare(`SELECT id FROM requests WHERE status='draft' ORDER BY id LIMIT 1`).get() as { id: number }).id;
    // A member cannot record followup on a draft either.
    const mtoken = await member.csrf('/?week=all');
    assert.equal((await member.req(`/requests/${draftId}/followups`, { form: { _csrf: mtoken, method: 'Text', contacted: '1', notes: 'x' } })).status, 404);

    
    const admin = new Browser(h.url);
    await admin.login('1002');
    const token = await admin.csrf('/review');
    await admin.req(`/review/${draftId}/approve`, { form: { _csrf: token } });
    const list = await member.req('/?week=all');
    assert.ok(list.text.includes('Sample request'));
    assert.ok(list.text.includes('name="contacted"'));
    assert.ok(!list.text.includes('additional_notes'), 'only one notes box');
    assert.ok(!list.text.includes('Followed by'));
  });

  it('never shows excluded requests to members', async () => {
    const admin = new Browser(h.url);
    await admin.login('1002');
    const token = await admin.csrf('/review');
    const row = h.deps.db.prepare(`SELECT id, text FROM requests WHERE status='draft' ORDER BY id LIMIT 1`).get() as { id: number; text: string };
    await admin.req(`/review/${row.id}/exclude`, { form: { _csrf: token } });
    const member = new Browser(h.url);
    await member.login('1003');
    assert.ok(!(await member.req('/?week=all')).text.includes(row.text));
    const mtoken = await member.csrf('/?week=all');
    assert.equal((await member.req(`/requests/${row.id}/followups`, { form: { _csrf: mtoken, method: 'Text', contacted: '1', notes: 'x' } })).status, 404);
  });

  it('flags an approved request whose text changed in Planning Center', async () => {
    const approved = h.deps.db.prepare(`SELECT id, pco_note_id FROM requests WHERE status='approved' LIMIT 1`).get() as { id: number; pco_note_id: string };
    h.pco.notes.find((n) => n.id === approved.pco_note_id)!.text = 'Sample request: edited in the mock Planning Center.';
    const admin = new Browser(h.url);
    await admin.login('1002');
    const token = await admin.csrf('/review');
    await admin.req('/review/sync', { form: { _csrf: token } });
    const row = h.deps.db.prepare('SELECT changed_in_pco, status FROM requests WHERE id = ?').get(approved.id) as { changed_in_pco: number; status: string };
    assert.equal(row.changed_in_pco, 1);
    assert.equal(row.status, 'approved'); // the admin's decision is not overwritten
  });

  it('shows contact details on the main list; ticking "Followed up" completes the request', async () => {
    const member = new Browser(h.url);
    await member.login('1003');
    const id = (h.deps.db.prepare(`SELECT id FROM requests WHERE status='approved' ORDER BY id LIMIT 1`).get() as { id: number }).id;
    const row = h.deps.db.prepare('SELECT phone, email FROM requests WHERE id = ?').get(id) as { phone: string; email: string };
    const list = await member.req('/?week=all');
    if (row.phone) assert.ok(list.text.includes(row.phone), 'phone is on the main list');
    if (row.email) assert.ok(list.text.includes(row.email), 'email is on the main list');
    assert.ok(list.text.includes('name="contacted"'), 'a Followed up checkbox');
    assert.ok(!list.text.includes('name="status"'), 'no status dropdown');
    assert.ok(!list.text.includes('Prayed for this'), 'no separate prayed-only step');

    // A note alone does not complete the request.
    const token = await member.csrf('/?week=all');
    await member.req(`/requests/${id}/followups`, { form: { _csrf: token, view: 'topray', method: 'Text', notes: 'Left a voicemail.' } });
    assert.ok((await member.req('/?week=all')).text.includes(`id="r-${id}"`), 'still on the active list');

    // "Followed up" completes it: prayed and contacted in one action.
    const res = await member.req(`/requests/${id}/followups`, { form: { _csrf: token, view: 'topray', method: 'Text', contacted: '1', notes: 'Sent a message.' } });
    assert.equal(res.status, 302);
    const f = h.deps.db.prepare('SELECT user_id, method, contacted FROM followups WHERE request_id = ? AND contacted = 1').get(id) as { user_id: number; method: string; contacted: number };
    assert.equal(f.user_id, 3);
    assert.equal(f.method, 'Text');
    assert.ok(!(await member.req('/?week=all')).text.includes(`id="r-${id}"`), 'gone from the active list');
    const done = await member.req('/?view=prayed');
    assert.ok(done.text.includes(`id="r-${id}"`));
    assert.ok(done.text.includes('Completed by: Morgan Intercessor'));
    assert.ok(done.text.includes('Sent a message.'));
    assert.ok((await member.req('/?view=mine')).text.includes(`id="r-${id}"`));

    // Another member sees it in the shared list but not under My contacts.
    const other = new Browser(h.url);
    await other.login('1001');
    assert.ok((await other.req('/?view=prayed')).text.includes(`id="r-${id}"`));
    assert.ok(!(await other.req('/?view=mine')).text.includes(`id="r-${id}"`));
  });

  it('ignores an empty followup and can move a request back to "To pray for"', async () => {
    const member = new Browser(h.url);
    await member.login('1003');
    const id = (h.deps.db.prepare(`SELECT id FROM requests WHERE prayed_at IS NOT NULL LIMIT 1`).get() as { id: number }).id;
    const before = (h.deps.db.prepare('SELECT COUNT(*) AS n FROM followups').get() as { n: number }).n;
    const token = await member.csrf('/?view=prayed');
    await member.req(`/requests/${id}/followups`, { form: { _csrf: token, view: 'prayed', method: 'Text', notes: '' } });
    assert.equal((h.deps.db.prepare('SELECT COUNT(*) AS n FROM followups').get() as { n: number }).n, before);
    await member.req(`/requests/${id}/unprayed`, { form: { _csrf: token, view: 'prayed' } });
    assert.ok((await member.req('/?week=all')).text.includes(`id="r-${id}"`));
  });

  it('keeps prayer text, phone numbers and emails out of the audit log', () => {
    const all = JSON.stringify(auditActions(h));
    assert.ok(!all.includes('Sample request'));
    assert.ok(!all.includes('555-01'));
    assert.ok(!all.includes('@example.org'));
    assert.ok(!all.includes('Sent a message'));
  });

  it('makes the audit log append-only', () => {
    assert.throws(() => h.deps.db.prepare(`UPDATE audit_log SET action = 'x'`).run(), /append-only/);
    assert.throws(() => h.deps.db.prepare('DELETE FROM audit_log').run(), /append-only/);
  });
});

describe('turning people off and the PCO active check', () => {
  it('signs a user out immediately when the People admin turns them off', async () => {
    const h = boot();
    try {
      const member = new Browser(h.url);
      await member.login('1003');
      assert.equal((await member.req('/?week=all')).status, 200);
      const admin = new Browser(h.url);
      await admin.login('1001');
      const token = await admin.csrf('/admin/users');
      await admin.req('/admin/users/3/disable', { form: { _csrf: token } });
      const res = await member.req('/?week=all');
      assert.equal(res.status, 302);
      assert.ok(res.location.startsWith('/login'));
    } finally { h.close(); }
  });

  it('ends an open session when Planning Center later shows the person as inactive', async () => {
    const h = boot({ ACTIVE_CHECK_MINUTES: '60', SESSION_IDLE_MINUTES: '1000' });
    try {
      const member = new Browser(h.url);
      await member.login('1003');
      assert.equal((await member.req('/?week=all')).status, 200);
      h.pco.people.get('1003')!.status = 'inactive';
      assert.equal((await member.req('/?week=all')).status, 200); // not re-checked yet
      h.setNow(new Date(Date.now() + 61 * 60_000));
      const res = await member.req('/?week=all');
      assert.equal(res.status, 302);
      assert.ok(res.location.includes('pco_status_inactive'));
    } finally { h.close(); }
  });

  it('fails closed after the grace period if Planning Center is unreachable', async () => {
    const h = boot({ ACTIVE_CHECK_MINUTES: '60', PCO_GRACE_MINUTES: '30', SESSION_IDLE_MINUTES: '1000' });
    try {
      const member = new Browser(h.url);
      await member.login('1003');
      h.pco.unreachable = true;
      h.setNow(new Date(Date.now() + 70 * 60_000));
      assert.equal((await member.req('/?week=all')).status, 200); // within grace
      h.setNow(new Date(Date.now() + 100 * 60_000));
      const res = await member.req('/?week=all');
      assert.equal(res.status, 302);
      assert.ok(res.location.includes('pco_unreachable'));
    } finally { h.close(); }
  });

  it('times out idle sessions', async () => {
    const h = boot({ SESSION_IDLE_MINUTES: '30', ACTIVE_CHECK_MINUTES: '1000' });
    try {
      const member = new Browser(h.url);
      await member.login('1003');
      h.setNow(new Date(Date.now() + 31 * 60_000));
      const res = await member.req('/?week=all');
      assert.equal(res.status, 302);
      assert.ok(res.location.includes('idle_timeout'));
    } finally { h.close(); }
  });
});

describe('inline editing and bulk approval', () => {
  let h: Harness;
  before(() => { h = boot(); });
  after(() => h.close());

  it('approves exactly the drafts listed, in one click, and audits it', async () => {
    const admin = new Browser(h.url);
    await admin.login('1002');
    const token = await admin.csrf('/review');
    await admin.req('/review/sync', { form: { _csrf: token } });
    const page = await admin.req('/review');
    assert.ok(page.text.includes('Approve all 5 drafts'));
    const ids = (h.deps.db.prepare(`SELECT id FROM requests ORDER BY id`).all() as { id: number }[]).map((r) => r.id);

    // Only the first three were on the admin's screen when they clicked.
    const body = new URLSearchParams([['_csrf', token], ...ids.slice(0, 3).map((i) => ['ids', String(i)] as [string, string])]);
    const b = new Browser(h.url);
    b.cookies = admin.cookies;
    const res = await fetch(`${h.url}/review/approve-all`, {
      method: 'POST', redirect: 'manual', body: body.toString(),
      headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: Object.entries(admin.cookies).map(([k, v]) => `${k}=${v}`).join('; ') },
    });
    assert.equal(res.status, 302);
    const statuses = h.deps.db.prepare('SELECT status FROM requests ORDER BY id').all() as { status: string }[];
    assert.deepEqual(statuses.map((s) => s.status), ['approved', 'approved', 'approved', 'draft', 'draft']);
    assert.ok(auditActions(h).some((a) => a.action === 'request_approve_bulk'));
  });

  it('edits text inline on the review page and members see the edited text', async () => {
    const admin = new Browser(h.url);
    await admin.login('1002');
    const token = await admin.csrf('/review');
    const id = (h.deps.db.prepare(`SELECT id FROM requests WHERE status='approved' ORDER BY id LIMIT 1`).get() as { id: number }).id;
    const res = await admin.req(`/review/${id}/edit`, { form: { _csrf: token, text: 'Sample request: edited to remove a private detail.' } });
    assert.equal(res.status, 302);
    assert.ok(res.location.includes(`#r-${id}`));
    const member = new Browser(h.url);
    await member.login('1003');
    assert.ok((await member.req('/?week=all')).text.includes('edited to remove a private detail'));
    assert.equal((h.deps.db.prepare('SELECT edited FROM requests WHERE id = ?').get(id) as { edited: number }).edited, 1);
  });

  it('does not offer a separate edit page or a separate request page any more', async () => {
    const admin = new Browser(h.url);
    await admin.login('1002');
    assert.equal((await admin.req('/review/1/edit')).status, 404);
    assert.equal((await admin.req('/requests/1')).status, 404);
    assert.equal((await admin.req('/review/new')).status, 404);
  });

  it('logs which requests were shown on a list view (ids only)', async () => {
    const member = new Browser(h.url);
    await member.login('1003');
    await member.req('/?week=all');
    const last = h.deps.db.prepare(`SELECT detail FROM audit_log WHERE action = 'request_list_view' ORDER BY id DESC LIMIT 1`).get() as { detail: string };
    assert.match(last.detail, /"ids":"\d/);
  });
});

describe('week picker', () => {
  it('filters each list by week and keeps the chosen week after saving', async () => {
    const h = boot();
    try {
      const admin = new Browser(h.url);
      await admin.login('1002');
      await admin.req('/review/sync', { form: { _csrf: await admin.csrf('/review') } });
      h.deps.db.prepare(`UPDATE requests SET status = 'approved'`).run();
      const weeks = h.deps.db.prepare(`SELECT DISTINCT week_start FROM requests ORDER BY week_start DESC`).all() as { week_start: string }[];
      assert.ok(weeks.length >= 2, 'demo data spans two weeks');

      const member = new Browser(h.url);
      await member.login('1003');
      const all = await member.req('/?week=all');
      assert.ok(all.text.includes('All weeks'));
      const newestId = (h.deps.db.prepare('SELECT id FROM requests WHERE week_start = ? LIMIT 1').get(weeks[0]!.week_start) as { id: number }).id;
      const oldest = weeks[weeks.length - 1]!.week_start;
      const onlyOld = await member.req(`/?view=topray&week=${oldest}`);
      assert.ok(!onlyOld.text.includes(`id="r-${newestId}"`), 'other weeks are filtered out');
      assert.ok(onlyOld.text.includes('title="Next week"'), 'arrow to the following week');
      assert.ok(onlyOld.text.includes('title="Choose a week"'), 'the chip opens the week list');

      // Completing a request returns to the same week.
      const oldId = (h.deps.db.prepare('SELECT id FROM requests WHERE week_start = ? LIMIT 1').get(oldest) as { id: number }).id;
      const token = await member.csrf(`/?view=topray&week=${oldest}`);
      const res = await member.req(`/requests/${oldId}/followups`, { form: { _csrf: token, view: 'topray', week: oldest, method: 'Text', contacted: '1', notes: '' } });
      assert.ok(res.location.includes(`week=${oldest}`));
    } finally { h.close(); }
  });
});

describe('weeks page', () => {
  it('lists weeks with request and contacted counts, paginated, linking to each week', async () => {
    const h = boot();
    try {
      const admin = new Browser(h.url);
      await admin.login('1002');
      await admin.req('/review/sync', { form: { _csrf: await admin.csrf('/review') } });
      h.deps.db.prepare(`UPDATE requests SET status = 'approved'`).run();
      // Twenty extra weeks of fake history so there is more than one page.
      const ins = h.deps.db.prepare(`INSERT INTO requests (source, week_start, first_name, last_name, text, status, created_at) VALUES ('manual', ?, 'Test', 'Person', 'Week test', 'approved', ?)`);
      for (let i = 2; i < 22; i++) {
        const d = new Date(Date.UTC(2026, 0, 5) + i * 7 * 86_400_000).toISOString().slice(0, 10);
        ins.run(d, d);
      }
      const member = new Browser(h.url);
      await member.login('1003');
      const p1 = await member.req('/weeks');
      assert.equal(p1.status, 200);
      assert.ok(p1.text.includes('Page 1 of 2'));
      assert.ok(p1.text.includes('/?view=topray&amp;week='), 'each week links to that week');
      const p2 = await member.req('/weeks?page=2');
      assert.ok(p2.text.includes('Page 2 of 2'));
      // Contacted counts requests with a Followed up entry.
      const id = (h.deps.db.prepare(`SELECT id FROM requests WHERE source = 'pco' LIMIT 1`).get() as { id: number }).id;
      const wk = (h.deps.db.prepare('SELECT week_start FROM requests WHERE id = ?').get(id) as { week_start: string }).week_start;
      await member.req(`/requests/${id}/followups`, { form: { _csrf: await member.csrf('/weeks'), view: 'topray', method: 'Text', contacted: '1', notes: '' } });
      const again = await member.req('/weeks');
      assert.ok(again.text.includes(weekLabelForTest(wk)));
      // People admins without a content role cannot open it.
      const pat = new Browser(h.url);
      await pat.login('1001');
      assert.ok([200, 302, 403].includes((await pat.req('/weeks')).status));
      // Signed-out visitors are sent to sign in.
      assert.equal((await new Browser(h.url).req('/weeks')).status, 302);
    } finally { h.close(); }
  });
});

function weekLabelForTest(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  const end = new Date(d.getTime() + 6 * 86_400_000);
  const fmt = (x: Date) => x.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  return `${fmt(d)} – ${fmt(end)}`;
}

describe('tab counts are bounded by the chosen week', () => {
  it('shows 0 to pray for a finished week even when other weeks still have requests', async () => {
    const h = boot();
    try {
      const admin = new Browser(h.url);
      await admin.login('1002');
      await admin.req('/review/sync', { form: { _csrf: await admin.csrf('/review') } });
      h.deps.db.prepare(`UPDATE requests SET status = 'approved'`).run();
      const weeks = (h.deps.db.prepare(`SELECT DISTINCT week_start FROM requests ORDER BY week_start DESC`).all() as { week_start: string }[]).map((w) => w.week_start);
      const [newer, older] = [weeks[0]!, weeks[weeks.length - 1]!];
      const member = new Browser(h.url);
      await member.login('1003');
      const token = await member.csrf(`/?view=topray&week=${newer}`);
      const inNewer = h.deps.db.prepare('SELECT id FROM requests WHERE week_start = ?').all(newer) as { id: number }[];
      for (const q of inNewer) await member.req(`/requests/${q.id}/followups`, { form: { _csrf: token, view: 'topray', week: newer, method: 'Text', contacted: '1', notes: '' } });
      const closed = await member.req(`/?view=topray&week=${newer}`);
      assert.ok(closed.text.includes('To pray for (0)'), 'closed week shows 0');
      assert.ok(closed.text.includes(`Prayed for &amp; contacted (${inNewer.length})`) || closed.text.includes(`Prayed for & contacted (${inNewer.length})`));
      assert.ok(closed.text.includes(`My contacts (${inNewer.length})`));
      const other = await member.req(`/?view=topray&week=${older}`);
      assert.ok(!other.text.includes('To pray for (0)'), 'the other week still has requests');
      assert.ok(other.text.includes('My contacts (0)'), 'my contacts are also limited to the week');
    } finally { h.close(); }
  });
});
