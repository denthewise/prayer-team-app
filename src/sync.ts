import type { Deps } from './deps.js';
import type { UserRow } from './db.js';
import { weekStart } from './util.js';

export interface SyncResult {
  fetched: number;
  added: number;
  changed: number;
  ignoredOtherCategory: number;
}

/**
 * Read-only sync from Planning Center into DRAFT requests.
 * - Only notes in the configured category are imported (checked here even if the client already filtered).
 * - Matching is by PCO note id, so running it again never duplicates items or overwrites admin decisions.
 * - If a note's text changed in PCO after an admin approved/excluded it, the item is flagged for re-review.
 */
export async function runSync(deps: Deps, user: UserRow): Promise<SyncResult> {
  const { db, config, pco } = deps;
  const startedAt = deps.now().toISOString();
  const runId = Number(
    db.prepare('INSERT INTO sync_runs (started_by, started_at) VALUES (?, ?)').run(user.id, startedAt).lastInsertRowid,
  );
  const result: SyncResult = { fetched: 0, added: 0, changed: 0, ignoredOtherCategory: 0 };

  try {
    const notes = await pco.listNotes({ category: config.noteCategory });
    result.fetched = notes.length;

    const find = db.prepare('SELECT id, status, pco_text, text, edited FROM requests WHERE pco_note_id = ?');
    const insert = db.prepare(
      `INSERT INTO requests (source, pco_note_id, week_start, first_name, last_name, text, pco_text, phone, email, status, created_at)
       VALUES ('pco', ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?)`,
    );
    const flagChanged = db.prepare('UPDATE requests SET pco_text = ?, changed_in_pco = 1 WHERE id = ?');
    const refreshDraft = db.prepare('UPDATE requests SET pco_text = ?, text = CASE WHEN edited = 0 THEN ? ELSE text END WHERE id = ?');

    db.transaction(() => {
      for (const n of notes) {
        if (n.category !== config.noteCategory) {
          result.ignoredOtherCategory += 1;
          continue;
        }
        const existing = find.get(n.id) as { id: number; status: string; pco_text: string | null } | undefined;
        if (!existing) {
          insert.run(n.id, weekStart(new Date(n.createdAt), config.tzOffsetMinutes), n.firstName, n.lastName, n.text, n.text, n.phone, n.email, deps.now().toISOString());
          result.added += 1;
        } else if (existing.pco_text !== n.text) {
          if (existing.status === 'draft') refreshDraft.run(n.text, n.text, existing.id);
          else flagChanged.run(n.text, existing.id);
          result.changed += 1;
        }
      }
    })();

    db.prepare('UPDATE sync_runs SET finished_at = ?, fetched = ?, added = ?, changed = ?, ignored_other_category = ?, result = ? WHERE id = ?')
      .run(deps.now().toISOString(), result.fetched, result.added, result.changed, result.ignoredOtherCategory, 'ok', runId);
    return result;
  } catch (err) {
    db.prepare('UPDATE sync_runs SET finished_at = ?, result = ? WHERE id = ?').run(deps.now().toISOString(), 'error', runId);
    throw err;
  }
}
