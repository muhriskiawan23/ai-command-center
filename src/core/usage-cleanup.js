// Opt-in bounded D1 sweep candidate. No provider call or money adjustment.
// Cursor stores only SQLite rowids. An empty page wraps the next sweep; rowid
// reuse/reordering can defer eligible rows until wrap, never authorize deletion.
const counter = 'provider:openai:backup:text:global:micro-usd';
const pool = counter + ':pool:user';
const advance = `UPDATE core_usage_cleanup_cursor SET scan_start=scan_end,
  scan_end=CASE WHEN scan_end IS NULL THEN
    (SELECT MAX(rowid) FROM (SELECT rowid FROM daily_usage ORDER BY rowid LIMIT 128))
  ELSE
    (SELECT MAX(rowid) FROM (SELECT rowid FROM daily_usage
      WHERE rowid>core_usage_cleanup_cursor.scan_end ORDER BY rowid LIMIT 128))
  END WHERE singleton=1`;
// Bound same-day reservation inspection. On a dense day, conservatively keep
// account counters; exact pruning needs a separately validated summary index.
// Explicit receipt references and global/pool rows always retain priority.
const prune = `DELETE FROM daily_usage WHERE rowid IN (
  SELECT u.rowid FROM core_usage_cleanup_cursor c CROSS JOIN daily_usage u
  WHERE c.singleton=1 AND c.scan_end IS NOT NULL
    AND u.rowid BETWEEN COALESCE(c.scan_start,-9223372036854775808) AND c.scan_end
    AND (c.scan_start IS NULL OR u.rowid>c.scan_start) AND u.day < ?
    AND NOT CASE
      WHEN EXISTS (SELECT 1 FROM core_task_budget_reservations r
        WHERE r.receipt_marker=u.subject AND r.day=u.day) THEN 1
      WHEN u.subject IN (?,?) THEN EXISTS (SELECT 1 FROM core_task_budget_reservations r WHERE r.day=u.day)
      WHEN u.subject GLOB ? THEN CASE
        WHEN EXISTS (SELECT 1 FROM core_task_budget_reservations r WHERE r.day=u.day LIMIT 1 OFFSET 32) THEN 1
        ELSE EXISTS (SELECT 1 FROM core_task_budget_reservations r
          LEFT JOIN core_task_budget_account_pins p ON p.operation_key=r.operation_key
          WHERE r.day=u.day AND (p.operation_key IS NULL OR p.account_subject=u.subject))
      END ELSE 0 END
)`;
export async function sweepHistoricalUsage(db, cutoff) {
  if(typeof cutoff!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(cutoff)||typeof db?.batch!=='function')
    throw Error('bounded_usage_cleanup_unavailable');
  // D1 batch is transactional. Never fall back to unbounded cleanup if the
  // opt-in schema, binding, or batch fails. The caller treats cleanup as best effort.
  const result=await db.batch([db.prepare(advance),db.prepare(prune).bind(cutoff,counter,pool,pool+':account:*')]);
  if(!Array.isArray(result)||result.length!==2||result.some(r=>r?.success!==true)||
    result[0]?.meta?.changes!==1||!Number.isSafeInteger(result[1]?.meta?.changes)||
    result[1].meta.changes<0||result[1].meta.changes>128)throw Error('bounded_usage_cleanup_unconfirmed');
  return Object.freeze({deleted:result[1].meta.changes});
}
