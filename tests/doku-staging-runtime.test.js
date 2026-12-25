import test from 'node:test';
import assert from 'node:assert/strict';
import {createDokuStagingRuntime} from '../src/doku-staging-runtime.js';
test('production and incomplete staging bindings remain disabled',()=>{
 const db={},bucket={};
 for(const env of [undefined,{}, {BOR_DOKU_STAGE:'production',BOR_DOKU_STORAGE_ATTESTED:'true',BOR_COMMERCIAL_DB:db,BOR_LIBRARY_BUCKET:bucket},{BOR_DOKU_STAGE:'isolated-staging',BOR_COMMERCIAL_DB:db,BOR_LIBRARY_BUCKET:bucket},{BOR_DOKU_STAGE:'isolated-staging',BOR_DOKU_STORAGE_ATTESTED:'true',BOR_COMMERCIAL_DB:db},{BOR_DOKU_STAGE:'isolated-staging',BOR_DOKU_STORAGE_ATTESTED:'true',BOR_COMMERCIAL_DB:db,BOR_LIBRARY_BUCKET:bucket,DB:db}])assert.equal(createDokuStagingRuntime(env),null);
});
