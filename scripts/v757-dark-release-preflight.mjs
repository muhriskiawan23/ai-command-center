// Offline-only release plan for the exact live v757 baseline.
// Does not upload, promote, migrate, bind commercial D1, or activate paid features.
// Private plaintext settings are never written to a file or returned.
import { assertRoutineBindingParity } from './routine-release-binding-parity.mjs';
const BASE='32cc771f-3e48-48bf-8eb5-228ee4952631';
const EXPECTED_SECRETS=Object.freeze('BOR_ACCOUNT_RECOVERY_KEY BOR_GUEST_SESSION_SECRET BOR_IMAGE_OPENAI_API_KEY BOR_OPENAI_AGENTS_API_KEY BOR_TEXT_BACKUP_API_KEY BOR_VOICE_OPENAI_API_KEY BOR_WEB_SEARCH_OPENAI_KEY EGRESS_PROXY_TOKEN EXA_API_KEY GITHUB_APP_CLIENT_ID GITHUB_APP_CLIENT_SECRET GITHUB_APP_REDIRECT_URI GITHUB_TOKEN_ENCRYPTION_KEY GOOGLE_CLIENT_ID TAVILY_API_KEY TELEGRAM_BOT_TOKEN TELEGRAM_WEBHOOK_SECRET'.split(' '));
const EXPECTED_VARS=Object.freeze('BOR_ACCOUNT_RECOVERY_ENABLED BOR_CORE_CLEANUP_SCHEMA_READY BOR_CORE_RELEASE_CONFIG BOR_EXA_SEARCH_ENABLED BOR_FEEDBACK_REPORT_OWNER_ID BOR_FREE_FEATURE_ISOLATION BOR_FREE_QUOTA_PROFILE BOR_GITHUB_CHAT_TOOLS_ENABLED BOR_GPT_OSS_DAILY_USD_LIMIT BOR_GPT_OSS_ENABLED BOR_IMAGES_ENABLED BOR_LUNA_BROWSER_STREAM_ENABLED BOR_LUNA_PROVIDER_STREAM_ENABLED BOR_PLUGIN_TOOL_DAILY_USD_LIMIT BOR_SEPARATE_ATTACHMENT_QUOTA BOR_SEPARATE_MULTI_AGENT_QUOTA BOR_SEPARATE_WEB_SEARCH_QUOTA BOR_SIGNED_GUEST_ENABLED BOR_TEXT_AI_DAILY_USD_LIMIT BOR_TEXT_BACKUP_DAILY_USD_LIMIT BOR_TEXT_BACKUP_ENABLED BOR_TEXT_LUNA_PRIMARY BOR_TIERED_SEARCH_ENABLED BOR_VISION_ENABLED BOR_VOICE_ENABLED BOR_WEB_SEARCH_GOOGLE_ELIGIBILITY_APPROVED BOR_WEB_SEARCH_KILL_SWITCH BOR_WEB_SEARCH_MODE BOR_WEB_SEARCH_OPENAI_CALL_MICRO_USD BOR_WEB_SEARCH_OPENAI_MODEL BOR_WEB_SEARCH_PILOT_USER_IDS SEARCH_DAILY_ATTEMPT_LIMIT_EXA SEARCH_DAILY_ATTEMPT_LIMIT_TAVILY SEARCH_PROVIDER SEARCH_SHARED_BUDGET_ENABLED TAVILY_EXTRACT_DAILY_URL_LIMIT URL_READER_ENABLED URL_READER_PROVIDER'.split(' '));
const EXPECTED_INFRA=Object.freeze(['AI:ai','ASSETS:assets','BOR_VOICE_STATUS:service','CHAT_LIMITER:ratelimit','DB:d1','IMAGE_FILES:r2_bucket','IMAGE_QUEUE:queue']);
const same=(a,b)=>JSON.stringify([...a].sort())===JSON.stringify([...b].sort());
export function prepareV757DarkRelease({deployment,version}={}){
 const fail=()=>{throw Error('v757 dark release baseline mismatch');};
 const traffic=deployment?.versions;
 if(!Array.isArray(traffic)||traffic.length!==1||traffic[0].percentage!==100||traffic[0].version_id!==BASE||version?.id!==BASE||version.number!==757)fail();
 const bindings=version.resources?.bindings;
 if(!Array.isArray(bindings)||bindings.length!==62||new Set(bindings.map(b=>b.name)).size!==62)fail();
 const secrets=bindings.filter(b=>b.type==='secret_text').map(b=>b.name);
 const vars=bindings.filter(b=>b.type==='plain_text');
 const infra=bindings.filter(b=>!['secret_text','plain_text'].includes(b.type)).map(b=>b.name+':'+b.type);
 if(!same(secrets,EXPECTED_SECRETS)||!same(vars.map(b=>b.name),EXPECTED_VARS)||!same(infra,EXPECTED_INFRA)||vars.some(b=>typeof b.text!=='string'))fail();
 const by=Object.fromEntries(bindings.map(b=>[b.name,b]));
 if(by.BOR_IMAGES_ENABLED.text!=='false'||by.BOR_VOICE_ENABLED.text!=='false'||by.BOR_FREE_QUOTA_PROFILE.text!=='free-quota-v1'||by.BOR_CORE_CLEANUP_SCHEMA_READY.text!=='memory-studio-v1')fail();
 const db=by.DB,rate=by.CHAT_LIMITER,svc=by.BOR_VOICE_STATUS;
 if(db.database_id!=='d71231a9-9a04-471c-b904-d1bc843940aa'||db.id!==db.database_id||rate.namespace_id!=='947231001'||rate.simple?.limit!==20||rate.simple?.period!==60||svc.service!=='bor-ai-voice-staging'||svc.environment!=='production'||by.IMAGE_FILES.bucket_name!=='bor-ai-images'||by.IMAGE_QUEUE.queue_name!=='bor-ai-image-jobs')fail();
 const rt=version.resources.script_runtime;
 if(rt?.compatibility_date!=='2026-10-28'||!same(rt.compatibility_flags??[],['enable_request_signal','fetch_redirect_error'])||rt.usage_model!=='standard'||rt.assets?.html_handling!=='auto-trailing-slash'||rt.assets?.not_found_handling!=='none'||!same(rt.assets?.raw_run_worker_first??[],['/','/index.html'])||rt.assets?.serve_directly!==true||rt.assets?.base_path!=='/')fail();
 return {sourceVersion:BASE,bindings:bindings.map(b=>({name:b.name,type:'inherit'})),compatibility_date:rt.compatibility_date,compatibility_flags:[...rt.compatibility_flags],usage_model:rt.usage_model,assetsConfig:{html_handling:rt.assets.html_handling,not_found_handling:rt.assets.not_found_handling,run_worker_first:[...rt.assets.raw_run_worker_first]},bindingCount:62,countedVariables:55,remainingVariables:9,authorized:false};
}
export function verifyV757DarkCandidate(active,candidate){
 const parity=assertRoutineBindingParity(active,candidate);
 if(parity.bindingCount!==62||JSON.stringify(active.resources.script_runtime)!==JSON.stringify(candidate.resources.script_runtime))throw Error('v757 dark candidate parity failed');
 return {...parity,authorized:false};
}

// Report only fixed categories and numeric provider error codes. Never print child output,
// live binding values, command arguments, paths, API credentials, or Wrangler debug logs.
export function classifyDarkUploadFailure(result={}){
 const message=[result.stdout,result.stderr].filter(v=>typeof v==='string').join('\n').slice(-262144).replace(/\x1b\[[0-9;]*m/g,'');
 const categories=[];
 const checks=[
  ['unsupported_cli_argument',/unknown arguments?|unknown option|unrecognized option/i],
  ['strict_config_difference',/destructive (?:change|configuration)|strict mode|strict-mode|configuration mismatch|differs from the remote configuration|aborting the upload operation because of conflicts|aborting the deployment because of conflicts/i],
  ['remote_metadata_read',/unable to fetch bindings, routes, or services metadata|failed to fetch (?:worker|script|service|route|domain) (?:settings|metadata|bindings)/i],
  ['cloudflare_api_failure',/a request to the Cloudflare API[^\n]*failed|incompletebody|worker validation failed/i],
  ['cloudflare_permission',/authentication error|not authorized|unauthorized|permission denied|forbidden|HTTP 403|HTTP 401/i],
  ['asset_upload',/assets? (?:upload|manifest|session)|uploading assets/i],
  ['binding_validation',/binding[s]?.{0,100}(?:invalid|missing|not found|required|limit)|(?:invalid|missing|unknown).{0,100}binding/i],
  ['secret_requirement',/required secrets?|secrets? (?:are|is) missing|secrets? not found/i],
  ['migration_gate',/durable object migration|pending migration/i],
  ['quota_or_capacity',/quota exceeded|limit exceeded|too many|maximum number/i],
  ['network_or_registry',/ENOTFOUND|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ECONNREFUSED|EPIPE|fetch failed|npm error code E/i],
  ['config_validation',/processing wrangler configuration|invalid configuration|configuration file.{0,100}error/i],
 ];
 for(const [label,pattern] of checks)if(pattern.test(message))categories.push(label);
 // Distinguish the specific upstream confirmation gate without returning any text.
 const strictReasons=[];
 if(/local configuration being used[\s\S]{0,400}differs from the remote configuration|local configuration differs from the remote configuration/i.test(message))strictReasons.push('dashboard_config_diff');
 if(/last updated via the script API/i.test(message))strictReasons.push('script_api_origin');
 if(/conflict[s]? with (?:an )?existing remote secret/i.test(message))strictReasons.push('secret_name_conflict');
 if(/workflow[s]?.{0,100}conflict|conflict[s]?.{0,100}workflow/i.test(message))strictReasons.push('workflow_conflict');
 // json-diff's formatted field lines are scanned only inside the dashboard warning.
 // Fixed labels only, including when a value resembles an arbitrary field name.
 const fields=['workers_dev','preview_urls','compatibility_date','compatibility_flags','placement','limits','observability','tail_consumers','d1_databases','database_name','database_id','migrations_dir','migrations_table','services','r2_buckets','queues','ratelimits','assets','ai','vars','routes','triggers'];
 const start=message.indexOf('differs from the remote configuration of your Worker');
 const end=message.indexOf('Uploading the Worker will override',start);
 const diff=start>=0&&end>start?message.slice(start,end):'';
 const strictDiffFields=fields.filter(field=>new RegExp('(?:^|\\n)[\\s+\\-]*"?'+field+'"?\\s*:', 'm').test(diff));
 const codes=[...new Set([...message.matchAll(/\b(?:code|error code)\s*[:=]\s*["']?(\d{4,6})\b/gi)].map(m=>Number(m[1])))].slice(0,8);
 return {exitCode:Number.isInteger(result.status)?result.status:null,processSignal:['SIGTERM','SIGKILL','SIGINT'].includes(result.signal)?result.signal:null,spawnFailure:!!result.error,categories:categories.length?categories:['unclassified'],providerCodes:codes,strictReasons,strictDiffFields};
}
