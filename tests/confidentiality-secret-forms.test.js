import test from 'node:test';
import assert from 'node:assert/strict';
import { containsProtectedOutput } from '../src/confidentiality.js';

test('private salt and pepper bindings cannot be echoed verbatim or URL encoded',()=>{
  const env={USAGE_SALT:'fixture salt / + 1234',BOR_BILLING_SHADOW_PEPPER:'fixture pepper & 5678'};
  for(const value of Object.values(env))
    for(const text of [value,encodeURIComponent(value)])assert.equal(containsProtectedOutput(text,env),true);
});

test('credential output checks cover padded, unpadded, URL-safe and UTF-8 base64',()=>{
  const env={PROVIDER_TOKEN:'fixture+/test-1234',USAGE_SALT:'fixture-秘密-🙂-12345'};
  for(const value of Object.values(env)){
    const bytes=Buffer.from(value,'utf8');
    const forms=[bytes.toString('base64'),bytes.toString('base64').replace(/=+$/,''),bytes.toString('base64url')];
    for(const text of forms)assert.equal(containsProtectedOutput(text,env),true);
  }
});

test('malformed UTF-16 binding does not throw or bypass exact secret detection',()=>{
  const bad='fixture-secret-'+String.fromCharCode(0xd800);
  assert.equal(containsProtectedOutput(bad,{USAGE_SALT:bad}),true);
  assert.equal(containsProtectedOutput('ordinary answer',{USAGE_SALT:bad}),false);
});

test('public identifier and unrelated answer stay permitted',()=>{
  const env={GOOGLE_CLIENT_ID:'public-client-id.apps.googleusercontent.com',USAGE_SALT:'fixture-salt-123456789',BOR_BILLING_SHADOW_PEPPER:'fixture-pepper-123456789'};
  assert.equal(containsProtectedOutput(env.GOOGLE_CLIENT_ID,env),false);
  assert.equal(containsProtectedOutput('Use a password manager and MFA.',env),false);
});
