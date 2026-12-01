import {parseUsdMicro} from "./credit-metering.js";
import {consumeUsage} from "./daily-limits.js";
import {sha256Hex} from "./http.js";
const buckets=["guest","user","other"];
const configPrefix={workers:"BOR_WORKERS_TEXT_POOL_",luna:"BOR_LUNA_TEXT_POOL_"};

// Explicit, server-assigned partitions of an existing total. Never increase
// the provider budget or infer paid entitlements. All monetary values use
// integer micro-USD. No borrowing between partitions in this pilot.
export function providerPoolPlan(env,provider,total){
  if(!Object.hasOwn(configPrefix,provider)||!Number.isSafeInteger(total)||total<0)return null;
  try{
    const values=buckets.map(b=>parseUsdMicro(env[configPrefix[provider]+b.toUpperCase()]));
    if(values.reduce((s,v)=>s+v,0n)>BigInt(total))return null;
    return Object.fromEntries(buckets.map((b,i)=>[b,Number(values[i])]));
  }catch{return null;}
}

// Each protected first admission is a bounded provider call, not a complete
// successful chat turn. The configuration must fit inside the existing pool.
export function accountPoolPlan(env,provider,bucket,poolCap){
  if(!Object.hasOwn(configPrefix,provider)||!["guest","user"].includes(bucket)||!Number.isSafeInteger(poolCap)||poolCap<0)return null;
  const prefix=configPrefix[provider]+bucket.toUpperCase()+"_";
  try{
    const first=parseUsdMicro(env[prefix+"FIRST_USD"]);
    const account=parseUsdMicro(env[prefix+"ACCOUNT_USD"]);
    const raw=env[prefix+"FIRST_COUNT"];
    if(typeof raw!=="string"||!/^\d+$/.test(raw))return null;
    const count=Number(raw);
    if(!Number.isSafeInteger(count)||count<1||count>10000||first<1n||account<first||
       account>BigInt(poolCap)||first*BigInt(count)>BigInt(poolCap))return null;
    return {first:Number(first),account:Number(account),count};
  }catch{return null;}
}

export async function reserveProviderBudget(env,day,provider,counter,units,total,bucket="other",identity=null){
  if(env.BOR_TEXT_PROVIDER_POOLS_ENABLED!=="true")return consumeUsage(env,day,counter,units,total);
  const plan=providerPoolPlan(env,provider,total);
  if(!plan||!buckets.includes(bucket)||!Number.isSafeInteger(units)||units<1)throw Error("provider_pool_unavailable");
  const pool=counter+":pool:"+bucket;
  const cap=plan[bucket];
  if(units>cap||units>total)return null;

  const protect=env.BOR_TEXT_PROVIDER_ACCOUNT_POOLS_ENABLED==="true"&&bucket!=="other";
  let account=null,accountKey="",accountPrefix=pool+":account:";
  if(protect){
    account=accountPoolPlan(env,provider,bucket,cap);
    if(!account||typeof identity!=="string"||!identity.startsWith(bucket+":")||
       typeof env.USAGE_SALT!=="string"||!env.USAGE_SALT)
      throw Error("provider_account_pool_unavailable");
    accountKey=accountPrefix+await sha256Hex(JSON.stringify([day,identity,env.USAGE_SALT]));
  }
  // Atomically check global, partition and (when enabled) account ceilings,
  // reserving first-call headroom for identities not yet served. No refunds
  // or rebasing of earlier provider reservations. A denied call writes nothing.
  const r=await env.DB.prepare(`WITH requested(subject,units,cap) AS (
        VALUES (?1,?2,?3),(?4,?2,?5)
        UNION ALL SELECT ?6,?2,?7 WHERE ?8=1
      ), stats AS (
        SELECT COUNT(*) AS seen,
          COALESCE(MAX(CASE WHEN subject=?6 THEN 1 ELSE 0 END),0) AS repeated
        FROM daily_usage WHERE day=?9 AND subject LIKE ?10 AND units>0
      ), blocked AS (
        SELECT 1 FROM requested r LEFT JOIN daily_usage d
        ON d.day=?9 AND d.subject=r.subject
        WHERE COALESCE(d.units,0)+r.units>r.cap
        UNION ALL
        SELECT 1 FROM stats
        WHERE ?8=1 AND (
          (repeated=0 AND seen<?11 AND ?2>?12)
          OR COALESCE((SELECT units FROM daily_usage WHERE day=?9 AND subject=?4),0)
            +?2+MAX(0,?11-seen-(CASE WHEN repeated=0 THEN 1 ELSE 0 END))*?12>?5
        )
      )
      INSERT INTO daily_usage(day,subject,units,updated_at)
      SELECT ?9,subject,units,?13 FROM requested
      WHERE NOT EXISTS(SELECT 1 FROM blocked)
      ON CONFLICT(day,subject) DO UPDATE SET
        units=daily_usage.units+excluded.units,updated_at=excluded.updated_at
      RETURNING subject,units`).bind(counter,units,total,pool,cap,accountKey,account?.account||0,protect?1:0,day,accountPrefix+"%",account?.count||0,account?.first||0,Math.floor(Date.now()/1000)).all();
  if(!Array.isArray(r?.results))throw Error("provider_pool_unavailable");
  if(r.results.length===0)return null;
  if(r.results.length!==(protect?3:2)||!r.results.some(row=>row.subject===pool)||
    (protect&&!r.results.some(row=>row.subject===accountKey)))throw Error("provider_pool_unavailable");
  const global=r.results.find(row=>row.subject===counter);
  if(!global||!Number.isSafeInteger(Number(global.units)))throw Error("provider_pool_unavailable");
  return Number(global.units);
}
