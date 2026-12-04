import { pathToFileURL } from 'node:url';

const target = 'https://v3-staging.getborai.com/';
const redirects = new Set([302, 303, 307, 308]);

export async function verifyAnonymousAccess({ accessOrigin, fetchImpl = fetch } = {}) {
  let origin;
  try { origin = new URL(accessOrigin); } catch { throw new Error('Expected an HTTPS Cloudflare Access team origin'); }
  if (origin.protocol !== 'https:' || !/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(origin.hostname) ||
      origin.username || origin.password || origin.port || origin.pathname !== '/' || origin.search || origin.hash) {
    throw new Error('Expected an HTTPS Cloudflare Access team origin');
  }
  let response;
  try {
    response = await fetchImpl(target, { method: 'GET', redirect: 'manual', credentials: 'omit',
      cache: 'no-store', signal: AbortSignal.timeout(10000) });
  } catch { throw new Error('Staging HTTP request failed; no Access evidence'); }
  try {
    const status = response.status;
    if (!redirects.has(status)) throw new Error(`Unexpected HTTP status ${status}; no Access redirect evidence`);
    let location;
    try { location = new URL(response.headers.get('location') ?? '', target); }
    catch { throw new Error('Invalid Access redirect'); }
    if (location.origin !== origin.origin || location.username || location.password ||
        !location.pathname.startsWith('/cdn-cgi/access/login/')) {
      throw new Error('Redirect does not match the expected Access login origin and path');
    }
    return { anonymousRedirectVerified: true, status, target, authenticatedShellVerified: false };
  } finally {
    await response.body?.cancel().catch(() => {});
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 3) throw new Error('Usage: node scripts/verify-v3-access.mjs https://TEAM.cloudflareaccess.com');
    console.log(JSON.stringify(await verifyAnonymousAccess({ accessOrigin: process.argv[2] })));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
