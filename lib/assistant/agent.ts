import type Anthropic from '@anthropic-ai/sdk';
import type { Operation } from '@/lib/operations/catalog';
import { executed, type Executed } from './summary';
import { assistantTools, operationForTool } from './tools';

/**
 * One turn of Ask Staatus (ADR 0030): the model answers, calls read tools which
 * run at once (several in one message run side by side), and stops the moment
 * it calls a write tool — that call comes back as a proposal for the person to
 * confirm, and the loop never runs it.
 *
 * The client is injected so a test drives the loop with a stub and never
 * reaches the network; `execute` is injected the same way, and the route
 * passes the catalog's own `run` under the caller's session. Bounded three
 * ways: rounds of model calls, read calls, and wall-clock time.
 */
export const MAX_ROUNDS = 8;
export const MAX_READS = 10;
export const DEADLINE_MS = 30_000;
// Answers are a few sentences by instruction, and the deadline above is the
// real ceiling; room enough for a tool call with a long input.
const MAX_OUTPUT_TOKENS = 4096;

/**
 * Fields the Anthropic API does not define but a provider behind an
 * Anthropic-compatible proxy reads. The route sends them only on the proxy
 * path: Anthropic's own API refuses unknown fields.
 */
export type ProviderParams = {
  /** A proxy may switch parallel calls off by default; reads in one message save whole rounds. */
  parallel_tool_calls?: boolean;
  /** Routes one person's rounds to the same prompt cache; a hash, never an id in clear. */
  prompt_cache_key?: string;
};

export type AssistantClient = {
  messages: {
    create(params: Anthropic.MessageCreateParamsNonStreaming & ProviderParams, options?: { signal?: AbortSignal }): Promise<Anthropic.Message>;
    /** The SDK's `messages.stream`, narrowed to what the loop uses. */
    stream?(params: Anthropic.MessageCreateParamsNonStreaming & ProviderParams, options?: { signal?: AbortSignal }): AssistantStream;
  };
};

type AssistantStream = {
  on(event: 'text', listener: (delta: string) => void): AssistantStream;
  on(event: 'streamEvent', listener: (event: Anthropic.MessageStreamEvent) => void): AssistantStream;
  finalMessage(): Promise<Anthropic.Message>;
};

/** What a streamed turn reports while it runs; the `TurnResult` stays the only record. */
export type TurnEvent =
  | { type: 'doing'; operation: string }
  | { type: 'ran'; ran: Executed }
  | { type: 'text'; delta: string };

/** A write the model asked for: the exact input it gave, validated against the catalog schema, and nothing run. */
export type Proposal = {
  toolUseId: string;
  operation: string;
  input: Record<string, unknown>;
  /** What the person reads for an id field, resolved server-side; absent fields fall back to the id. */
  labels?: Record<string, string>;
  /**
   * Every rule the write breaks, read server-side when it was proposed: the
   * card names them and `input.acknowledge` holds exactly them, so confirming
   * acknowledges what the person read. Absent for a write that
   * takes no acknowledgement.
   */
  breaks?: string[];
  /** Results of the other calls in the same assistant message, sent back with the proposal's own result. */
  results: Anthropic.ToolResultBlockParam[];
};

export type TurnResult = {
  /** The transcript to keep: what came in plus every message this turn added. */
  messages: Anthropic.MessageParam[];
  text: string;
  ran: Executed[];
  proposal: Proposal | null;
  stopped: 'rounds' | 'deadline' | null;
};

export type TurnDeps = {
  client: AssistantClient;
  model: string;
  system: string;
  execute: (operation: Operation, input: unknown) => Promise<unknown>;
  /** Names for the ids in a proposal; a failure here never fails the turn. */
  labels?: (operation: Operation, input: Record<string, unknown>) => Promise<Record<string, string>>;
  /** The rules a proposed write breaks, or null when it takes no acknowledgement; a failure acknowledges none. */
  breaks?: (operation: Operation, input: Record<string, unknown>) => Promise<string[] | null>;
  providerParams?: ProviderParams;
  now?: () => number;
  deadlineMs?: number;
  /** Set to stream: model text arrives as deltas and every read is reported as it starts and ends. */
  emit?: (event: TurnEvent) => void;
};

/**
 * One model call, streamed when the turn reports progress. A read is announced
 * the moment its call opens, not once the whole message has arrived, so the
 * person sees it even while a round that fails below is asked again.
 *
 * LiteLLM 1.103 merges parallel tool calls in a streamed answer into one block
 * whose input is not JSON (BerriAI/litellm#44029; the  patch still misses
 * a chunk that closes one call and opens the next), which the SDK reports with
 * a `SyntaxError` cause; that round is asked again unstreamed. It carried no
 * text, only tool calls, so nothing shown is repeated.
 */
async function ask(deps: TurnDeps, params: Anthropic.MessageCreateParamsNonStreaming & ProviderParams, signal: AbortSignal, separate: boolean, announce: (toolUseId: string, operation: Operation | null) => void): Promise<Anthropic.Message> {
  const { emit } = deps;
  const stream = emit && deps.client.messages.stream;
  if (!stream) return deps.client.messages.create(params, { signal });
  let first = true;
  try {
    return await stream.call(deps.client.messages, params, { signal }).on('text', (delta) => {
      // Rounds' texts are joined by a newline in the result; the live text matches it.
      emit({ type: 'text', delta: first && separate ? `\n${delta}` : delta });
      first = false;
    }).on('streamEvent', (event) => {
      if (event.type === 'content_block_start' && event.content_block.type === 'tool_use') announce(event.content_block.id, operationForTool(event.content_block.name));
    }).finalMessage();
  } catch (error) {
    if (!(error instanceof Error && error.cause instanceof SyntaxError) || !first) throw error;
    return deps.client.messages.create(params, { signal });
  }
}

const errorResult = (toolUseId: string, error: string, extra: Record<string, unknown> = {}): Anthropic.ToolResultBlockParam => ({
  type: 'tool_result', tool_use_id: toolUseId, is_error: true, content: JSON.stringify({ error, ...extra }),
});

type Answer = { result: Anthropic.ToolResultBlockParam; summary?: Executed };

export async function runTurn(deps: TurnDeps, incoming: Anthropic.MessageParam[]): Promise<TurnResult> {
  const now = deps.now ?? Date.now;
  const deadlineMs = deps.deadlineMs ?? DEADLINE_MS;
  const started = now();
  const tools = assistantTools();
  const messages = [...incoming];
  const text: string[] = [];
  const ran: Executed[] = [];
  let reads = 0;
  // A read's `doing` goes out once, whether its call opened in a stream or it is about to run.
  const announced = new Set<string>();
  const announce = (toolUseId: string, operation: Operation | null) => {
    if (operation?.kind !== 'read' || announced.has(toolUseId)) return;
    announced.add(toolUseId);
    deps.emit?.({ type: 'doing', operation: operation.name });
  };
  const read = async (toolUseId: string, operation: Operation, input: unknown): Promise<Answer> => {
    announce(toolUseId, operation);
    const output = await deps.execute(operation, input);
    const summary = executed(operation.name, output);
    deps.emit?.({ type: 'ran', ran: summary });
    return {
      summary,
      result: summary.outcome === 'ok'
        ? { type: 'tool_result', tool_use_id: toolUseId, content: JSON.stringify(output) }
        : errorResult(toolUseId, summary.outcome),
    };
  };
  const done = (stopped: TurnResult['stopped'], proposal: Proposal | null = null): TurnResult =>
    ({ messages, text: text.join('\n'), ran, proposal, stopped });

  for (let round = 0; round < MAX_ROUNDS; round++) {
    const remaining = deadlineMs - (now() - started);
    if (remaining <= 0) return done('deadline');

    let message: Anthropic.Message;
    try {
      message = await ask(deps, {
        model: deps.model,
        max_tokens: MAX_OUTPUT_TOKENS,
        system: deps.system,
        tools,
        messages,
        ...deps.providerParams,
      }, AbortSignal.timeout(remaining), text.length > 0, announce);
    } catch (error) {
      // The abort fires at the deadline; anything else is the caller's to report.
      if (now() - started >= deadlineMs) return done('deadline');
      throw error;
    }

    messages.push({ role: 'assistant', content: message.content });
    for (const block of message.content) if (block.type === 'text' && block.text.trim()) text.push(block.text);

    const uses = message.content.filter((block): block is Anthropic.ToolUseBlock => block.type === 'tool_use');
    // A refusal or a cut-off can leave a tool_use unfinished; only a clean stop runs tools.
    if (message.stop_reason !== 'tool_use' || uses.length === 0) return done(null);

    // Decided in call order, so the read cap and the one write fall on the
    // same calls whatever order the reads finish in; results keep that order.
    const answers: Array<Answer | Promise<Answer>> = [];
    let write: { toolUseId: string; operation: Operation; input: Record<string, unknown> } | null = null;
    for (const use of uses) {
      const operation = operationForTool(use.name);
      if (!operation) { answers.push({ result: errorResult(use.id, 'unknown_tool') }); continue; }
      const parsed = operation.input.safeParse(use.input);
      if (!parsed.success) {
        answers.push({ result: errorResult(use.id, 'invalid_request', { issues: parsed.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })) }) });
        continue;
      }
      if (operation.kind === 'write') {
        // One proposal per turn: the person confirms exactly one thing and its result is the only one owed.
        if (write) answers.push({ result: errorResult(use.id, 'one_change_at_a_time') });
        else write = { toolUseId: use.id, operation, input: parsed.data as Record<string, unknown> };
        continue;
      }
      if (reads >= MAX_READS) { answers.push({ result: errorResult(use.id, 'read_limit_reached', { hint: 'Answer from what you already have.' }) }); continue; }
      reads += 1;
      answers.push(read(use.id, operation, parsed.data));
    }
    const labelling = write && deps.labels ? deps.labels(write.operation, write.input).catch(() => ({})) : undefined;
    const breaking = write && deps.breaks ? deps.breaks(write.operation, write.input).catch(() => []) : undefined;
    const settled = await Promise.all(answers);
    for (const answer of settled) if (answer.summary) ran.push(answer.summary);
    const results = settled.map((answer) => answer.result);
    // The proposal's own result is owed by the client after confirm or
    // dismiss, so the turn ends here with the assistant message last.
    if (write) {
      // Whatever the model put in `acknowledge` is replaced by what the card will name.
      const breaks = (await breaking) ?? null;
      return done(null, {
        toolUseId: write.toolUseId, operation: write.operation.name,
        input: breaks ? { ...write.input, acknowledge: breaks } : write.input,
        labels: await labelling, ...(breaks ? { breaks } : {}), results,
      });
    }
    messages.push({ role: 'user', content: results });
  }
  return done('rounds');
}
