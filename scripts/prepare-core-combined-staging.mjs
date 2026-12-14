// Offline packaging only. No Wrangler process, credentials or network calls.
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = new URL('../', import.meta.url);
const candidateNames = ['0031_core_research_studio.sql','0032_core_automations.sql','0033_core_studio_reports.sql'];
const baselineNames = ['0001_auth_and_chat.sql','0002_daily_usage.sql','0003_user_memory.sql','0004_conversation_pinning.sql','0005_conversation_archive.sql','0006_chat_request_idempotency.sql','0007_answer_feedback.sql','0008_message_link_sources.sql','0009_public_api_keys.sql','0010_github_connections.sql','0011_search_provider_usage.sql','0012_image_jobs.sql','0016_image_chat_history.sql','0017_web_search_v2_usage.sql','0018_web_search_v2_user_usage.sql','0019_account_recovery_codes.sql'];
const hash = value => createHash('sha256').update(value).digest('hex');
const localId = '00000000-0000-4000-8000-000000000094';
export function assembleCoreRehearsal({baseline,candidates},output) {
  if (!Array.isArray(baseline)||!Array.isArray(candidates)||baseline.length!==baselineNames.length||candidates.length!==candidateNames.length) throw Error('invalid_migration_chain');
  for (const [items,names] of [[baseline,baselineNames],[candidates,candidateNames]]) {
    for (let i=0;i<names.length;i++) {
      const item=items[i];
      if (!item||item.name!==names[i]||typeof item.sql!=='string'||!item.sql.trim()||item.sha256!==hash(item.sql)) throw Error('invalid_migration_chain');
    }
  }
  mkdirSync(output,{recursive:true,mode:0o700});
  const directory=mkdtempSync(join(resolve(output),'core-combined-local-'));
  try {
    mkdirSync(join(directory,'migrations'));
    for(const item of [...baseline,...candidates])writeFileSync(join(directory,'migrations',item.name),item.sql,{flag:'wx'});
    const manifest={scope:'local-staging-ledger-fixture-20261204',remoteApproved:false,baseline:baseline.map(({name,sha256})=>({name,sha256})),candidates:candidates.map(({name,sha256})=>({name,sha256}))};
    const config={name:'bor-core-combined-local',compatibility_date:'2026-10-28',d1_databases:[{binding:'DB',database_name:'bor-core-combined-local',database_id:localId,migrations_dir:'migrations'}]};
    writeFileSync(join(directory,'wrangler.jsonc'),JSON.stringify(config,null,2)+'\n',{flag:'wx'});
    writeFileSync(join(directory,'manifest.json'),JSON.stringify(manifest,null,2)+'\n',{flag:'wx'});
    return {directory,manifest};
  } catch(error) {rmSync(directory,{recursive:true,force:true});throw error;}
}
export async function prepareCoreCombinedStagingPackage(output=fileURLToPath(new URL('.wrangler/',root))) {
  const {prepareCoreResearchStagingPackage}=await import('./prepare-core-research-staging.mjs');
  const {loadCoreAutomationStagingMigration}=await import('./prepare-core-automation-staging.mjs');
  const {loadCoreStudioReportStagingMigration}=await import('./prepare-core-studio-report-staging.mjs');
  mkdirSync(output,{recursive:true,mode:0o700});
  const temporary=mkdtempSync(join(resolve(output),'core-combined-input-'));
  try {
    const research=prepareCoreResearchStagingPackage(temporary);
    const read=(section,entry)=>({...entry,sql:readFileSync(join(research.directory,section,entry.name),'utf8')});
    const baseline=research.manifest.baseline.map(entry=>read('baseline',entry));
    const candidates=[read('candidate',research.manifest.candidate),loadCoreAutomationStagingMigration(),loadCoreStudioReportStagingMigration()];
    return assembleCoreRehearsal({baseline,candidates},output);
  } finally {rmSync(temporary,{recursive:true,force:true});}
}
if(process.argv[1]&&fileURLToPath(import.meta.url)===resolve(process.argv[1]))console.log((await prepareCoreCombinedStagingPackage()).directory);
