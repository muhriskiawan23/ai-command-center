// Opt-in anonymous browser identity. This is not a login or entitlement.
// Cookies are signed server-side and expire at the existing UTC quota reset.
// Never expose raw IPs or signing keys; network quotas remain a second guard.
import {consumeUsage,usageDay,secondsUntilNextUtcDay} from "./daily-limits.js";
import {json} from "./http.js";
const COOKIE="__Host-borai_guest";
const encoder=new TextEncoder();
const hex=bytes=>Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,"0")).join("");
const bytes=value=>Uint8Array.from(value.match(/../g),b=>parseInt(b,16));

function config(env){
  const integer=(v,max)=>typeof v==="string"&&/^\d+$/.test(v)&&Number.isSafeInteger(Number(v))&&Number(v)>0&&Number(v)<=max?Number(v):null;
  const sessions=integer(env.BOR_GUEST_NETWORK_DAILY_SESSIONS,1000);
  const units=integer(env.BOR_GUEST_NETWORK_DAILY_UNITS,10000);
  if(typeof env.BOR_GUEST_SESSION_SECRET!=="string"||env.BOR_GUEST_SESSION_SECRET.length<32||!sessions||!units||!env.DB?.prepare)return null;
  return {secret:env.BOR_GUEST_SESSION_SECRET,sessions,units};
}
async function key(cfg){return crypto.subtle.importKey("raw",encoder.encode(cfg.secret),{name:"HMAC",hash:"SHA-256"},false,["sign","verify"]);}
async function mac(k,value){return hex(await crypto.subtle.sign("HMAC",k,encoder.encode(value)));}
function readCookie(request){
  const matches=(request.headers.get("Cookie")||"").split(";").map(v=>v.trim()).filter(v=>v.startsWith(COOKIE+"="));
  return matches.length===1?matches[0].slice(COOKIE.length+1):"";
}
async function readIdentity(request,k,day){
  const token=readCookie(request);
  const m=/^(\d{4}-\d{2}-\d{2})\.([0-9a-f]{32})\.([0-9a-f]{64})$/.exec(token);
  if(!m||m[1]!==day)return null;
  const payload=m[1]+"."+m[2];
  if(!await crypto.subtle.verify("HMAC",k,bytes(m[3]),encoder.encode("guest-cookie-v1:"+payload)))return null;
  return "guest:"+await mac(k,"guest-subject-v1:"+payload);
}
// Use Cloudflare's trusted client-IP header only. Canonicalize IPv6 to /64
// for guest admission; IPv4-mapped IPv6 shares the IPv4 bucket.
// Invalid or missing IPs share a single conservative bucket.
export function guestNetworkKey(raw) {
  const ip = typeof raw === "string" ? raw : "";
  if (/^(?:0|[1-9][0-9]{0,2})(?:\.(?:0|[1-9][0-9]{0,2})){3}$/.test(ip) &&
      ip.split(".").every(n => Number(n) <= 255)) return ip;
  if (!ip.includes(":") || !/^[0-9a-f:.]+$/i.test(ip)) return "unknown-client";
  try {
    const host = new URL("http://[" + ip + "]/").hostname.slice(1,-1);
    const halves = host.split("::");
    const left = halves[0] ? halves[0].split(":") : [];
    const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
    const groups = halves.length === 2 ? [...left,...Array(8-left.length-right.length).fill("0"),...right] : left;
    if (groups.length !== 8 || groups.some(x=>!/^[0-9a-f]{1,4}$/i.test(x))) return "unknown-client";
    const n = groups.map(x=>parseInt(x,16));
    if(n.slice(0,5).every(x=>x===0)&&n[5]===65535)
      return [n[6]>>8,n[6]&255,n[7]>>8,n[7]&255].join(".");
    return n.slice(0,4).map(x=>x.toString(16).padStart(4,"0")).join(":")+"::/64";
  } catch { return "unknown-client"; }
}

async function network(request,k,day){
  return mac(k,"guest-network-v1:"+JSON.stringify([day,guestNetworkKey(request.headers.get("CF-Connecting-IP"))]));
}
export async function guestAdmission(request,env,day){
  if(env.BOR_SIGNED_GUEST_ENABLED!=="true")return null;
  const cfg=config(env);
  if(!cfg)return {unavailable:true};
  try{
    const k=await key(cfg),subject=await readIdentity(request,k,day);
    if(!subject)return {missing:true};
    return {subject,networkSubject:"guest-network:"+await network(request,k,day),networkLimit:cfg.units};
  }catch{return {unavailable:true};}
}
export async function handleGuestSession(request,env){
  if(request.method!=="POST")return json({error:"Metode tidak didukung."},405,{Allow:"POST"});
  if(request.headers.get("Origin")!==new URL(request.url).origin)return json({error:"Origin tidak valid."},403);
  if(env.BOR_SIGNED_GUEST_ENABLED!=="true")return json({ok:true,enabled:false});
  const cfg=config(env);
  if(!cfg)return json({error:"Sesi tamu belum tersedia.",code:"guest_session_unavailable"},503);
  try{
    const day=usageDay(),k=await key(cfg);
    if(await readIdentity(request,k,day))return json({ok:true,enabled:true});
    const net=await network(request,k,day);
    if(await consumeUsage(env,day,"guest-mint:"+net,1,cfg.sessions)===null)
      return json({error:"Batas pembuatan sesi tamu pada jaringan ini tercapai. Masuk dengan Google atau coba lagi besok.",code:"guest_network_limit"},429,{"Retry-After":String(secondsUntilNextUtcDay())});
    const payload=day+"."+hex(crypto.getRandomValues(new Uint8Array(16)));
    const token=payload+"."+await mac(k,"guest-cookie-v1:"+payload);
    return json({ok:true,enabled:true},200,{"Set-Cookie":COOKIE+"="+token+"; Path=/; Max-Age="+secondsUntilNextUtcDay()+"; Secure; HttpOnly; SameSite=Lax"});
  }catch{return json({error:"Sesi tamu belum tersedia.",code:"guest_session_unavailable"},503);}
}
