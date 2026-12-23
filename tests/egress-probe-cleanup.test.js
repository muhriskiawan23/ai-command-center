import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanupProbe } from '../tools/egress-proxy/runtime/cleanup-probe.mjs';
import { APPROVED_SANDBOX_EGRESS_VPC, isApprovedSandboxServiceId, matchesApprovedSandboxService } from '../tools/egress-proxy/runtime/sandbox-vpc-guard.mjs';
const env = { GITHUB_REF:'refs/heads/main', GITHUB_RUN_ID:'123', GITHUB_RUN_ATTEMPT:'2', CLOUDFLARE_ACCOUNT_ID:'test', CLOUDFLARE_API_TOKEN:'synthetic-secret' };
test('cleanup only removes the fixed run-specific Worker', async () => {
  const calls = [];
  await cleanupProbe(env, async (url, options) => {
    assert.ok(url.includes('/workers/scripts/bor-egress-proof-123-2'));
    calls.push(options.method || 'GET');
    return options.method === 'DELETE' ? Response.json({success:true}) : Response.json({});
  });
  assert.deepEqual(calls, ['GET','DELETE']);
});
test('cleanup accepts already-absent Worker and rejects unsafe context before network access', async () => {
  let calls = 0;
  await cleanupProbe(env, async () => { calls++; return new Response(null,{status:404}); });
  assert.equal(calls, 1);
  await assert.rejects(cleanupProbe({...env,GITHUB_RUN_ID:'ai-command-center'},async () => { throw Error('must not run'); }),/context_invalid/);
});


test('sandbox proof rejects missing and production VPC bindings before network access', () => {
  const script = fileURLToPath(new URL('../tools/egress-proxy/runtime/sandbox-proof.mjs', import.meta.url));
  const root = fileURLToPath(new URL('../', import.meta.url));
  for (const [service, error] of [
    ['', /sandbox_vpc_service_required/],
    ['01A1CEFA-5D93-7DA2-BFCE-91AAE9FE11F1', /unapproved_sandbox_vpc_service/],
    ['01a27190-4b1b-7a73-848d-ce3f0aec4f60', /unapproved_sandbox_vpc_service/],
  ]) {
    const result = spawnSync(process.execPath, [script], {
      cwd: root, encoding: 'utf8',
      env: { ...process.env, ...env, EGRESS_PROXY_TOKEN: 'x'.repeat(32), SANDBOX_EGRESS_VPC_SERVICE_ID: service },
      timeout: 3000,
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, error);
    assert.equal(result.stdout, '');
  }
});


test('Sandbox VPC guard accepts only the exact staging egress service metadata', () => {
  const valid = {
    service_id: APPROVED_SANDBOX_EGRESS_VPC.serviceId,
    name: APPROVED_SANDBOX_EGRESS_VPC.name,
    type: APPROVED_SANDBOX_EGRESS_VPC.type,
    http_port: APPROVED_SANDBOX_EGRESS_VPC.httpPort,
    https_port: APPROVED_SANDBOX_EGRESS_VPC.httpsPort,
    host: { ipv4: APPROVED_SANDBOX_EGRESS_VPC.hostIpv4, network: { tunnel_id: APPROVED_SANDBOX_EGRESS_VPC.tunnelId } },
  };
  assert.equal(isApprovedSandboxServiceId(valid.service_id), true);
  assert.equal(matchesApprovedSandboxService(valid), true);
  for (const changed of [
    { ...valid, service_id: '01a1cefa-5d93-7da2-bfce-91aae9fe11f1' },
    { ...valid, name: 'bor-forge-runner-staging' },
    { ...valid, type: 'tcp' },
    { ...valid, http_port: 49313 },
    { ...valid, https_port: 443 },
    { ...valid, host: { ...valid.host, ipv4: '10.0.0.1' } },
    { ...valid, host: { ...valid.host, network: { tunnel_id: '91776a9a-af82-42e0-804d-bb584e16775c' } } },
  ]) assert.equal(matchesApprovedSandboxService(changed), false);
  assert.equal(matchesApprovedSandboxService(null), false);
});
