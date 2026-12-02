import en from '../../messages/en.json';
import et from '../../messages/et.json';

// Erasure (§2.5, ADR 0027) overwrites each personal field with this literal
// (`ERASED` in `lib/gdpr/requests.ts`), so a stored name is a sentinel, not
// two words to print. Every surface that joins first and last name goes
// through here so nothing reads "[deleted] [deleted]".
export const ERASED_NAME = '[deleted]';

const messages = { en, et } as const;

export const isErasedName = (person: { firstName: string; lastName: string }) =>
  person.firstName === ERASED_NAME && person.lastName === ERASED_NAME;

/** "Deleted person" in the given locale; English for a file or message that has no request locale. */
export const erasedPersonLabel = (locale: string = 'en') =>
  messages[locale === 'et' ? 'et' : 'en'].Gdpr.erasedName;

/** The name to display; an erased person reads as the localised placeholder, never the sentinel. */
export function personName(person: { firstName: string; lastName: string }, locale: string = 'en'): string {
  return isErasedName(person) ? erasedPersonLabel(locale) : `${person.firstName} ${person.lastName}`;
}
