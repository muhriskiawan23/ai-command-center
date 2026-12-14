// Offline credential exposure guard. Never print matched strings, filenames or git output.
import { spawnSync, spawn } from 'node:child_process';
import { readFileSync, lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';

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
// Exact reviewed synthetic fixture digests. Current tracked/build matches always block.
// Historical-only classification is limited to these values, not prefixes or paths.
// Digests pin the two historical literals independently identified in mocked widget tests.
const knownWidgetFixtureDigests = new Set([
  '5d5e698cc94b68dcf5bad0b54523588dbaa1aa283f76718e35a97e35cba442f3',
  '05781aaad772b56a303a08c27718f021c4fe2165fa9596067f55301e7d675c65',
]);
// Stage 3 sandbox fixture: four reviewed blobs, no corresponding Worker or D1 remains.
// Review evidence: issue #606 and draft #624. Never use as a live credential.
const knownStage3FixtureDigest = 'c69bf93e48a07d2b34d888a9dea623417feac9d57baec2d9a53540b57585be5f';
const reviewedHistoryCategories = new Set(['bor-developer-known-widget-fixture','bor-developer-known-stage3-fixture']);
export function classify(text) {
  const out = [];
  for (const [name, re] of rules) {
    if (name !== 'bor-developer') { if (re.test(text)) out.push(name); continue; }
    const kinds = new Set();
    for (const match of text.matchAll(new RegExp(re.source, 'g'))) {
      const digest = createHash('sha256').update(match[0]).digest('hex');
      kinds.add(knownWidgetFixtureDigests.has(digest) ? 'bor-developer-known-widget-fixture' : digest === knownStage3FixtureDigest ? 'bor-developer-known-stage3-fixture' : name);
    }
    out.push(...kinds);
  }
  return out;
}
// Bounded raw-byte scan, not archive decompression or a complete binary audit.
// Check both UTF-16 alignments and byte orders for recognizable embedded keys.
export function classifyBytes(bytes) {
  const found = new Set(classify(bytes.toString('utf8')));
  for (const offset of [0, 1]) {
    const length = (bytes.length - offset) & ~1;
    if (length <= 0) continue;
    const view = bytes.subarray(offset, offset + length);
    for (const type of classify(view.toString('utf16le'))) found.add(type);
    const swapped = Buffer.from(view).swap16();
    for (const type of classify(swapped.toString('utf16le'))) found.add(type);
  }
  return [...found];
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
  if (bytes.includes(0)) {
    stats.binary++;
    for (const type of classifyBytes(bytes)) counts[type] = (counts[type] || 0) + 1;
    stats.binaryScanned++;
    return;
  }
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
// Full reachable blob scanning below additionally covers historical binary snapshots.
async function scanHistory(counts, stats) {
  if (git(['rev-parse','--is-shallow-repository']).trim() !== 'false') throw Error('shallow_history');
  const p = spawn('git',['log','--all','HEAD','--full-history','-m','-p','--no-renames','--no-color','--no-ext-diff','--no-textconv','--format='],{stdio:['ignore','pipe','ignore']});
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
// Read each reachable Git blob once, including detached HEAD and deleted files.
// Bounded batches prevent a malformed or enormous history from passing silently.
function batchGit(args, input, maxBuffer=MAX) {
  const p = spawnSync('git', ['--no-replace-objects', ...args], {input,maxBuffer,stdio:['pipe','pipe','pipe'],timeout:60000});
  if (p.status !== 0 || p.error) throw Error('git_blob_scan_incomplete');
  return p.stdout;
}
function scanHistoryBlobs(counts, stats, diagnostic) {
  const ids = batchGit(['rev-list','--objects','--no-object-names','--all','HEAD'], '').toString('ascii').trim().split('\n');
  if (!ids.length || ids.length > 100000 || ids.some(id=>! /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(id))) throw Error('git_blob_inventory_incomplete');
  const unique = [...new Set(ids)];
  const meta = batchGit(['cat-file','--batch-check'],unique.join('\n')+'\n').toString('ascii').trim().split('\n');
  if (meta.length !== unique.length) throw Error('git_blob_inventory_incomplete');
  const blobs = [];
  let total = 0;
  for (let i=0;i<meta.length;i++) {
    const m = /^(\S+) (blob|tree|commit|tag) (0|[1-9][0-9]*)$/.exec(meta[i]);
    if (!m || m[1] !== unique[i] || !Number.isSafeInteger(Number(m[3]))) throw Error('git_blob_inventory_incomplete');
    if (m[2] !== 'blob') continue;
    const size = Number(m[3]);
    if (size > MAX) {stats.unscanned++; continue;}
    total += size;
    if (total > 512 * 1024 * 1024) throw Error('git_blob_budget_exceeded');
    blobs.push({id:m[1],size});
  }
  for (let i=0;i<blobs.length;) {
    const group = [];
    let size = 0;
    while (i<blobs.length && group.length<256 && size+blobs[i].size+128<=32*1024*1024) {
      size += blobs[i].size+128;
      group.push(blobs[i++]);
    }
    const output = batchGit(['cat-file','--batch'],group.map(b=>b.id).join('\n')+'\n',32*1024*1024);
    let offset=0;
    for (const b of group) {
      const end=output.indexOf(10,offset);
      if (end<0 || output.toString('ascii',offset,end)!==`${b.id} blob ${b.size}` || output[end+1+b.size]!==10) throw Error('git_blob_frame_invalid');
      const bytes=output.subarray(end+1,end+1+b.size);
      const binary=bytes.includes(0);
      if (binary) stats.historyBinaryBlobs++;
      const kinds=binary?classifyBytes(bytes):classify(bytes.toString('utf8'));
      for (const type of kinds) counts[type]=(counts[type]||0)+1;
      if (diagnostic && kinds.includes('bor-developer')) {
        if (diagnostic.unknownBorBlobIds.length<64) diagnostic.unknownBorBlobIds.push(b.id);
        else diagnostic.truncated=true;
      }
      stats.historyBlobs++;
      stats.historyBlobBytes+=b.size;
      offset=end+2+b.size;
    }
    if (offset!==output.length) throw Error('git_blob_frame_invalid');
  }
}
export async function audit({history=false, build=false, historyLocations=false}={}) {
  if (historyLocations && !history) throw Error('invalid_arguments');
  const diagnostic=historyLocations?{unknownBorBlobIds:[],truncated:false}:null;
  const counts = Object.create(null);
  const stats = {textFiles:0,binary:0,binaryScanned:0,binaryDiffs:0,historyLines:0,historyBlobs:0,historyBinaryBlobs:0,historyBlobBytes:0,unscanned:0};
  for (const path of git(['ls-files','-z']).split('\0').filter(Boolean)) scanFile(path,counts,stats);
  if (build) scanDirectory('.wrangler/deploy',counts,stats);
  const historicalCounts=Object.create(null);
  if (history) { await scanHistory(historicalCounts,stats); scanHistoryBlobs(historicalCounts,stats,diagnostic); }
  const reviewedHistoricalFixtures=Object.create(null);
  for (const [type,count] of Object.entries(historicalCounts)) {
    if (reviewedHistoryCategories.has(type)) reviewedHistoricalFixtures[type]=count;
    else counts[type]=(counts[type]||0)+count;
  }
  return {counts,stats,history,build,reviewedHistoricalFixtures,...(diagnostic?{diagnostic}:{}),pass:Object.keys(counts).length===0 && stats.unscanned===0};
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    const args=process.argv.slice(2);
    if(args.some(x=>!['--history','--build','--history-locations'].includes(x))) throw Error('invalid_arguments');
    const result=await audit({history:args.includes('--history'),build:args.includes('--build'),historyLocations:args.includes('--history-locations')});
    console.log(JSON.stringify(result));
    if(!result.pass)process.exitCode=1;
  } catch {
    console.error('Credential audit incomplete. No raw data emitted.');
    process.exitCode=1;
  }
}
