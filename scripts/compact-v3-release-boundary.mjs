// Offline-only candidate verification. Never upload or deploy.
// The active v757 baseline, NOT the latest inactive v759, is the inheritance boundary.
import {prepareV757DarkRelease,verifyV757DarkCandidate} from './v757-dark-release-preflight.mjs';
import {PHASE_ONE_FLAGS,MEMORY_FLAG,REVIEW_TICK_FLAG,SINGLE_ATTEMPT_FLAG,COMPACT_RELEASE_BINDING,resolveCompactReleaseEnv} from '../src/core/compact-release-config.js';
const existing=[...PHASE_ONE_FLAGS,MEMORY_FLAG];
const expected=(version,enabled)=>JSON.stringify({version,enabled});
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
function profile(raw,version,flags){
 let parsed;
 try{parsed=JSON.parse(raw);}catch{throw Error('compact profile mismatch');}
 if(!parsed||Object.getPrototypeOf(parsed)!==Object.prototype||Object.keys(parsed).length!==2||parsed.version!==version||!Array.isArray(parsed.enabled)||parsed.enabled.length!==flags.length||new Set(parsed.enabled).size!==flags.length||!flags.every(k=>parsed.enabled.includes(k)))throw Error('compact profile mismatch');
}
export function prepareCompactV3Candidate(snapshot){
 const baseline=prepareV757DarkRelease(snapshot);
 const raw=snapshot.version.resources.bindings.find(b=>b.name===COMPACT_RELEASE_BINDING).text;
 profile(raw,1,existing);
 return {activeVersion:baseline.sourceVersion,bindingCount:62,profile:expected(3,[...existing,REVIEW_TICK_FLAG]),changedBindings:[COMPACT_RELEASE_BINDING],authorized:false,uploadAuthorized:false,cronAuthorized:false};
}
export function verifyCompactV3Candidate({snapshot,candidate,currentDeployment,schedules}={}){
 const plan=prepareCompactV3Candidate(snapshot);
 if(!uuid.test(candidate?.id??'')||[plan.activeVersion,'bf95756d-dff1-4861-b469-20bae22f045b','9c0cef7b-e21d-4723-8a96-b205440088ef'].includes(candidate.id)||!Number.isInteger(candidate.number)||candidate.number<=759)throw Error('new candidate identity required');
 if(JSON.stringify(currentDeployment?.versions)!==JSON.stringify(snapshot.deployment.versions)||!Array.isArray(schedules)||schedules.length!==0)throw Error('traffic or cron drift');
 const bindings=candidate.resources?.bindings;
 if(!Array.isArray(bindings)||bindings.length!==62)throw Error('candidate binding count mismatch');
 const raw=bindings.find(b=>b.name===COMPACT_RELEASE_BINDING)?.text;
 profile(raw,3,[...existing,REVIEW_TICK_FLAG]);
 const resolved=resolveCompactReleaseEnv({BOR_CORE_CLEANUP_SCHEMA_READY:'memory-studio-v1',[COMPACT_RELEASE_BINDING]:raw});
 if(resolved[SINGLE_ATTEMPT_FLAG]!=='true'||resolved[REVIEW_TICK_FLAG]!=='true'||resolved.DANA_COMMERCIAL_MODE!=='disabled')throw Error('review profile not resolved');
 // Normalize the single explicitly reviewed delta, then apply full existing parity.
 const comparison=structuredClone(candidate);
 comparison.resources.bindings.find(b=>b.name===COMPACT_RELEASE_BINDING).text=snapshot.version.resources.bindings.find(b=>b.name===COMPACT_RELEASE_BINDING).text;
 verifyV757DarkCandidate(snapshot.version,comparison);
 return {...plan,candidateVersion:candidate.id,trafficUnchanged:true,cronAbsent:true,commercialLedgerBound:false,configurationOnly:true};
}
