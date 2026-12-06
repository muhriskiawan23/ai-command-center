// Dedicated CI probe, not part of the application regression or a login attempt.
import assert from 'node:assert/strict';
const origin = 'https://v3-staging.getborai.com';
for (const path of ['/', '/api/health', '/api/core/tasks', '/api/core/tasks/detail?workspaceId=synthetic-missing&taskId=synthetic-missing', '/api/core/tasks/recovery-pilot', '/api/core/connectors', '/api/core/studio/chat-evidence?conversationId=synthetic-v14-research&responseId=1', '/api/core/studio/research-report?conversationId=synthetic-v14-research&responseId=1', '/qa-core-read.html', '/qa-core-read.js', '/api/core/studio/saved-report?conversationId=synthetic-v14-research&responseId=1', '/qa-studio-write.html', '/qa-studio-write.js', '/api/core/automations/list', '/api/core/automations/prepare', '/api/core/automations/confirm', '/api/core/automations/acknowledge', '/api/core/automations/revoke', '/qa-automation-http.html', '/qa-automation-http.js', '/api/core/automations/qa-scheduler', '/qa-scheduler-manual.html', '/qa-scheduler-manual.js']) {
  const response = await fetch(origin + path, {
    method: 'GET', redirect: 'manual', cache: 'no-store',
    signal: AbortSignal.timeout(10000)
  });
  const status = response.status;
  const location = response.headers.get('location');
  await response.body?.cancel();
  // A redirect must go to the Cloudflare Access login, not arbitrary ingress.
  if ([301,302,303,307,308].includes(status)) {
    const target = new URL(location ?? '', origin);
    assert.equal(target.protocol, 'https:');
    assert.ok(target.hostname.endsWith('.cloudflareaccess.com'), 'unexpected redirect host');
    assert.ok(target.pathname.startsWith('/cdn-cgi/access/login'), 'unexpected redirect path');
  } else {
    assert.ok([401,403].includes(status), 'anonymous response unexpectedly accessible: ' + status);
  }
  console.log(JSON.stringify({path,status,accessDenied:true,redirect:Boolean(location)}));
}
console.log('Anonymous ingress denied on all twenty-three paths; owner sign-in not tested.');
