// One-shot UI-only version upload. Never deploys, migrates or changes secrets.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
const source='21bd866dbc669791bc56b86b8056b2baa2863ba5',old='9ceb371f-77af-4b0c-b746-3cf5785de437',account='1698b70193eb133044e9fb07e39b7740';
const checks={"/app.css":"be80d7d4d7e230da1f113c17a5f2c778f571d953d493ebbc4a032796c8dccc9c","/app.js":"64f683a6f3e2f2f36b6b605a33a3b97900c63a2de4f5045b5072503b0812559d","/apple-touch-icon.png":"b17b96732d6248ea38ad9dd9d3cf95900dfb7c6bcc850d540a7ca7651e476d26","/automation-schedule-view.js":"fda4091ac19a22130f08cc8833b2c96d06ca16f283e2e0ffc251c3b81663a771","/billing-account-status.js":"8fd05c018fff481adda34f5caa25f65ad354273c296a4e90e9b0077fb06a4863","/checklist.js":"e7037fab6f1106a3e6f8d1e9ecb6794342984949772b454421e80a135ccc8b11","/csv-reader.js":"09b9f08dfbd8822cb8cc17cbc3885ef5616a7b3ced84b5f90982205e4a113abc","/docx-reader.js":"2b379918415d8ec9249343b2e2c356b8319d6ac629cf6e89b813a28ac7fee86a","/email-draft.js":"e840b28b02e1dffefef1883c4671bdf285707173f7363742dc23db8509f060f1","/favicon.ico":"c579f8ff17789a51a6575bf6bf9d0f335e5138aab8e2906106ddc6c0aa9ca8d9","/google-forms.js":"7213176149927d58e3b289911698bbebc9bc84f23c1f6db2384aa535abaea7e0","/google-grounding.js":"ce5a83fcf04c328339898606fadfebdc36104beefb6076cfb9f81d7bdfa764d6","/i18n-extended.js":"2288b3ceeb068e571d900a3ba4f334922efe8077f01dbb999462b87e322ee62b","/i18n-plugins.js":"2b0b20653d6670d9a6e9f86cd7399d408c4f0743f9a3198070ed20bf4f2d1595","/i18n.js":"558e937389ad8de411bdbf617084d8f89c365df5f29de34539b5ea162f33d72f","/icon-192.png":"d1e93e6a5de9bbbc1cc0337cea0205c2403d3ea4b4bdf358ddda0f51f41123c4","/icon-512.png":"4f6f21af6fc86569826ad1ac7f5443b0a04e347075654d2e522848b774a41ead","/icon.svg":"be50f7785b96da68e0f12e259959bf0636f92138c79d3b38b65fc4c0c3744476","/image-intent.js":"dd5eb32c73f5d38cdec4498676779d7c77e8cfe047fc1c4bb6cf2627e5aa1410","/image-ocr.js":"50538d03a87b0469f42a8b6ae5ba85cb8b404dce487b77fbcac5a9a8fc40c0dc","/image-vision.js":"44f51c5794518cf6e5f30724a0d3e1169b6cab24ec77973bc949aa8aa49236ae","/index.html":"cedaf8aa78c027927de35814f2a607d85955c63722363f3027bf592afa9d664a","/logo-mark.svg":"ebee397d3c4478e0a4f509cdc1abeb45d7438eee0a18652508b6d121efcb2fb4","/manifest.webmanifest":"b5287968e864799f94cc81eca0bc740acbd74d6b96660daca675e2408efcbf3a","/markdown-renderer.js":"32b8b5cd38aeeb6e4f4d1f87529ab7633d2bd0ce1b7a1919a39102313827f03d","/media-validation.js":"b832a8e3dafaf0896286273464ce3ec7e9f6d27fee850f7ea10de60e80f3c61d","/paket.css":"fd7ece897a976331264d0774ebd12f47fa2b5de23b5195c9b8aaa4a8358acca5","/paket.html":"ba819889a6bb160260a465ec3a2cf7619a3342ac25081a8c6a1b0611a9355b26","/pdf-ocr.js":"c5182e1084675de823437ae9a3cc76797f2b34a2be2e1a7341f4f7bbd046c36f","/pptx-reader.js":"5e00799d9448c38b4c42ad3ffe9297c972ce77bdbfaae018f8dac61224b46de2","/widget.js":"396c0570fc333f30067ebb6f45e2f786f52c0f825529fa85b6223b5345532330","/workspace-icons.svg":"3f46ff6a7652733e2cf08cd64ee21a8b48fc16a5e20cd3436b396b058bec4f2a","/workspace-theme.js":"33ddd89a0e0cc8347fd07c20f15a4ed9d24cef1016631759c076a5c7629c2202","/workspace.css":"3e838259f47f7e1a4c69ac0d5938591c41395b03025164307057e89eb63a1b62","/workspace.js":"1f48a917f3bc89b29e4037384c05a58a1c785f8818298defdf2048577b199760","/xlsx-reader.js":"e6c605a5728317bca83cdd5d4dec2e6702a9ad354f891c30862fb479e50bd78f"};
const manifest={"/app.css":{"hash":"975870b8443c6847d310df1955e03c93","size":48335},"/app.js":{"hash":"afe041594a560c1b25b250f8fe84024b","size":184950},"/apple-touch-icon.png":{"hash":"80888ebd919b171b273f7ec3989b8e64","size":9431},"/automation-schedule-view.js":{"hash":"8dabbafdd8633ad11a7bfdeb759320ab","size":4223},"/billing-account-status.js":{"hash":"76f432d6a9f4b37a8cc6c92661e293c5","size":2647},"/checklist.js":{"hash":"8b55ea33266ac367dfa2be4174df3ee9","size":970},"/csv-reader.js":{"hash":"cdea6086033078148f5040b7114092d1","size":7255},"/docx-reader.js":{"hash":"9f9476cf64488e976bab3bd4bab7a454","size":9342},"/email-draft.js":{"hash":"fb0e3be363a7b95352e2769bb890e431","size":1227},"/favicon.ico":{"hash":"7dbf394a3b0e0a005b6b7da5601193fd","size":3299},"/google-forms.js":{"hash":"548e8fb1c6f01181b470e546d489175f","size":4868},"/google-grounding.js":{"hash":"cf9466f4fc5fcd775f25316340535971","size":2142},"/i18n-extended.js":{"hash":"83df0049d2a82d1bf5425f5fedf7920b","size":53598},"/i18n-plugins.js":{"hash":"5cf46425951c6c7ad7ef2d6f011d0b4b","size":25553},"/i18n.js":{"hash":"38525644378856e90330914fc26e821d","size":80380},"/icon-192.png":{"hash":"b727eabdbd88d1034e3f8549d2a165ef","size":10104},"/icon-512.png":{"hash":"5deb4d98d6ec5fd3bb8ec009799ae4d1","size":44073},"/icon.svg":{"hash":"fb6702bec08e44ac8dec6a56a57a0d68","size":1459},"/image-intent.js":{"hash":"58f2e1eb092cc38682bcfc0b1f83ea5f","size":3453},"/image-ocr.js":{"hash":"77d2697d2feb2d389f1855b47683ac49","size":4260},"/image-vision.js":{"hash":"52ee5cd461e8cecfef6e7e427df2cc94","size":3379},"/index.html":{"hash":"6cb694e6e52ec9dc88ef31c0de58c337","size":48553},"/logo-mark.svg":{"hash":"eb88cc5d652fd9ead0e8c4c084f5faf5","size":1359},"/manifest.webmanifest":{"hash":"a38bf378d493817b3cf69fa3e3525727","size":562},"/markdown-renderer.js":{"hash":"1a5bd2f9dd26bc4402004a815990f8db","size":7088},"/media-validation.js":{"hash":"190fd9db625a639cc5f63d83fb5efa71","size":6295},"/paket.css":{"hash":"aead408c789b89f7403128a78c28aa46","size":4811},"/paket.html":{"hash":"b9fc2a55d3d6c5c9d46113d30246b196","size":9248},"/pdf-ocr.js":{"hash":"0249f67cf4b3dd2b7352747c3d85aa4e","size":5641},"/pptx-reader.js":{"hash":"728a79decdf0f48693999a54234fd776","size":4360},"/widget.js":{"hash":"b74995996d86b91946abad03d81ab626","size":4711},"/workspace-icons.svg":{"hash":"4e0217bcb376f78274ef16d749c8b88d","size":8048},"/workspace-theme.js":{"hash":"26b5f60a07d2b8efb75895e482e14f02","size":898},"/workspace.css":{"hash":"41dc7caa38695522481da328e1dfae5e","size":50286},"/workspace.js":{"hash":"4cc04126ad3aa5ef8c40340513ce424b","size":1611},"/xlsx-reader.js":{"hash":"d43e7f15553e34d7ebe8a60efec086e1","size":7140}};
const sha=b=>createHash('sha256').update(b).digest('hex');
const token=process.env.CLOUDFLARE_API_TOKEN;
assert.ok(token&&process.env.CLOUDFLARE_ACCOUNT_ID===account,'Build credentials unavailable or wrong account');
const root='https://api.cloudflare.com/client/v4/accounts/'+account+'/workers',worker=root+'/scripts/ai-command-center',versions=root+'/workers/ai-command-center/versions/';
const MIME={'.html':'text/html','.css':'text/css','.js':'application/javascript','.svg':'image/svg+xml','.png':'image/png','.ico':'image/x-icon','.webmanifest':'application/manifest+json'};
const payloads=new Map();
const files=fs.readdirSync('public').map(n=>'/'+n).sort();
assert.deepEqual(files,Object.keys(checks).sort());
for(const name of files){
 const f='public'+name;assert.ok(fs.lstatSync(f).isFile());
 const bytes=fs.readFileSync(f),m=manifest[name];
 assert.equal(sha(bytes),checks[name],name+' checksum');assert.equal(bytes.length,m.size,name+' size');
 const mime=MIME[path.extname(name)];assert.ok(mime);
 payloads.set(m.hash,{base64:bytes.toString('base64'),mime});
}
console.log('Reviewed CI assets verified: '+files.length+'/36');
async function api(url,method='GET',body,auth=token){
 const headers={Authorization:'Bearer '+auth};
 if(body&&!(body instanceof FormData)){headers['Content-Type']='application/json';body=JSON.stringify(body);}
 const r=await fetch(url,{method,headers,body,redirect:'error',signal:AbortSignal.timeout(30000)});
 if(!r.ok)throw Error('Cloudflare request '+method+' failed HTTP '+r.status);
 const j=await r.json();if(!j.success)throw Error('Cloudflare request rejected');return j.result;
}
async function assertActive(){const d=await api(worker+'/deployments');const v=d.deployments?.[0]?.versions;assert.ok(v?.length===1&&v[0].version_id===old&&v[0].percentage===100,'Production changed');}
async function assertLatest(){const v=await api(versions+'latest');assert.equal(v.id,old,'Latest changed');return v;}
await assertActive();const before=await assertLatest();
assert.equal(before.number,746);assert.equal(before.bindings.length,68);assert.equal(before.bindings.filter(b=>b.type==='secret_text').length,14);
assert.ok(before.assets?.config&&before.compatibility_flags.includes('fetch_redirect_error'));
const cfg=before.bindings.find(b=>b.name==='BOR_CORE_RELEASE_CONFIG');assert.equal(cfg?.text,'{"version":1,"enabled":[]}');
const session=await api(worker+'/assets-upload-session','POST',{manifest});assert.ok(session.jwt&&Array.isArray(session.buckets));
let completion=session.buckets.length===0?session.jwt:null;
let uploadedCount=0;
for(const bucket of session.buckets){
 const form=new FormData();
 for(const hash of bucket){const f=payloads.get(hash);assert.ok(f,'Unknown asset bucket');form.append(hash,new Blob([f.base64],{type:f.mime}),hash);uploadedCount++;}
 const uploaded=await api(root+'/assets/upload?base64=true','POST',form,session.jwt);
 if(uploaded?.jwt)completion=uploaded.jwt;
}
assert.ok(completion,'No completion token');
await assertActive();await assertLatest();
const candidate=await api(versions+'latest?deploy=false','PATCH',{assets:{jwt:completion,config:before.assets.config},annotations:{'workers/commit_sha':source,'workers/pull_request_number':'729','workers/message':'PR729 UI-only asset update; exact production v746 backend and bindings'}});
assert.ok(/^[0-9a-f-]{36}$/.test(candidate.id??''));
console.log('Inactive candidate: '+candidate.id+'; uploaded assets: '+uploadedCount);
const after=await api(versions+candidate.id+'?include=modules'),previous=await api(versions+old+'?include=modules');
const normalize=x=>Array.isArray(x)?x.map(normalize):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,normalize(x[k])])):x;
const same=(x,y,label)=>{if(JSON.stringify(normalize(x))!==JSON.stringify(normalize(y)))throw Error(label+' parity mismatch');};
const order=x=>[...x].sort((a,b)=>a.name.localeCompare(b.name));
same(order(before.bindings),order(after.bindings),'Binding inventory');assert.ok(previous.modules?.length&&after.modules?.length);same(order(previous.modules),order(after.modules),'Code bytes');same(before.assets.config,after.assets.config,'Asset routing');same(before.compatibility_flags,after.compatibility_flags,'Runtime flags');same(before.compatibility_date,after.compatibility_date,'Runtime date');
await assertActive();console.log('PASS: inactive version uploaded; exact backend, binding and runtime parity. No deployment.');
