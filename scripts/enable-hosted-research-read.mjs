// Staging-only second pilot: connector readiness and deterministic saved Research export.
export function enableHostedResearchRead(cfg) {
 const already=['BOR_CORE_TASKS_READ_ENABLED','BOR_CORE_JOURNAL_READ_ENABLED','BOR_CORE_JOURNAL_LIST_ENABLED'];
 const extra=['BOR_CORE_CONNECTORS_READ_ENABLED','BOR_CORE_RESEARCH_HANDOFF_ENABLED','BOR_CORE_STUDIO_REPORT_ENABLED'];
 if(cfg?.name!=='bor-ai-v3-app-staging'||cfg.workers_dev!==false||cfg.preview_urls!==false||
 cfg.d1_databases?.length!==1||cfg.d1_databases[0]?.database_id!=='b3df3d18-d572-428d-bce5-c1442a71f90f'||
 !cfg.vars?.GOOGLE_CLIENT_ID||Object.keys(cfg.vars).filter(k=>k.startsWith('BOR_CORE_')).length!==13||
 Object.entries(cfg.vars).some(([k,v])=>k.startsWith('BOR_CORE_')&&v!==(already.includes(k)?'true':'false'))||
 ['BOR_TEXT_AI_DAILY_USD_LIMIT','BOR_TEXT_BACKUP_DAILY_USD_LIMIT','BOR_PLUGIN_TOOL_DAILY_USD_LIMIT','BOR_WEB_SEARCH_DAILY_MICRO_USD'].some(k=>cfg.vars[k]!=='0')||
 cfg.vars.BOR_GITHUB_CHAT_TOOLS_ENABLED!=='false'||cfg.vars.BOR_WEB_SEARCH_MODE!=='off'||cfg.vars.BOR_WEB_SEARCH_KILL_SWITCH!=='true'||
 cfg.ai||cfg.services||cfg.routes||cfg.route||cfg.triggers||cfg.r2_buckets||cfg.queues)throw Error('invalid hosted research read baseline');
 return {...cfg,vars:{...cfg.vars,...Object.fromEntries(extra.map(k=>[k,'true']))}};
}
