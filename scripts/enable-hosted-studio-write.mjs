// Validation-only third staging pilot: deterministic Studio writes, never provider execution.
export function enableHostedStudioWrite(cfg) {
 const prior=['BOR_CORE_TASKS_READ_ENABLED','BOR_CORE_JOURNAL_READ_ENABLED','BOR_CORE_JOURNAL_LIST_ENABLED','BOR_CORE_CONNECTORS_READ_ENABLED','BOR_CORE_RESEARCH_HANDOFF_ENABLED','BOR_CORE_STUDIO_REPORT_ENABLED'];
 const next=['BOR_CORE_STUDIO_INSPECT_ENABLED','BOR_CORE_STUDIO_REPORT_STORE_ENABLED'];
 if(cfg?.name!=='bor-ai-v3-app-staging'||cfg.workers_dev!==false||cfg.preview_urls!==false||
 cfg.d1_databases?.length!==1||cfg.d1_databases[0]?.database_id!=='b3df3d18-d572-428d-bce5-c1442a71f90f'||
 !cfg.vars?.GOOGLE_CLIENT_ID||Object.keys(cfg.vars).filter(k=>k.startsWith('BOR_CORE_')).length!==13||
 Object.entries(cfg.vars).some(([k,v])=>k.startsWith('BOR_CORE_')&&v!==(prior.includes(k)?'true':'false'))||
 ['BOR_TEXT_AI_DAILY_USD_LIMIT','BOR_TEXT_BACKUP_DAILY_USD_LIMIT','BOR_PLUGIN_TOOL_DAILY_USD_LIMIT','BOR_WEB_SEARCH_DAILY_MICRO_USD'].some(k=>cfg.vars[k]!=='0')||
 cfg.vars.BOR_GITHUB_CHAT_TOOLS_ENABLED!=='false'||cfg.vars.BOR_WEB_SEARCH_MODE!=='off'||cfg.vars.BOR_WEB_SEARCH_KILL_SWITCH!=='true'||
 ['ai','services','routes','route','triggers','r2_buckets','queues','kv_namespaces','durable_objects','workflows','hyperdrive'].some(k=>cfg[k]))throw Error('invalid hosted studio write baseline');
 return {...cfg,vars:{...cfg.vars,...Object.fromEntries(next.map(k=>[k,'true']))}};
}
