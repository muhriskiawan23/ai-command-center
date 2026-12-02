// Parse only Wrangler's single-column migration inventory; fail closed.
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
const exa='0030_exa_search_provider_usage.sql';
const images=['0012_image_jobs.sql','0016_image_chat_history.sql'];
const states={before:[...images,exa],isolated:[exa],after:images,empty:[]};
export function verifyExaMigrationInventory(output,phase){
  if(!Object.hasOwn(states,phase)||typeof output!=='string'||!output.trim()||output.length>32768)
    throw Error('Invalid Exa migration inventory');
  const clean=output.replace(/\x1b\[[0-9;]*m/g,'');
  const rows=clean.split(/\r?\n/).map(s=>s.match(/^\s*│\s*([^│]+?)\s*│\s*$/)?.[1]?.trim()).filter(s=>s&&s!=='Name');
  const expected=states[phase];
  if(expected.length){
    if(!/Migrations to be applied:/i.test(clean)||rows.length!==expected.length||rows.some((s,i)=>s!==expected[i]))
      throw Error('Unexpected migration inventory; stop before further writes');
  }else if(rows.length||!/No migrations (?:to apply|to be applied|found)/i.test(clean)){
    throw Error('Exa migration is not proven applied');
  }
  return {phase,pending:rows.length};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{
    const [file,phase]=process.argv.slice(2);
    console.log(JSON.stringify(verifyExaMigrationInventory(readFileSync(file,'utf8'),phase)));
  }catch(error){console.error('BLOCKED:',error.message);process.exitCode=1;}
}
