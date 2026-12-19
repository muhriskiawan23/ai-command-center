// READ-ONLY source inventory. No network, Cloudflare, D1, secrets, or customer data.
// This is a static audit aid, not proof of deployed configuration or live DB state.
import {readdirSync,readFileSync} from 'node:fs';
import {join,posix,relative,sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT=fileURLToPath(new URL('../../',import.meta.url));
const JS=/\.m?js$/i;
const DML=/\b(INSERT\s+INTO|INSERT\s+OR\s+(?:IGNORE|REPLACE)\s+INTO|REPLACE\s+INTO|UPDATE|DELETE\s+FROM)\s+["'`]?([A-Za-z_][\w]*)/gi;
const IMPORT=/(?:\bimport\s+(?:[^'";]*?\s+from\s*)?|\bexport\s+[^'";]*?\s+from\s*|\bimport\s*\()(['"])(\.\.?\/[^'"]+)\1/g;
const normalize=p=>p.replaceAll('\\','/').replace(/^\.\//,'');
const resolveImport=(from,spec,files)=>{
  const base=posix.normalize(posix.join(posix.dirname(from),spec));
  const candidates=[base,base+'.js',base+'.mjs',posix.join(base,'index.js')];
  return candidates.find(x=>Object.hasOwn(files,x))||null;
};
const walk=(dir,root=dir,filter=JS)=>{
  const out=[];
  for(const ent of readdirSync(dir,{withFileTypes:true})){
    const p=join(dir,ent.name);
    if(ent.isDirectory())out.push(...walk(p,root,filter));
    else if(filter.test(ent.name))out.push(normalize(relative(root,p)));
  }
  return out;
};
const readTree=(dir)=>{
  const files={};
  for(const p of walk(dir))files['src/'+p]=readFileSync(join(dir,p),'utf8');
  return files;
};
const stripJsonc=s=>s.replace(/\/\*[\s\S]*?\*\//g,'').replace(/(^|[^:])\/\/.*$/gm,'$1').replace(/,\s*([}\]])/g,'$1');
function inventoryFromFiles({files={},config={},migrations={},roots=['src/index.js']}={}){
  const normalized={};
  for(const [p,s] of Object.entries(files))normalized[normalize(p)]=String(s);
  const reachable=new Set(), unresolvedImports=[], importEdges=[];
  const visit=(path)=>{
    if(reachable.has(path)||!Object.hasOwn(normalized,path))return;
    reachable.add(path);
    const src=normalized[path];
    for(const m of src.matchAll(IMPORT)){
      const spec=m[2],target=resolveImport(path,spec,normalized);
      if(target){importEdges.push({from:path,to:target});visit(target);}
      else unresolvedImports.push({from:path,specifier:spec});
    }
  };
  for(const root of roots)visit(normalize(root));
  const writers=[],dynamicSql=[];
  for(const [path,src] of Object.entries(normalized)){
    for(const m of src.matchAll(DML)){
      writers.push({file:path,action:m[1].replace(/\s+/g,' ').toUpperCase(),table:m[2].toLowerCase(),
        reachability:reachable.has(path)?'worker-reachable':'unreferenced-candidate'});
    }
    if(/\$\{/.test(src)&&/(?:\.prepare\s*\(|\.exec\s*\(|\bSELECT\b|\bINSERT\b|\bUPDATE\b|\bDELETE\b)/i.test(src))
      dynamicSql.push({file:path,reason:'template_interpolation_may_construct_sql'});
    if(/\.prepare\s*\(\s*[A-Za-z_$][\w$]*\s*\)/.test(src))
      dynamicSql.push({file:path,reason:'prepared_statement_from_variable'});
  }
  const schema={};
  for(const [path,sql] of Object.entries(migrations)){
    const family=path.startsWith('commercial/')?'separate-commercial-candidate':
      path.startsWith('staging/')||path.startsWith('evaluation/')?'isolated-candidate':'root-migrations-source-only';
    for(const m of sql.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["'`]?([\w]+)/gi)){
      const name=m[1].toLowerCase();(schema[name]??={table:name,definedIn:[],triggers:[],foreignKeys:[],migrationFamily:family}).definedIn.push(path);
    }
    for(const m of sql.matchAll(/CREATE\s+TRIGGER\s+(?:IF\s+NOT\s+EXISTS\s+)?["'`]?([\w]+)[\s\S]*?\bON\s+["'`]?([\w]+)/gi)){
      const table=m[2].toLowerCase();(schema[table]??={table,definedIn:[],triggers:[],foreignKeys:[],migrationFamily:family}).triggers.push({name:m[1],migration:path});
    }
    for(const m of sql.matchAll(/REFERENCES\s+["'`]?([\w]+)/gi)){
      // FK edges are attributed to the closest preceding CREATE TABLE block.
      const prefix=sql.slice(0,m.index),blocks=[...prefix.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["'`]?([\w]+)/gi)];
      const table=blocks.at(-1)?.[1]?.toLowerCase();
      if(table){(schema[table]??={table,definedIn:[],triggers:[],foreignKeys:[],migrationFamily:family}).foreignKeys.push(m[1].toLowerCase());}
    }
  }
  const configText=JSON.stringify(config);
  const d1Bindings=(config.d1_databases||[]).map(x=>({binding:x.binding,database_name:x.database_name,migrations_dir:x.migrations_dir||null}));
  const serviceBindings=(config.services||[]).map(x=>({binding:x.binding,service:x.service}));
  const crons=config.triggers?.crons||[];
  const flags=[...new Set(Object.values(normalized).flatMap(s=>[...s.matchAll(/\b[A-Z][A-Z0-9_]*(?:_ENABLED|_MODE|_ACTIVE|_READY|_TICK_ENABLED)\b/g)].map(m=>m[0]))].sort();
  const schedulerEntrypoints=Object.entries(normalized).filter(([p,s])=>/export\s+(?:async\s+)?function\s+scheduled|scheduled\s*\(/.test(s)).map(([path])=>path);
  const cronOverlap=crons.length>0&&schedulerEntrypoints.length>1;
  return {
    generatedAt:null,sourceOnly:true,deploymentStatus:'unverified',
    roots:roots.map(normalize),reachableFiles:[...reachable].sort(),
    candidateFiles:Object.keys(normalized).filter(p=>!reachable.has(p)).sort(),
    importEdges,unresolvedImports,writers,dynamicSql,
    schema:Object.values(schema).sort((a,b)=>a.table.localeCompare(b.table)),
    bindings:{d1:d1Bindings,services:serviceBindings},
    configuredCrons:crons,featureFlagReferences:flags,
    schedulerEntrypoints,possibleCronCollision:cronOverlap,
    coverageGaps:[
      ...(unresolvedImports.length?['unresolved_relative_imports']:[]),
      ...(dynamicSql.length?['dynamic_sql_requires_manual_review']:[]),
      'runtime_flags_and_secret_bindings_not_resolved',
      'deployed_worker_cron_and_environment_not_verified',
      'live_d1_schema_and_trigger_state_not_verified',
      'nonliteral_sql_and_indirect_storage_access_may_be_missed'
    ]
  };
}
export {inventoryFromFiles};
export function buildCanonicalPersistenceInventory(){
  const src=readTree(join(ROOT,'src')),files={...src};
  const config=JSON.parse(stripJsonc(readFileSync(join(ROOT,'wrangler.jsonc'),'utf8')));
  const migrationFiles=[];
  for(const dir of ['migrations','commercial/billing/migrations','staging','evaluation']){
    const full=join(ROOT,dir);
    try{for(const p of walk(full))if(/\.sql$/i.test(p))migrationFiles.push(normalize(dir+'/'+p));}catch{}
  }
  const migrations={};
  for(const p of migrationFiles)migrations[p]=readFileSync(join(ROOT,p),'utf8');
  return inventoryFromFiles({files,config,migrations});
}
if(process.argv[1]&&fileURLToPath(import.meta.url)===process.argv[1]){
  process.stdout.write(JSON.stringify(buildCanonicalPersistenceInventory(),null,2)+'\n');
}
