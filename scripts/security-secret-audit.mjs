// Offline credential exposure guard. Never print matched strings, filenames or git output.
import { spawnSync, spawn } from 'node:child_process';
import { readFileSync, lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

const rules = [
  ['bor-developer', /borai_live_[A-Za-z0-9_-]{30,128}/],
  ['tavily', /tvly-[A-Za-z0-9_-]{24,}/],
  ['openai', /sk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}/],
  ['github', /(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{50,})/],
  ['aws-access-id', /(?:AKIA|ASIA)[A-Z0-9]{16}/],
  ['slack', /xox[baprs]-[A-Za-z0-9-]{20,}/],
  ['payment-live', /(?:sk_live_|Mid-server-)[A-Za-z0-9_-]{20,}/],
  ['private-key', /-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----\s*\r?\n[A-Za-z0-9+/=]{32,}/],
];
export function classify(text) {
  return rules.filter(([, re]) => re.test(text)).map(([name]) => name);
}
const MAX = 16 * 1024 * 1024;
function git(args) {
  const p = spawnSync('git', args, {maxBuffer: MAX, encoding: 'utf8', stdio: ['ignore','pipe','pipe']});
  if (p.status !== 0 || p.error) throw Error('git_scan_incomplete');
  return p.stdout;
}
function collect(counts, text) {
  for (const type of classify(text)) counts[type] = (counts[type] || 0) + 1;
}
function scanFile(path, counts, stats) {
  const st = lstatSync(path);
  if (!st.isFile() || st.size > MAX) {stats.unscanned++; return;}
  const bytes = readFileSync(path);
  if (bytes.includes(0)) {stats.binary++; return;}
  collect(counts, bytes.toString('utf8'));
  stats.textFiles++;
}
function scanDirectory(dir, counts, stats) {
  for (const entry of readdirSync(dir, {withFileTypes:true})) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) scanDirectory(path, counts, stats);
    else scanFile(path, counts, stats);
  }
}
// History scan covers added and removed textual lines, including adjacent PEM body lines.
// Binary diffs and credentials without recognized formats require a separate audit.
async function scanHistory(counts, stats) {
  if (git(['rev-parse','--is-shallow-repository']).trim() !== 'false') throw Error('shallow_history');
  const p = spawn('git',['log','--all','--full-history','-m','-p','--no-renames','--no-color','--no-ext-diff','--no-textconv','--format='],{stdio:['ignore','pipe','ignore']});
  const done = new Promise(resolve => {p.on('error',()=>resolve(-1));p.on('close',resolve);});
  let previous = '', previousSign = '';
  for await (const line of createInterface({input:p.stdout,crlfDelay:Infinity})) {
    if (/^Binary files |^GIT binary patch/.test(line)) stats.binaryDiffs++;
    if (!/^[+-]/.test(line) || /^(?:\+\+\+|---) /.test(line)) {previous='';previousSign='';continue;}
    const sign=line[0], value=line.slice(1);
    if (value.length > MAX) {stats.unscanned++;previous='';previousSign='';continue;}
    collect(counts,value);
    if (previousSign===sign && /-----BEGIN .*PRIVATE KEY-----/.test(previous)) {
      if (classify(previous+'\n'+value).includes('private-key')) counts['private-key']=(counts['private-key']||0)+1;
    }
    previous=value;previousSign=sign;
    stats.historyLines++;
  }
  if (await done !== 0) throw Error('git_history_incomplete');
}
export async function audit({history=false, build=false}={}) {
  const counts = Object.create(null);
  const stats = {textFiles:0,binary:0,binaryDiffs:0,historyLines:0,unscanned:0};
  for (const path of git(['ls-files','-z']).split('\0').filter(Boolean)) scanFile(path,counts,stats);
  if (build) scanDirectory('.wrangler/deploy',counts,stats);
  if (history) await scanHistory(counts,stats);
  return {counts,stats,history,build,pass:Object.keys(counts).length===0 && stats.unscanned===0};
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    const args=process.argv.slice(2);
    if(args.some(x=>!['--history','--build'].includes(x))) throw Error('invalid_arguments');
    const result=await audit({history:args.includes('--history'),build:args.includes('--build')});
    console.log(JSON.stringify(result));
    if(!result.pass)process.exitCode=1;
  } catch {
    console.error('Credential audit incomplete. No raw data emitted.');
    process.exitCode=1;
  }
}
