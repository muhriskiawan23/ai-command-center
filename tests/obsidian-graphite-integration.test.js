import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const read = name => readFileSync(new URL('../public/'+name,import.meta.url),'utf8');
test('Graphite persists across app surfaces without replacing unrelated preferences',()=>{
  const storage = new Map([['borai-density-preference','comfortable']]);
  function boot(){
    const root={dataset:{}},window={},meta={setAttribute(k,v){this[k]=v}};
    vm.runInNewContext(read('workspace-theme.js'),{window,document:{documentElement:root,querySelector:()=>meta},localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)},matchMedia:()=>({matches:false,addEventListener(){}})});
    return {root,window,meta};
  }
  const initial=boot();assert.equal(initial.root.dataset.theme,'light');
  initial.window.BORTheme.set('graphite');
  assert.equal(initial.root.dataset.theme,'graphite');
  assert.equal(initial.meta.content,'#303236');
  assert.equal(storage.get('borai-theme-preference'),'graphite');
  const reload=boot();assert.equal(reload.root.dataset.theme,'graphite');
  assert.equal(reload.window.BORDisplay.density,'comfortable');
  reload.window.BORTheme.set('invalid');assert.equal(reload.root.dataset.theme,'graphite');
  reload.window.BORTheme.set('light');assert.equal(boot().root.dataset.theme,'light');
});
test('all app surfaces load the shared palette without preview API or banner',()=>{
  for(const file of ['index.html','library.html','paket.html']){
    const html=read(file);assert.match(html,/obsidian-quantum\.css/);assert.match(html,/bor-buttons\.css/);assert.doesNotMatch(html,/preview-api\.js|quiet-preview-banner/);
    if(file!=='library.html')assert.match(html,/value="graphite"/);
  }
  assert.match(read('obsidian-quantum.css'),/data-theme="graphite"/);
  assert.doesNotMatch(read('app.js'),/previewTaskRequest|openPreviewTaskEditor/);
});
