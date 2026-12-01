// Synthetic SQLite/D1 candidate only. Not wired to production or a live migration.
// Identity must eventually come from verified server-side authentication/session.
export const schema = `CREATE TABLE fair_pool (
 day TEXT NOT NULL, pool TEXT NOT NULL, ceiling INTEGER NOT NULL CHECK(ceiling>=0),
 protected INTEGER NOT NULL CHECK(protected>=0 AND protected<=ceiling),
 PRIMARY KEY(day,pool)
);
CREATE TABLE fair_turn (
 day TEXT NOT NULL, pool TEXT NOT NULL, identity TEXT NOT NULL, request_id TEXT NOT NULL,
 PRIMARY KEY(day,pool,request_id), FOREIGN KEY(day,pool) REFERENCES fair_pool(day,pool)
);
CREATE INDEX fair_turn_identity ON fair_turn(day,pool,identity);`;

// Each admission is one atomic statement. A replay never grants dispatch rights.
// Fixed pool capacity already includes conservative whole-turn resource costs.
export const admissionSQL = `WITH stats AS (
 SELECT p.ceiling,p.protected,COUNT(t.request_id) AS spent,
 COUNT(DISTINCT t.identity) AS seen,
 COALESCE(MAX(CASE WHEN t.identity=?3 THEN 1 ELSE 0 END),0) AS repeat
 FROM fair_pool p LEFT JOIN fair_turn t ON p.day=t.day AND p.pool=t.pool
 WHERE p.day=?1 AND p.pool=?2 GROUP BY p.day,p.pool
)
INSERT INTO fair_turn(day,pool,identity,request_id)
 SELECT ?1,?2,?3,?4 FROM stats
 WHERE spent<ceiling AND ((repeat=0 AND seen<protected)
 OR (repeat=1 AND spent<ceiling-(protected-seen)))
 ON CONFLICT(day,pool,request_id) DO NOTHING RETURNING request_id`;
