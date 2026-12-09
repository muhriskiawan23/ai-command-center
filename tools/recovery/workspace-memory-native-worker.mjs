// Native local Workerd fixture; never deploy. No provider bindings.
import worker from '../../src/index.js';
const counts=async db=>{
 const q=async(sql,...args)=>{const r=await db.prepare(sql).bind(...args).all();if(r.success!==true)throw Error('native_fixture_read');return r.results;};
 const tables=['users','sessions','conversations','messages','user_settings','user_memories','core_workspaces','core_tasks','core_task_journals','core_task_events','core_chat_research'];
 const baseline={};for(const table of tables)baseline[table]=await q('SELECT COUNT(*) AS n FROM '+table);
 const legacy=await q("SELECT id,title FROM conversations WHERE id='legacy-conversation'");
 const foreign=await q('PRAGMA foreign_key_check');
 return {baseline,legacy,foreign};
};
export default {async fetch(request,env){
 const url=new URL(request.url);
 if(url.hostname!=='127.0.0.1'&&url.hostname!=='localhost')return new Response(null,{status:403});
 if(url.pathname==='/health')return Response.json({localFixture:true,providerBindings:0,remoteDatabase:false});
 if(url.pathname==='/counts')return Response.json(await counts(env.DB));
 // Only fixed synthetic credentials and loopback route. TLS is simulated
 // inside this fixture so the exact app origin/session checks run normally.
 const headers=new Headers(request.headers);
 headers.set('Origin','https://bor-native.invalid');
 const target='https://bor-native.invalid'+url.pathname+url.search;
 const body=['GET','HEAD'].includes(request.method)?undefined:await request.arrayBuffer();
 const appEnv={DB:env.DB,BOR_CORE_CHAT_WORKSPACE_MEMORY_ENABLED:'true',BOR_WEB_SEARCH_MODE:'off',URL_READER_ENABLED:'false',USAGE_SALT:'native-fixture',
  CHAT_LIMITER:{limit:async()=>({success:true})},AI:{run:async(_model,payload)=>{
   const marker=JSON.stringify(payload.messages).includes('Native workspace preference alpha');
   return {response:marker?'The synthetic workspace memory was present in the current request.':'The synthetic response contains no workspace memory from another chat.'};
  }}};
 return worker.fetch(new Request(target,{method:request.method,headers,...(body===undefined?{}:{body})}),appEnv);
}};
