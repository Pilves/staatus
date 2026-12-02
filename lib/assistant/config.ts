import { createHmac } from 'node:crypto';
import type { ProviderParams } from './agent';

/**
 * Ask Staatus (ADR 0030) follows the Sentry pattern (ADR 0016): with no
 * `ANTHROPIC_API_KEY` the shell renders no trigger, both routes answer 503
 * `assistant_not_configured`, and the SDK is never imported. The model id is
 * the one other knob; the default is the current cost-conscious tool-use
 * model and lives only here.
 */
const DEFAULT_MODEL = 'claude-sonnet-5-5';

export function assistantEnabled(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY);
}

export function assistantModel(): string {
  return process.env.ASSISTANT_MODEL?.trim() || DEFAULT_MODEL;
}

/**
 * What the request adds for a provider behind an Anthropic-compatible proxy
 * (`ANTHROPIC_BASE_URL` set); nothing against Anthropic itself, which refuses
 * unknown fields and allows parallel calls by default. The cache key is one
 * per person and business, keyed with the API key so it carries no id in
 * clear and cannot be recomputed from ids alone.
 */
export function providerParams(businessId: string, userId: string): ProviderParams | undefined {
  if (!process.env.ANTHROPIC_BASE_URL) return undefined;
  const key = createHmac('sha256', process.env.ANTHROPIC_API_KEY ?? '').update(`${businessId}:${userId}`).digest('base64url');
  return { parallel_tool_calls: true, prompt_cache_key: key };
}
