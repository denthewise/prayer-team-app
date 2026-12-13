import type { Request } from 'express';
import type { Db, UserRow } from './db.js';

export interface AuditEvent {
  action: string;
  user?: Pick<UserRow, 'id' | 'display_name'> | null;
  /** Used when there is no signed-in user yet (for example a denied sign-in). */
  userLabel?: string;
  targetType?: string;
  targetId?: string | number;
  /** Metadata only. NEVER put prayer text, phone numbers or email addresses here. */
  detail?: Record<string, string | number | boolean | string[] | null>;
}

export function audit(db: Db, req: Request | null, ev: AuditEvent, now: Date = new Date()): void {
  db.prepare(
    `INSERT INTO audit_log (at, user_id, user_label, action, target_type, target_id, ip, user_agent, detail)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    now.toISOString(),
    ev.user?.id ?? null,
    ev.user?.display_name ?? ev.userLabel ?? '',
    ev.action,
    ev.targetType ?? '',
    String(ev.targetId ?? ''),
    req?.ip ?? '',
    String(req?.get('user-agent') ?? '').slice(0, 200),
    ev.detail ? JSON.stringify(ev.detail) : '',
  );
}
