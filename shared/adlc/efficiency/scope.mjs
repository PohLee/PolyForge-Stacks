export function assertScope(scope, records) {
  const valid = key => typeof key === 'string' && key.length > 0;
  if (!scope || !valid(scope.companyId) || !valid(scope.projectId) || !Array.isArray(records)) throw new Error('scope_violation');
  for (const record of records) {
    const key = record?.scope ?? record;
    if (!key || key.companyId !== scope.companyId || key.projectId !== scope.projectId) throw new Error('scope_violation');
  }
}
