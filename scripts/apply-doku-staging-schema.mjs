// Backup -> local restore -> rehearsal -> migrate -> verify, for the isolated DOKU staging D1. Never production.
import {execFileSync} from 'node:child_process';
import {chmodSync,mkdirSync,readdirSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {pathToFileURL} from 'node:url';
import {DOKU_PARTIAL_SETTLEMENT_SQL} from '../src/doku-metering-candidate.js';

const root=p=>new URL('../'+p,import.meta.url);
const file=name=>readFileSync(root('sql/'+name),'utf8');
// Upgrade from commit 191090d: drop its one replaced trigger, then apply the lifecycle file.
const UPGRADE='upgrade-191090d';
const METER='doku-measured-settlement-v1';
const read=name=>name===METER?DOKU_PARTIAL_SETTLEMENT_SQL:name===UPGRADE?'DROP TRIGGER doku_revocation_promotes_scheduled;\n'+file('doku-refund-promotion-candidate.sql'):file(name);
const names=db=>new Set(db.prepare('SELECT name FROM sqlite_schema').all().map(r=>r.name));

export function planSchema(found,{metering=false}={}){
 const has=n=>found.has(n);
 const meterObjects=['doku_credit_measured_amount','doku_measured_amount_guard','doku_measured_amount_no_update','doku_measured_amount_no_delete'];
 const count=meterObjects.filter(has).length;
 if(count!==0&&count!==meterObjects.length)throw Error('Partial DOKU meter schema found; stop and review');
 const meterMigration=metering&&count===0?[METER]:[];
 const linkMigration=has('doku_sandbox_checkout_link')?[]:['doku-sandbox-checkout-link.sql'];
 if(!has('doku_verified_purchase')){
  if([...found].some(n=>/^(doku|library)_/.test(n)))throw Error('Partial DOKU schema found; stop and review');
  return ['doku-staging-bundle-candidate.sql','doku-sandbox-ledger.sql',...linkMigration,...meterMigration];
 }
 if(has('doku_subscription_schedule')&&has('doku_subscription_transition')&&has('doku_sandbox_orders'))return [...linkMigration,...meterMigration];
 if(!has('doku_subscription_schedule')&&!has('doku_subscription_transition')&&has('doku_revocation_promotes_scheduled')&&has('doku_sandbox_orders'))return [UPGRADE,...linkMigration,...meterMigration];
 throw Error('Unknown DOKU schema state; stop and review');
}

export function restore(dump){
 const db=new DatabaseSync(':memory:',{enableForeignKeyConstraints:false});
 db.exec(dump);
 const integrity=db.prepare('PRAGMA integrity_check').all();
 if(integrity.length!==1||integrity[0].integrity_check!=='ok')throw Error('Backup integrity check failed');
 if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Backup foreign key check failed');
 return db;
}

// Row count and content hash of every table, limited to the given columns so added columns do not matter.
export function snapshot(db,shape){
 const tables=shape?Object.keys(shape):db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name<>'d1_migrations'").all().map(r=>r.name);
 return Object.fromEntries(tables.map(t=>{
  const columns=shape?shape[t].columns:db.prepare(`SELECT name FROM pragma_table_info('${t}')`).all().map(c=>c.name);
  const rows=db.prepare(`SELECT ${columns.map(c=>`quote("${c}")`).join("||','||")} AS row FROM "${t}"`).all().map(r=>r.row).sort();
  return [t,{columns,rows:rows.length,hash:createHash('sha256').update(rows.join('\n')).digest('hex')}];
 }));
}
export function assertPreserved(before,db){
 const after=snapshot(db,before);
 const changed=Object.keys(before).filter(t=>after[t].hash!==before[t].hash);
 if(changed.length)throw Error('Existing data changed in: '+changed.join(', '));
}

export function pendingMigrations(db){
 const done=new Set(names(db).has('d1_migrations')?db.prepare('SELECT name FROM d1_migrations').all().map(r=>r.name):[]);
 return readdirSync(root('migrations')).filter(f=>f.endsWith('.sql')&&!done.has(f)).sort();
}

// The old code could leave a paid term that has not started yet. The new lifecycle tables
// cannot describe it, so an operator must review it instead of upgrading blindly.
function assertNoFutureTerm(db){
 if(db.prepare('SELECT 1 FROM doku_subscription_term WHERE starts_at_ms>? LIMIT 1').get(Date.now()))throw Error('A not-yet-started term exists; stop and review before upgrading');
}

// Applies everything that is about to run remotely to the restored copy first.
export function rehearse(dump,{auth=true,commercial=true,metering=false}={}){
 const db=restore(dump),before=snapshot(db);
 db.exec('PRAGMA foreign_keys=ON');
 if(auth)for(const m of pendingMigrations(db))db.exec(readFileSync(root('migrations/'+m),'utf8'));
 let files=[];
 if(commercial){
  files=planSchema(names(db),{metering});
  if(files[0]===UPGRADE)assertNoFutureTerm(db);
  for(const f of files)db.exec(read(f));
 }
 // Schema steps must not alter any row that already existed.
 assertPreserved(before,db);
 if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Rehearsal foreign key check failed');
 db.close();
 return files;
}

function main(){
 const config='wrangler.doku-staging.generated.json';
 const bindings=Object.fromEntries(JSON.parse(readFileSync(root(config),'utf8')).d1_databases.map(d=>[d.binding,d.database_name]));
 const auth=bindings.DB,commercial=bindings.BOR_COMMERCIAL_DB,shared=auth===commercial;
 const wrangler=(...args)=>execFileSync('npx',['--yes','wrangler@4.172.1','d1',...args,'--remote','--config',config],{stdio:'inherit'});
 const dir=join(homedir(),'.bor-ai-backups');
 mkdirSync(dir,{recursive:true,mode:0o700});
 const stamp=new Date().toISOString().replace(/[:.]/g,'-');
 const backup=(name,label)=>{
  const path=join(dir,`${name}-${label}-${stamp}.sql`);
  wrangler('export',name,'--output',path);
  chmodSync(path,0o600);
  return readFileSync(path,'utf8');
 };
 // 1. Back up every database, then restore and rehearse. Nothing remote is written before all pass.
 const metering=process.env.BOR_DOKU_STAGE_METER_SCHEMA==='true';
 const targets=shared?[[commercial,{auth:true,commercial:true,metering}]]:[[auth,{auth:true,commercial:false}],[commercial,{auth:false,commercial:true,metering}]];
 const checked=targets.map(([name,scope])=>{
  const dump=backup(name,'before');
  const files=rehearse(dump,scope);
  console.log('Backup restored and rehearsal passed:',name);
  const db=restore(dump),data=snapshot(db);db.close();
  return {name,scope,files,data};
 });
 // 2. Migrate.
 wrangler('migrations','apply',auth);
 for(const {name,files} of checked)if(files.length){
  // One file, so the remote import applies all of it or none of it.
  const combined=join(dir,'pending-doku-schema.sql');
  writeFileSync(combined,files.map(read).join('\n'),{mode:0o600});
  try{wrangler('execute',name,'--file',combined,'--yes');}finally{rmSync(combined,{force:true});}
  console.log('Applied:',files.join(', '));
 }
 // 3. Verify the remote result against the pre-migration data.
 for(const {name,scope,data} of checked){
  const db=restore(backup(name,'after'));
  // Sessions and usage counters can move while the old Worker is still serving.
  const stable=Object.fromEntries(Object.entries(data).filter(([t])=>/^(users|conversations|messages|doku_|library_|dana_)/.test(t)));
  assertPreserved(stable,db);
  if(scope.commercial&&planSchema(names(db),{metering:scope.metering}).length)throw Error('Remote schema is not current after migration');
  if(scope.auth&&pendingMigrations(db).length)throw Error('Remote migrations are incomplete');
  db.close();
 }
 console.log('Data preserved and schema verified. Backups are in',dir);
 // 4. Unpaid orders older than 2 hours (link lives 60 minutes) must not block a new checkout.
 // A late SUCCESS is still granted, because 'expired' orders are rechecked.
 wrangler('execute',commercial,'--yes','--command',"UPDATE doku_sandbox_orders SET status='expired' WHERE status='pending' AND created_at_ms<(unixepoch()-7200)*1000");
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main();
