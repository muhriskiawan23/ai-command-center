import test from 'node:test';
import assert from 'node:assert/strict';
import {parseExactStringToolArguments as parse} from '../src/core/tool-arguments.js';
const schema = (...names) => ({type:'object',additionalProperties:false,properties:Object.fromEntries(names.map(name=>[name,{type:'string'}])),required:names});
test('accepts exact object and JSON arguments including empty schema',()=>{
  assert.deepEqual(parse('{}',schema()),{});
  assert.deepEqual(parse({repository:'owner/repo'},schema('repository')),{repository:'owner/repo'});
  const value=parse('{"path":"README.md","repository":"owner/repo"}',schema('repository','path'));
  assert.deepEqual(value,{repository:'owner/repo',path:'README.md'});assert.ok(Object.isFrozen(value));
});
test('unknown, missing and non-string fields fail closed',()=>{
  for(const raw of [{},{repository:'owner/repo',userId:'other'},{repository:3},{repository:[]},{repository:null},{repository:'  '},'{broken','[]','null'])
    assert.equal(parse(raw,schema('repository')),null);
  assert.equal(parse({unexpected:'value'},schema()),null);
});
test('inherited fields, symbols and accessors rejected without reading getters',()=>{
  let reads=0;const getter={get repository(){reads++;return 'owner/repo';}};
  for(const raw of [Object.create({repository:'owner/repo'}),getter,{repository:'owner/repo',[Symbol('extra')]:1},JSON.parse('{"repository":"owner/repo","__proto__":{}}')])
    assert.equal(parse(raw,schema('repository')),null);
  assert.equal(reads,0);
});
test('bounds apply to serialized strings and direct objects',()=>{
  assert.equal(parse(' '.repeat(4001),schema()),null);
  assert.equal(parse({repository:'x'.repeat(4001)},schema('repository')),null);
  assert.equal(parse({repository:'x'.repeat(3000),path:'y'.repeat(2000)},schema('repository','path')),null);
});
test('unsupported schemas cannot silently become permissive',()=>{
  for(const shape of [{...schema('repository'),additionalProperties:true},{...schema('repository'),required:[]},{...schema('repository'),required:['other']},{...schema('repository'),properties:{repository:{type:'integer'}}}])
    assert.equal(parse({repository:'owner/repo'},shape),null);
});
