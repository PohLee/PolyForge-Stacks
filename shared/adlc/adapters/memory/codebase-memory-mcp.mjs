// The agent host owns the MCP connection and resolves its client-specific tool aliases.
export const codebaseMemory = {
  id: 'codebase-memory-mcp',
  scope: 'Use list_projects to match root_path to the exact checkout and use its returned project name. Check index_status and check_index_coverage for the affected paths. On a missing or stale index, refresh with index_repository(repo_path = the checkout root) if available and recheck. Use source inspection if freshness or coverage remains uncertain.',
  queries: {
    callers: {
      tool: 'trace_path',
      args: ({ project, symbol }) => ({
        project, function_name: symbol, direction: 'inbound', depth: 1, include_tests: true,
        limit: 20, max_output_tokens: 1200,
      }),
    },
    changeImpact: {
      tool: 'detect_changes',
      args: ({ project }) => ({
        project, scope: 'impact', direction: 'inbound', depth: 1, limit: 20, max_output_tokens: 1200,
      }),
    },
  },
};
