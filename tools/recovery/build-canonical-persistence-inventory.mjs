// READ-ONLY source inventory. No network, Cloudflare, D1, secrets, or customer data.
// Static-analysis evidence only; never proof of deployed configuration or live DB state.
import {readdirSync,readFileSync} from 'node:fs';
import {join,posix,relative} from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT=fileURLToPath(new URL('../../',import.meta.url));
const SOURCE=/\.(?:[cm]?js|jsx|ts|tsx)$/i;
const DML=/\b(INSERT\s+INTO|INSERT\s+OR\s+(?:IGNORE|REPLACE)\s+INTO|REPLACE\s+INTO|UPDATE|DELETE\s+FROM)\s+["'`]?([A-Za-z_][\w]*)/gi;
const normalize=p=>p.replaceAll('\\','/').replace(/^\.\//,'');
const lineAt=(source,index)=>source.slice(0,index).split('\n').length;
const maskSql=source=>source.replace(/--[^\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"|\`(?:\`\`|[^\`])*\`|\[(?:[^\]])*\]/g,m=>m.replace(/[^\n]/g,' '));
function extractTriggerBlocks(sql){
  const masked=maskSql(sql),blocks=[],ranges=[];
  const triggerRe=/\bCREATE\s+(?:TEMP(?:ORARY)?\s+)?TRIGGER\b/gi;
  for(const match of masked.matchAll(triggerRe)){
    const beginRe=/\bBEGIN\b/gi;beginRe.lastIndex=match.index;
    const begin=beginRe.exec(masked);
    if(!begin)continue;
    const tokenRe=/\b(BEGIN|CASE|END)\b/gi;tokenRe.lastIndex=begin.index;
    let blockDepth=0,caseDepth=0,endToken=null,token;
    while((token=tokenRe.exec(masked))){
      const word=token[1].toUpperCase();
      if(word==='BEGIN')blockDepth++;
      else if(word==='CASE')caseDepth++;
      else if(caseDepth>0)caseDepth--;
      else blockDepth--;
      if(blockDepth===0){endToken=token;break;}
    }
    if(!endToken)continue;
    let end=endToken.index+endToken[0].length;
    while(end<sql.length&&/\s/.test(sql[end]))end++;
    if(sql[end]===';')end++;
    ranges.push([match.index,end]);blocks.push(sql.slice(match.index,end));
  }
  let ordinary=sql;
  for(const [start,end] of ranges.reverse())ordinary=ordinary.slice(0,start)+ordinary.slice(start,end).replace(/[^\n]/g,' ')+ordinary.slice(end);
  return {blocks,ordinary,unclosed:(masked.match(triggerRe)||[]).length-blocks.length};
}
const resolveImport=(from,spec,files)=>{
  if(!spec.startsWith('./')&&!spec.startsWith('../'))return null;
  const base=posix.normalize(posix.join(posix.dirname(from),spec));
  const candidates=[base,base+'.js',base+'.mjs',base+'.cjs',base+'.ts',base+'.tsx',base+'.jsx',posix.join(base,'index.js'),posix.join(base,'index.ts')];
  return candidates.find(x=>Object.hasOwn(files,x))||null;
};
const walk=(dir,root=dir,filter=SOURCE)=>{
  const out=[];
  for(const ent of readdirSync(dir,{withFileTypes:true})){
    const p=join(dir,ent.name);
    if(ent.isDirectory()&&!['.git','node_modules','.wrangler','coverage','dist'].includes(ent.name))out.push(...walk(p,root,filter));
    else if(filter.test(ent.name))out.push(normalize(relative(root,p)));
  }
  return out;
};
const readTree=(dir,root=dir)=>{
  const files={};
  for(const p of walk(dir,root))files[normalize(p)]=readFileSync(join(root,p),'utf8');
  return files;
};
const stripJsonc=s=>s.replace(/\/\*[\s\S]*?\*\//g,'').replace(/(^|[^:])\/\/.*$/gm,'$1').replace(/,\s*([}\]])/g,'$1');

function inventoryFromFiles({files={},config={},migrations={},roots=['src/index.js'],candidateRoots=[],isolatedRoots=[],workerConfigs=[],sharedD1DatabaseConfigs=[]}={}){
  const normalized={};
  for(const [p,s] of Object.entries(files))normalized[normalize(p)]=String(s);
  const rootSpecs=[
    ...roots.map(path=>({path:normalize(path),kind:'configured-source-root'})),
    ...candidateRoots.map(path=>({path:normalize(path),kind:'candidate-source-root'})),
    ...isolatedRoots.map(path=>({path:normalize(path),kind:'isolated-config-source-root'}))
  ];
  const rootReachability={},unresolvedImports=[],importEdges=[],unsupportedImports=[];
  for(const root of rootSpecs){
    const reachable=new Set(),seen=new Set();
    const visit=path=>{
      if(seen.has(path)||!Object.hasOwn(normalized,path))return;
      seen.add(path);reachable.add(path);
      const src=normalized[path];
      const patterns=[
        {kind:'static-import-or-export',re:/(?:\bimport\s+(?:[^'"\n;]*?\s+from\s*)?|\bexport\s+[^'"\n;]*?\s+from\s*)(['"])([^'"]+)\1|\bimport\s*\(\s*(['"])([^'"]+)\3\s*\)/g},
        {kind:'require',re:/\b(?:module\s*\.\s*)?require\s*\(\s*(['"])([^'"]+)\1\s*\)/g}
      ];
      for(const {kind,re} of patterns)for(const m of src.matchAll(re)){
        const spec=m[2]||m[4],target=resolveImport(path,spec,normalized);
        if(target){importEdges.push({root:root.path,from:path,to:target,kind});visit(target);}
        else if(spec.startsWith('./')||spec.startsWith('../'))unresolvedImports.push({root:root.path,from:path,specifier:spec,kind,reason:'relative_target_not_found'});
        else unsupportedImports.push({root:root.path,from:path,specifier:spec,kind,reason:'bare_or_alias_import_not_resolved'});
      }
      const dynamicPatterns=[/\bimport\s*\((?!\s*['"])[^)]*\)/g,/\b(?:module\s*\.\s*)?require\s*\((?!\s*['"])[^)]*\)/g];
      for(const re of dynamicPatterns)for(const m of src.matchAll(re))
        unsupportedImports.push({root:root.path,from:path,kind:'nonliteral-import',line:lineAt(src,m.index),reason:'nonliteral_import_not_resolved'});
    };
    if(Object.hasOwn(normalized,root.path))visit(root.path);
    else unresolvedImports.push({root:root.path,from:null,specifier:root.path,kind:root.kind,reason:'root_file_not_found'});
    rootReachability[root.path]={kind:root.kind,files:[...reachable].sort()};
  }

  const configuredReachable=new Set(rootSpecs.filter(x=>x.kind==='configured-source-root').flatMap(x=>rootReachability[x.path]?.files||[]));
  const candidateReachable=new Set(rootSpecs.filter(x=>x.kind==='candidate-source-root').flatMap(x=>rootReachability[x.path]?.files||[]));
  const isolatedReachable=new Set(rootSpecs.filter(x=>x.kind==='isolated-config-source-root').flatMap(x=>rootReachability[x.path]?.files||[]));
  const writers=[],dynamicSql=[];
  for(const [path,src] of Object.entries(normalized)){
    for(const m of src.matchAll(DML)){
      const inConfigured=configuredReachable.has(path),inCandidate=candidateReachable.has(path),inIsolated=isolatedReachable.has(path);
      writers.push({file:path,line:lineAt(src,m.index),action:m[1].replace(/\s+/g,' ').toUpperCase(),table:m[2].toLowerCase(),
        reachability:inConfigured?'configured-root-reachable':inIsolated?'isolated-config-root-reachable':inCandidate?'candidate-root-reachable':'unreferenced-candidate',
        confidence:'heuristic',evidence:'lexical DML token; review SQL callsite and surrounding control flow'});
    }
    if(/\$\{/.test(src)&&/(?:\.prepare\s*\(|\.exec\s*\(|\bSELECT\b|\bINSERT\b|\bUPDATE\b|\bDELETE\b)/i.test(src))
      dynamicSql.push({file:path,reason:'template_interpolation_may_construct_sql'});
    if(/\.prepare\s*\(\s*[A-Za-z_$][\w$]*\s*\)/.test(src))
      dynamicSql.push({file:path,reason:'prepared_statement_from_variable'});
  }

  const schema={},schemaFeatures=[],migrationGaps=[];
  for(const [path,sql] of Object.entries(migrations)){
    const family=path.startsWith('commercial/')?'separate-commercial-candidate':
      path.startsWith('staging/')||path.startsWith('evaluation/')||path.startsWith('sandbox/')?'isolated-candidate':'root-migrations-source-only';
    const extracted=extractTriggerBlocks(sql);
    if(extracted.unclosed>0)migrationGaps.push({file:path,reason:'trigger_block_unbalanced_or_unparsed',count:extracted.unclosed});
    const statements=extracted.ordinary.split(';');
    for(const statement of statements){
      const tableMatch=statement.match(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["'`]?([\w]+)/i);
      if(tableMatch){
        const name=tableMatch[1].toLowerCase();
        const entry=schema[name]??={table:name,definedIn:[],triggers:[],foreignKeys:[],migrationFamily:family};
        entry.definedIn.push(path);
        for(const fk of statement.matchAll(/REFERENCES\s+["'`]?([\w]+)/gi))entry.foreignKeys.push(fk[1].toLowerCase());
      }
      for(const [kind,re] of [
        ['index',/CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?["'`]?([\w]+)/i],
        ['view',/CREATE\s+(?:TEMP\s+)?VIEW\s+(?:IF\s+NOT\s+EXISTS\s+)?["'`]?([\w]+)/i],
        ['alter-table',/ALTER\s+TABLE\s+["'`]?([\w]+)/i]
      ]){
        const m=statement.match(re);
        if(m)schemaFeatures.push({kind,name:m[1].toLowerCase(),migration:path,family,confidence:'heuristic'});
      }
    }
    for(const block of extracted.blocks){
      const trigger=block.match(/CREATE\s+(?:TEMP(?:ORARY)?\s+)?TRIGGER\s+(?:IF\s+NOT\s+EXISTS\s+)?["'`]?([\w]+)[\s\S]*?\bON\s+["'`]?([\w]+)/i);
      if(!trigger){migrationGaps.push({file:path,reason:'trigger_header_not_parsed'});continue;}
      const table=trigger[2].toLowerCase();
      (schema[table]??={table,definedIn:[],triggers:[],foreignKeys:[],migrationFamily:family}).triggers.push({
        name:trigger[1],migration:path,
        sideEffects:[...block.matchAll(DML)].map(m=>({action:m[1].replace(/\s+/g,' ').toUpperCase(),table:m[2].toLowerCase()}))
      });
    }
    if(/\\b(?:DROP|RENAME|CREATE\\s+VIRTUAL\\s+TABLE)\\b/i.test(sql))migrationGaps.push({file:path,reason:'complex_or_destructive_ddl_requires_manual_review'});
  }

  const d1Bindings=(config.d1_databases||[]).map(x=>({binding:x.binding,database_name:x.database_name,migrations_dir:x.migrations_dir||null}));
  const serviceBindings=(config.services||[]).map(x=>({binding:x.binding,service:x.service}));
  const crons=config.triggers?.crons||[];
  const flags=[...new Set(Object.values(normalized).flatMap(s=>[...s.matchAll(/\b[A-Z][A-Z0-9_]*(?:_ENABLED|_MODE|_ACTIVE|_READY|_TICK_ENABLED)\b/g)].map(m=>m[0])))].sort();
  const schedulerEntrypoints=Object.entries(normalized).filter(([p,s])=>/export\s+(?:async\s+)?function\s+scheduled|scheduled\s*\(/.test(s)).map(([path])=>path);
  const schedulerWarnings=schedulerEntrypoints.filter(path=>candidateReachable.has(path)||isolatedReachable.has(path)).map(path=>{
    const matchingConfigs=workerConfigs.filter(worker=>worker.main===path);
    return {
      kind:'candidate-or-isolated-scheduler-needs-deployment-and-cron-exclusion-review',file:path,
      rootKinds:rootSpecs.filter(root=>rootReachability[root.path]?.files.includes(path)).map(root=>root.kind),
      configPaths:matchingConfigs.map(worker=>worker.configPath),
      configuredCrons:matchingConfigs.flatMap(worker=>worker.crons),confidence:'manual-review-required',
      evidence:'candidate or isolated source exports/references scheduled(); checked-in config alone cannot prove deployed cron registration'
    };
  });
  const coverageGaps=[
    ...(unresolvedImports.length?['unresolved_relative_imports']:[]),
    ...(unsupportedImports.length?['bare_alias_or_nonliteral_imports_not_resolved']:[]),
    ...(dynamicSql.length?['dynamic_sql_requires_manual_review']:[]),
    'source_extensions_outside_js_mjs_cjs_jsx_ts_tsx_not_scanned',
    'lexical_dml_may_include_comments_strings_fixtures_or_dead_code',
    'sql_parser_is_heuristic_and_does_not_prove_full_trigger_or_fk_semantics',
    'runtime_flags_and_secret_bindings_not_resolved',
    'deployed_worker_cron_and_environment_not_verified',
    'live_d1_schema_and_trigger_state_not_verified',
    'nonliteral_sql_and_indirect_storage_access_may_be_missed'
  ];
  const migrationSourceSummary=Object.entries(migrations).reduce((acc,[path])=>{
    const family=path.startsWith('commercial/')?'separate-commercial-candidate':
      path.startsWith('staging/')||path.startsWith('evaluation/')||path.startsWith('sandbox/')?'isolated-candidate':'root-migrations-source-only';
    acc[family]=(acc[family]||0)+1;return acc;
  },{});
  return {
    generatedAt:null,sourceOnly:true,deploymentStatus:'unverified',
    roots:rootSpecs,rootReachability,reachableFiles:[...configuredReachable].sort(),
    candidateReachableFiles:[...candidateReachable].sort(),isolatedReachableFiles:[...isolatedReachable].sort(),workerConfigs,sharedD1DatabaseConfigs,
    candidateFiles:Object.keys(normalized).filter(p=>!configuredReachable.has(p)&&!candidateReachable.has(p)&&!isolatedReachable.has(p)).sort(),
    importEdges,unresolvedImports,unsupportedImports,writers,dynamicSql,
    schema:Object.values(schema).sort((a,b)=>a.table.localeCompare(b.table)),schemaFeatures,migrationGaps,migrationSourceSummary,
    bindings:{d1:d1Bindings,services:serviceBindings},configuredCrons:crons,
    featureFlagReferences:flags,schedulerEntrypoints,schedulerWarnings,coverageGaps
  };
}
export {inventoryFromFiles};
export function buildCanonicalPersistenceInventory(){
  const files=readTree(ROOT,ROOT);
  const configPaths=[
    'wrangler.jsonc',
    'wrangler.dana-notify-qa.jsonc',
    'wrangler.dana-sandbox.jsonc',
    'wrangler.dana-uat-qa.jsonc',
    'tools/egress-proxy/containers/wrangler.local.jsonc'
  ];
  const workerConfigs=[],roots=[],isolatedRoots=[];
  let config={};
  for(const configPath of configPaths){
    const full=join(ROOT,configPath);
    let parsed;
    try{parsed=JSON.parse(stripJsonc(readFileSync(full,'utf8')));}catch{continue;}
    const main=typeof parsed.main==='string'?normalize(posix.join(posix.dirname(configPath),parsed.main)):null;
    if(configPath==='wrangler.jsonc'){config=parsed;if(main)roots.push(main);}
    else if(main)isolatedRoots.push(main);
    workerConfigs.push({
      configPath,name:parsed.name||null,main,
      classification:configPath==='wrangler.jsonc'?'primary-configured-worker':'isolated-configured-worker',
      d1Bindings:(parsed.d1_databases||[]).map(x=>({binding:x.binding,database_name:x.database_name,database_id:x.database_id||null,migrations_dir:x.migrations_dir||null})),
      crons:parsed.triggers?.crons||[]
    });
  }
  const d1Groups=new Map();
  for(const worker of workerConfigs)for(const binding of worker.d1Bindings){
    const key=binding.database_id||binding.database_name||binding.binding;
    const group=d1Groups.get(key)||{databaseName:binding.database_name||null,configs:[]};
    group.configs.push({configPath:worker.configPath,binding:binding.binding,migrationsDir:binding.migrations_dir});
    d1Groups.set(key,group);
  }
  const sharedD1DatabaseConfigs=[...d1Groups.values()].filter(group=>group.configs.length>1);
  const migrationFiles=[];
  for(const dir of ['migrations','commercial/billing/migrations','staging','evaluation','sandbox']){
    const full=join(ROOT,dir);
    try{for(const p of walk(full,full,/\.sql$/i))migrationFiles.push(normalize(dir+'/'+p));}catch{}
  }
  const migrations={};
  for(const p of migrationFiles)migrations[p]=readFileSync(join(ROOT,p),'utf8');
  return inventoryFromFiles({
    files,config,migrations,roots,
    candidateRoots:[
      'src/core/automation/review-scheduler-worker.js',
      'hosted-qa-phase-worker.mjs','hosted-qa-private-worker.mjs',
      'hosted-qa-provider-worker.mjs','hosted-qa-worker.mjs','hosted-qa-workspace-worker.mjs'
    ],
    isolatedRoots,workerConfigs,sharedD1DatabaseConfigs
  });
}
if(process.argv[1]&&fileURLToPath(import.meta.url)===process.argv[1])
  process.stdout.write(JSON.stringify(buildCanonicalPersistenceInventory(),null,2)+'\n');
