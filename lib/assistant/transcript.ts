import type Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import type { Proposal } from './agent';

/**
 * The conversation the client keeps and sends back on every turn (the server
 * holds no state). It is untrusted input: the shape is checked here and the
 * size is bounded, but its content is the person's own conversation under
 * their own authority — a forged tool result cannot widen what the catalog
 * lets them do, because every operation re-authorises when it runs.
 *
 * Thinking blocks pass through unchanged: the API signs them and needs them
 * back on the assistant turn that carried a tool call.
 */
const text = z.object({ type: z.literal('text'), text: z.string().max(20_000) });
const thinking = z.object({ type: z.literal('thinking'), thinking: z.string().max(50_000), signature: z.string().max(10_000) });
const redacted = z.object({ type: z.literal('redacted_thinking'), data: z.string().max(50_000) });
const toolUse = z.object({
  type: z.literal('tool_use'), id: z.string().max(64), name: z.string().max(64), input: z.record(z.string(), z.unknown()),
});
const toolResult = z.object({
  type: z.literal('tool_result'), tool_use_id: z.string().max(64), content: z.string().max(200_000), is_error: z.boolean().optional(),
});

// A user message answers every call of the assistant message before it
// (parallel reads, ADR 0030), and after a stopped turn it also carries what
// the person typed next (`withUserText`): one block more than that message.
const message = z.union([
  z.object({ role: z.literal('user'), content: z.union([z.string().max(20_000), z.array(z.union([text, toolResult])).min(1).max(17)]) }),
  z.object({ role: z.literal('assistant'), content: z.array(z.union([text, thinking, redacted, toolUse])).min(1).max(16) }),
]);

export const transcript = z.array(message).min(1).max(80);
type Message = Anthropic.MessageParam;

export const turnBody = z.object({ messages: transcript, locale: z.enum(['en', 'et']) });
export const confirmBody = z.object({ operation: z.string().max(64), input: z.record(z.string(), z.unknown()) });

/** Answers a proposal's tool call (with the results of any calls beside it) after Confirm or Dismiss. */
export function answerProposal(messages: Message[], proposal: Proposal, content: string, isError: boolean): Message[] {
  return [...messages, {
    role: 'user',
    content: [...proposal.results, { type: 'tool_result', tool_use_id: proposal.toolUseId, content, is_error: isError || undefined }],
  }];
}

/**
 * Adds what the person typed. After a turn that stopped on a cap or failed,
 * the transcript already ends with a user message; the text joins it, so
 * roles keep alternating for providers that refuse two user messages in a row.
 */
export function withUserText(messages: Message[], text: string): Message[] {
  const last = messages.at(-1);
  if (last?.role !== 'user') return [...messages, { role: 'user', content: text }];
  if (typeof last.content === 'string') return [...messages.slice(0, -1), { role: 'user', content: `${last.content}\n\n${text}` }];
  const tail = last.content.at(-1);
  const content = tail?.type === 'text'
    ? [...last.content.slice(0, -1), { type: 'text' as const, text: `${tail.text}\n\n${text}` }]
    : [...last.content, { type: 'text' as const, text }];
  return [...messages.slice(0, -1), { role: 'user', content }];
}

/** A user message that answers no tool call, so the transcript may start there. */
const opensExchange = (message: Message) => message.role === 'user'
  && (typeof message.content === 'string' || message.content.every((block) => block.type === 'text'));

// Below the turn route's caps (80 messages, 1 MB body), leaving room for the
// locale wrapper; the byte budget also keeps a long chat inside a model's
// context window (~250 kB of JSON is well under 100k tokens).
const KEEP_MESSAGES = 64;
const KEEP_BYTES = 250_000;
const bytes = (messages: Message[]) => new TextEncoder().encode(JSON.stringify(messages)).length;

/**
 * What a long conversation sends: the oldest whole exchanges dropped until the
 * rest fits. A cut lands only on a plain user message, so a tool_use never
 * loses its tool_result and the kept transcript starts with the person's text.
 * When even the newest exchange is over budget it goes alone and the route's
 * caps decide.
 */
export function trimTranscript(messages: Message[], limits = { messages: KEEP_MESSAGES, bytes: KEEP_BYTES }): Message[] {
  const fits = (kept: Message[]) => kept.length <= limits.messages && bytes(kept) <= limits.bytes;
  if (fits(messages)) return messages;
  let start = 0;
  for (let index = 1; index < messages.length; index++) {
    if (!opensExchange(messages[index])) continue;
    start = index;
    if (fits(messages.slice(index))) break;
  }
  return messages.slice(start);
}
