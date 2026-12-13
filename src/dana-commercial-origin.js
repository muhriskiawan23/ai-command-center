// Single source of truth for the app origin used in DANA commercial flows.
// Production is the default and cannot be overridden by DANA_COMMERCIAL_ORIGIN.
// Staging must be declared explicitly and fails closed (returns null) when its
// origin is missing, malformed, or equal to production.
export const DANA_PRODUCTION_ORIGIN='https://app.getborai.com';

export function isValidAppOrigin(value){
 try{
  const u=new URL(value);
  return u.protocol==='https:'&&u.origin===value&&!u.username&&!u.password;
 }catch{return false;}
}

export function danaCommercialOrigin(env){
 const stage=env?.DANA_COMMERCIAL_ENV;
 if(stage===undefined||stage===null||stage===''||stage==='production')return DANA_PRODUCTION_ORIGIN;
 if(stage!=='staging')return null;
 const origin=env.DANA_COMMERCIAL_ORIGIN;
 return isValidAppOrigin(origin)&&origin!==DANA_PRODUCTION_ORIGIN?origin:null;
}

// Staging checkout is limited to an explicit owner allowlist; production is unchanged.
export function danaTestOwnerAllowed(env,owner){
 if(env?.DANA_COMMERCIAL_ENV!=='staging')return true;
 if(typeof owner!=='string'||owner==='')return false;
 return String(env.DANA_TEST_OWNER_IDS??'').split(',').map(s=>s.trim()).filter(Boolean).includes(owner);
}
