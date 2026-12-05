// BOR-007: read-only SQL plan. Caller must independently verify the session
// and derive ownerId server-side. This is not an authentication adapter.
const validId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
export function artifactListQuery(ownerId, workspaceId, limit = 50) {
  if (!validId(ownerId) || !validId(workspaceId) || !Number.isSafeInteger(limit) || limit < 1 || limit > 100)
    throw new TypeError('invalid_workspace_query');
  return Object.freeze({
    sql:'SELECT id, task_id, kind, created_at FROM core_artifacts WHERE user_id = ? AND workspace_id = ? ORDER BY created_at DESC, id ASC LIMIT ?',
    bindings:Object.freeze([ownerId, workspaceId, limit])
  });
}
