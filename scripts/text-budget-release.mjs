import {assertRoutineBindingParity} from "./routine-release-binding-parity.mjs";

export const TEXT_BUDGET_FIELDS=Object.freeze(["BOR_TEXT_AI_DAILY_USD_LIMIT","BOR_TEXT_BACKUP_DAILY_USD_LIMIT"]);
export const APPROVED_TEXT_BUDGETS=Object.freeze(["0.10","0.15","1.00"]);
export function activeTextBudget(bindings){
 if(!Array.isArray(bindings))throw Error("Text budget bindings unavailable");
 const values=TEXT_BUDGET_FIELDS.map(name=>{
  const entries=bindings.filter(b=>b.name===name);
  if(entries.length!==1||entries[0].type!=="plain_text"||!APPROVED_TEXT_BUDGETS.includes(entries[0].text))throw Error("Unreviewed active text budget");
  return entries[0].text;
 });
 if(values[0]!==values[1])throw Error("Text provider caps must match");
 return values[0];
}
export function chooseTextBudget(bindings,action,context){
 if(!["unchanged","increase_015","rollback_010","increase_100","rollback_015"].includes(action))throw Error("Invalid text budget action");
 if(!context.preserveReader||!context.lunaPrimary)throw Error("Text budget review requires the existing Luna and Reader configuration");
 const before=activeTextBudget(bindings);
 if(action==="unchanged")return before;
 if([context.freeAction,context.publicAction,context.smokeAction,context.streamAction].some(x=>x!=="unchanged"))throw Error("Text budget change must preserve all feature flags");
 if(action==="increase_015"&&before==="0.10")return "0.15";
 if(action==="rollback_010"&&before==="0.15")return "0.10";
 // Explicit owner-approved increase from the current cap; revert only to that cap.
 if(action==="increase_100"&&before==="0.15")return "1.00";
 if(action==="rollback_015"&&before==="1.00")return "0.15";
 throw Error("Unexpected text budget transition");
}
export function assertTextBudgetParity(active,candidate,action,context,existingParity=assertRoutineBindingParity){
 const expected=chooseTextBudget(active?.resources?.bindings,action,context);
 if(activeTextBudget(candidate?.resources?.bindings)!==expected)throw Error("Candidate text budget differs from reviewed action");
 // The ONLY exception to the existing parity gate is the two explicitly
 // attested values. Preserve all metadata, binding identities and flags.
 const before=activeTextBudget(active.resources.bindings);
 const normalized={...candidate,resources:{...candidate.resources,bindings:candidate.resources.bindings.map(b=>TEXT_BUDGET_FIELDS.includes(b.name)?{...b,text:before}:b)}};
 return existingParity(active,normalized);
}
