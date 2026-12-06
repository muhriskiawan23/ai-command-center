// Staging-only upload candidate: enable read-only Tasks + Journal, never execution.
export function enableHostedCoreRead(cfg) {
 const keys=['BOR_CORE_TASKS_READ_ENABLED','BOR_CORE_JOURNAL_READ_ENABLED','BOR_CORE_JOURNAL_LIST_ENABLED'];
 if(cfg?.name!=='bor-ai-v3-app-staging'||cfg.workers_dev!==false||cfg.preview_urls!==false||
 cfg.d1_databases?.length!==1||cfg.d1_databases[0]?.database_id!=='b3df3d18-d572-428d-bce5-c1442a71f90f'||
 !cfg.vars?.GOOGLE_CLIENT_ID||Object.keys(cfg.vars).filter(k=>k.startsWith('BOR_CORE_')).length!==13||
 Object.entries(cfg.vars).some(([k,v])=>k.startsWith('BOR_CORE_')&&v!=='false')||
 ['BOR_TEXT_AI_DAILY_USD_LIMIT','BOR_TEXT_BACKUP_DAILY_USD_LIMIT','BOR_PLUGIN_TOOL_DAILY_USD_LIMIT','BOR_WEB_SEARCH_DAILY_MICRO_USD'].some(k=>cfg.vars[k]!=='0')||
 cfg.ai||cfg.services||cfg.routes||cfg.route||cfg.triggers||cfg.r2_buckets||cfg.queues)throw Error('invalid hosted read-only staging baseline');
 return {...cfg,vars:{...cfg.vars,...Object.fromEntries(keys.map(k=>[k,'true']))}};
}
