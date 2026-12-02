import { uuidPattern } from '@/lib/people/input';

/**
 * The deterministic half of "never show the owner a raw identifier".
 * The system prompt asks the model to name a record instead of printing its id,
 * but advice is not a guarantee: this replaces every uuid-shaped substring in
 * text a person reads with `placeholder`. It runs at the display boundary only —
 * the model's own context and `proposal.input` keep the ids, because Confirm
 * reposts the input to re-validate it.
 *
 * `uuidPattern` validates a whole value, so it is anchored; an id here can sit
 * inside a sentence, so the same shape is matched in place by dropping the
 * anchors. `String.prototype.replace` resets a global matcher's `lastIndex`, so
 * one shared instance is safe to reuse.
 */
const UUID_IN_TEXT = new RegExp(uuidPattern.source.slice(1, -1), 'gi');

export function redactUuids(text: string, placeholder: string): string {
  return text.replace(UUID_IN_TEXT, placeholder);
}
