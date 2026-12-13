import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { audit } from './audit.js';
import type { Deps } from './deps.js';
import { rolesOf, type Role, type UserRow } from './db.js';
import { isActive } from './pco/types.js';
import { layout } from './views.js';
import { parseCookies, randomToken, safeEqual, sha256 } from './util.js';

export const SESSION_COOKIE = 'sid';

export function cookieOptions(deps: Deps, maxAgeMs?: number) {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: deps.config.baseUrl.startsWith('https://'),
    path: '/',
    ...(maxAgeMs ? { maxAge: maxAgeMs } : {}),
  };
}

export function createSession(deps: Deps, user: UserRow): { sid: string; csrf: string } {
  const sid = randomToken(32);
  const csrf = randomToken(24);
  const nowIso = deps.now().toISOString();
  deps.db
    .prepare(
      `INSERT INTO sessions (id_hash, user_id, csrf, created_at, last_seen_at, last_active_check_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(sha256(sid), user.id, csrf, nowIso, nowIso, nowIso);
  return { sid, csrf };
}

export function endSession(deps: Deps, sessionHash: string): void {
  deps.db.prepare('DELETE FROM sessions WHERE id_hash = ?').run(sessionHash);
}

/** Ask Planning Center whether this person is still active, and remember the answer. */
export async function recheckActive(deps: Deps, user: UserRow): Promise<{ ok: boolean; reason: string }> {
  const person = await deps.pco.getPerson(user.pco_person_id);
  const result = isActive(person, deps.config.requiredMembership);
  deps.db
    .prepare('UPDATE users SET last_pco_check_at = ?, last_pco_check_result = ? WHERE id = ?')
    .run(deps.now().toISOString(), result.reason, user.id);
  return result;
}

/** Loads the signed-in user from the session cookie, enforcing timeouts, enabled flag and the PCO active check. */
export function sessionMiddleware(deps: Deps): RequestHandler {
  return async (req, res, next) => {
    try {
      const sid = parseCookies(req.headers.cookie)[SESSION_COOKIE];
      if (!sid) return next();
      const hash = sha256(sid);
      const row = deps.db
        .prepare(
          `SELECT s.created_at AS s_created, s.last_seen_at AS s_seen, s.last_active_check_at AS s_check, s.csrf AS s_csrf, u.*
           FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id_hash = ?`,
        )
        .get(hash) as (UserRow & { s_created: string; s_seen: string; s_check: string; s_csrf: string }) | undefined;
      if (!row) return next();

      const nowMs = deps.now().getTime();
      const idleMs = deps.config.sessionIdleMinutes * 60_000;
      const absMs = deps.config.sessionAbsoluteHours * 3_600_000;
      const endWith = (reason: string) => {
        endSession(deps, hash);
        res.clearCookie(SESSION_COOKIE, cookieOptions(deps));
        audit(deps.db, req, { action: 'session_ended', user: row, detail: { reason } }, deps.now());
        return res.redirect(`/login?msg=${encodeURIComponent(reason)}`);
      };

      if (!row.enabled) return endWith('account_disabled');
      if (nowMs - Date.parse(row.s_seen) > idleMs) return endWith('idle_timeout');
      if (nowMs - Date.parse(row.s_created) > absMs) return endWith('session_expired');

      // Periodic "still active in Planning Center" check.
      if (nowMs - Date.parse(row.s_check) > deps.config.activeCheckMinutes * 60_000) {
        try {
          const result = await recheckActive(deps, row);
          if (!result.ok) return endWith(`pco_${result.reason}`);
          deps.db.prepare('UPDATE sessions SET last_active_check_at = ? WHERE id_hash = ?').run(deps.now().toISOString(), hash);
        } catch {
          // Planning Center unreachable: allow only a short grace period, then fail closed.
          if (nowMs - Date.parse(row.s_check) > (deps.config.activeCheckMinutes + deps.config.pcoGraceMinutes) * 60_000) {
            return endWith('pco_unreachable');
          }
        }
      }

      deps.db.prepare('UPDATE sessions SET last_seen_at = ? WHERE id_hash = ?').run(deps.now().toISOString(), hash);
      req.ctx = { user: row, roles: rolesOf(row), csrf: row.s_csrf, sessionHash: hash };
      next();
    } catch (err) {
      next(err);
    }
  };
}

export const requireLogin: RequestHandler = (req, res, next) => {
  if (!req.ctx) return res.redirect('/login');
  next();
};

export function requireRole(deps: Deps, ...allowed: Role[]): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const ctx = req.ctx;
    if (!ctx) return res.redirect('/login');
    if (!ctx.roles.some((r) => allowed.includes(r))) {
      audit(deps.db, req, { action: 'access_denied', user: ctx.user, detail: { path: req.path, needs: allowed } }, deps.now());
      return res.status(403).send(
        layout({ title: 'Not allowed', ctx, demo: deps.config.demo, body: '<h1>Not allowed</h1><p>Your account does not have access to this page.</p>' }),
      );
    }
    next();
  };
}

/** Every state-changing request from a signed-in user must carry the session's CSRF token. */
export function csrfProtection(deps: Deps): RequestHandler {
  return (req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
    const ctx = req.ctx;
    const supplied = String((req.body as Record<string, unknown> | undefined)?._csrf ?? '');
    if (!ctx || !safeEqual(supplied, ctx.csrf)) {
      audit(deps.db, req, { action: 'csrf_failed', user: ctx?.user ?? null, detail: { path: req.path } }, deps.now());
      return res.status(403).send('Invalid or missing form token. Go back, reload the page and try again.');
    }
    next();
  };
}
