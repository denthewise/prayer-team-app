import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

export type Db = Database.Database;
export type Role = 'people_admin' | 'content_admin' | 'member';
export const ALL_ROLES: Role[] = ['people_admin', 'content_admin', 'member'];
export const ROLE_LABELS: Record<Role, string> = {
  people_admin: 'People admin',
  content_admin: 'Content admin',
  member: 'Member',
};

export interface UserRow {
  id: number;
  pco_person_id: string;
  email: string;
  display_name: string;
  roles: string;
  enabled: number;
  last_login_at: string | null;
  last_pco_check_at: string | null;
  last_pco_check_result: string | null;
  created_at: string;
  disabled_at: string | null;
}

export interface RequestRow {
  id: number;
  source: 'pco' | 'manual';
  pco_note_id: string | null;
  week_start: string;
  first_name: string;
  last_name: string;
  text: string;
  pco_text: string | null;
  phone: string | null;
  email: string | null;
  status: 'draft' | 'approved' | 'excluded';
  reviewed_by: number | null;
  reviewed_at: string | null;
  edited: number;
  changed_in_pco: number;
  created_by: number | null;
  created_at: string;
  prayed_at: string | null;
  prayed_by: number | null;
}

export const rolesOf = (user: Pick<UserRow, 'roles'>): Role[] =>
  user.roles.split(',').filter((r): r is Role => (ALL_ROLES as string[]).includes(r));

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  pco_person_id TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL DEFAULT '',
  display_name TEXT NOT NULL,
  roles TEXT NOT NULL DEFAULT 'member',
  enabled INTEGER NOT NULL DEFAULT 1,
  last_login_at TEXT,
  last_pco_check_at TEXT,
  last_pco_check_result TEXT,
  created_at TEXT NOT NULL,
  disabled_at TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  id_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  csrf TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  last_active_check_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS requests (
  id INTEGER PRIMARY KEY,
  source TEXT NOT NULL CHECK (source IN ('pco','manual')),
  pco_note_id TEXT UNIQUE,
  week_start TEXT NOT NULL,
  first_name TEXT NOT NULL DEFAULT '',
  last_name TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL,
  pco_text TEXT,
  phone TEXT,
  email TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','excluded')),
  reviewed_by INTEGER REFERENCES users(id),
  reviewed_at TEXT,
  edited INTEGER NOT NULL DEFAULT 0,
  changed_in_pco INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL,
  prayed_at TEXT,
  prayed_by INTEGER REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS idx_requests_week_status ON requests(week_start, status);

CREATE TABLE IF NOT EXISTS followups (
  id INTEGER PRIMARY KEY,
  request_id INTEGER NOT NULL REFERENCES requests(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  method TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT '',
  contacted INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_followups_request ON followups(request_id);

CREATE TABLE IF NOT EXISTS sync_runs (
  id INTEGER PRIMARY KEY,
  started_by INTEGER REFERENCES users(id),
  started_at TEXT NOT NULL,
  finished_at TEXT,
  fetched INTEGER NOT NULL DEFAULT 0,
  added INTEGER NOT NULL DEFAULT 0,
  changed INTEGER NOT NULL DEFAULT 0,
  ignored_other_category INTEGER NOT NULL DEFAULT 0,
  result TEXT NOT NULL DEFAULT 'running'
);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL,
  user_id INTEGER,
  user_label TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  target_type TEXT NOT NULL DEFAULT '',
  target_id TEXT NOT NULL DEFAULT '',
  ip TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_audit_at ON audit_log(at);
CREATE INDEX IF NOT EXISTS idx_audit_user ON audit_log(user_id);

-- The audit log is append-only: the app cannot change or delete entries.
CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit_log
BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit_log
BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
`;

export function openDb(dbPath: string): Db {
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);
  migrate(db);
  return db;
}

// Databases created by earlier prototype versions get the new columns added in place.
function migrate(db: Db): void {
  const has = (table: string, col: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((c) => c.name === col);
  if (!has('requests', 'prayed_at')) db.exec('ALTER TABLE requests ADD COLUMN prayed_at TEXT');
  if (!has('requests', 'prayed_by')) db.exec('ALTER TABLE requests ADD COLUMN prayed_by INTEGER REFERENCES users(id)');
  if (!has('followups', 'contacted')) db.exec('ALTER TABLE followups ADD COLUMN contacted INTEGER NOT NULL DEFAULT 0');
}
