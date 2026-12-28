import { z } from 'zod';
import { catalog } from '../../../dsl/contracts.js';
import type { Tool } from '../../registry.js';

const inputSchema = z.object({ name: z.string().min(1).optional() });
export function queryDslSchemaTool(): Tool<z.infer<typeof inputSchema>> {
  return {
    name: 'query_dsl_schema', title: 'Inspect bundled DSL contracts',
    description: 'Omit name to list contracts or supply a name such as command or block.table. Confirm live support with query_dsl_capabilities.',
    inputSchema, annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    handler: async ({ name }) => {
      try {
        const { names, version, get } = catalog();
        return { content: [{ type: 'text', text: JSON.stringify(name ? get(name) : { names, version }) }] };
      } catch (error) {
        return { isError: true, content: [{ type: 'text', text: String(error) }] };
      }
    },
  };
}
