import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { audit } from '../audit.js';
import { cookieOptions, createSession, endSession, recheckActive, SESSION_COOKIE } from '../auth.js';
import type { Deps } from '../deps.js';
import type { UserRow } from '../db.js';
import { MockIdentityProvider } from '../pco/mock.js';
import { csrfField, esc, layout } from '../views.js';
import { parseCookies, randomToken, safeEqual } from '../util.js';

const STATE_COOKIE = 'oauth_state';

const MESSAGES: Record<string, string> = {
  idle_timeout: 'You were signed out because of inactivity.',
  session_expired: 'Your session expired. Please sign in again.',
  account_disabled: 'Your account has been turned off.',
  signed_out: 'You have been signed out.',
};

export function authRoutes(deps: Deps): Router {
  const r = Router();
  const limiter = rateLimit({ windowMs: 15 * 60_000, limit: 40, standardHeaders: true, legacyHeaders: false });

  r.get('/login', (req, res) => {
    if (req.ctx) return res.redirect('/');
    const msg = String(req.query.msg ?? '');
    const flash = MESSAGES[msg] ?? (msg.startsWith('pco_') ? 'Planning Center no longer shows you as an active member, so you were signed out.' : '');
    res.send(
      layout({
        title: 'Sign in',
        demo: deps.config.demo,
        flash,
        body: `<div class="card"><h1>Prayer Team</h1>
          <p>Sign in with your Planning Center account. Access is limited to people the prayer team leader has added.</p>
          <p><a class="btn" href="/auth/start">Sign in with Planning Center</a></p></div>`,
      }),
    );
  });

  r.get('/auth/start', limiter, (req, res) => {
    const state = randomToken(24);
    res.cookie(STATE_COOKIE, state, cookieOptions(deps, 10 * 60_000));
    res.redirect(deps.idp.beginLogin(state));
  });

  r.get('/auth/callback', limiter, async (req, res, next) => {
    try {
      const state = String(req.query.state ?? '');
      const code = String(req.query.code ?? '');
      const expected = parseCookies(req.headers.cookie)[STATE_COOKIE] ?? '';
      res.clearCookie(STATE_COOKIE, cookieOptions(deps));
      if (!expected || !safeEqual(state, expected)) {
        audit(deps.db, req, { action: 'login_denied', userLabel: 'unknown', detail: { reason: 'bad_state' } }, deps.now());
        return res.status(400).send(denied(deps, 'The sign-in could not be verified. Please start again.'));
      }

      const identity = await deps.idp.completeLogin(code);
      if (!identity) {
        audit(deps.db, req, { action: 'login_denied', userLabel: 'unknown', detail: { reason: 'invalid_code' } }, deps.now());
        return res.status(400).send(denied(deps, 'The sign-in could not be verified. Please start again.'));
      }

      const user = deps.db.prepare('SELECT * FROM users WHERE pco_person_id = ?').get(identity.pcoPersonId) as UserRow | undefined;
      if (!user) {
        audit(deps.db, req, { action: 'login_denied', userLabel: identity.name, targetType: 'pco_person', targetId: identity.pcoPersonId, detail: { reason: 'not_on_allow_list' } }, deps.now());
        return res.status(403).send(denied(deps, 'You do not have access to this app. Ask the prayer team leader to add you.'));
      }
      if (!user.enabled) {
        audit(deps.db, req, { action: 'login_denied', user, detail: { reason: 'account_disabled' } }, deps.now());
        return res.status(403).send(denied(deps, 'Your account is turned off. Ask the prayer team leader.'));
      }

      let check;
      try {
        check = await recheckActive(deps, user);
      } catch {
        audit(deps.db, req, { action: 'login_denied', user, detail: { reason: 'pco_unreachable' } }, deps.now());
        return res.status(503).send(denied(deps, 'Planning Center could not be reached to confirm your status. Please try again shortly.'));
      }
      if (!check.ok) {
        audit(deps.db, req, { action: 'login_denied', user, detail: { reason: `pco_${check.reason}` } }, deps.now());
        return res.status(403).send(denied(deps, 'Planning Center does not show you as an active member. Contact the prayer team leader.'));
      }

      const { sid } = createSession(deps, user);
      deps.db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(deps.now().toISOString(), user.id);
      res.cookie(SESSION_COOKIE, sid, cookieOptions(deps));
      audit(deps.db, req, { action: 'login_success', user }, deps.now());
      res.redirect('/');
    } catch (err) {
      next(err);
    }
  });

  r.post('/logout', (req, res) => {
    if (req.ctx) {
      audit(deps.db, req, { action: 'logout', user: req.ctx.user }, deps.now());
      endSession(deps, req.ctx.sessionHash);
    }
    res.clearCookie(SESSION_COOKIE, cookieOptions(deps));
    res.redirect('/login?msg=signed_out');
  });

  // Simulated Planning Center sign-in page. Exists only in demo mode.
  if (deps.config.demo && deps.idp instanceof MockIdentityProvider) {
    const mock = deps.idp;
    r.get('/mock-pco/authorize', (req, res) => {
      const state = String(req.query.state ?? '');
      const items = mock
        .choices()
        .map(
          (c) => `<tr><td>${esc(c.name)}</td><td class="muted">${esc(c.note)}</td>
            <td><a class="btn" href="/auth/callback?state=${encodeURIComponent(state)}&code=${encodeURIComponent(c.code)}">Sign in as this person</a></td></tr>`,
        )
        .join('');
      res.send(
        layout({
          title: 'Simulated Planning Center',
          demo: true,
          body: `<h1>Simulated Planning Center sign-in</h1>
            <p class="muted">Demo only. In the real app this step happens on Planning Center's own sign-in page. Pick a fake person to see how the app reacts.</p>
            <table><tr><th>Person</th><th>Planning Center record</th><th></th></tr>${items}</table>`,
        }),
      );
    });
  }

  void csrfField;
  return r;
}

function denied(deps: Deps, message: string): string {
  return layout({
    title: 'Access denied',
    demo: deps.config.demo,
    body: `<div class="card"><h1>Access denied</h1><p>${esc(message)}</p><p><a href="/login">Back to sign in</a></p></div>`,
  });
}
