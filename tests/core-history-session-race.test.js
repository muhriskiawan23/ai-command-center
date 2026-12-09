import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { startHarness, seedSession, seedConversation } from "./e2e/harness.js";

const USER = { id: "history-race-user", email: "history-race@example.invalid" };
const OTHER = { id: "history-race-other", email: "history-other@example.invalid" };
const ID = "history-race-chat";
const marker = "Private synthetic history marker";
const hash = token => createHash("sha256").update(token).digest("hex");

async function setup(t) {
  const app = await startHarness();
  t.after(() => app.close());
  const original = seedSession(app.db, USER);
  const other = seedSession(app.db, OTHER);
  const replacement = randomBytes(24).toString("base64url");
  const now = Math.floor(Date.now()/1000);
  app.db.sqlite.prepare("INSERT INTO sessions (token_hash,user_id,expires_at,created_at) VALUES (?,?,?,?)").run(hash(replacement),USER.id,now+3600,now);
  seedConversation(app.db,{id:ID,userId:USER.id,title:marker,updatedAt:now,messages:[{role:"user",content:marker}]});
  const revoke = () => assert.equal(Number(app.db.sqlite.prepare("DELETE FROM sessions WHERE token_hash=? AND user_id=?").run(hash(original),USER.id).changes),1);
  const call = (token,method="GET",suffix="",body) => fetch(app.url+"/api/conversations"+suffix,{
    method,headers:{Origin:app.url,Cookie:"__Host-borai_session="+token,...(body?{"Content-Type":"application/json"}:{})},...(body?{body:JSON.stringify(body)}:{})
  });
  return {app,original,replacement,other,revoke,call};
}
for (const action of ["list","detail","rename","delete-one","delete-all"]) {
  test("revoked exact session cannot access or mutate conversation history: "+action,async t=>{
    const {app,original,replacement,other,revoke,call}=await setup(t);
    const read=action==="list"||action==="detail";
    const match=sql=>action==="list"?sql.startsWith("SELECT c.id, c.title"):
      action==="detail"?sql.startsWith("SELECT m.id, m.role, m.content"):
      action==="rename"?sql.startsWith("UPDATE conversations SET title"):
      action==="delete-one"?sql.startsWith("DELETE FROM conversations WHERE id = ?"):
      sql.startsWith("DELETE FROM conversations WHERE user_id = ?");
    let intercepted=0;
    const prepare=app.db.prepare;
    app.db.prepare=sql=>{
      const stmt=prepare(sql);
      if(!match(sql))return stmt;
      return {...stmt,bind:(...args)=>{
        const bound=stmt.bind(...args);
        return read?{...bound,all:async()=>{
          const result=await bound.all();
          if(!intercepted++){assert.ok(JSON.stringify(result.results).includes(marker));revoke();}
          return result;
        }}:{...bound,run:async()=>{
          if(!intercepted++){revoke();}
          return bound.run();
        }};
      }};
    };
    const invoke=token=>action==="list"?call(token):
      action==="detail"?call(token,"GET","/"+ID):
      action==="rename"?call(token,"PATCH","/"+ID,{title:"Updated fixture"}):
      call(token,"DELETE",action==="delete-one"?"/"+ID:"");
    const denied=await invoke(original);assert.equal(intercepted,1);assert.equal(denied.status,401);assert.ok(!(await denied.text()).includes(marker));
    assert.equal(app.db.sqlite.prepare("SELECT title FROM conversations WHERE id=?").get(ID).title,marker);
    assert.equal((await call(other,"GET","/"+ID)).status,404);
    assert.equal((await invoke(replacement)).status,200);
    assert.equal(app.db.sqlite.prepare("SELECT COUNT(*) n FROM conversations WHERE id=?").get(ID).n,action.startsWith("delete")?0:1);
    assert.equal(app.aiCalls.length,0);
  });
}
