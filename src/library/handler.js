import {createLibraryService, libraryError, MAX_FILE_BYTES} from './service.js';

const BASE = '/api/account/library';
const SAFE = {'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff'};
const reply = (status, body) => new Response(JSON.stringify(body), {status, headers: {...SAFE, 'Content-Type': 'application/json; charset=utf-8'}});
const fail = (status, error = 'library_unavailable') => reply(status, {error});

async function readLimited(request) {
  if (Number(request.headers.get('Content-Length')) > MAX_FILE_BYTES) return null;
  if (!request.body) return new Uint8Array();
  const chunks = [];
  let size = 0;
  for await (const chunk of request.body) {
    size += chunk.byteLength;
    if (size > MAX_FILE_BYTES) return null;
    chunks.push(chunk);
  }
  return new Uint8Array(await new Blob(chunks).arrayBuffer());
}

export async function handleLibrary(request, env, getUser) {
  const url = new URL(request.url);
  if (url.pathname !== BASE && !url.pathname.startsWith(BASE + '/')) return null;
  if (env.BOR_LIBRARY_ENABLED !== 'true' || !env.DB || !env.BOR_LIBRARY_BUCKET) return fail(404);

  const id = url.pathname.match(/^\/api\/account\/library\/files\/([a-f0-9]{32})$/)?.[1];
  const action = url.pathname === BASE && request.method === 'GET' ? 'list'
    : url.pathname === BASE + '/files' && request.method === 'POST' ? 'upload'
    : id && request.method === 'GET' ? 'download'
    : id && request.method === 'DELETE' ? 'remove' : null;
  if (!action) return fail(405);

  const mutation = action === 'upload' || action === 'remove';
  const origin = request.headers.get('Origin');
  if (['cross-site', 'same-site'].includes(request.headers.get('Sec-Fetch-Site')) ||
      (origin && origin !== url.origin) || (mutation && origin !== url.origin)) return fail(403);

  try {
    const account = (await getUser())?.id;
    // Google account subjects are numeric; anything else is not a Google login.
    if (typeof account !== 'string' || !/^\d{6,255}$/.test(account)) return fail(401, 'login_required');
    if (mutation && env.BOR_LIBRARY_LIMITER && !(await env.BOR_LIBRARY_LIMITER.limit({key: 'library:' + account})).success) return fail(429, 'rate_limited');
    const library = createLibraryService({db: env.DB, bucket: env.BOR_LIBRARY_BUCKET});

    if (action === 'list') {
      const search = url.searchParams.get('search') ?? '';
      const offset = Number(url.searchParams.get('offset') ?? 0);
      if (search.length > 255 || !Number.isSafeInteger(offset) || offset < 0 || offset > 100000) throw libraryError('invalid');
      return reply(200, await library.list(account, {search, offset}));
    }
    if (action === 'upload') {
      let name;
      try { name = decodeURIComponent(request.headers.get('X-Library-Filename') ?? ''); }
      catch { throw libraryError('invalid'); }
      const bytes = await readLimited(request);
      if (!bytes) return fail(413, 'file_too_large');
      return reply(201, await library.upload(account, name, bytes));
    }
    if (action === 'remove') return (await library.remove(account, id)) ? reply(200, {deleted: true}) : fail(404, 'not_found');

    const file = await library.download(account, id);
    if (!file) return fail(404, 'not_found');
    const filename = encodeURIComponent(file.displayName).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16));
    return new Response(file.body, {headers: {...SAFE, 'Content-Type': 'application/octet-stream',
      'Content-Length': String(file.sizeBytes), 'Content-Security-Policy': "sandbox; default-src 'none'",
      'Content-Disposition': "attachment; filename*=UTF-8''" + filename}});
  } catch (error) {
    const status = {invalid: 400, quota: 409, busy: 409, blocked: 415}[error.code];
    if (status) return fail(status, error.code);
    console.error('library_request_failed', action);
    return fail(503);
  }
}
