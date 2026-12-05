import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyAnonymousAccess } from '../scripts/verify-v3-access.mjs';

const accessOrigin = 'https://example-team.cloudflareaccess.com';
const login = accessOrigin + '/cdn-cgi/access/login/v3-staging.getborai.com?k=fixture';
const probe = (status, location) => verifyAnonymousAccess({ accessOrigin, fetchImpl: async () =>
  new Response(null, { status, headers: location ? { location } : {} }) });

test('recognizes an exact team login redirect without following or sending credentials', async () => {
  const result = await verifyAnonymousAccess({ accessOrigin, fetchImpl: async (url, options) => {
    assert.equal(url, 'https://v3-staging.getborai.com/');
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'manual');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.headers, undefined);
    return new Response(null, { status: 302, headers: { location: login } });
  } });
  assert.equal(result.anonymousRedirectVerified, true);
  assert.equal(result.authenticatedShellVerified, false);
  assert.ok(!JSON.stringify(result).includes('fixture'));
});
for (const status of [200, 401, 403, 500]) test(`fails closed on ${status}`, async () => {
  await assert.rejects(probe(status), /Unexpected HTTP status/);
});
for (const location of [undefined, '/cdn-cgi/access/login/foo', 'https://evil.example/cdn-cgi/access/login/foo',
  accessOrigin + '/other', 'https://example-team.cloudflareaccess.com.evil.example/cdn-cgi/access/login/foo']) {
  test(`rejects unexpected redirect ${location}`, async () => {
    await assert.rejects(probe(302, location), /Redirect does not match/);
  });
}
test('rejects invalid origin without network access', async () => {
  await assert.rejects(verifyAnonymousAccess({ accessOrigin: 'https://evil.example', fetchImpl: () => {
    assert.fail('network must not be called');
  } }), /Expected an HTTPS/);
});
test('network errors cannot pass', async () => {
  await assert.rejects(verifyAnonymousAccess({ accessOrigin, fetchImpl: async () => { throw new Error('DNS'); } }), /no Access evidence/);
});

test('legacy GET rejects same-tenant redirects for another host or suffix', async () => {
  for (const location of [accessOrigin + '/cdn-cgi/access/login/other.example', login.replace('v3-staging.getborai.com', 'v3-staging.getborai.com.evil.example'), login.replace('v3-staging.getborai.com', 'v3-staging.getborai.com/extra')]) {
    await assert.rejects(probe(302, location), /Redirect does not match/);
  }
});
test('legacy GET rejects malformed tenant labels before network', async () => {
  for (const host of ['-team', 'team-', 'a'.repeat(64)]) {
    await assert.rejects(verifyAnonymousAccess({ accessOrigin: `https://${host}.cloudflareaccess.com`, fetchImpl: () => assert.fail('network must not be called') }), /Expected an HTTPS/);
  }
});
