(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const api = '/api/account/library';
  const size = n => n < 1e6 ? (n / 1e3).toFixed(1) + ' KB' : (n / 1e6).toFixed(1) + ' MB';
  const messages = {login_required: 'Masuk dengan akun Google di halaman chat dulu.', quota: 'Kuota 100 MB tidak cukup.',
    busy: 'File ini masih diproses. Coba lagi sebentar.', file_too_large: 'Ukuran file maksimal 20 MB.',
    rate_limited: 'Terlalu banyak permintaan. Tunggu sebentar.', invalid: 'File atau nama file tidak valid.',
    blocked: 'File APK dan EXE tidak bisa diunggah.'};
  let offset = 0, query = '';

  async function request(url, options) {
    const response = await fetch(url, {cache: 'no-store', ...options});
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(messages[data.error] || 'Library sedang tidak tersedia. Coba lagi.');
    return data;
  }
  async function act(work) {
    const controls = [...document.querySelectorAll('button,input')];
    controls.forEach(c => c.disabled = true);
    $('status').textContent = 'Memproses…';
    try { await work(); }
    catch (error) { $('status').textContent = error.message; }
    finally { document.querySelectorAll('button,input').forEach(c => c.disabled = false); }
  }
  async function load(reset = true) {
    if (reset) { offset = 0; query = $('query').value; }
    const data = await request(api + '?' + new URLSearchParams({search: query, offset}));
    if (reset) $('files').replaceChildren();
    $('usage').textContent = size(data.usedBytes) + ' dari ' + size(data.quotaBytes) + ' terpakai';
    $('meter').value = data.usedBytes;
    for (const file of data.files) {
      const item = document.createElement('li'), label = document.createElement('span');
      const link = document.createElement('a'), remove = document.createElement('button');
      label.textContent = file.displayName + ' · ' + size(file.sizeBytes);
      link.href = api + '/files/' + file.fileId; link.download = file.displayName; link.textContent = 'Unduh';
      remove.type = 'button'; remove.textContent = 'Hapus';
      remove.addEventListener('click', () => {
        if (confirm('Hapus "' + file.displayName + '"?')) act(async () => { await request(link.href, {method: 'DELETE'}); await load(); });
      });
      item.append(label, link, remove); $('files').append(item);
    }
    offset = data.nextOffset;
    $('more').hidden = offset === null;
    $('status').textContent = $('files').children.length ? '' : 'Tidak ada file.';
  }
  $('search').addEventListener('submit', event => { event.preventDefault(); act(load); });
  $('more').addEventListener('click', () => act(() => load(false)));
  $('upload').addEventListener('change', () => {
    const file = $('upload').files[0];
    if (!file) return;
    act(async () => {
      try {
        if (file.size > 20000000) throw new Error(messages.file_too_large);
        await request(api + '/files', {method: 'POST', headers: {'X-Library-Filename': encodeURIComponent(file.name)}, body: file});
        await load();
      } finally { $('upload').value = ''; }
    });
  });
  act(load);
})();
