// Review-only validation of trusted redacted observations. Not an activation grant.
// The strict zero-ingress validator remains unchanged and is still the default.
import {validateV3StagingInventory} from './validate-v3-staging-inventory.mjs';
const host='v3-staging.getborai.com';
const appId='dc18f378-6a5a-4b2a-b9f7-e88c306d5b3a';
const policyId='2259bf04-269a-4fca-88d4-99ab7bc9fb26';
const paths=['/','/api/health','/api/core/tasks/recovery-pilot'];
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x);
const exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const fresh=(time,now)=>Number.isSafeInteger(time)&&time<=now&&now-time<=300000;
export function validateProtectedStagingEvidence(snapshot,source,{expectedVersionId,now=Date.now()}={}){
 const configurationErrors=[],runtimeErrors=[];
 if(!snapshot||typeof snapshot!=='object'||Array.isArray(snapshot)||!uuid(expectedVersionId)||!Number.isSafeInteger(now))return {configurationErrors:['invalid protected staging evidence'],runtimeErrors:['runtime not verified']};
 const s=snapshot.inventory;
 if(!s||s.customDomainCount!==1)configurationErrors.push('exact protected domain required');
 // Reuse all strict no-spend checks. The only projected field is the separately
 // verified domain count. This is NOT a pass of the original inventory.
 else configurationErrors.push(...validateV3StagingInventory({...s,customDomainCount:0},source));
 if(snapshot.candidateVersionId!==expectedVersionId)configurationErrors.push('wrong candidate version');
 if(!fresh(snapshot.inventoryObservedAt,now))configurationErrors.push('stale inventory');
 const a=snapshot.access;
 if(!exact(a,['appId','appType','domain','destinations','sessionDuration','launcherVisible','policyCount','policyId','decision','precedence','ownerOnlyVerified','includeCount','requireCount','excludeCount','bypassCount'])||
 a.appId!==appId||a.appType!=='self_hosted'||a.domain!==host||!Array.isArray(a.destinations)||a.destinations.length!==1||
 !exact(a.destinations[0],['type','uri'])||a.destinations[0].type!=='public'||a.destinations[0].uri!==host||
 a.sessionDuration!=='1h'||a.launcherVisible!==false||a.policyCount!==1||a.policyId!==policyId||a.decision!=='allow'||a.precedence!==1||
 a.ownerOnlyVerified!==true||a.includeCount!==1||a.requireCount!==0||a.excludeCount!==0||a.bypassCount!==0)configurationErrors.push('owner-only Access policy not proven');
 const p=snapshot.anonymousProbe;
 if(!p||p.versionId!==expectedVersionId||!fresh(p.observedAt,now)||p.host!==host||p.credentialsSent!==false||
 !Array.isArray(p.results)||p.results.length!==paths.length||paths.some(path=>p.results.filter(r=>r?.path===path&&r.accessDenied===true&&[302,401,403].includes(r.status)).length!==1))runtimeErrors.push('candidate-specific anonymous denial not proven');
 const o=snapshot.ownerProbe;
 if(!exact(o,['versionId','observedAt','host','accessAuthenticated','appAuthenticated','healthOk','ownerIdentityVerified','noPaidProvider','readOnly'])||
 o.versionId!==expectedVersionId||!fresh(o.observedAt,now)||o.host!==host||o.accessAuthenticated!==true||o.appAuthenticated!==true||o.healthOk!==true||o.ownerIdentityVerified!==true||o.noPaidProvider!==true||o.readOnly!==true)runtimeErrors.push('candidate-specific owner runtime not proven');
 if(!Array.isArray(snapshot.activeVersions)||snapshot.activeVersions.length!==1||snapshot.activeVersions[0]?.version_id!==expectedVersionId||snapshot.activeVersions[0]?.percentage!==100)runtimeErrors.push('candidate not observed as active');
 return {configurationErrors:[...new Set(configurationErrors)],runtimeErrors};
}
