// Anonymous, bounded diagnostic only. No deployment, authentication or provider calls.
import { pathToFileURL } from 'node:url';
import { isAccessTenant, matchesStagingAccessRedirect } from './verify-v3-access.mjs';
const HOST='v3-staging.getborai.com';
const PATHS=['/','/api/health','/api/core/tasks'];
export async function probeCoreProtectedStaging(tenant,{request=fetch}={}){
 if(!isAccessTenant(tenant))throw Error('invalid_access_tenant');
 const results=[];
 for(const path of PATHS){
  let response;
  try{
   response=await request(`https://${HOST}${path}`,{method:'HEAD',redirect:'manual',credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(5000)});
   const status=response.status;
   const challenge=matchesStagingAccessRedirect(status,response.headers.get('location'),tenant);
   results.push({path,status:Number.isInteger(status)?status:null,result:challenge?'expected_access_challenge':'unexpected_response'});
  }catch{results.push({path,status:null,result:'probe_failed'});}
  finally{try{await response?.body?.cancel();}catch{}}
 }
 return {host:HOST,pass:results.every(r=>r.result==='expected_access_challenge'),results};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{if(process.argv.length!==3)throw Error('tenant required');const result=await probeCoreProtectedStaging(process.argv[2]);console.log(JSON.stringify(result));if(!result.pass)process.exitCode=1;}
 catch{console.error('FAIL: explicit verified Access tenant hostname required');process.exitCode=1;}
}
