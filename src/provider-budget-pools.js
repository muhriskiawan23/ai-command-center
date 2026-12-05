import {parseUsdMicro} from "./credit-metering.js";
import {consumeUsage} from "./daily-limits.js";
import {sha256Hex} from "./http.js";
const buckets=["guest","user","other"];
const configPrefix={workers:"BOR_WORKERS_TEXT_POOL_",luna:"BOR_LUNA_TEXT_POOL_"};

// Bind the stored marker to the exact day, counters, amount and unique nonce.
// This is an integrity binding to an existing DB row, not an auth credential.
async function receiptMarker(day,keys,reserved,nonce){
  const digest=await sha256Hex(JSON.stringify(["provider-reservation-v2",day,keys,reserved,nonce]));
  return keys[0]+":receipt:v2:"+nonce+":"+digest;
}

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

export async function reserveProviderBudget(env,day,provider,counter,units,total,bucket="other",identity=null,trackReceipt=false){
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
  const keys=Object.freeze(protect?[counter,pool,accountKey]:[counter,pool]);
  const receipt=trackReceipt?Object.freeze({day,keys,reserved:units,marker:await receiptMarker(day,keys,units,crypto.randomUUID())}):null;
  // Atomically check global, partition and (when enabled) account ceilings,
  // reserving first-call headroom for identities not yet served. A tracked
  // reservation has an atomic single-use marker. A denied call writes nothing.
  const r=await env.DB.prepare(`WITH requested(subject,units,cap) AS (
        VALUES (?1,?2,?3),(?4,?2,?5)
        UNION ALL SELECT ?6,?2,?7 WHERE ?8=1
        UNION ALL SELECT ?14,?2,?2 WHERE ?15=1
      ), stats AS (
        SELECT COUNT(*) AS seen,
          COALESCE(MAX(CASE WHEN subject=?6 THEN 1 ELSE 0 END),0) AS repeated
        FROM daily_usage WHERE day=?9 AND subject>=?10
          AND subject<(substr(?10,1,length(?10)-1)||';') AND units>0
      ), blocked AS (
        SELECT 1 FROM requested r LEFT JOIN daily_usage d
        ON d.day=?9 AND d.subject=r.subject
        WHERE (d.subject IS NOT NULL AND (typeof(d.units)!='integer' OR d.units<0 OR d.units>9007199254740991))
          OR COALESCE(d.units,0)+r.units>r.cap OR (?15=1 AND r.subject=?14 AND d.subject IS NOT NULL)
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
      RETURNING subject,units`).bind(counter,units,total,pool,cap,accountKey,account?.account||0,protect?1:0,day,accountPrefix,account?.count||0,account?.first||0,Math.floor(Date.now()/1000),receipt?.marker||"",receipt?1:0).all();
  if(!Array.isArray(r?.results))throw Error("provider_pool_unavailable");
  if(r.results.length===0)return null;
  if(r.results.length!==(keys.length+(receipt?1:0))||!r.results.some(row=>row.subject===pool)||
    (protect&&!r.results.some(row=>row.subject===accountKey))||
    (receipt&&!r.results.some(row=>row.subject===receipt.marker&&Number(row.units)===units)))throw Error("provider_pool_unavailable");
  const global=r.results.find(row=>row.subject===counter);
  if(!global||!Number.isSafeInteger(Number(global.units)))throw Error("provider_pool_unavailable");
  return receipt?Object.freeze({total:Number(global.units),receipt}):Number(global.units);
}

// Internal receipt only. The receipt marker was inserted in the same atomic
// admission as all charged counters. No client endpoint accepts receipts.
// A single SQL statement consumes the marker and releases ALL counters or
// none, on the original reservation day, including across UTC reset.
export async function settleProviderBudget(env,receipt,actual){
  if(!receipt||!Number.isSafeInteger(actual)||actual<1||
    !Number.isSafeInteger(receipt.reserved)||actual>receipt.reserved||
    !Array.isArray(receipt.keys)||![2,3].includes(receipt.keys.length)||
    new Set(receipt.keys).size!==receipt.keys.length||
    !receipt.keys.every(k=>typeof k==="string"&&k)||
    typeof receipt.marker!=="string"||receipt.keys.includes(receipt.marker)||
    !receipt.marker.startsWith(receipt.keys[0]+":receipt:")||
    !/^\d{4}-\d{2}-\d{2}$/.test(receipt.day))return false;
  // Copy the validated values before awaiting the integrity check. Legacy
  // unbound markers are deliberately retained, never released speculatively.
  const day=receipt.day,keys=Object.freeze([...receipt.keys]),reserved=receipt.reserved,marker=receipt.marker;
  const [global,pool,account=pool]=keys;
  const prefix=global+":receipt:v2:";
  if(!marker.startsWith(prefix))return false;
  const match=/^([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}):[a-f0-9]{64}$/.exec(marker.slice(prefix.length));
  if(!match||marker!==await receiptMarker(day,keys,reserved,match[1]))return false;
  const r=await env.DB.prepare(`WITH eligible AS MATERIALIZED (
    SELECT 1 FROM daily_usage WHERE day=?1 AND subject=?2 AND units=?3
      AND (SELECT COUNT(*) FROM daily_usage WHERE day=?1
        AND subject IN (?4,?5,?6) AND typeof(units)='integer' AND units>=?3 AND units<=9007199254740991)=?7
    )
    UPDATE daily_usage SET units=CASE WHEN subject=?2 THEN 0 ELSE units-?8 END,
      updated_at=?9
    WHERE day=?1 AND subject IN (?2,?4,?5,?6)
      AND EXISTS(SELECT 1 FROM eligible)
    RETURNING subject,units`).bind(day,marker,reserved,global,pool,account,
      keys.length,reserved-actual,Math.floor(Date.now()/1000)).all();
  if(!Array.isArray(r?.results))throw Error("provider_settlement_unavailable");
  if(r.results.length===0)return false;
  if(r.results.length!==keys.length+1||
    !r.results.some(row=>row.subject===marker&&Number(row.units)===0))
      throw Error("provider_settlement_unavailable");
  return true;
}
