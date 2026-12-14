// Shared sandbox timestamp policy. No network, ledger writes or grant authority.
export function parseDanaPaidTime(value,{notBeforeMs,expiresAtMs,observedAtMs}={}){
 if(![notBeforeMs,expiresAtMs,observedAtMs].every(Number.isSafeInteger)||notBeforeMs<0||expiresAtMs<=notBeforeMs||observedAtMs<notBeforeMs||expiresAtMs>=253402275600000||observedAtMs>=253402275600000)return null;
 if(typeof value!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+07:00$/.test(value))return null;
 const ms=Date.parse(value);
 if(!Number.isSafeInteger(ms)||new Date(ms+25200000).toISOString().slice(0,19)!==value.slice(0,19))return null;
 if(ms<notBeforeMs||ms>=expiresAtMs||ms>observedAtMs)return null;
 return ms;
}
