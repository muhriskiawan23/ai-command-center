// Worker entry that adds Library in front of the unchanged application.
import app from './index.js';
import {handleLibrary} from './library/handler.js';
import {createLibraryService} from './library/service.js';

const SWEEP_CRON = '17 * * * *';

// Reuse the application's own session check instead of copying it.
async function currentUser(request, env, ctx) {
  const response = await app.fetch(new Request(new URL('/api/auth/me', request.url), {headers: {Cookie: request.headers.get('Cookie') ?? ''}}), env, ctx);
  if (!response.ok) throw new Error('session_unavailable');
  const data = await response.json();
  return data.authenticated ? data.user : null;
}

export default {
  ...app,
  async fetch(request, env, ctx) {
    return (await handleLibrary(request, env, () => currentUser(request, env, ctx))) ?? app.fetch(request, env, ctx);
  },
  async scheduled(event, env, ctx) {
    if (event.cron !== SWEEP_CRON || env.BOR_LIBRARY_ENABLED !== 'true') return app.scheduled(event, env, ctx);
    ctx.waitUntil(createLibraryService({db: env.DB, bucket: env.BOR_LIBRARY_BUCKET}).sweep());
  }
};
