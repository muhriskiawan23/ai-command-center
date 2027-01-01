import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const source=readFileSync(new URL('../public/workspace-theme.js',import.meta.url),'utf8');
function setup(initial={},blocked=false){
 const storage=new Map(Object.entries(initial)),root={dataset:{}},queries=new Map();
 const matchMedia=query=>{if(!queries.has(query))queries.set(query,{matches:false,addEventListener(name,fn){this.listener=fn},change(value){this.matches=value;this.listener()}});return queries.get(query)};
 const window={};
 vm.runInNewContext(source,{window,document:{documentElement:root,querySelector:()=>null},localStorage:{getItem(k){if(blocked)throw Error();return storage.get(k)},setItem(k,v){if(blocked)throw Error();storage.set(k,v)}},matchMedia});
 return {root,storage,display:window.BORDisplay,media:queries.get('(prefers-reduced-motion: reduce)')};
}
test('display preferences default adaptive without writing data',()=>{
 const a=setup();assert.equal(a.root.dataset.density,'adaptive');assert.equal(a.root.dataset.motion,'standard');assert.equal(a.storage.size,0);
});
test('density follows valid stored preference and ignores invalid values',()=>{
 const a=setup({'borai-density-preference':'comfortable'});assert.equal(a.display.density,'comfortable');
 a.display.setDensity('compact');assert.equal(a.root.dataset.density,'compact');assert.equal(a.storage.get('borai-density-preference'),'compact');
 a.display.setDensity('unknown');assert.equal(a.root.dataset.density,'compact');
 assert.equal(setup({'borai-density-preference':'bogus'}).display.density,'adaptive');
});
test('OS reduced motion always wins and manual reduced works without storage',()=>{
 const a=setup({},true);a.display.setMotion('standard');a.media.change(true);assert.equal(a.root.dataset.motion,'reduced');
 a.media.change(false);assert.equal(a.root.dataset.motion,'standard');
 a.display.setMotion('reduced');assert.equal(a.root.dataset.motion,'reduced');
 a.media.change(true);a.media.change(false);assert.equal(a.root.dataset.motion,'reduced');
 a.display.setMotion('adaptive');assert.equal(a.root.dataset.motion,'standard');
});
