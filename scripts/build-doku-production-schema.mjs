// Generate a fresh dedicated production ledger bundle and rehearse locally.
// Does not connect to Cloudflare nor mutate a remote database.
import {readFileSync,writeFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {DOKU_PARTIAL_SETTLEMENT_SQL} from '../src/doku-metering-candidate.js';
import {DOKU_PRODUCTION_LEDGER_ID} from '../src/doku-production-runtime.js';
const sql=name=>readFileSync(new URL('../sql/'+name,import.meta.url),'utf8');
const base=sql('doku-staging-bundle-candidate.sql');
const bundle=[base,DOKU_PARTIAL_SETTLEMENT_SQL,sql('doku-production-ledger.sql')].join('\n');
const db=new DatabaseSync(':memory:');
db.exec('PRAGMA foreign_keys=ON;'+bundle);
const identity=db.prepare('SELECT * FROM doku_production_identity').get();
if(identity.environment!=='production'||identity.ledger_id!==DOKU_PRODUCTION_LEDGER_ID||
   db.prepare("SELECT COUNT(*) n FROM sqlite_schema WHERE name LIKE 'doku_sandbox_%'").get().n!==0||
   db.prepare('PRAGMA integrity_check').get().integrity_check!=='ok'||
   db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Invalid production bundle');
for(const t of ['doku_verified_purchase','doku_credit_usage','doku_credit_reservation','doku_production_orders','doku_production_grants','doku_production_notifications']){
 if(db.prepare('SELECT COUNT(*) AS n FROM '+t).get().n!==0)throw Error('Nonempty production bundle');
}
db.close();
const output=process.argv[2];
if(!output)throw Error('Explicit output path required');
writeFileSync(output,bundle,{mode:0o600,flag:'wx'});
console.log('Dedicated production schema locally rehearsed; no remote changes.');
