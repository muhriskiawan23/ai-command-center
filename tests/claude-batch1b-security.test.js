import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { startHarness, seedSession, seedConversation, createD1 } from "./e2e/harness.js";

const A = {id:"review-alice",email:"alice@example.test"};
const B = {id:"review-bob",email:"bob@example.test"};
const C = "review-alice-conversation";
const marker = "Synthetic Alice private message";
function fixture(db) {
  const alice=seedSession(db,A), bob=seedSession(db,B);
  seedConversation(db,{id:C,userId:A.id,title:"Alice private chat",updatedAt:100,messages:[{role:"user",content:marker}]});
  return {alice,bob};
}
function api(app,token,path,{method="GET",body,origin=app.url,headers={}}={}) {
  return fetch(app.url+path,{method,headers:{...(token?{Cookie:"__Host-borai_session="+token}:{}),...(origin===null?{}:{Origin:origin}),...(body===undefined?{}:{"Content-Type":"application/json"}),...headers},body:body===undefined?undefined:JSON.stringify(body)});
}
function snapshot(db) {
  return {conversation:db.sqlite.prepare("SELECT * FROM conversations WHERE id=?").get(C),messages:db.sqlite.prepare("SELECT * FROM messages WHERE conversation_id=? ORDER BY id").all(C)};
}
test("Batch 1b: actual Worker local HTTP denies foreign conversation reads, edits, deletes and chat writes",async()=>{
  const app=await startHarness();
  try {
    const {alice,bob}=fixture(app.db);
    const before=snapshot(app.db);
    for(const [path,opts] of [
      ["/api/conversations/"+C,{}],
      ["/api/conversations/"+C,{method:"PATCH",body:{title:"changed",user_id:A.id}}],
      ["/api/conversations/"+C,{method:"DELETE"}],
      ["/api/chat",{method:"POST",body:{message:"Hello from synthetic user",conversationId:C,user_id:A.id}}],
      ["/api/conversations/"+C,{headers:{"X-User-Id":A.id}}]
    ]) {
      const res=await api(app,bob,path,opts);
      assert.equal(res.status,404,path);
      assert.doesNotMatch(await res.text(),/Alice private chat|Synthetic Alice private message/);
      assert.deepEqual(snapshot(app.db),before);
    }
    const list=await api(app,bob,"/api/conversations?user_id="+A.id,{headers:{"X-User-Id":A.id}});
    assert.equal(list.status,200);
    assert.deepEqual((await list.json()).conversations,[]);
    assert.equal(app.aiCalls.length,0);
    for(const origin of [null,"null","https://evil.example",app.url+".evil.example",app.url.replace("http:","https:")]){
      for(const method of ["PATCH","DELETE","POST","PUT"]){
        const res=await api(app,alice,"/api/conversations/"+C,{method,origin,...(method==="DELETE"?{}:{body:{title:"changed"}})});
        // Dispatcher returns 405 for unsupported conversation methods before the
        // handler's Origin guard. Actual supported mutations must return 403.
        assert.equal(res.status,["POST","PUT"].includes(method)?405:403,method+" "+origin);
        assert.deepEqual(snapshot(app.db),before);
      }
      const chat=await api(app,alice,"/api/chat",{method:"POST",origin,body:{message:"Synthetic request",conversationId:C}});
      assert.equal(chat.status,403,"chat POST "+origin);
      assert.deepEqual(snapshot(app.db),before);
      const memory=await api(app,alice,"/api/memory/settings",{method:"PUT",origin,body:{enabled:true}});
      assert.equal(memory.status,403,"memory PUT "+origin);
      assert.equal(app.db.sqlite.prepare("SELECT COUNT(*) n FROM user_settings WHERE user_id=?").get(A.id).n,0);
    }
    assert.equal(app.aiCalls.length,0);
    const patch=await api(app,alice,"/api/conversations/"+C,{method:"PATCH",body:{title:"Allowed title",id:"other-conversation",user_id:B.id,owner:B.id,"title=1--":true}});
    assert.equal(patch.status,200);
    const after=snapshot(app.db);
    assert.equal(after.conversation.title,"Allowed title");
    assert.equal(after.conversation.user_id,A.id);
    assert.equal(after.conversation.id,C);
    assert.deepEqual(after.messages,before.messages);
    assert.equal((await api(app,null,"/api/conversations")).status,401);
    app.db.sqlite.prepare("UPDATE sessions SET expires_at=0 WHERE user_id=?").run(B.id);
    assert.equal((await api(app,bob,"/api/conversations")).status,401);
  } finally { await app.close(); app.db.sqlite.close(); }
});
test("Batch 1b: both signed-in users have active memory; Bob prompt does not contain Alice memory",async()=>{
  const app=await startHarness();
  try{
    const {alice,bob}=fixture(app.db);
    for(const [token,content] of [[alice,"I like violet orchids"],[bob,"I like blue tulips"]]){
      assert.equal((await api(app,token,"/api/memory/settings",{method:"PUT",body:{enabled:true}})).status,200);
      assert.equal((await api(app,token,"/api/memory",{method:"POST",body:{content}})).status,201);
    }
    const before=app.db.sqlite.prepare("SELECT * FROM user_memories WHERE user_id=?").all(A.id);
    assert.equal((await api(app,bob,"/api/chat",{method:"POST",body:{message:"Hello, how are you?"}})).status,200);
    const contexts=JSON.stringify(app.aiCalls);
    assert.ok(app.aiCalls.length>0);
    assert.match(contexts,/I like blue tulips/);
    assert.doesNotMatch(contexts,/I like violet orchids/);
    assert.deepEqual(app.db.sqlite.prepare("SELECT * FROM user_memories WHERE user_id=?").all(A.id),before);
  }finally{await app.close();app.db.sqlite.close();}
});
test("Batch 1b: offline owner guard experiment prevents mismatched message insert and update without table rebuild",()=>{
  const db=createD1();
  try{
    fixture(db);
    seedConversation(db,{id:"review-bob-conversation",userId:B.id,title:"Bob chat",updatedAt:100});
    const insert=db.sqlite.prepare("INSERT INTO messages(conversation_id,user_id,role,content,created_at) VALUES(?,?,'user','synthetic',1)");
    // Document the current schema's capability using synthetic rows only.
    insert.run(C,B.id);
    const mismatch=()=>db.sqlite.prepare("SELECT COUNT(*) n FROM messages m LEFT JOIN conversations c ON c.id=m.conversation_id WHERE c.id IS NULL OR c.user_id<>m.user_id").get().n;
    assert.equal(mismatch(),1);
    db.sqlite.prepare("DELETE FROM messages WHERE conversation_id=? AND user_id=?").run(C,B.id);
    assert.equal(mismatch(),0);
    db.sqlite.exec(readFileSync(new URL("../evaluation/message-owner-guard-review.sql",import.meta.url),"utf8"));
    assert.throws(()=>insert.run(C,B.id),/message_owner_mismatch/);
    assert.throws(()=>db.sqlite.prepare("UPDATE messages SET user_id=? WHERE conversation_id=?").run(B.id,C),/message_owner_mismatch/);
    assert.throws(()=>db.sqlite.prepare("UPDATE conversations SET user_id=? WHERE id=?").run(B.id,C),/conversation_owner_mismatch/);
    insert.run("review-bob-conversation",B.id);
    db.sqlite.prepare("DELETE FROM conversations WHERE id=? AND user_id=?").run(C,A.id);
    assert.equal(db.sqlite.prepare("SELECT COUNT(*) n FROM messages WHERE conversation_id=?").get(C).n,0);
    assert.equal(db.sqlite.prepare("SELECT COUNT(*) n FROM messages WHERE user_id=?").get(B.id).n,1);
    assert.equal(mismatch(),0);
    assert.deepEqual(db.sqlite.prepare("PRAGMA foreign_key_check").all(),[]);
  }finally{db.sqlite.close();}
});
