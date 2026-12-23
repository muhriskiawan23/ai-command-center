// Trusted server-only, pre-reservation operation identity. No requestId,
// client-provided operationKey, raw prompt, or reservation in the HMAC input.
const id=x=>typeof x==="string"&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const digest=x=>typeof x==="string"&&/^[a-f0-9]{64}$/.test(x);
const amount=x=>Number.isSafeInteger(x)&&x>=0;
const encoder=new TextEncoder();
const hex=bytes=>Array.from(new Uint8Array(bytes),x=>x.toString(16).padStart(2,"0")).join("");
const sha=async value=>hex(await crypto.subtle.digest("SHA-256",encoder.encode(JSON.stringify(value))));
export function createCoreOperationIdentity({keyVersion,secret}={}){
 if(typeof keyVersion!=="string"||!/^[a-zA-Z0-9]{1,16}$/.test(keyVersion)||
    !(secret instanceof Uint8Array)||secret.byteLength<32||secret.byteLength>128)
   throw new TypeError("invalid_operation_key_config");
 const key=crypto.subtle.importKey("raw",secret.slice(),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
 return async function derive({principal,workspaceId,task,step,admission,approval}={}){
   // P0 Chat only: approval-bearing and non-Chat steps require a dedicated
   // durable admission/approval adapter before they can use the registry.
   if(principal?.kind!=="user"||!id(principal.subjectId)||!id(workspaceId)||
      !id(task?.taskId)||!amount(task.revision)||task.revision>512||
      task.stopping!==false||!["pending","running"].includes(task.status)||
      !id(step?.id)||step.capability!=="chat"||step.action!=="chat.reply"||
      step.status!=="pending"||step.approvalRef!==null||approval!==null||
      admission?.allowed!==true||admission.requiresApproval!==false||!id(admission.admissionRef)||
      !digest(admission.admissionDigest)||!id(admission.policyVersion)||!id(admission.provider)||
      !id(admission.model)||!id(admission.pricingVersion)||!amount(admission.maxCostMicroUsd)||
      !amount(admission.expiresAt)||admission.expiresAt===0)
      throw new TypeError("invalid_dispatch_identity");
   const canonical=["bor-core-operation-v1",principal.subjectId,workspaceId,task.taskId,
     step.id,step.action,task.revision,admission.admissionRef,admission.admissionDigest,
     null,admission.policyVersion,admission.provider,admission.model,admission.pricingVersion,
     admission.maxCostMicroUsd,admission.expiresAt];
   const identity=Object.freeze({userId:principal.subjectId,workspaceId,taskId:task.taskId,
     stepId:step.id,action:step.action,expectedRevision:task.revision,admissionRef:admission.admissionRef,
     expiresAt:admission.expiresAt,maxCostMicroUsd:admission.maxCostMicroUsd});
   const identityDigest=await sha(canonical);
   const operationKey=keyVersion+":"+hex(await crypto.subtle.sign("HMAC",await key,encoder.encode(JSON.stringify(canonical))));
   return Object.freeze({operationKey,identityDigest,...identity});
 };
}
export async function deriveCoreReservationBinding(identity,reservation){
 if(!digest(identity?.identityDigest)||reservation?.reserved!==true||!id(reservation.reservationRef)||
    !amount(reservation.reservedMicroUsd)||reservation.reservedMicroUsd>identity.maxCostMicroUsd)
   throw new TypeError("invalid_reservation_binding");
 return sha(["bor-core-binding-v1",identity.identityDigest,reservation.reservationRef,reservation.reservedMicroUsd]);
}
