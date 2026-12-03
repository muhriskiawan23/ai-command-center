const byId = id => document.getElementById(id);
const status = byId('status');
const dialog = byId('approval');
const buttons = [...document.querySelectorAll('[data-action]')];
const names = { commit: 'Commit lokal', draft: 'Draft PR', merge: 'Merge', deploy: 'Deploy staging' };
const labels = { repo: 'Repo', branch: 'Branch', base: 'Commit dasar', localCommit: 'Commit lokal', target: 'Branch tujuan',
  pull: 'Pull request', head: 'Commit PR', method: 'Metode', worker: 'Worker', version: 'Versi', commit: 'Commit merge',
  current: 'Deployment aktif', traffic: 'Porsi traffic' };
const messages = {
  forge_auth_required: 'Sesi sudah berakhir. Kembali ke chat dan masuk lagi.',
  forge_approval_or_state_changed: 'Persetujuan kedaluwarsa atau status berubah. Periksa run sebelum melanjutkan.',
  forge_busy: 'Forge sedang mengerjakan usulan lain.', forge_unavailable: 'Layanan Forge sedang tidak tersedia.',
  forge_not_found: 'Run Forge tidak ditemukan atau tidak tersedia untuk akun ini.',
};
let configuration;
let run;
let pending;
let busy = false;

async function api(route, body) {
  const response = await fetch('/api/forge/' + route, body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-BOR-Forge': '1' }, body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? 'forge_action_stopped');
  return result;
}

function showStatus(error, fallback) {
  if (error.message === 'forge_auth_required') setSession({ enabled: false });
  status.textContent = messages[error.message] ?? fallback;
}

function setSession(data) {
  configuration = data;
  byId('repo').hidden = !data.enabled;
  byId('workspace').hidden = !data.enabled;
  if (!data.enabled) render(null);
  else updateSteps();
  byId('prepare').disabled = !data.canPrepare;
  if (!data.enabled) status.textContent = 'Pilot Forge belum tersedia untuk akun ini.';
  else if (!data.canPrepare) status.textContent = 'Pembuatan usulan belum diaktifkan. Run yang tersimpan tetap bisa direview.';
}

function updateSteps() {
  const available = configuration?.actions ?? [];
  const receipts = run?.receipts ?? {};
  const previous = { draft: 'commit', merge: 'draft', deploy: 'merge' };
  for (const button of buttons) {
    const { action } = button.dataset;
    const done = Boolean(receipts[action]);
    button.disabled = busy || !run?.tests?.passed || done || !available.includes(action) || (previous[action] && !receipts[previous[action]]);
    button.textContent = done ? 'Selesai' : 'Tinjau';
    button.setAttribute('aria-label', `${button.textContent} ${names[action]}`);
  }
  byId('version-field').hidden = !receipts.merge || !available.includes('deploy') || Boolean(receipts.deploy);
  const pull = byId('pull-link');
  const pullURL = receipts.draft?.url;
  pull.hidden = !/^https:\/\/github\.com\/muhriskiawan23\/bor-ai-coding-lab\/pull\/\d+$/.test(pullURL ?? '');
  if (!pull.hidden) pull.href = pullURL;
  byId('steps-help').textContent = receipts.draft && !receipts.merge
    ? 'Tandai draft siap direview di GitHub sebelum meminta merge.'
    : 'Setiap aksi memerlukan persetujuan tersendiri.';
}

function render(data) {
  run = data;
  byId('review').hidden = !data;
  if (data) {
    byId('review-task').textContent = data.task;
    byId('review-diff').textContent = data.diff;
    byId('test-summary').textContent = data.tests.passed ? `${data.tests.count} tes lulus` : 'Tes gagal';
    byId('test-summary').toggleAttribute('data-failed', !data.tests.passed);
    byId('files').replaceChildren(...data.files.map(file => {
      const row = document.createElement('li');
      row.textContent = file;
      return row;
    }));
    history.replaceState(null, '', '#run=' + encodeURIComponent(data.id));
  } else {
    byId('review-diff').textContent = '';
    byId('review-task').textContent = '';
    byId('files').replaceChildren();
  }
  updateSteps();
}

async function resume() {
  const id = new URLSearchParams(location.hash.slice(1)).get('run');
  if (id && configuration.enabled) render(await api('runs/' + encodeURIComponent(id)));
}

byId('compose').addEventListener('submit', async event => {
  event.preventDefault();
  if (busy || !configuration?.canPrepare) return;
  const task = byId('task').value.trim();
  const files = byId('paths').value.split('\n').map(line => line.trim()).filter(Boolean);
  if (!task || !files.length || files.length > 4 || new Set(files).size !== files.length) {
    status.textContent = 'Isi instruksi dan pilih satu sampai empat file yang berbeda.';
    return;
  }
  busy = true;
  byId('prepare').disabled = true;
  updateSteps();
  status.textContent = 'Forge sedang menyiapkan dan menguji usulan kode…';
  try {
    render(await api('runs', { task, files }));
    status.textContent = '';
    byId('review-title').focus();
  } catch (error) {
    showStatus(error, 'Usulan gagal dibuat. Periksa instruksi atau file yang dipilih.');
  } finally {
    busy = false;
    byId('prepare').disabled = !configuration?.canPrepare;
    updateSteps();
  }
});

for (const button of buttons) button.addEventListener('click', async () => {
  if (busy || !run) return;
  const { action } = button.dataset;
  const version = action === 'deploy' ? byId('version').value.trim() : undefined;
  if (action === 'deploy' && !version) { byId('version').focus(); return; }
  busy = true;
  byId('prepare').disabled = true;
  updateSteps();
  try {
    const data = await api(`runs/${run.id}/plan`, { action, version });
    pending = { id: run.id, action, token: data.token };
    byId('approval-title').textContent = `Tinjau ${names[action]}`;
    byId('approval-status').textContent = '';
    byId('approval-details').replaceChildren(...Object.entries(data.details).flatMap(([key, value]) => {
      const label = document.createElement('dt');
      const display = document.createElement('dd');
      label.textContent = labels[key] ?? key;
      display.textContent = String(value);
      return [label, display];
    }));
    byId('approval-confirm').disabled = false;
    dialog.showModal();
  } catch (error) {
    showStatus(error, 'Aksi belum siap. Periksa status run dan targetnya.');
  } finally {
    busy = false;
    byId('prepare').disabled = !configuration?.canPrepare;
    updateSteps();
  }
});

dialog.addEventListener('close', () => { pending = null; });
dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
byId('approval-confirm').addEventListener('click', async () => {
  if (!pending || busy) return;
  const intent = pending;
  pending = null;
  busy = true;
  byId('approval-confirm').disabled = true;
  byId('approval-cancel').disabled = true;
  byId('approval-status').textContent = 'Menjalankan aksi yang disetujui…';
  try {
    render(await api(`runs/${intent.id}/approve`, { action: intent.action, token: intent.token }));
    dialog.close();
    status.textContent = `${names[intent.action]} selesai.`;
  } catch (error) {
    byId('approval-status').textContent = messages[error.message] ?? 'Hasil aksi belum terverifikasi. Periksa status sebelum mencoba kembali.';
  } finally {
    busy = false;
    byId('approval-cancel').disabled = false;
    updateSteps();
  }
});

api('status').then(data => {
  status.textContent = '';
  setSession(data);
  return resume();
}).catch(error => showStatus(error, 'Workspace Forge tidak dapat dimuat.'));
