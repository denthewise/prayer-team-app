import type { Identity, IdentityProvider, PcoClient, PcoNote, PcoPerson } from './types.js';

/**
 * Fake Planning Center for the prototype, tests and public demo.
 * Everything here is invented. No real person, request, phone number or email is used.
 */
export class MockPco implements PcoClient {
  people = new Map<string, PcoPerson>();
  notes: PcoNote[] = [];
  /** Set to make every call fail, to test "Planning Center unreachable" behavior. */
  unreachable = false;

  constructor(now: Date = new Date()) {
    const people: PcoPerson[] = [
      { id: '1001', name: 'Pat Leader', email: 'pat.leader@example.org', status: 'active', membership: 'Member' },
      { id: '1002', name: 'Casey Coordinator', email: 'casey.coordinator@example.org', status: 'active', membership: 'Member' },
      { id: '1003', name: 'Morgan Intercessor', email: 'morgan.intercessor@example.org', status: 'active', membership: 'Member' },
      { id: '1004', name: 'Riley Departed', email: 'riley.departed@example.org', status: 'inactive', membership: 'Member' },
      { id: '1005', name: 'Sam Attender', email: 'sam.attender@example.org', status: 'active', membership: 'Attender' },
      { id: '1006', name: 'Taylor Unlisted', email: 'taylor.unlisted@example.org', status: 'active', membership: 'Member' },
    ];
    for (const p of people) this.people.set(p.id, p);

    const ago = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();
    const gilbert = 'Prayer Requests (Gilbert)';
    this.notes = [
      note('n-101', gilbert, 'Sample request: please pray for a family member recovering after surgery.', ago(1), 'Avery', 'Sample', '555-0101', 'avery.sample@example.org'),
      note('n-102', gilbert, 'Sample request: wisdom for a hard decision about a job change.', ago(2), 'Blake', 'Example', '555-0102', 'blake.example@example.org'),
      note('n-103', gilbert, 'Sample request: thankful for answered prayer; please keep praying for a friend far from faith.', ago(3), 'Drew', 'Placeholder', null, 'drew.placeholder@example.org'),
      note('n-104', gilbert, 'Sample request: strength for a caregiver who is exhausted.', ago(9), 'Emery', 'Fictional', '555-0104', null),
      note('n-105', gilbert, 'Sample request: peace for a family going through a difficult season.', ago(10), 'Finley', 'Demo', '555-0105', 'finley.demo@example.org'),
      // These must be IGNORED by the app: wrong category.
      note('n-201', 'Prayer Requests (Mesa)', 'Other-campus sample request that must never be imported.', ago(1), 'Gray', 'Othercampus', '555-0201', null),
      note('n-301', 'Pastoral Care (Private)', 'Private pastoral note that must never be imported.', ago(1), 'Harper', 'Private', '555-0301', null),
    ];
  }

  async getPerson(id: string): Promise<PcoPerson | null> {
    if (this.unreachable) throw new Error('Planning Center unreachable (mock)');
    return this.people.get(id) ?? null;
  }

  async listNotes(opts: { category: string }): Promise<PcoNote[]> {
    if (this.unreachable) throw new Error('Planning Center unreachable (mock)');
    // A real client asks PCO for this category only. The app ALSO filters, as defense in depth,
    // so this mock deliberately returns everything to prove the app ignores other categories.
    void opts;
    return this.notes.map((n) => ({ ...n }));
  }
}

function note(
  id: string, category: string, text: string, createdAt: string,
  firstName: string, lastName: string, phone: string | null, email: string | null,
): PcoNote {
  return { id, category, text, createdAt, updatedAt: createdAt, firstName, lastName, phone, email };
}

/** Fake "Sign in with Planning Center". Only used in demo mode and tests. */
export class MockIdentityProvider implements IdentityProvider {
  readonly kind = 'mock' as const;
  constructor(private readonly pco: MockPco) {}

  beginLogin(state: string): string {
    return `/mock-pco/authorize?state=${encodeURIComponent(state)}`;
  }

  async completeLogin(code: string): Promise<Identity | null> {
    if (!code.startsWith('mock:')) return null;
    const person = this.pco.people.get(code.slice('mock:'.length));
    if (!person) return null;
    return { pcoPersonId: person.id, name: person.name, email: person.email };
  }

  choices(): { code: string; name: string; note: string }[] {
    return [...this.pco.people.values()].map((p) => ({
      code: `mock:${p.id}`,
      name: p.name,
      note: `status ${p.status}, membership ${p.membership ?? 'none'}`,
    }));
  }
}
