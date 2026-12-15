// Offline-only exact one-binding delta. Never dispatch, write D1, or promote traffic.
import { isDeepStrictEqual } from 'node:util';
import { prepareV757DarkRelease, verifyV757DarkCandidate } from './v757-dark-release-preflight.mjs';
import { buildV757DarkWranglerConfig } from './build-v757-dark-wrangler-config.mjs';
import { assertCommercialLedgerPromotion } from './commercial-ledger-promotion-preflight.mjs';
import { assertRoutineBindingParity } from './routine-release-binding-parity.mjs';

const DARK='bf95756d-dff1-4861-b469-20bae22f045b';
const DARK_SHA='1e4632c0ac688b37a54deb1ed1eabf1381a4d4ca';
const LEDGER='802872fb-25a6-4275-a9c7-08c1a2a744e2';
const BINDING='DANA_COMMERCIAL_DB';
const ledgerBinding=()=>({name:BINDING,type:'d1',database_id:LEDGER,id:LEDGER});
function assertDark(snapshot,latest){
 prepareV757DarkRelease(snapshot);
 if(latest?.id!==DARK||latest.number!==758||
   latest.annotations?.['workers/message']!=='dark-github-sha:'+DARK_SHA)throw Error('exact v758 required');
 verifyV757DarkCandidate(snapshot.version,latest);
}
export function prepareV758LedgerBinding({source,snapshot,latest,evidence}={}){
 assertDark(snapshot,latest);
 const verified=assertCommercialLedgerPromotion(evidence);
 const config=buildV757DarkWranglerConfig(source,snapshot);
 config.d1_databases.push({binding:BINDING,database_id:LEDGER});
 // No feature switch, credentials, migration, route, or schedule is added.
 return {config,expectedBindingCount:63,ledgerSchemaSha256:verified.schemaSha256,
   authorized:false,pending:verified.pending};
}
export function verifyV758LedgerBinding({snapshot,latest,candidate,currentDeployment}={}){
 assertDark(snapshot,latest);
 if(!isDeepStrictEqual(currentDeployment?.versions,snapshot.deployment.versions))throw Error('active traffic changed');
 if(!candidate||candidate.id===latest.id||candidate.id===snapshot.version.id||
   !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(candidate.id??'')||
   !Number.isInteger(candidate.number)||candidate.number<=758)throw Error('distinct candidate required');
 const bindings=candidate.resources?.bindings;
 if(!Array.isArray(bindings)||bindings.length!==63)throw Error('ledger binding count mismatch');
 const additions=bindings.filter(b=>b.name===BINDING);
 if(additions.length!==1||!isDeepStrictEqual(additions[0],ledgerBinding()))throw Error('ledger binding mismatch');
 const remainder={...candidate,resources:{...candidate.resources,bindings:bindings.filter(b=>b.name!==BINDING)}};
 assertRoutineBindingParity(latest,remainder);
 if(!isDeepStrictEqual(candidate.resources.script_runtime,latest.resources.script_runtime))throw Error('ledger runtime mismatch');
 return {bindingCount:63,activeTrafficUnchanged:true,authorized:false};
}
