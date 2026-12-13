/** What the app needs to know about a person in Planning Center People. */
export interface PcoPerson {
  id: string;
  name: string;
  email: string;
  /** PCO person status, for example 'active' or 'inactive'. */
  status: string;
  /** PCO membership value shown in the profile header, for example 'Member'. */
  membership: string | null;
}

/** A profile note (prayer request) with the person it belongs to. */
export interface PcoNote {
  id: string;
  category: string;
  text: string;
  createdAt: string;
  updatedAt: string;
  firstName: string;
  lastName: string;
  phone: string | null;
  email: string | null;
}

/** Read-only view of Planning Center. The app never writes to PCO. */
export interface PcoClient {
  getPerson(id: string): Promise<PcoPerson | null>;
  listNotes(opts: { category: string }): Promise<PcoNote[]>;
}

export interface Identity {
  pcoPersonId: string;
  name: string;
  email: string;
}

/** Federated sign-in ("Sign in with Planning Center"). */
export interface IdentityProvider {
  readonly kind: 'mock' | 'planning-center';
  /** Where to send the browser to sign in. */
  beginLogin(state: string): string;
  /** Turn the callback code into a verified identity, or null if invalid. */
  completeLogin(code: string): Promise<Identity | null>;
}

/** The "still active" rule from the design doc. */
export function isActive(person: PcoPerson | null, requiredMembership: string): { ok: boolean; reason: string } {
  if (!person) return { ok: false, reason: 'not_found_in_pco' };
  if (person.status.toLowerCase() === 'inactive') return { ok: false, reason: 'status_inactive' };
  if ((person.membership ?? '').toLowerCase() !== requiredMembership.toLowerCase()) {
    return { ok: false, reason: 'membership_not_required_value' };
  }
  return { ok: true, reason: 'ok' };
}
