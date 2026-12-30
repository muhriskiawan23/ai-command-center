// Exact recovery of the documented 30 Dec DOKU dashboard profile-only version.
// Upload evidence: Actions 52776580346, commit a7a6a7276127fde0191e40e1d15d5518eda271eb.
// Traffic audit: Actions 52814043209. Reject every other unannotated version.
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {assertActiveSnapshotRoutineParity} from './build-active-production-config.mjs';
import {DOKU_PROFILE_BINDING,resolveDokuProductionProfile} from '../src/doku-production-profile.js';
export const DOKU_ATTESTED_UPLOAD_VERSION='e8d40166-f54f-4b06-b9fe-40baba287fb3';
export const DOKU_PROFILE_UPDATE_VERSION='912a402f-0382-4a0e-882d-672567af9b8c';
const SOURCE='a7a6a7276127fde0191e40e1d15d5518eda271eb';
function digest(v){
 assert.equal(v.main_module,'index.js','main module mismatch');
 assert.ok(Array.isArray(v.modules)&&v.modules.length===1,'module inventory mismatch');
 const m=v.modules[0];
 assert.ok(m.name==='index.js'&&m.content_type==='application/javascript+module'&&typeof m.content_base64==='string'&&m.content_base64.length>0,'module metadata missing');
 const bytes=Buffer.from(m.content_base64,'base64');
 assert.ok(bytes.length>0&&bytes.toString('base64')===m.content_base64,'invalid module content');
 return createHash('sha256').update(bytes).digest('hex');
}
// Keep authoritative binding metadata from the legacy lookup, attach only
// the module evidence from the modern lookup for the same immutable version.
export function combineDokuModuleEvidence(metadata,moduleData){
 assert.ok(metadata?.id&&metadata.id===moduleData?.id,'version identity mismatch between metadata and modules');
 assert.equal(moduleData.main_module,'index.js','modern main module mismatch');
 assert.ok(Array.isArray(moduleData.modules)&&moduleData.modules.length===1,'modern module inventory mismatch');
 return {...metadata,main_module:moduleData.main_module,modules:moduleData.modules};
}
export function verifyDokuProfileOnlyLineage(prior,live){
 assert.equal(prior?.id,DOKU_ATTESTED_UPLOAD_VERSION,'unexpected original upload');
 assert.equal(live?.id,DOKU_PROFILE_UPDATE_VERSION,'unexpected live version');
 assert.equal(prior.annotations?.['workers/tag'],'doku-canary-'+SOURCE.slice(0,12),'original upload tag mismatch');
 assert.equal(live.annotations?.['workers/message'],'Updated variable: BOR_DOKU_PRODUCTION_PROFILE','unexpected dashboard change');
 assert.equal(digest(prior),digest(live),'Worker code changed after attested upload');
 const raw=v=>Object.fromEntries(v.resources.bindings.filter(b=>b.type==='plain_text').map(b=>[b.name,b.text]));
 const before=raw(prior),after=raw(live);
 resolveDokuProductionProfile(before);resolveDokuProductionProfile(after);
 const p=JSON.parse(before[DOKU_PROFILE_BINDING]),q=JSON.parse(after[DOKU_PROFILE_BINDING]);
 assert.equal(p.checkout,'canary','original checkout mode mismatch');
 assert.equal(q.checkout,'public','active checkout mode mismatch');
 assert.deepEqual(q,{...p,checkout:'public'},'unexpected profile change');
 assert.equal(prior.resources.bindings.length,live.resources.bindings.length,'binding count changed');
 const restored={...live,resources:{...live.resources,bindings:live.resources.bindings.map(b=>b.name===DOKU_PROFILE_BINDING?{...b,text:before[DOKU_PROFILE_BINDING]}:b)}};
 assertActiveSnapshotRoutineParity(prior,restored);
 assert.deepEqual(prior.resources.script_runtime,live.resources.script_runtime,'runtime metadata changed');
 return SOURCE;
}
