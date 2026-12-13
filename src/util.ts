import crypto from 'node:crypto';

export const randomToken = (bytes = 32): string => crypto.randomBytes(bytes).toString('base64url');

export const sha256 = (value: string): string => crypto.createHash('sha256').update(value).digest('hex');

export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

/** Monday (YYYY-MM-DD) of the week containing `date`, in the church's local time. */
export function weekStart(date: Date, tzOffsetMinutes: number): string {
  const local = new Date(date.getTime() + tzOffsetMinutes * 60_000);
  const daysSinceMonday = (local.getUTCDay() + 6) % 7;
  local.setUTCDate(local.getUTCDate() - daysSinceMonday);
  return local.toISOString().slice(0, 10);
}

export function weekLabel(weekStartIso: string): string {
  const d = new Date(`${weekStartIso}T00:00:00Z`);
  const end = new Date(d.getTime() + 6 * 86_400_000);
  const fmt = (x: Date) => x.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  return `${fmt(d)} – ${fmt(end)}`;
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const name = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (name) out[name] = decodeURIComponent(value);
  }
  return out;
}

export const isIsoDate = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);

export function asArray(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String);
  if (v === undefined || v === null || v === '') return [];
  return [String(v)];
}

/** Trim and cap length for free-text form fields. */
export function clean(v: unknown, max: number): string {
  return String(v ?? '').replace(/\r\n/g, '\n').trim().slice(0, max);
}

/** "2026-12-06 14:05" in the church's local time. */
export function localStamp(iso: string, tzOffsetMinutes: number): string {
  const d = new Date(Date.parse(iso) + tzOffsetMinutes * 60_000);
  return d.toISOString().slice(0, 16).replace('T', ' ');
}
