import {test,expect,loginAs} from "./fixtures.js";
import {readFileSync} from "node:fs";

// Actual browser / Worker / SQLite integration, with one deterministic
// Responses provider stub; no remote D1, secrets, or provider traffic.
test.use({harnessOptions:{extraEnv:{
 BOR_CORE_RELEASE_CONFIG:JSON.stringify({version:4,enabled:["BOR_CORE_DISPATCH_CHAT_ENABLED"]}),
 BOR_CORE_CLEANUP_SCHEMA_READY:"memory-studio-v1",BOR_CORE_DISPATCH_CHAT_SCHEMA_READY:"dispatcher-chat-v1",
 BOR_WEB_SEARCH_MODE:"off",URL_READER_ENABLED:"false",BOR_FEEDBACK_REPORT_OWNER_ID:"dispatcher-ui-owner",
 BOR_CORE_DISPATCH_CHAT_WORKSPACE_ID:"dispatcher-ui-workspace",BOR_CORE_DISPATCH_CHAT_HMAC_KEY:"ab".repeat(32),
 BOR_CORE_DISPATCH_CHAT_MODEL:"model-1",BOR_CORE_DISPATCH_CHAT_API_KEY:"test-key",BOR_CORE_DISPATCH_CHAT_PROJECT:"proj_test",
 BOR_CORE_DISPATCH_CHAT_INPUT_MICRO_USD_PER_MILLION:"1000000",BOR_CORE_DISPATCH_CHAT_OUTPUT_MICRO_USD_PER_MILLION:"2000000"
}}});
test("signed-in browser sends a turn through Core Dispatcher, stores and reopens it without redispatch",async({page,context,app})=>{
 const sql=app.db.sqlite;
 for(const path of ["staging/core-chat-attempt-claims.sql","evaluation/core-workspace-schema.sql",
   "evaluation/core-task-journal.sql","evaluation/core-dispatcher-registry-candidate.sql"])
   sql.exec(readFileSync(new URL("../../"+path,import.meta.url),"utf8"));
 await loginAs(context,app,{id:"dispatcher-ui-owner",email:"dispatcher-ui@example.invalid",sessionBytes:32});
 sql.exec("INSERT INTO core_workspaces VALUES('dispatcher-ui-workspace','dispatcher-ui-owner','Pilot',1); INSERT INTO core_dispatch_budget_accounts(user_id,workspace_id,limit_micro_usd) VALUES('dispatcher-ui-owner','dispatcher-ui-workspace',50000)");
 const priorFetch=globalThis.fetch;
 const answer="Jawaban uji dari Core Dispatcher.";
 const message="Tuliskan puisi tentang hujan.";
 let starts=0,reads=0,counts=0,metadata;
 globalThis.fetch=async(url,init)=>{
   const parsed=new URL(url);
   // The synthetic provider is the only permitted server-side upstream call.
   expect(parsed.origin).toBe("https://api.openai.com");
   expect(sql.prepare("SELECT count(*) n FROM core_dispatch_claims").get().n).toBe(1);
   if(parsed.pathname==="/v1/responses/input_tokens"){
     counts++;return Response.json({object:"response.input_tokens",input_tokens:10});
   }
   if(init.method==="POST"){
     expect(parsed.pathname).toBe("/v1/responses");starts++;
     metadata=JSON.parse(init.body).metadata;
   }else{
     expect(parsed.pathname).toBe("/v1/responses/resp_browser");reads++;
   }
   return Response.json({object:"response",id:"resp_browser",model:"model-1",service_tier:"default",status:"completed",metadata,tools:[],
     output:[{type:"message",role:"assistant",status:"completed",content:[{type:"output_text",text:answer}]}],
     usage:{input_tokens:10,output_tokens:5,total_tokens:15}});
 };
 try{
   await page.goto(app.url);
   await expect(page.locator("#prompt")).toBeVisible();
   await expect(page.locator("#prompt")).toBeEnabled();
   await page.locator("#prompt").fill(message);
   const sent=page.waitForResponse(r=>r.url().endsWith("/api/chat")&&r.request().method()==="POST");
   await page.locator("#send").click();
   const response=await sent;
   expect(response.status()).toBe(200);
   await expect(page.locator(".message.assistant:not(#typing)")).toContainText(answer);
   expect(starts).toBe(1);expect(counts).toBe(1);expect(reads).toBeGreaterThanOrEqual(2);expect(app.aiCalls).toHaveLength(0);
   expect(sql.prepare("SELECT count(*) n FROM core_dispatch_settlements").get().n).toBe(1);
   expect(sql.prepare("SELECT count(*) n FROM core_dispatch_chat_executions").get().n).toBe(1);
   expect(sql.prepare("SELECT count(*) n FROM core_task_events").get().n).toBe(2);
   expect(sql.prepare("SELECT held_micro_usd AS held,spent_micro_usd AS spent FROM core_dispatch_budget_accounts").get()).toEqual({held:0,spent:20});
   expect(sql.prepare("SELECT count(*) n FROM messages WHERE user_id='dispatcher-ui-owner'").get().n).toBe(2);
   await page.reload();
   await expect(page.locator("#prompt")).toBeVisible();
   await expect(page.locator(".message.assistant:not(#typing)")).toContainText(answer);
   expect(starts).toBe(1);expect(app.aiCalls).toHaveLength(0);
 }finally{globalThis.fetch=priorFetch;}
});
