// Review-only: prepare a separate no-spend authenticated staging candidate.
// No Google Console call, secret read, config write, upload or activation.
// The supplied confirmation is NOT independently verified OAuth registration.
import {prepareV3AppStagingConfig} from './prepare-v3-app-staging.mjs';
import {validateProtectedStagingEvidence} from './validate-v3-protected-staging-evidence.mjs';
export const STAGING_ORIGIN='https://v3-staging.getborai.com';
const clientId=x=>typeof x==='string'&&/^[0-9]{6,24}-[a-zA-Z0-9_-]{10,128}\.apps\.googleusercontent\.com$/.test(x);
function validateRegistration(reg){
 if(!reg||typeof reg!=='object'||Array.isArray(reg)||
 Object.keys(reg).length!==5||!['clientId','productionClientId','authorizedOrigin','dedicatedWebClientConfirmed','originRegistrationConfirmed'].every(k=>Object.hasOwn(reg,k))||
 !clientId(reg.clientId)||!clientId(reg.productionClientId)||reg.clientId===reg.productionClientId||
 reg.authorizedOrigin!==STAGING_ORIGIN||reg.dedicatedWebClientConfirmed!==true||reg.originRegistrationConfirmed!==true)throw Error('dedicated staging OAuth registration not confirmed');
}
export function prepareAuthenticatedStagingConfig(source,registration){
 validateRegistration(registration);
 const cfg=prepareV3AppStagingConfig(source);
 return {...cfg,vars:{...cfg.vars,GOOGLE_CLIENT_ID:registration.clientId}};
}
export function validateAuthenticatedStagingEvidence(snapshot,source,registration,options){
 try{
  const cfg=prepareAuthenticatedStagingConfig(source,registration);
  const bindings=snapshot?.inventory?.bindings;
  if(!Array.isArray(bindings))throw Error('missing bindings');
  const google=bindings.filter(b=>b?.name==='GOOGLE_CLIENT_ID');
  if(google.length!==1||google[0].type!=='plain_text'||google[0].text!==cfg.vars.GOOGLE_CLIENT_ID)throw Error('staging OAuth binding mismatch');
  // Validate every remaining binding and all Access/runtime constraints without
  // altering the original no-ingress validator or asserting a live login.
  return validateProtectedStagingEvidence({...snapshot,inventory:{...snapshot.inventory,bindings:bindings.filter(b=>b?.name!=='GOOGLE_CLIENT_ID')}},source,options);
 }catch{return {configurationErrors:['authenticated staging configuration not proven'],runtimeErrors:['owner runtime not verified']};}
}
