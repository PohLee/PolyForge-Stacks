import { codebaseMemory } from './codebase-memory-mcp.mjs';

// Each provider maps the operations it supports to tools on its own connection.
const adapters = [codebaseMemory];

/**
 * Bindings are supplied in host preference order after resolving the provider's scope.
 * worktree is the canonical absolute checkout root on both the binding and request.
 * fresh means the host checked the current checkout and coverage for this lookup.
 * callTool accepts an MCP { name, arguments } request on that same connection.
 * A null result asks the caller to use Git and source inspection.
 */
export async function lookupCodeMemory({ operation, worktree, symbol }, bindings = []) {
  if (!worktree || (operation === 'callers' && !symbol?.trim())) return null;
  for (const binding of bindings) {
    if (binding.worktree !== worktree || binding.fresh !== true || !binding.project) continue;
    const adapter = adapters.find(({ id }) => id === binding.adapter);
    if (!adapter || !Object.hasOwn(adapter.queries, operation)) continue;
    const query = adapter.queries[operation];
    if (!binding.tools?.includes(query.tool) || typeof binding.callTool !== 'function') continue;
    try {
      const result = await binding.callTool({
        name: query.tool, arguments: query.args({ project: binding.project, symbol }),
      });
      if (result && !result.isError) return result;
    } catch {
      // A disconnected optional provider may be followed by another usable binding.
    }
  }
  return null;
}

// Paperclip provisions a single Markdown body per method. Materialize the same
// provider mappings there and in the portable method for agent-native tool calls.
export function memoryInstructions(operations) {
  const lines = [
    '## Optional code memory',
    'Use one connected adapter for the requested lookup in the target product worktree. Honor the host preference when several are available. Verify the returned callers against source at the candidate revision. Check string-based routing and dynamic registrations separately. Follow pagination if omitted results matter. For unavailable tools, tool errors or unresolved scope, continue with Git, source search and relevant tests. An empty or partial result leaves impact unknown until checked.',
  ];
  for (const adapter of adapters) {
    const supported = operations.filter(operation => Object.hasOwn(adapter.queries, operation));
    if (!supported.length) continue;
    lines.push('### ' + adapter.id, adapter.scope);
    for (const operation of supported) {
      const query = adapter.queries[operation];
      const args = query.args({ project: '<matched project>', symbol: '<qualified symbol>' });
      lines.push('- ' + operation + ' — `' + query.tool + '` with `' + JSON.stringify(args) + '`.');
    }
  }
  return lines.join('\n\n') + '\n';
}
