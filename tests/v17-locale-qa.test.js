import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const read=n=>readFileSync(new URL('../public/'+n,import.meta.url),'utf8');
const init=(choice='en',lang='id-ID')=>{
 const window={};let start,mutate;
 const root={dataset:{oqSurface:'pricing'},closest(){return null}};
 const el=(value,optOut=false)=>({value,closest(){return null},hasAttribute:k=>optOut&&k==='data-no-translate-attributes',getAttribute(k){return k==='aria-label'?this.value:null},setAttribute(k,v){if(k==='aria-label')this.value=v}});
 const label=el('Tampilan'),name=el('Tampilan',true);
 const body={matches(){return false},querySelectorAll(){return [label,name]}};
 const document={readyState:'loading',body,documentElement:root,addEventListener(ev,fn){start=fn},querySelector(){return null},createTreeWalker(){return {nextNode(){return null}}}};
 const ctx=vm.createContext({window,document,navigator:{language:lang,languages:[lang]},localStorage:{getItem(){return choice}},NodeFilter:{SHOW_TEXT:4},MutationObserver:class{constructor(fn){mutate=fn}observe(){}}});
 for(const n of ['i18n-extended.js','i18n-plugins.js','bor-ui-locales.js','i18n.js'])vm.runInContext(read(n),ctx);
 return {locale:window.BORLocale,document,root,label,name,start:()=>start(),mutate:r=>mutate(r)};
};
test('stored and device language resolve before deferred status callbacks',()=>{
 assert.equal(init('id').locale.current,'id');assert.equal(init('auto').locale.current,'id');
 assert.equal(init('invalid').locale.current,'en');assert.equal(init('en').locale.translate('Memeriksa ketersediaan pembayaran untuk akun Anda…'),'Checking payment availability for your account…');
 assert.equal(init('id').locale.translate('Memeriksa ketersediaan pembayaran untuk akun Anda…'),'Memeriksa ketersediaan pembayaran untuk akun Anda…');
});
test('known user label equal to translation key remains unchanged on initial and mutation passes',()=>{
 const q=init();q.start();assert.equal(q.label.value,'Appearance');assert.equal(q.name.value,'Tampilan');
 q.label.value='Terang';q.name.value='Terang';
 q.mutate([{type:'attributes',target:q.label,attributeName:'aria-label'},{type:'attributes',target:q.name,attributeName:'aria-label'}]);
 assert.equal(q.label.value,'Light');assert.equal(q.name.value,'Terang');
});
test('shared localization versions and user-authored names preserved in render paths',()=>{
 for(const name of ['index.html','paket.html','library.html']){assert.match(read(name),/bor-ui-locales\.js\?v=18/);assert.match(read(name),/i18n\.js\?v=18/)}
 assert.match(read('app.js'),/panel\.dataset\.noTranslateAttributes="";panel\.setAttribute\("aria-label",project\.title\)/);
 assert.match(read('app.js'),/uiLabel\("Hapus memori workspace:"\)\+" "\+m\.content/);
});
