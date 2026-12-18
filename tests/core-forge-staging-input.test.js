import test from 'node:test';
import assert from 'node:assert/strict';
import {parseForgeExpectedRevision} from '../src/core/forge-staging-http.js';

test('Forge staging accepts only canonical positive decimal journal revisions in range',()=>{
 assert.equal(parseForgeExpectedRevision('1'),1);
 assert.equal(parseForgeExpectedRevision('2'),2);
 assert.equal(parseForgeExpectedRevision('510'),510);
});
test('Forge staging rejects missing, zero, signed, padded, fractional and exponent revisions',()=>{
 for(const value of [null,undefined,'','0','00','01','+1','-1','1.0','1e0',' 1','1 ','511','999','999999999999999999999999'])assert.equal(parseForgeExpectedRevision(value),null,String(value));
});
test('Forge staging does not coerce JSON numbers, booleans or objects into revision strings',()=>{
 for(const value of [0,1,510,1.0,true,false,{},[]])assert.equal(parseForgeExpectedRevision(value),null);
});
