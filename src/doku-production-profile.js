// Compact only four existing public search settings, preserving their exact
// resolved values, and explicitly enable the dedicated production ledger.
// Credentials remain independent Worker secrets. No arbitrary env overrides.
export const DOKU_PROFILE_BINDING='BOR_DOKU_PRODUCTION_PROFILE';
export const DOKU_PROFILE_SEARCH_KEYS=Object.freeze([
 'SEARCH_DAILY_ATTEMPT_LIMIT_EXA','SEARCH_DAILY_ATTEMPT_LIMIT_TAVILY',
 'SEARCH_PROVIDER','SEARCH_SHARED_BUDGET_ENABLED'
]);
const flags=['BOR_DOKU_PRODUCTION_MODE','BOR_DOKU_PRODUCTION_STORAGE_ATTESTED','BOR_DOKU_CREDIT_METERING_ENABLED','BOR_DOKU_PRODUCTION_CANARY_ACCOUNT','BOR_DOKU_PRODUCTION_CHECKOUT_ENABLED'];
export function resolveDokuProductionProfile(env={}) {
 if(!(DOKU_PROFILE_BINDING in env))return env;
 if(typeof env[DOKU_PROFILE_BINDING]!=='string'||env[DOKU_PROFILE_BINDING].length>4096||
    [...DOKU_PROFILE_SEARCH_KEYS,...flags].some(key=>key in env))throw Error('doku_production_profile_conflict');
 let p;
 try{p=JSON.parse(env[DOKU_PROFILE_BINDING]);}catch{throw Error('doku_production_profile_invalid');}
 if(!p||Object.getPrototypeOf(p)!==Object.prototype||Object.keys(p).length!==3||p.version!==1||
    !p.search||Object.getPrototypeOf(p.search)!==Object.prototype||Object.keys(p.search).length!==DOKU_PROFILE_SEARCH_KEYS.length||
    !DOKU_PROFILE_SEARCH_KEYS.every(key=>typeof p.search[key]==='string'&&p.search[key].length<=64)||
    !/^\d{1,6}$/.test(p.search.SEARCH_DAILY_ATTEMPT_LIMIT_EXA)||!/^\d{1,6}$/.test(p.search.SEARCH_DAILY_ATTEMPT_LIMIT_TAVILY)||
    !['tavily','exa'].includes(p.search.SEARCH_PROVIDER)||!['true','false'].includes(p.search.SEARCH_SHARED_BUDGET_ENABLED)||
    !['canary','public'].includes(p.checkout))throw Error('doku_production_profile_invalid');
 const owner=env.BOR_FEEDBACK_REPORT_OWNER_ID;
 if(p.checkout==='canary'&&(typeof owner!=='string'||!/^\d{6,255}$/.test(owner)))throw Error('doku_production_profile_owner_invalid');
 return {...env,...p.search,BOR_DOKU_PRODUCTION_MODE:'production-v1',BOR_DOKU_PRODUCTION_STORAGE_ATTESTED:'true',BOR_DOKU_CREDIT_METERING_ENABLED:'true',
    ...(p.checkout==='canary'?{BOR_DOKU_PRODUCTION_CANARY_ACCOUNT:owner}:{BOR_DOKU_PRODUCTION_CHECKOUT_ENABLED:'true'})};
}
