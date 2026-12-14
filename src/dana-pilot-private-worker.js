// No public route, workers.dev, schedules, provider calls or commerce writes.
import {verifyPilotKeyBindings} from './dana-pilot-key-proof.js';
export default {async fetch(request,env){
 const headers={'cache-control':'no-store','content-type':'application/json; charset=utf-8','x-content-type-options':'nosniff'};
 const url=new URL(request.url);
 // Intended only for a private service binding or authorized dashboard preview.
 if(url.origin!=='https://bor-pilot.internal'||url.pathname!=='/key-proof'||url.search||request.method!=='POST')return new Response(null,{status:404,headers});
 const result=await verifyPilotKeyBindings(env);
 return new Response(JSON.stringify(result),{status:result.ready?200:503,headers});
}};
