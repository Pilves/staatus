import type { EmployeeListItem } from '@/lib/people/employees';

/** The `?status=` values of the People list and the label each one shows. */
export const peopleStatuses = {
  cant: 'statusCant', 'signs-in': 'statusSignsIn', invited: 'statusInvited', expired: 'statusExpired',
  'not-invited': 'statusNotInvited', 'no-email': 'statusNoEmail', erased: 'statusErased', left: 'statusLeft',
} as const;

type Person = Pick<EmployeeListItem, 'firstName' | 'lastName' | 'email' | 'phone' | 'roleIds' | 'locationIds' | 'invitation' | 'erasedAt' | 'hasLeft'>;

/** The row's one status, and whether it carries the Invite action. */
export function signIn({ email, invitation, erasedAt, hasLeft }: Pick<Person, 'email' | 'invitation' | 'erasedAt' | 'hasLeft'>) {
  if (erasedAt) return { status: 'erased', invite: false } as const;
  // Someone who has left signs in here no more (ADR 0061), whatever their login.
  if (hasLeft) return { status: 'left', invite: false } as const;
  if (invitation.status === 'accepted') return { status: 'signs-in', invite: false } as const;
  if (invitation.status === 'pending') return { status: 'invited', invite: false } as const;
  if (!email) return { status: 'no-email', invite: false } as const;
  return { status: invitation.status === 'expired' ? 'expired' : 'not-invited', invite: true } as const;
}

/** An erased person, or one who has left, will not sign in again, so they are not a task on the "can't sign in" line. */
export const cantSignIn = (person: Pick<Person, 'invitation' | 'erasedAt' | 'hasLeft'>) =>
  !person.erasedAt && !person.hasLeft && person.invitation.status !== 'accepted';

/** Case- and accent-blind, so "magi" finds Mägi. */
const fold = (text: string) => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

/** Find a person in the Schedule grid: every word of the query is in the name, as the People search finds it. */
export function nameMatches(name: string, query: string) {
  const text = fold(name);
  return fold(query).split(/\s+/).every((word) => text.includes(word));
}

export type PeopleFilter = { q?: string; role?: string; location?: string; status?: string };

/** What the People search looks through for one person; null for an erased profile, which holds only placeholders. */
export const searchText = (person: Pick<Person, 'firstName' | 'lastName' | 'email' | 'phone' | 'erasedAt'>) =>
  person.erasedAt ? null : fold([person.firstName, person.lastName, person.email, person.phone].filter(Boolean).join(' '));

export const searchWords = (q: string | undefined) => fold(q ?? '').split(/\s+/).filter(Boolean);

/** Every word of the search is in the text; no words find everyone, erased profiles included. */
export const searchMatches = (text: string | null, words: string[]) =>
  words.length === 0 || (text !== null && words.every((word) => text.includes(word)));

export function filterPeople<T extends Person>(people: T[], { q, role, location, status }: PeopleFilter) {
  const words = searchWords(q);
  return people.filter((person) => {
    if (role && !person.roleIds.includes(role)) return false;
    if (location && !person.locationIds.includes(location)) return false;
    if (status && (status === 'cant' ? !cantSignIn(person) : signIn(person).status !== status)) return false;
    // People who have left wait behind the Left filter (ADR 0061).
    if (!status && person.hasLeft) return false;
    return searchMatches(searchText(person), words);
  });
}
