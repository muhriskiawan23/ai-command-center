// Offline-only validation of metadata collected from D1 and the Workers API.
// Never writes to D1, deploys, reads secrets or authorizes paid features.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const system = name => name === 'd1_migrations' || name.startsWith('sqlite_') || name.startsWith('_cf_');
const schemaSQL = "SELECT type,name,sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY type,name";
const migration = new URL('../commercial/billing/migrations/0001_dana_commercial.sql', import.meta.url);
function normalizeSQL(sql) {
  // SQLite may discard this exact explanatory comment in D1 metadata.
  // Do not strip or collapse arbitrary SQL strings/whitespace.
  return sql.replace(/^[ \t]*-- Downgrade is queued behind every paid period; active Basic to Pro requires a separate prorated contract\.\r?\n/m,'')
    .replace(/\r\n/g,'\n').trim().replace(/;$/,'');
}
function schemaMap(rows) {
  if(!Array.isArray(rows))throw Error('schema metadata missing');
  const map=new Map();
  for(const row of rows){
    if(typeof row?.name!=='string'||typeof row.sql!=='string'||!['table','view','trigger','index'].includes(row.type))throw Error('invalid schema metadata');
    if(system(row.name))continue;
    const key=row.type+':'+row.name;
    if(map.has(key))throw Error('duplicate schema object');
    map.set(key,normalizeSQL(row.sql));
  }
  return map;
}
export function expectedCommercialSchema(){
  const db=new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys=ON;');
    db.exec(readFileSync(migration,'utf8'));
    return db.prepare(schemaSQL).all();
  } finally { db.close(); }
}
export function assertCommercialLedgerPromotion({schema,counts,identity,workerBindings,quarantine}={}, {postBinding=false}={}){
  const expected=schemaMap(expectedCommercialSchema()),actual=schemaMap(schema);
  if(expected.size!==actual.size||[...expected].some(([key,sql])=>actual.get(key)!==sql))throw Error('commercial schema mismatch');
  const tables=[...expected.keys()].filter(k=>k.startsWith('table:')).map(k=>k.slice(6));
  if(!counts||Object.keys(counts).length!==tables.length||tables.some(n=>counts[n]!== (n==='bor_commercial_identity'?1:0)))throw Error('commercial ledger is not empty');
  if(!Array.isArray(identity)||identity.length!==1||identity[0].id!==1||identity[0].service!=='bor-dana-commercial-v1'||identity[0].schema_version!==1)throw Error('commercial identity mismatch');
  if(!Array.isArray(workerBindings)||workerBindings.length!==(postBinding?28:27)||new Set(workerBindings.map(w=>w.name)).size!==workerBindings.length||
     workerBindings.some(w=>typeof w.name!=='string'||!w.name||!Array.isArray(w.databaseIds)||w.databaseIds.some(id=>typeof id!=='string')||w.databaseIds.includes('802872fb-25a6-4275-a9c7-08c1a2a744e2')))throw Error('commercial ledger active binding or incomplete inventory');
  if(postBinding&&!workerBindings.some(w=>w.name==='bor-social-agent'))throw Error('post-binding inventory drift');
  if(quarantine?.name!=='bor-ai-commercial-billing-private-staging'||quarantine?.versionId!=='825814e7-13e1-48be-b56b-51535772a43d'||quarantine?.bindingCount!==0||
     quarantine?.routes!==0||quarantine?.schedules!==0||quarantine?.workersDev!==false||quarantine?.previews!==false)throw Error('staging quarantine not confirmed');
  const digest=createHash('sha256').update(JSON.stringify([...actual].sort(([a],[b])=>a.localeCompare(b)))).digest('hex');
  return {objects:actual.size,tables:tables.length,workers:workerBindings.length,schemaSha256:digest,authorized:false,
    pending:['historical rollback and credential governance','founder commercial release approval','merchant identity','legacy Voice reconciliation','OpenAI project access and budget','hosted validation']};
}
