// Local-only additive schema rehearsal. Never targets or mutates remote D1.
import {createHash} from 'node:crypto';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
const root=new URL('../',import.meta.url);
const baseline=['migrations/0001_auth_and_chat.sql',...['core-workspace-schema.sql','core-task-journal.sql','core-artifact-handoff.sql','core-research-evidence.sql','core-chat-research.sql','core-automation-schedule.sql','core-automation-consent.sql'].map(n=>'evaluation/'+n)];
const sources=['evaluation/core-studio-reports.sql'];
const name='0033_core_studio_reports.sql';
const sha=sql=>createHash('sha256').update(sql).digest('hex');
const load=paths=>paths.map(path=>({path,sql:readFileSync(new URL(path,root),'utf8')}));
const metadata=({path,sql})=>({path,sha256:sha(sql)});
export function loadCoreStudioReportStagingMigration(){
 const files=load(sources),sql=files.map(f=>'-- '+f.path+'\n'+f.sql.trimEnd()).join('\n\n')+'\n';
 return {sql,name,sha256:sha(sql),sources:files.map(metadata)};
}
export function prepareCoreStudioReportStagingPackage(output=fileURLToPath(new URL('.wrangler/',root))){
 const base=load(baseline),candidate=loadCoreStudioReportStagingMigration();
 mkdirSync(output,{recursive:true,mode:0o700});
 const directory=mkdtempSync(join(resolve(output),'core-studio-report-local-'));
 for(const section of ['baseline','candidate'])mkdirSync(join(directory,section));
 // The baseline is deliberately a dependency-schema fixture, not a full staging ledger.
 const baseSql=base.map(f=>'-- '+f.path+'\n'+f.sql.trimEnd()).join('\n\n')+'\n';
 writeFileSync(join(directory,'baseline','0001_core_fixture.sql'),baseSql);
 writeFileSync(join(directory,'candidate',candidate.name),candidate.sql);
 for(const migrations_dir of ['baseline','candidate'])writeFileSync(join(directory,'wrangler.'+migrations_dir+'.jsonc'),JSON.stringify({name:'bor-core-studio-report-local',compatibility_date:'2026-10-28',d1_databases:[{binding:'DB',database_name:'bor-core-studio-report-local',database_id:'00000000-0000-4000-8000-000000000093',migrations_dir}]},null,2)+'\n');
 const manifest={scope:'local-dependency-schema-fixture',baseline:{name:'0001_core_fixture.sql',sha256:sha(baseSql),sources:base.map(metadata)},candidate:{name:candidate.name,sha256:candidate.sha256,sources:candidate.sources}};
 writeFileSync(join(directory,'manifest.json'),JSON.stringify(manifest,null,2)+'\n');
 return {directory,manifest};
}
if(process.argv[1]&&fileURLToPath(import.meta.url)===resolve(process.argv[1]))console.log(prepareCoreStudioReportStagingPackage().directory);
