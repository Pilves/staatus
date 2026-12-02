import type Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { catalog, operationAvailable, type Operation } from '@/lib/operations/catalog';

/**
 * The catalog as Anthropic tool definitions: one tool per operation, its
 * description verbatim and its input schema derived from the same zod schema
 * the REST routes validate with, so the model and the confirm route agree on
 * what a call looks like. Nothing is added or narrowed here — authority is
 * decided when the operation runs, under the caller's own session.
 *
 * A catalog name carries a dot (`periods.get`) that the API's tool-name
 * grammar (`[a-zA-Z0-9_-]`) refuses; `_` stands in for it on the wire and no
 * catalog segment contains one, so the mapping is exact both ways.
 */
export const toolName = (operation: string) => operation.replace('.', '_');

const byToolName = new Map<string, Operation>(catalog.map((operation) => [toolName(operation.name), operation]));

export function operationForTool(name: string): Operation | null {
  const operation = byToolName.get(name);
  return operation && operationAvailable(operation) ? operation : null;
}

export function assistantTools(): Anthropic.Tool[] {
  return catalog.filter(operationAvailable).map((operation) => {
    const schema = z.toJSONSchema(operation.input) as Record<string, unknown>;
    delete schema.$schema;
    return {
      name: toolName(operation.name),
      description: operation.description,
      input_schema: { ...schema, type: 'object' } as Anthropic.Tool.InputSchema,
    };
  });
}
