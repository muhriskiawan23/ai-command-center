// Review-only RC715 preflight. No network, upload, activation, or CLI side effects.
import {prepareV3ProductionReleaseConfig,REQUIRED_ACTIVE_VARS} from './prepare-v3-production-release.mjs';
import {assertRoutineBindingParity} from './routine-release-binding-parity.mjs';
export const RC715_ACTIVE_VERSION='9c27dc2f-5694-4831-9e15-4862fdbf80c2';
export const RC715_EXTRA_VARS=Object.freeze([
 'BOR_EXA_SEARCH_ENABLED','BOR_FILE_DAILY_LIMIT_USER','BOR_FREE_FEATURE_ISOLATION',
 'BOR_GUEST_NETWORK_DAILY_SESSIONS','BOR_GUEST_NETWORK_DAILY_UNITS',
 'BOR_LUNA_BROWSER_STREAM_ENABLED','BOR_LUNA_PROVIDER_STREAM_ENABLED','BOR_MULTI_AGENT_DAILY_LIMIT_USER',
 'BOR_SEARCH_TURN_DAILY_LIMIT_GUEST','BOR_SEARCH_TURN_DAILY_LIMIT_USER',
 'BOR_SEPARATE_ATTACHMENT_QUOTA','BOR_SEPARATE_MULTI_AGENT_QUOTA','BOR_SEPARATE_WEB_SEARCH_QUOTA',
 'BOR_SIGNED_GUEST_ENABLED','BOR_TIERED_SEARCH_ENABLED','SEARCH_DAILY_ATTEMPT_LIMIT_EXA'
]);
export function prepareRc715ActiveReleaseConfig(source,active){
 const fail=()=>{throw Error('RC715 active release preflight rejected')};
 const config=prepareV3ProductionReleaseConfig(source);
 const versions=active?.deployment?.versions;
 if(!Array.isArray(versions)||versions.length!==1||versions[0]?.percentage!==100||versions[0]?.version_id!==RC715_ACTIVE_VERSION||active?.version?.id!==RC715_ACTIVE_VERSION)fail();
 const varsExpected=new Set([...REQUIRED_ACTIVE_VARS,...RC715_EXTRA_VARS]);
 const secretsExpected=new Set([...config.secrets.required,'BOR_GUEST_SESSION_SECRET','EXA_API_KEY']);
 const infraExpected=new Map([['AI','ai'],['ASSETS','assets'],['DB','d1'],['CHAT_LIMITER','ratelimit'],['BOR_VOICE_STATUS','service']]);
 const list=active.version.resources?.bindings;
 if(!Array.isArray(list)||list.length!==67||varsExpected.size!==48||secretsExpected.size!==14)fail();
 const seen=new Set(),vars=Object.create(null),secrets=[];
 for(const b of list){
  if(typeof b?.name!=='string'||seen.has(b.name))fail();
  seen.add(b.name);
  if(b.type==='plain_text'&&varsExpected.delete(b.name)&&typeof b.text==='string')vars[b.name]=b.text;
  else if(b.type==='secret_text'&&secretsExpected.delete(b.name))secrets.push(b.name);
  else if(infraExpected.get(b.name)===b.type){
   if(b.name==='DB'&&(b.database_id!==config.d1_databases[0].database_id|| (b.id!==undefined&&b.id!==b.database_id)))fail();
   if(b.name==='BOR_VOICE_STATUS'&&(b.service!==config.services[0].service||b.service!=='bor-ai-voice-staging'||b.environment!=='production'))fail();
   if(b.name==='CHAT_LIMITER'&&(String(b.namespace_id)!==String(config.ratelimits[0].namespace_id)||b.simple?.limit!==20||b.simple?.period!==60||config.ratelimits[0].simple?.limit!==20||config.ratelimits[0].simple?.period!==60))fail();
   if(b.name==='AI'&&b.project!=='<catalog>')fail();
   infraExpected.delete(b.name);
  }else fail();
 }
 if(varsExpected.size||secretsExpected.size||infraExpected.size||vars.URL_READER_ENABLED!=='true'||vars.TAVILY_EXTRACT_DAILY_URL_LIMIT!=='8'||vars.BOR_VOICE_ENABLED!=='false')fail();
 // Do not log the returned config: live plain-text settings may be private.
 return {...config,vars,secrets:{required:secrets.sort()}};
}

// Caller supplies freshly fetched, trusted metadata from the same production
// script, including the deployment inventory AFTER the inactive version upload.
// This only verifies binding parity; it cannot attest code provenance or release approval.
export function verifyRc715InactiveCandidate(source,active,candidate,expectedCandidateVersion){
 const fail=()=>{throw Error('RC715 inactive candidate preflight rejected')};
 prepareRc715ActiveReleaseConfig(source,active);
 if(typeof expectedCandidateVersion!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(expectedCandidateVersion)||expectedCandidateVersion===RC715_ACTIVE_VERSION||candidate?.id!==expectedCandidateVersion)fail();
 const parity=assertRoutineBindingParity(active.version,candidate);
 if(parity.bindingCount!==67)fail();
 // Do not return any resource identifiers, binding values or configuration.
 return {bindingCount:67,bindingParity:true,sourceIdentityVerified:false,releaseAuthorized:false};
}
