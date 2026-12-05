// Offline server-owned model-policy registry. No activation, entitlement,
// admission or dispatch. Construct only from reviewed server configuration.
import {getTaskProfile} from './task-profiles.js';
import {inspectTaskModel} from './task-model-policy.js';
const actionId=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const modelId=x=>typeof x==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,159}$/.test(x);
export function createConfiguredTaskModelInspector({policies,forgeModelId}={}){
  if(!Array.isArray(policies)||policies.length>256||(forgeModelId!==undefined&&!modelId(forgeModelId)))throw Error('invalid_model_config');
  const byAction=new Map();
  for(const p of policies){
    if(!p||!actionId(p.action)||byAction.has(p.action)||!Number.isInteger(p.minQuality)||p.minQuality<0||p.minQuality>100||typeof p.allowAlternative!=='boolean')throw Error('invalid_action_policy');
    getTaskProfile(p.profile);
    let pin=p.requiredModel;
    if(p.action.startsWith('forge.')){
      if(!forgeModelId||p.profile!=='coding'||p.allowAlternative!==false||pin!==undefined)throw Error('invalid_forge_policy');
      pin={provider:'openai',id:forgeModelId};
    }
    if(pin!==undefined&&(!pin||!modelId(pin.provider)||!modelId(pin.id)))throw Error('invalid_model_pin');
    byAction.set(p.action,Object.freeze({action:p.action,profile:p.profile,minQuality:p.minQuality,allowAlternative:p.allowAlternative,requiredModel:pin===undefined?undefined:Object.freeze({provider:pin.provider,id:pin.id})}));
  }
  return Object.freeze({inspect({context,state,registry,now,allowedPermissions,stepId,candidates,remainingMicroUsd}={}){
    const step=Array.isArray(state?.steps)?state.steps.find(x=>x.id===stepId):null;
    return inspectTaskModel({context,state,registry,now,allowedPermissions,stepId,policy:byAction.get(step?.action),candidates,remainingMicroUsd});
  }});
}
