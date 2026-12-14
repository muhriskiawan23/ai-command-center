// Server-only request boundary. No route or authority to execute or settle.
import {createAutomationSessionResolver} from './automation-session.js';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const unavailable=()=>Object.freeze({status:'evidence_unavailable',authorization:'not_granted'});

// Reuse the strict normal-session resolver: same-origin HTTPS POST, one cookie,
// live session row, expiry and immutable session reference. Recovery-login
// sessions are deliberately excluded. The operation is trusted server code.
export function createRecoverySessionBoundary(db,{now}={}){
 const resolve=createAutomationSessionResolver(db,{now});
 return async function inspect(request,target,operation){
  try{
   if(!(request instanceof Request)||typeof operation!=='function')return unavailable();
   const {workspaceId,taskId,expectedRevision}=target??{};
   if(!id(workspaceId)||!id(taskId)||!Number.isSafeInteger(expectedRevision)||expectedRevision<2||expectedRevision>512)return unavailable();
   // Snapshot only method, URL and headers; never read or retain the body.
   const pinnedRequest=new Request(request.url,{method:request.method,headers:new Headers(request.headers)});
   const principal=await resolve(pinnedRequest);
   if(!principal)return unavailable();
   const session=Object.freeze({id:principal.subjectId});
   const scope=Object.freeze({workspaceId,taskId,expectedRevision});
   const exact=Object.freeze({userId:session.id,...scope});
   let denied=false;
   const authenticateSession=async candidate=>{
    if(denied)return false;
    try{
     if(!Object.keys(exact).every(k=>candidate?.[k]===exact[k])){denied=true;return false;}
     const next=await resolve(pinnedRequest);
     if(!denied&&next?.subjectId===principal.subjectId&&next.sessionRef===principal.sessionRef&&next.expiresAt===principal.expiresAt)return true;
    }catch{}
    denied=true;return false;
   };
   if(!await authenticateSession(exact))return unavailable();
   const result=await operation(session,scope,authenticateSession);
   if(!await authenticateSession(exact)||result?.authorization!=='not_granted')return unavailable();
   return result;
  }catch{return unavailable();}
 };
}
