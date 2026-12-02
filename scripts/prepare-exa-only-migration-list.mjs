// Local listing preparation only. Never applies D1 SQL or deploys a Worker.
// Keep migration 0030 separate from pending image migrations 0012 and 0016.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const rootDefault=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const name='0030_exa_search_provider_usage.sql';
const reviewedBlob='8e53b57dbd1a4e346458f7bb0aff4171fa4dd85f';
const directory='.wrangler/exa-only-migration-list';
const configFile='wrangler.exa-only-migration-list.generated.jsonc';
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
function gitBlob(bytes){
  return createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
}
export function prepareExaOnlyMigrationList({root=rootDefault}={}){
  const source=JSON.parse(fs.readFileSync(path.join(root,'wrangler.jsonc'),'utf8'));
  const dbs=source.d1_databases;
  const db=Array.isArray(dbs)&&dbs.length===1?dbs[0]:null;
  if(db?.binding!=='DB'||db.database_name!=='bor-ai-chat'||!uuid.test(db.database_id||'')||db.migrations_dir!=='migrations')
    throw Error('Expected pinned chat D1 and reviewed migration directory');
  const vars=source.vars||{};
  if(vars.BOR_IMAGES_ENABLED!=='false'||vars.BOR_EXA_SEARCH_ENABLED==='true'||vars.BOR_TIERED_SEARCH_ENABLED==='true'||vars.BOR_WEB_SEARCH_MODE==='tiered')
    throw Error('Listing requires inactive candidate features');
  const bytes=fs.readFileSync(path.join(root,'migrations',name));
  if(gitBlob(bytes)!==reviewedBlob)throw Error('Exa SQL differs from reviewed source');
  const target=path.join(root,directory);
  fs.mkdirSync(target,{recursive:true});
  if(fs.lstatSync(target).isSymbolicLink())throw Error('Generated directory must not be a symlink');
  if(fs.readdirSync(target).some(n=>n!==name))throw Error('Unexpected migration in Exa-only directory');
  const dest=path.join(target,name);
  if(fs.existsSync(dest)){
    if(!fs.lstatSync(dest).isFile()||!fs.readFileSync(dest).equals(bytes))
      throw Error('Generated migration does not match reviewed source');
  }else fs.writeFileSync(dest,bytes,{flag:'wx'});
  const cfg={
    name:'bor-ai-exa-migration-list-only',
    d1_databases:[{binding:'DB',database_name:db.database_name,database_id:db.database_id,migrations_dir:directory,
      ...(db.migrations_table?{migrations_table:db.migrations_table}:{})}]
  };
  const output=path.join(root,configFile);
  const data=JSON.stringify(cfg,null,2)+'\n';
  if(fs.existsSync(output)){
    if(!fs.lstatSync(output).isFile()||fs.readFileSync(output,'utf8')!==data)
      throw Error('Generated listing config is unexpected or stale');
  }else fs.writeFileSync(output,data,{flag:'wx'});
  return {configFile,generatedDir:directory,migrations:[name],onlyListsMigrations:true,applied:false,noWorkerDeployment:true};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{process.stdout.write(JSON.stringify(prepareExaOnlyMigrationList(),null,2)+'\n');}
  catch(error){console.error('Exa migration listing blocked:',error.message);process.exitCode=1;}
}
