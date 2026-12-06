// Staging-only upload review. Public OAuth Web client supplied by the owner.
// No OAuth secret, production credentials, D1 write, provider inference or deployment.
// Owner supplied the ID for the requested staging origin; actual Google registration
// and login still require live verification. Never assume that an ID proves registration.
const publicClientId='973158254146-0n3ui4ovtdokrq0phvo9fgrkife4cvnl.apps.googleusercontent.com';
const validId=x=>typeof x==='string'&&/^[0-9]{6,24}-[a-zA-Z0-9_-]{10,128}\.apps\.googleusercontent\.com$/.test(x);
export async function attachDedicatedStagingOAuth(cfg,readProductionConfig=fetch){
 if(!cfg||cfg.name!=='bor-ai-v3-app-staging'||cfg.workers_dev!==false||cfg.preview_urls!==false||
 cfg.d1_databases?.length!==1||cfg.d1_databases[0]?.database_id!=='b3df3d18-d572-428d-bce5-c1442a71f90f'||
 cfg.vars?.GOOGLE_CLIENT_ID!==undefined||!validId(publicClientId))throw Error('invalid OAuth staging baseline');
 const response=await readProductionConfig('https://app.getborai.com/api/config',{method:'GET',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(10000)});
 if(!response.ok||!response.headers.get('content-type')?.includes('application/json'))throw Error('production public OAuth configuration unavailable');
 const data=await response.json();
 if(data?.googleSignInEnabled!==true||!validId(data.googleClientId)||data.googleClientId===publicClientId)throw Error('dedicated staging OAuth identity not proven');
 return {...cfg,vars:{...cfg.vars,GOOGLE_CLIENT_ID:publicClientId}};
}
