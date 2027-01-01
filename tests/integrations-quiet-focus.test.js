import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const source=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
const sectionSource=source.slice(source.indexOf('function renderIntegrationCategory(){'),source.indexOf('function openIntegrationCatalog('));
function setup(){
 const categories=['explore','connectors','mcp','plugins'];
 const buttons=categories.map(integrationCategory=>({dataset:{integrationCategory},setAttribute(name,value){this[name]=value}}));
 const card=textContent=>({textContent,hidden:false});
 const native=[card('Web search'),card('File analysis')],connector=[card('GitHub'),card('Notion')];
 const sections=[['native',native],['connector',connector]].map(([integrationSection,cards])=>({dataset:{integrationSection},querySelectorAll:()=>cards}));
 const nodes=Object.fromEntries(['pluginSearch','integrationMcp','integrationExtensions','integrationExploreNote','integrationEmpty'].map(id=>[id,{value:'',hidden:false}]));
 nodes.integrationCategories={querySelectorAll:()=>buttons};
 const context=vm.createContext({$:id=>nodes[id],pluginsDialog:{querySelectorAll:()=>sections},pluginText:s=>s});
 vm.runInContext('let integrationCategory="explore";'+sectionSource,context);
 const select=category=>context.setIntegrationCategory(category);
 select('explore');
 return {nodes,buttons,native,connector,sections,select,render:context.renderIntegrationCategory};
}
test('Explore and Connectors display only appropriate integration rows',()=>{
 const {select,buttons,native,connector,sections,nodes}=setup();
 assert.ok([...native,...connector].every(c=>!c.hidden));
 select('connectors');
 assert.ok(native.every(c=>c.hidden));assert.ok(connector.every(c=>!c.hidden));
 assert.equal(sections[0].hidden,true);assert.equal(buttons[1]['aria-pressed'],'true');
 assert.equal(nodes.integrationExploreNote.hidden,true);
 select('invalid');
 assert.equal(buttons[1]['aria-pressed'],'true');
});
test('MCP and Plugins display unavailable states without a catalog or search',()=>{
 const {select,nodes,sections,buttons}=setup();
 select('mcp');assert.equal(nodes.integrationMcp.hidden,false);
 assert.equal(nodes.integrationExtensions.hidden,true);assert.equal(nodes.pluginSearch.hidden,true);
 assert.ok(sections.every(s=>s.hidden));
 select('plugins');assert.equal(nodes.integrationExtensions.hidden,false);
 assert.equal(nodes.integrationMcp.hidden,true);assert.equal(buttons[3]['aria-pressed'],'true');
 assert.equal(nodes.integrationEmpty.hidden,true);
});
test('Search is category scoped, case insensitive, handles no matches and resets on navigation',()=>{
 const {select,nodes,native,connector,render}=setup();
 select('connectors');nodes.pluginSearch.value=' github ';render();
 assert.equal(connector[0].hidden,false);assert.equal(connector[1].hidden,true);
 nodes.pluginSearch.value='Web search';render();assert.ok(native.every(c=>c.hidden));
 assert.equal(nodes.integrationEmpty.hidden,false);
 select('explore');assert.equal(nodes.pluginSearch.value,'');
 assert.equal(nodes.integrationEmpty.hidden,true);assert.ok(native.every(c=>!c.hidden));
});
