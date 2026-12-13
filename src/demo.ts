import type { Deps } from './deps.js';
import type { Role } from './db.js';

/** Fake users for demo mode. They match the fake people in MockPco. */
export function seedDemo(deps: Deps): void {
  const count = (deps.db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;
  if (count > 0) return;
  const add = (pcoId: string, name: string, email: string, roles: Role[], enabled = 1) =>
    deps.db
      .prepare('INSERT INTO users (pco_person_id, email, display_name, roles, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(pcoId, email, name, roles.join(','), enabled, deps.now().toISOString());
  add('1001', 'Pat Leader', 'pat.leader@example.org', ['people_admin', 'member']);
  add('1002', 'Casey Coordinator', 'casey.coordinator@example.org', ['content_admin', 'member']);
  add('1003', 'Morgan Intercessor', 'morgan.intercessor@example.org', ['member']);
  add('1004', 'Riley Departed', 'riley.departed@example.org', ['member']); // inactive in the mock PCO
  add('1005', 'Sam Attender', 'sam.attender@example.org', ['member']); // membership is Attender in the mock PCO
}

/** First People admin for a brand-new real database. Does nothing if any user exists. */
export async function bootstrapAdmin(deps: Deps): Promise<void> {
  const id = deps.config.bootstrapAdminPcoId;
  if (!id) return;
  const count = (deps.db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;
  if (count > 0) return;
  const person = await deps.pco.getPerson(id);
  if (!person) throw new Error('BOOTSTRAP_ADMIN_PCO_ID was not found in Planning Center');
  deps.db
    .prepare('INSERT INTO users (pco_person_id, email, display_name, roles, enabled, created_at) VALUES (?, ?, ?, ?, 1, ?)')
    .run(person.id, person.email, person.name, 'people_admin,member', deps.now().toISOString());
}
