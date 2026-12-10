import test from 'node:test';
import assert from 'node:assert/strict';
import {parseDanaPaidTime} from '../src/dana-paid-time-policy.js';
const start='2026-12-09T22:00:00+07:00',end='2026-12-09T22:15:00+07:00',at=Date.parse(start),expires=Date.parse(end);
const window={notBeforeMs:at,expiresAtMs:expires,observedAtMs:expires+1000};
test('start inclusive, expiry exclusive',()=>{
 assert.equal(parseDanaPaidTime(start,window),at);
 assert.equal(parseDanaPaidTime('2026-12-09T22:14:59+07:00',window),expires-1000);
 assert.equal(parseDanaPaidTime(end,window),null);
 assert.equal(parseDanaPaidTime('2026-12-09T21:59:59+07:00',window),null);
});
test('reject future payment relative to observed server clock',()=>{
 assert.equal(parseDanaPaidTime('2026-12-09T22:00:01+07:00',{...window,observedAtMs:at}),null);
});
test('reject invalid date, offsets, or ambiguous time',()=>{
 for(const value of [null,'2026-02-30T22:00:00+07:00','2026-12-09T22:00:00Z','2026-12-09T22:00:00.000+07:00','2026-12-09T22:00:00+08:00'])assert.equal(parseDanaPaidTime(value,window),null);
});
test('invalid or missing server-owned bounds fail closed',()=>{
 for(const patch of [{notBeforeMs:undefined},{notBeforeMs:-1},{expiresAtMs:at},{observedAtMs:at-1},{observedAtMs:NaN},{expiresAtMs:Infinity}])assert.equal(parseDanaPaidTime(start,{...window,...patch}),null);
 assert.equal(parseDanaPaidTime(start),null);
});
